//! All databases as one store. They have equal standing.
//!
//! - A **write** goes to every database at once, each logging it beside it, and has worked when one of them took it. What
//!   another one refused is told to everyone who may do something about it, and repaired when a read finds it.
//! - A **read** asks every database and gives the first answer. The others are compared with it in the background and
//!   repaired where they differ (`reads`, `copies`, `row_pages`).
//! - **Who may do what** is put together from all databases (`sharing`) and remembered (`access_memory`).
//! - What a database may have missed because the server stopped is done again from its own log at the next start
//!   (`recover_pending`); what it failed to take while the server runs, some minutes later (`catch_up`).
//!
//! Every read and write of a database is logged with how long it took.

mod copies;
mod reads;
mod row_pages;
mod sharing;
#[cfg(test)]
mod tests;
mod write_clock;

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use futures::future::{join_all, BoxFuture};
use serde_json::{json, Value};
use sync_model::history::{HistoryQuery, UsesQuery};
use sync_model::service::{current_actor, next_edit_log_id, Announcer};

use super::access_changes::{self, AccessChange};
use super::access_memory::AccessMemory;
use super::{definite_reason, CellWrite, DataStore, DatabaseStore, HistoryPage, MoveOutcome, NewRow, RecentNode, RelationMove};
use crate::custom_column::{CustomColumn, CustomColumnInput};
use crate::file::StoredFile;
use crate::flag::CellFlag;
use crate::hidden::{Hidden, HiddenKind};
use crate::ops_log::{self, Replayed};
use crate::remark::Remark;
use crate::row_class::RowClass;
use crate::table::Table;
use crate::types::{PagedResponse, RowQuery};
use crate::write_errors;
use write_clock::WriteClock;

/// What was logged longer ago than this is no longer under way: it was cut short, or failed.
const SETTLED: Duration = Duration::from_secs(120);

pub struct MultiStore {
    /// In the order they are configured.
    databases: Vec<Database>,
    /// Tells of problems with them.
    announcer: Announcer,
    write_clock: Arc<WriteClock>,
    memory: Arc<AccessMemory>,
    /// Whether they said the same of who may do what when they were asked last.
    agreed: Arc<AtomicBool>,
}

#[derive(Clone)]
struct Database {
    /// Its place in the configuration.
    place: usize,
    /// In logs and messages.
    name: String,
    store: Arc<dyn DatabaseStore>,
    /// When it last failed to take something for now: it may be in its log only.
    failed_at: Arc<Mutex<Option<Instant>>>,
}

impl MultiStore {
    /// For tests: the databases are named by their places.
    #[cfg(test)]
    pub fn new(stores: Vec<Arc<dyn DatabaseStore>>) -> Self {
        let names = (0..stores.len()).map(|place| place.to_string()).collect();
        Self::new_named(stores, names, Announcer::default())
    }

    pub fn new_named(stores: Vec<Arc<dyn DatabaseStore>>, names: Vec<String>, announcer: Announcer) -> Self {
        assert!(!stores.is_empty(), "MultiStore requires at least one store");
        assert_eq!(stores.len(), names.len(), "stores and names must have the same length");
        let databases = stores.into_iter().zip(names).enumerate().map(|(place, (store, name))| Database { place, name, store, failed_at: Arc::default() });
        Self { databases: databases.collect(), announcer, write_clock: Arc::default(), memory: Arc::default(), agreed: Arc::default() }
    }

    /// Does again what is logged but may not have been done, in each database by itself. To be waited for before anything
    /// is read or written.
    pub async fn recover_pending(&self) {
        self.replay(self.databases.iter(), Duration::ZERO).await;
    }

    /// The same while the server runs, for the databases that failed to take something meanwhile. The others are not
    /// asked: one that sleeps while nobody works is not to be woken up for this.
    pub async fn catch_up(&self) {
        self.catch_up_after(SETTLED).await;
    }

    async fn catch_up_after(&self, settled: Duration) {
        self.replay(self.databases.iter().filter(|database| database.failed_before(settled)), settled).await;
    }

    async fn replay(&self, databases: impl Iterator<Item = &Database>, settled: Duration) {
        let replayed = join_all(databases.map(|database| database.replay(settled))).await;
        if replayed.iter().any(|replayed| *replayed != Replayed::Nothing) {
            self.memory.forget(AccessChange::Everything);
        }
    }
}

// ── Writes ────────────────────────────────────────────────────────────────────

/// A write as every database logs it.
struct Logged {
    /// The same in all of them, and the same when the device sends the change again.
    id: String,
    operation: &'static str,
    payload: Value,
}

/// What the server remembers of a write's surroundings is out of date once it is done, or was cut short.
struct Outdating<'a> {
    memory: &'a AccessMemory,
    change: AccessChange,
}

impl Drop for Outdating<'_> {
    fn drop(&mut self) {
        self.memory.forget(std::mem::replace(&mut self.change, AccessChange::Nothing));
    }
}

impl Database {
    /// The log entry and the write go side by side. After a crash either the log has the write done again, or neither is
    /// stored and the device, which got no answer, sends it again.
    async fn takes<T>(&self, logged: &Logged, writing: BoxFuture<'_, Result<T>>) -> Result<T> {
        let started = Instant::now();
        let logging = self.store.begin_operation(&logged.id, logged.operation, logged.payload.clone());
        let ((), result) = futures::join!(logging, writing);
        self.log_result(logged.operation, started, &result);
        self.note_outcome(&logged.id, &result);
        result
    }

    /// Noted after the answer: until then a replay after a crash would write it once more, which changes nothing. What
    /// failed for now stays to be done again.
    fn note_outcome<T>(&self, id: &str, result: &Result<T>) {
        let never = match result {
            Ok(_) => None,
            Err(error) => match definite_reason(error) {
                Some(reason) => Some(reason),
                None => return self.note_failure(),
            },
        };
        let (store, id) = (Arc::clone(&self.store), id.to_string());
        tokio::spawn(async move {
            match never {
                None => store.mark_applied(&id).await,
                Some(reason) => store.mark_skipped(&id, &reason).await,
            }
        });
    }

    fn note_failure(&self) {
        *self.failed_at.lock().unwrap_or_else(PoisonError::into_inner) = Some(Instant::now());
    }

    fn failed_before(&self, settled: Duration) -> bool {
        self.failed_at.lock().unwrap_or_else(PoisonError::into_inner).is_some_and(|failed_at| failed_at.elapsed() >= settled)
    }

    async fn replay(&self, settled: Duration) -> Replayed {
        // First: what fails from here on is for the next time.
        *self.failed_at.lock().unwrap_or_else(PoisonError::into_inner) = None;
        let replayed = ops_log::replay_pending(&self.name, &self.store, settled).await;
        if replayed == Replayed::NotEverything {
            self.note_failure();
        }
        replayed
    }

    fn log_result<T>(&self, operation: &str, started: Instant, result: &Result<T>) {
        let (name, ms) = (&self.name, started.elapsed().as_millis());
        match result {
            Ok(_) => tracing::info!("store[{name}] {operation} OK in {ms}ms"),
            Err(e) => tracing::warn!("store[{name}] {operation} FAILED in {ms}ms: {e:#}"),
        }
    }
}

impl MultiStore {
    /// Writes into every database, each logging it as `operation` with `payload`.
    async fn write<'a, T>(
        &'a self,
        operation: &'static str,
        payload: Value,
        act: impl Fn(&'a dyn DatabaseStore) -> BoxFuture<'a, Result<T>> + Send + Sync,
    ) -> Result<T> {
        self.memory.forget_if_old();
        let _outdating = Outdating { memory: &self.memory, change: access_changes::of_write(operation, &payload) };
        let _writing = self.write_clock.begin();
        let id = next_edit_log_id().unwrap_or_else(|| nanoid::nanoid!());
        let logged = Logged { id, operation, payload };
        let results = join_all(self.databases.iter().map(|database| database.takes(&logged, act(&*database.store)))).await;
        self.outcome(operation, results)
    }

    /// Does something in every database that is not logged as an operation.
    async fn in_every<'a, T>(&'a self, what: &'static str, act: impl Fn(&'a dyn DatabaseStore) -> BoxFuture<'a, Result<T>> + Send + Sync) -> Result<T> {
        let results = join_all(self.databases.iter().map(|database| {
            let doing = act(&*database.store);
            async move {
                let started = Instant::now();
                let result = doing.await;
                database.log_result(what, started, &result);
                result
            }
        }))
        .await;
        self.outcome(what, results)
    }

    /// What the databases answered to a write, together: the answer of the first that took it. One that refused what
    /// another took is told of, to the request and to everyone who may do something about it: the change has no second
    /// copy until a read finds the difference and repairs it. When none took it, an error that may go away counts more
    /// than a refusal: on the first the device sends the change again, on the second it gives it up.
    fn outcome<T>(&self, operation: &str, results: Vec<Result<T>>) -> Result<T> {
        let mut answer = None;
        let mut errors = Vec::new();
        for (database, result) in self.databases.iter().zip(results) {
            match result {
                Ok(value) => answer = answer.or(Some(value)),
                Err(error) => errors.push((database, error)),
            }
        }
        if let Some(answer) = answer {
            for (database, error) in errors {
                let told = format!("{operation}: store[{}] refused: {error}", database.name);
                write_errors::push(&told);
                self.announcer.announce_store_error(operation, told);
            }
            return Ok(answer);
        }
        let may_go_away = errors.iter().position(|(_, error)| definite_reason(error).is_none());
        Err(errors.into_iter().nth(may_go_away.unwrap_or(0)).map_or_else(|| anyhow!("{operation}: no stores configured"), |(_, error)| error))
    }
}

// ── The store ─────────────────────────────────────────────────────────────────

#[async_trait]
impl DataStore for MultiStore {
    async fn ensure_schema(&self) -> Result<()> {
        self.in_every("ensure_schema", |store| store.ensure_schema()).await
    }

    async fn nuke_user_data(&self) -> Result<()> {
        let _outdating = Outdating { memory: &self.memory, change: AccessChange::Everything };
        self.in_every("nuke_user_data", |store| store.nuke_user_data()).await
    }

    async fn nuke_db(&self) -> Result<()> {
        let _outdating = Outdating { memory: &self.memory, change: AccessChange::Everything };
        self.in_every("nuke_db", |store| store.nuke_db()).await
    }

    // ── Flags ──────────────────────────────────────────────────────────────────

    async fn list_flags(&self) -> Result<Vec<CellFlag>> {
        self.first_list("list_flags", |store| async move { store.list_flags().await }, copies::of_flag).await
    }

    async fn upsert_flag(&self, id: &str, key: &str, color: &str) -> Result<CellFlag> {
        self.write("flag.upsert", json!({ "id": id, "key": key, "color": color }), |store| store.upsert_flag(id, key, color)).await
    }

    async fn delete_flag(&self, key: &str) -> Result<()> {
        self.write("flag.delete", json!({ "key": key }), |store| store.delete_flag(key)).await
    }

    // ── Remarks ────────────────────────────────────────────────────────────────

    async fn list_remarks(&self) -> Result<Vec<Remark>> {
        self.first_list("list_remarks", |store| async move { store.list_remarks().await }, copies::of_remark).await
    }

    async fn stored_remark(&self, id: &str) -> Result<Option<Remark>> {
        self.first_found("stored_remark", |store| async move { store.stored_remark(id).await }).await
    }

    async fn upsert_remark(&self, remark: &Remark) -> Result<Remark> {
        // One author and one time in all databases (kept only where the remark is new).
        let remark = &Remark {
            who_created: remark.who_created.clone().or_else(actor_id),
            when_created: Some(remark.when_created.unwrap_or_else(chrono::Utc::now)),
            ..remark.clone()
        };
        self.write("remark.upsert", serde_json::to_value(remark)?, |store| store.upsert_remark(remark)).await
    }

    async fn delete_remark(&self, id: &str) -> Result<()> {
        self.write("remark.delete", json!({ "id": id }), |store| store.delete_remark(id)).await
    }

    // ── Classes ────────────────────────────────────────────────────────────────

    async fn list_row_classes(&self, table_id: &str) -> Result<Vec<RowClass>> {
        let table_id = table_id.to_string();
        let ask = move |store: Arc<dyn DatabaseStore>| {
            let table_id = table_id.clone();
            async move { store.list_row_classes(&table_id).await }
        };
        self.first_list("list_row_classes", ask, |class: &RowClass| copies::only_known_by(&class.id)).await
    }

    async fn create_row_class(&self, table_id: &str, id: &str, name: &str, color: Option<&str>) -> Result<RowClass> {
        let payload = json!({ "id": id, "table_id": table_id, "name": name, "color": color });
        self.write("row_class.create", payload, |store| store.create_row_class(table_id, id, name, color)).await
    }

    async fn delete_row_class(&self, table_id: &str, id: &str) -> Result<()> {
        self.write("row_class.delete", json!({ "table_id": table_id, "id": id }), |store| store.delete_row_class(table_id, id)).await
    }

    // ── Relations ──────────────────────────────────────────────────────────────

    async fn add_many_to_many_assignments(&self, table_id: &str, row_id: &str, field_id: &str, item_ids: &[String]) -> Result<()> {
        let payload = json!({ "table_id": table_id, "row_id": row_id, "field_id": field_id, "item_ids": item_ids });
        self.write("many_to_many.add", payload, |store| store.add_many_to_many_assignments(table_id, row_id, field_id, item_ids)).await
    }

    async fn remove_many_to_many_assignments(&self, table_id: &str, row_id: &str, field_id: &str, item_ids: &[String]) -> Result<()> {
        let payload = json!({ "table_id": table_id, "row_id": row_id, "field_id": field_id, "item_ids": item_ids });
        self.write("many_to_many.remove", payload, |store| store.remove_many_to_many_assignments(table_id, row_id, field_id, item_ids)).await
    }

    async fn place_many_to_many_item(&self, table_id: &str, row_id: &str, field_id: &str, item_id: &str, after_id: &str, before_id: &str) -> Result<Vec<String>> {
        let payload = json!({
            "table_id": table_id, "row_id": row_id, "field_id": field_id, "item_id": item_id, "after_id": after_id, "before_id": before_id,
        });
        self.write("many_to_many.place", payload, |store| store.place_many_to_many_item(table_id, row_id, field_id, item_id, after_id, before_id)).await
    }

    async fn remove_many_to_many_item(&self, table_id: &str, row_id: &str, field_id: &str, item_id: &str) -> Result<Vec<String>> {
        let payload = json!({ "table_id": table_id, "row_id": row_id, "field_id": field_id, "item_id": item_id });
        self.write("many_to_many.remove_item", payload, |store| store.remove_many_to_many_item(table_id, row_id, field_id, item_id)).await
    }

    async fn set_many_to_many_assignments(&self, table_id: &str, row_id: &str, field_id: &str, item_ids: &[String]) -> Result<()> {
        let payload = json!({ "table_id": table_id, "row_id": row_id, "field_id": field_id, "item_ids": item_ids });
        self.write("many_to_many.set", payload, |store| store.set_many_to_many_assignments(table_id, row_id, field_id, item_ids)).await
    }

    async fn move_relation_item(&self, change: &RelationMove) -> Result<MoveOutcome> {
        self.write("many_to_many.move", serde_json::to_value(change)?, |store| store.move_relation_item(change)).await
    }

    // ── Hidden rows and columns ────────────────────────────────────────────────

    async fn list_hidden(&self, kind: HiddenKind, person: &str) -> Result<Vec<Hidden>> {
        let person = person.to_string();
        let ask = move |store: Arc<dyn DatabaseStore>| {
            let person = person.clone();
            async move { store.list_hidden(kind, &person).await }
        };
        self.first_list(kind.table(), ask, move |hidden: &Hidden| copies::of_hidden(kind, hidden)).await
    }

    async fn hide(&self, kind: HiddenKind, hidden: &Hidden) -> Result<Hidden> {
        self.write(kind.operations().0, hidden.logged(kind), |store| store.hide(kind, hidden)).await
    }

    async fn show(&self, kind: HiddenKind, item_id: &str, person: &str) -> Result<()> {
        let payload = json!({ kind.id_field(): item_id, "who_created": person });
        self.write(kind.operations().1, payload, |store| store.show(kind, item_id, person)).await
    }

    // ── Columns ────────────────────────────────────────────────────────────────

    async fn list_custom_columns(&self, table_id: &str) -> Result<Vec<CustomColumn>> {
        let (asked, compared) = (table_id.to_string(), table_id.to_string());
        let ask = move |store: Arc<dyn DatabaseStore>| {
            let table_id = asked.clone();
            async move { store.list_custom_columns(&table_id).await }
        };
        self.first_list("list_custom_columns", ask, move |column: &CustomColumn| copies::of_column(&compared, column)).await
    }

    async fn upsert_custom_column(&self, table_id: &str, id: &str, input: &CustomColumnInput) -> Result<CustomColumn> {
        self.write("custom_column.upsert", input.logged(table_id, id), |store| store.upsert_custom_column(table_id, id, input)).await
    }

    async fn delete_custom_column(&self, id: &str) -> Result<()> {
        self.write("custom_column.delete", json!({ "id": id }), |store| store.delete_custom_column(id)).await
    }

    // ── Rows and tables ────────────────────────────────────────────────────────

    async fn list_tables(&self) -> Result<Vec<Table>> {
        let ask = |store: Arc<dyn DatabaseStore>| async move { store.list_tables().await };
        self.first_list("list_tables", ask, |table: &Table| copies::only_known_by(&table.id)).await
    }

    async fn list_data_rows(&self, table_id: &str, query: &RowQuery) -> Result<PagedResponse> {
        self.memory.forget_if_old();
        if query.deleted_only {
            // The recycle bin is not compared: each database has its own times of deletion, and a repair would copy
            // "missing" deleted rows back as live ones.
            return self.first_answer("list_data_rows(deleted)", |store| async move { store.list_data_rows(table_id, query).await }).await;
        }
        self.first_page(table_id, query).await
    }

    async fn stored_row(&self, table_id: &str, row_id: &str) -> Result<Option<Value>> {
        self.first_found("stored_row", |store| async move { store.stored_row(table_id, row_id).await }).await
    }

    async fn make_row(&self, row: &NewRow) -> Result<Value> {
        // One maker and one time in all databases (and when it is done again after a crash), never in the future.
        let now = chrono::Utc::now();
        let row = &NewRow {
            who_created: row.who_created.clone().or_else(actor_id),
            when_created: Some(row.when_created.unwrap_or(now).min(now)),
            ..row.clone()
        };
        self.write("row.create", serde_json::to_value(row)?, |store| store.make_row(row)).await
    }

    async fn finish_row(&self, table_id: &str, row_id: &str, hlc: &str) -> Result<()> {
        let payload = json!({ "table_id": table_id, "row_id": row_id, "hlc": hlc });
        self.write("row.finish", payload, |store| store.finish_row(table_id, row_id, hlc)).await
    }

    async fn delete_row(&self, table_id: &str, row_id: &str) -> Result<()> {
        self.write("row.delete", json!({ "table_id": table_id, "row_id": row_id }), |store| store.delete_row(table_id, row_id)).await
    }

    async fn restore_row(&self, table_id: &str, row_id: &str) -> Result<()> {
        self.write("row.restore", json!({ "table_id": table_id, "row_id": row_id }), |store| store.restore_row(table_id, row_id)).await
    }

    async fn place_row(&self, table_id: &str, row_id: &str, after_id: &str, before_id: &str) -> Result<String> {
        let payload = json!({ "table_id": table_id, "row_id": row_id, "after_id": after_id, "before_id": before_id });
        self.write("row.place", payload, |store| store.place_row(table_id, row_id, after_id, before_id)).await
    }

    async fn touch_row(&self, table_id: &str, row_id: &str, when: &str) -> Result<String> {
        let payload = json!({ "table_id": table_id, "row_id": row_id, "when": when });
        self.write("row.touch", payload, |store| store.touch_row(table_id, row_id, when)).await
    }

    async fn patch_row_value(&self, table_id: &str, row_id: &str, col_id: &str, value: Value) -> Result<()> {
        // One clock for all databases (and in the log): each on its own would differ by milliseconds.
        self.patch_cell_at(table_id, row_id, col_id, value, None, &super::pg::write_hlc()).await.map(drop)
    }

    async fn patch_cell_at(&self, table_id: &str, row_id: &str, col_id: &str, value: Value, base: Option<&Value>, hlc: &str) -> Result<CellWrite> {
        let value = &value;
        let payload = json!({ "table_id": table_id, "row_id": row_id, "col_id": col_id, "value": value, "base": base, "hlc": hlc });
        self.write("row.patch", payload, |store| store.patch_cell_at(table_id, row_id, col_id, value.clone(), base, hlc)).await
    }

    async fn set_matrix_cell(&self, table_id: &str, row_id: &str, column_id: &str, instance_id: &str, value: Value) -> Result<()> {
        let value = &value;
        let payload = json!({ "table_id": table_id, "row_id": row_id, "col_id": column_id, "instance_id": instance_id, "value": value });
        self.write("matrix_cell.set", payload, |store| store.set_matrix_cell(table_id, row_id, column_id, instance_id, value.clone())).await
    }

    async fn upsert_rows_batch(&self, table_id: &str, rows: &[Value]) -> Result<usize> {
        self.write("rows.batch_upsert", json!({ "table_id": table_id, "rows": rows }), |store| store.upsert_rows_batch(table_id, rows)).await
    }

    // ── People and history ─────────────────────────────────────────────────────

    async fn upsert_user(&self, id: &str, email: Option<&str>) -> Result<()> {
        self.write("user.upsert", json!({ "id": id, "email": email }), |store| store.upsert_user(id, email)).await
    }

    async fn user_emails(&self, user_ids: &[String]) -> Result<HashMap<String, String>> {
        self.first_answer("user_emails", |store| async move { store.user_emails(user_ids).await }).await
    }

    async fn edit_history(&self, query: &HistoryQuery) -> Result<HistoryPage> {
        self.first_answer("edit_history", |store| async move { store.edit_history(query).await }).await
    }

    async fn recently_used(&self, query: &UsesQuery) -> Result<Vec<RecentNode>> {
        self.first_answer("recently_used", |store| async move { store.recently_used(query).await }).await
    }

    // ── Files ──────────────────────────────────────────────────────────────────

    /// Not logged as an operation: its content is large, and the device sends it until one database has it.
    async fn put_file(&self, file: &StoredFile) -> Result<()> {
        self.in_every("put_file", |store| store.put_file(file)).await
    }

    async fn get_file(&self, id: &str) -> Result<Option<StoredFile>> {
        self.first_found("get_file", |store| async move { store.get_file(id).await }).await
    }
}

fn actor_id() -> Option<String> {
    current_actor().map(|actor| actor.user_id)
}
