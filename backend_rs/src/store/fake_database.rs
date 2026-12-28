//! A database in memory, for tests of what is built on databases: several as one (`multi_db`), and doing the log again
//! (`ops_log::replay`). It notes everything it is asked, keeps what those tests look at, and can fail.

use std::collections::{HashMap, HashSet};
use std::fmt::Debug;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use sync_model::access::{Access, Places};
use sync_model::history::{HistoryQuery, UsesQuery};
use sync_model::permissions::Asked;
use sync_model::service::current_actor;

use super::access::{Grant, SharingState, SharingStore};
use super::*;
use crate::ownership::TakeOver;

/// How a fake database is.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub enum Health {
    #[default]
    Works,
    /// Nothing gets through, the log neither.
    Unreachable,
    /// What it is to do gets into its log, but is not done: the server stopped, or the database failed, in between.
    OnlyLogs,
    /// It says "no" to everything, for good.
    Refuses,
}

/// Something it was asked to do or to read, or a note in its log.
#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    /// The method, then its arguments.
    pub what: String,
    /// Who was signed in.
    pub person: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    Pending,
    Applied,
    /// Why.
    Skipped(String),
}

#[derive(Debug, Clone)]
pub struct Entry {
    pub operation: PendingOperation,
    pub outcome: Outcome,
}

/// What it holds.
#[derive(Default)]
pub struct Kept {
    pub flags: Vec<CellFlag>,
    pub remarks: Vec<Remark>,
    pub rows: Vec<Value>,
    pub row_states: HashMap<String, RowSyncState>,
    pub sharing: SharingState,
    pub node_grants: Vec<Grant>,
    pub places: Places,
    pub log: Vec<Entry>,
}

#[derive(Default)]
pub struct FakeDatabase {
    kept: Mutex<Kept>,
    calls: Mutex<Vec<Call>>,
    health: Mutex<Health>,
    /// How long it takes to answer.
    delay: Mutex<Duration>,
}

impl FakeDatabase {
    pub fn new(health: Health) -> Arc<Self> {
        Arc::new(Self { health: Mutex::new(health), ..Default::default() })
    }

    pub fn with(kept: Kept) -> Arc<Self> {
        Arc::new(Self { kept: Mutex::new(kept), ..Default::default() })
    }

    pub fn slow(kept: Kept, delay: Duration) -> Arc<Self> {
        Arc::new(Self { kept: Mutex::new(kept), delay: Mutex::new(delay), ..Default::default() })
    }

    pub fn becomes(&self, health: Health) {
        *self.health.lock().unwrap() = health;
    }

    pub fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap()
    }

    /// Everything it was asked so far, but for what concerns its log. Forgets it.
    pub fn take_calls(&self) -> Vec<Call> {
        std::mem::take(&mut *self.calls.lock().unwrap())
    }

    pub fn was_asked(&self, method: &str) -> bool {
        self.calls.lock().unwrap().iter().any(|call| call.what.split(' ').next() == Some(method))
    }

    /// What became of each operation that is logged: its name and outcome.
    pub fn logged(&self) -> Vec<(String, Outcome)> {
        self.kept().log.iter().map(|entry| (entry.operation.operation.clone(), entry.outcome.clone())).collect()
    }

    fn health(&self) -> Health {
        *self.health.lock().unwrap()
    }

    async fn asked(&self, method: &str, arguments: impl Debug) -> Result<()> {
        let call = Call { what: format!("{method} {arguments:?}"), person: current_actor().map(|actor| actor.user_id) };
        self.calls.lock().unwrap().push(call);
        let delay = *self.delay.lock().unwrap();
        if !delay.is_zero() {
            tokio::time::sleep(delay).await;
        }
        match self.health() {
            Health::Works => Ok(()),
            Health::Unreachable | Health::OnlyLogs => Err(anyhow!("connection refused")),
            Health::Refuses => Err(Refusal(format!("this database refuses {method}")).into()),
        }
    }

    fn note_outcome(&self, id: &str, outcome: Outcome) {
        if self.health() == Health::Unreachable {
            return;
        }
        if let Some(entry) = self.kept().log.iter_mut().find(|entry| entry.operation.id == id && entry.outcome != Outcome::Applied) {
            entry.outcome = outcome;
        }
    }
}

/// An entry of its log, logged at `second`.
pub fn entry(id: &str, operation: &str, payload: Value, second: i64) -> Entry {
    let when_created = at(second);
    let operation = PendingOperation { id: id.into(), operation: operation.into(), payload, when_created, who_created: None };
    Entry { operation, outcome: Outcome::Pending }
}

pub fn at(second: i64) -> DateTime<Utc> {
    DateTime::from_timestamp(second, 0).expect("a time")
}

fn has_all(payload: &Value, named: &Value) -> bool {
    named.as_object().into_iter().flatten().all(|(field, value)| payload[field] == *value)
}

#[async_trait]
impl DataStore for FakeDatabase {
    async fn ensure_schema(&self) -> Result<()> {
        self.asked("ensure_schema", ()).await
    }
    async fn nuke_user_data(&self) -> Result<()> {
        self.asked("nuke_user_data", ()).await
    }
    async fn nuke_db(&self) -> Result<()> {
        self.asked("nuke_db", ()).await
    }

    async fn list_flags(&self) -> Result<Vec<CellFlag>> {
        self.asked("list_flags", ()).await?;
        Ok(self.kept().flags.clone())
    }
    async fn upsert_flag(&self, id: &str, key: &str, color: &str) -> Result<CellFlag> {
        self.asked("upsert_flag", (id, key, color)).await?;
        let flag = CellFlag { id: id.into(), key: key.into(), color: color.into() };
        let flags = &mut self.kept().flags;
        flags.retain(|known| known.key != key);
        flags.push(flag.clone());
        Ok(flag)
    }
    async fn delete_flag(&self, key: &str) -> Result<()> {
        self.asked("delete_flag", key).await?;
        self.kept().flags.retain(|flag| flag.key != key);
        Ok(())
    }

    async fn list_remarks(&self) -> Result<Vec<Remark>> {
        self.asked("list_remarks", ()).await?;
        Ok(self.kept().remarks.clone())
    }
    async fn stored_remark(&self, id: &str) -> Result<Option<Remark>> {
        self.asked("stored_remark", id).await?;
        Ok(self.kept().remarks.iter().find(|remark| remark.id == id).cloned())
    }
    async fn upsert_remark(&self, remark: &Remark) -> Result<Remark> {
        self.asked("upsert_remark", remark).await?;
        let remarks = &mut self.kept().remarks;
        remarks.retain(|known| known.id != remark.id);
        remarks.push(remark.clone());
        Ok(remark.clone())
    }
    async fn delete_remark(&self, id: &str) -> Result<()> {
        self.asked("delete_remark", id).await?;
        self.kept().remarks.retain(|remark| remark.id != id);
        Ok(())
    }

    async fn list_row_classes(&self, table_id: &str) -> Result<Vec<RowClass>> {
        self.asked("list_row_classes", table_id).await?;
        Ok(Vec::new())
    }
    async fn create_row_class(&self, table_id: &str, id: &str, name: &str, color: Option<&str>) -> Result<RowClass> {
        self.asked("create_row_class", (table_id, id, name, color)).await?;
        Ok(RowClass { id: id.into(), table_id: table_id.into(), name: name.into(), color: color.map(str::to_string) })
    }
    async fn delete_row_class(&self, table_id: &str, id: &str) -> Result<()> {
        self.asked("delete_row_class", (table_id, id)).await
    }

    async fn add_many_to_many_assignments(&self, table_id: &str, row_id: &str, field_id: &str, item_ids: &[String]) -> Result<()> {
        self.asked("add_many_to_many_assignments", (table_id, row_id, field_id, item_ids)).await
    }
    async fn remove_many_to_many_assignments(&self, table_id: &str, row_id: &str, field_id: &str, item_ids: &[String]) -> Result<()> {
        self.asked("remove_many_to_many_assignments", (table_id, row_id, field_id, item_ids)).await
    }
    async fn set_many_to_many_assignments(&self, table_id: &str, row_id: &str, field_id: &str, item_ids: &[String]) -> Result<()> {
        self.asked("set_many_to_many_assignments", (table_id, row_id, field_id, item_ids)).await
    }
    async fn place_many_to_many_item(&self, table_id: &str, row_id: &str, field_id: &str, item_id: &str, after_id: &str, before_id: &str) -> Result<Vec<String>> {
        self.asked("place_many_to_many_item", (table_id, row_id, field_id, item_id, after_id, before_id)).await?;
        Ok(vec![item_id.to_string()])
    }
    async fn remove_many_to_many_item(&self, table_id: &str, row_id: &str, field_id: &str, item_id: &str) -> Result<Vec<String>> {
        self.asked("remove_many_to_many_item", (table_id, row_id, field_id, item_id)).await?;
        Ok(Vec::new())
    }
    async fn move_relation_item(&self, change: &RelationMove) -> Result<MoveOutcome> {
        self.asked("move_relation_item", change).await?;
        Ok(MoveOutcome { applied: true, lists: Vec::new() })
    }

    async fn list_hidden(&self, kind: HiddenKind, person: &str) -> Result<Vec<Hidden>> {
        self.asked("list_hidden", (kind, person)).await?;
        Ok(Vec::new())
    }
    async fn hide(&self, kind: HiddenKind, hidden: &Hidden) -> Result<Hidden> {
        self.asked("hide", (kind, hidden)).await?;
        Ok(hidden.clone())
    }
    async fn show(&self, kind: HiddenKind, item_id: &str, person: &str) -> Result<()> {
        self.asked("show", (kind, item_id, person)).await
    }

    async fn list_custom_columns(&self, table_id: &str) -> Result<Vec<CustomColumn>> {
        self.asked("list_custom_columns", table_id).await?;
        Ok(Vec::new())
    }
    async fn upsert_custom_column(&self, table_id: &str, id: &str, input: &CustomColumnInput) -> Result<CustomColumn> {
        self.asked("upsert_custom_column", (table_id, id, input)).await?;
        let column = json!({
            "id": id, "read_only": false, "types": input.effective_types(), "data_types": input.effective_data_types(),
            "is_group": false, "parent_ids": [], "is_frozen": false, "ref_class_ids": [],
        });
        Ok(serde_json::from_value(column)?)
    }
    async fn delete_custom_column(&self, id: &str) -> Result<()> {
        self.asked("delete_custom_column", id).await
    }

    async fn list_tables(&self) -> Result<Vec<Table>> {
        self.asked("list_tables", ()).await?;
        Ok(Vec::new())
    }
    async fn list_data_rows(&self, table_id: &str, query: &RowQuery) -> Result<PagedResponse> {
        self.asked("list_data_rows", table_id).await?;
        let asked_for = |row: &&Value| query.value_filters.iter().all(|(_, ids)| ids.iter().any(|id| row["id"] == *id.as_str()));
        let data: Vec<Value> = self.kept().rows.iter().filter(asked_for).cloned().collect();
        Ok(PagedResponse { total: data.len() as i64, data, page: 1, per_page: 200, ..Default::default() })
    }
    async fn stored_row(&self, table_id: &str, row_id: &str) -> Result<Option<Value>> {
        self.asked("stored_row", (table_id, row_id)).await?;
        Ok(self.kept().rows.iter().find(|row| row["id"] == row_id).cloned())
    }
    async fn make_row(&self, row: &NewRow) -> Result<Value> {
        self.asked("make_row", row).await?;
        Ok(json!({ "id": row.row_id, "full_name": row.full_name, "who_created": row.who_created }))
    }
    async fn finish_row(&self, table_id: &str, row_id: &str, hlc: &str) -> Result<()> {
        self.asked("finish_row", (table_id, row_id, hlc)).await
    }
    async fn delete_row(&self, table_id: &str, row_id: &str) -> Result<()> {
        self.asked("delete_row", (table_id, row_id)).await
    }
    async fn restore_row(&self, table_id: &str, row_id: &str) -> Result<()> {
        self.asked("restore_row", (table_id, row_id)).await
    }
    async fn place_row(&self, table_id: &str, row_id: &str, after_id: &str, before_id: &str) -> Result<String> {
        self.asked("place_row", (table_id, row_id, after_id, before_id)).await?;
        Ok("80".to_string())
    }
    async fn touch_row(&self, table_id: &str, row_id: &str, when: &str) -> Result<String> {
        self.asked("touch_row", (table_id, row_id, when)).await?;
        Ok(when.to_string())
    }
    async fn patch_row_value(&self, table_id: &str, row_id: &str, col_id: &str, value: Value) -> Result<()> {
        self.asked("patch_row_value", (table_id, row_id, col_id, value)).await
    }
    async fn patch_cell_at(&self, table_id: &str, row_id: &str, col_id: &str, value: Value, base: Option<&Value>, hlc: &str) -> Result<CellWrite> {
        self.asked("patch_cell_at", (table_id, row_id, col_id, value, base, hlc)).await?;
        Ok(CellWrite::Written)
    }
    async fn set_matrix_cell(&self, table_id: &str, row_id: &str, column_id: &str, instance_id: &str, value: Value) -> Result<()> {
        self.asked("set_matrix_cell", (table_id, row_id, column_id, instance_id, value)).await
    }
    async fn upsert_rows_batch(&self, table_id: &str, rows: &[Value]) -> Result<usize> {
        self.asked("upsert_rows_batch", (table_id, rows)).await?;
        Ok(rows.len())
    }

    async fn upsert_user(&self, id: &str, email: Option<&str>) -> Result<()> {
        self.asked("upsert_user", (id, email)).await
    }
    async fn user_emails(&self, user_ids: &[String]) -> Result<HashMap<String, String>> {
        self.asked("user_emails", user_ids).await?;
        Ok(HashMap::new())
    }
    async fn edit_history(&self, query: &HistoryQuery) -> Result<HistoryPage> {
        self.asked("edit_history", query.limit).await?;
        Ok(HistoryPage::default())
    }
    async fn recently_used(&self, query: &UsesQuery) -> Result<Vec<RecentNode>> {
        self.asked("recently_used", query.limit).await?;
        Ok(Vec::new())
    }

    async fn put_file(&self, file: &StoredFile) -> Result<()> {
        self.asked("put_file", &file.id).await
    }
    async fn get_file(&self, id: &str) -> Result<Option<StoredFile>> {
        self.asked("get_file", id).await?;
        Ok(None)
    }
}

#[async_trait]
impl SharingStore for FakeDatabase {
    async fn sharing_state(&self) -> Result<SharingState> {
        self.asked("sharing_state", ()).await?;
        Ok(self.kept().sharing.clone())
    }
    async fn node_grants_of(&self, principals: &[String]) -> Result<Vec<Grant>> {
        self.asked("node_grants_of", principals).await?;
        Ok(self.kept().node_grants.iter().filter(|grant| principals.contains(&grant.principal)).cloned().collect())
    }
    async fn classes_under(&self, node_ids: &[String]) -> Result<HashSet<String>> {
        self.asked("classes_under", node_ids).await?;
        Ok(HashSet::new())
    }
    async fn stored_places(&self, asked: &Asked) -> Result<Places> {
        self.asked("stored_places", asked).await?;
        Ok(self.kept().places.clone())
    }
    async fn grants_on(&self, ids: &[String]) -> Result<Vec<Grant>> {
        self.asked("grants_on", ids).await?;
        let kept = self.kept();
        Ok(kept.sharing.grants.iter().chain(&kept.node_grants).filter(|grant| ids.contains(&grant.row_id)).cloned().collect())
    }
    async fn take_over_unowned(&self, taking: &TakeOver) -> Result<u64> {
        self.asked("take_over_unowned", taking).await?;
        Ok(1)
    }
    async fn set_node_grant(&self, table_id: &str, row_id: &str, principal: &str, wanted: Access, hlc: &str) -> Result<Grant> {
        self.asked("set_node_grant", (table_id, row_id, principal, wanted, hlc)).await?;
        let grant = Grant { share_up_to: wanted.share_up_to(), ..access::tests::grant(table_id, row_id, principal, wanted.level(), hlc) };
        self.kept().node_grants.push(grant.clone());
        Ok(grant)
    }
}

#[async_trait]
impl DatabaseStore for FakeDatabase {
    async fn begin_operation(&self, id: &str, operation: &str, payload: Value) {
        let is_known = self.kept().log.iter().any(|entry| entry.operation.id == id);
        if self.health() == Health::Unreachable || is_known {
            return;
        }
        let who_created = current_actor().map(|actor| actor.user_id);
        let operation = PendingOperation { id: id.into(), operation: operation.into(), payload, when_created: Utc::now(), who_created };
        self.kept().log.push(Entry { operation, outcome: Outcome::Pending });
    }
    async fn mark_applied(&self, id: &str) {
        self.note_outcome(id, Outcome::Applied);
    }
    async fn mark_skipped(&self, id: &str, reason: &str) {
        self.note_outcome(id, Outcome::Skipped(reason.to_string()));
    }
    async fn pending_operations(&self, settled: Duration) -> Result<Vec<PendingOperation>> {
        anyhow::ensure!(self.health() != Health::Unreachable, "connection refused");
        let is_due = |entry: &&Entry| entry.outcome == Outcome::Pending && entry.operation.when_created + settled <= Utc::now();
        Ok(self.kept().log.iter().filter(is_due).map(|entry| entry.operation.clone()).collect())
    }
    async fn latest_change(&self, item: &LoggedItem) -> Result<Option<LoggedChange>> {
        let kept = self.kept();
        let given_up = |entry: &&Entry| matches!(entry.outcome, Outcome::Skipped(_));
        let mut operations = kept.log.iter().rev().filter(|entry| !given_up(entry)).map(|entry| &entry.operation);
        let latest = operations.find(|logged| item.operations.contains(&logged.operation.as_str()) && has_all(&logged.payload, &item.named));
        Ok(latest.map(|logged| LoggedChange { is_removal: logged.operation == item.removal, when: logged.when_created }))
    }

    async fn reconcile_rows_batch(&self, table_id: &str, rows: &[Value]) -> Result<usize> {
        self.asked("reconcile_rows_batch", (table_id, rows)).await?;
        self.kept().rows.extend(rows.iter().cloned());
        Ok(rows.len())
    }
    async fn row_sync_states(&self, _table_id: &str, row_ids: &[String]) -> Result<HashMap<String, RowSyncState>> {
        let kept = self.kept();
        Ok(row_ids.iter().filter_map(|row_id| Some((row_id.clone(), kept.row_states.get(row_id)?.clone()))).collect())
    }
    async fn copy_grants(&self, grants: &[Grant]) -> Result<u64> {
        self.asked("copy_grants", grants.iter().map(|grant| (&grant.row_id, &grant.principal, grant.level)).collect::<Vec<_>>()).await?;
        Ok(grants.len() as u64)
    }
}
