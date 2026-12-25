//! What a database has in its log but maybe not among its data (the server stopped, or the database failed, in between)
//! is done again, in the order it was logged.
//!
//! Doing it again is safe: what is done already stays as it is. What a later operation replaced is given up instead, as
//! an older colour, list or title must not come back over the later one. (Cells, moves and grants carry a clock that
//! tells the same.)

use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use serde::de::DeserializeOwned;
use serde_json::Value;
use sync_model::access::{Access, AccessLevel};
use sync_model::service::{with_actor, Actor};

use crate::custom_column::CustomColumnInput;
use crate::hidden::{Hidden, HiddenKind};
use crate::remark::Remark;
use crate::store::{definite_reason, DatabaseStore, LoggedItem, NewRow, PendingOperation, Refusal, RelationMove};

/// After so many failures one after the other the database does not answer: the rest waits for the next time.
const FAILURES_IN_A_ROW: usize = 3;

/// What there was to do again.
#[derive(Debug, PartialEq, Eq)]
pub enum Replayed {
    Nothing,
    Everything,
    /// Some of it still fails (all of it perhaps).
    NotEverything,
}

/// Does again what is pending in the database `name` for at least `settled`, and notes there what became of it.
pub async fn replay_pending(name: &str, store: &Arc<dyn DatabaseStore>, settled: Duration) -> Replayed {
    let pending = match store.pending_operations(settled).await {
        Ok(pending) => pending,
        Err(e) => {
            tracing::error!("store[{name}]: the operations it may have missed cannot be read: {e:#}");
            return Replayed::NotEverything;
        }
    };
    if pending.is_empty() {
        return Replayed::Nothing;
    }
    tracing::warn!("store[{name}]: {} operation(s) may not have been done: doing them again", pending.len());
    let mut replayed = Replayed::Everything;
    let mut failures = 0;
    for (tried, operation) in pending.iter().enumerate() {
        if replay_and_note(name, store, operation).await {
            failures = 0;
            continue;
        }
        replayed = Replayed::NotEverything;
        failures += 1;
        if failures == FAILURES_IN_A_ROW {
            tracing::error!("store[{name}]: does not answer, {} operation(s) are left for the next time", pending.len() - tried - 1);
            break;
        }
    }
    replayed
}

/// False: it failed for now, and stays pending.
async fn replay_and_note(name: &str, store: &Arc<dyn DatabaseStore>, pending: &PendingOperation) -> bool {
    let PendingOperation { id, operation, who_created, when_created, .. } = pending;
    let actor = who_created.clone().map(|user_id| Actor { user_id, email: None });
    let by = who_created.as_deref().unwrap_or("someone signed out");
    match with_actor(actor, replay(&**store, pending)).await {
        Ok(()) => {
            tracing::info!("store[{name}]: {operation} {id} of {when_created} by {by} done again");
            store.mark_applied(id).await;
        }
        Err(e) => match definite_reason(&e) {
            Some(reason) => {
                tracing::warn!("store[{name}]: {operation} {id} of {when_created} by {by} is given up: {reason}");
                store.mark_skipped(id, &reason).await;
            }
            None => {
                tracing::error!("store[{name}]: {operation} {id} of {when_created} by {by} failed again: {e:#}");
                return false;
            }
        },
    }
    true
}

async fn replay(store: &dyn DatabaseStore, pending: &PendingOperation) -> Result<()> {
    if is_replaced(store, pending).await? {
        return Err(never("a later change of the same thing is stored"));
    }
    let (thing, change) = pending.operation.split_once('.').unwrap_or((&pending.operation, ""));
    let fields = Fields(pending);
    match thing {
        "flag" => flag(store, change, fields).await,
        "remark" => remark(store, change, fields).await,
        "row_class" => row_class(store, change, fields).await,
        "many_to_many" => relation(store, change, fields).await,
        "hidden_row" => hidden(store, HiddenKind::Rows, change, fields).await,
        "hidden_column" => hidden(store, HiddenKind::Columns, change, fields).await,
        "custom_column" => column(store, change, fields).await,
        "row" => row(store, change, fields).await,
        _ => other(store, fields).await,
    }
}

async fn is_replaced(store: &dyn DatabaseStore, pending: &PendingOperation) -> Result<bool> {
    let Some(item) = LoggedItem::of(&pending.operation, &pending.payload) else { return Ok(false) };
    Ok(store.latest_change(&item).await?.is_some_and(|latest| latest.when > pending.when_created))
}

// ── Each kind of operation ────────────────────────────────────────────────────

async fn flag(store: &dyn DatabaseStore, change: &str, fields: Fields<'_>) -> Result<()> {
    match change {
        "upsert" => store.upsert_flag(fields.text("id")?, fields.text("key")?, fields.text("color")?).await.map(drop),
        "delete" => store.delete_flag(fields.text("key")?).await,
        _ => Err(fields.unknown()),
    }
}

async fn remark(store: &dyn DatabaseStore, change: &str, fields: Fields<'_>) -> Result<()> {
    match change {
        "upsert" => store.upsert_remark(&fields.whole::<Remark>()?).await.map(drop),
        "delete" => store.delete_remark(fields.text("id")?).await,
        _ => Err(fields.unknown()),
    }
}

async fn row_class(store: &dyn DatabaseStore, change: &str, fields: Fields<'_>) -> Result<()> {
    let (table_id, id) = (fields.text("table_id")?, fields.text("id")?);
    match change {
        "create" => store.create_row_class(table_id, id, fields.text("name")?, fields.optional("color")).await.map(drop),
        "delete" => store.delete_row_class(table_id, id).await,
        _ => Err(fields.unknown()),
    }
}

async fn relation(store: &dyn DatabaseStore, change: &str, fields: Fields<'_>) -> Result<()> {
    if change == "move" {
        return store.move_relation_item(&fields.whole::<RelationMove>()?).await.map(drop);
    }
    let (table_id, row_id, field_id) = (fields.text("table_id")?, fields.text("row_id")?, fields.text("field_id")?);
    match change {
        "add" => store.add_many_to_many_assignments(table_id, row_id, field_id, &fields.texts("item_ids")?).await,
        "remove" => store.remove_many_to_many_assignments(table_id, row_id, field_id, &fields.texts("item_ids")?).await,
        "set" => store.set_many_to_many_assignments(table_id, row_id, field_id, &fields.texts("item_ids")?).await,
        "place" => {
            let (after_id, before_id) = (fields.or_empty("after_id"), fields.or_empty("before_id"));
            store.place_many_to_many_item(table_id, row_id, field_id, fields.text("item_id")?, after_id, before_id).await.map(drop)
        }
        "remove_item" => store.remove_many_to_many_item(table_id, row_id, field_id, fields.text("item_id")?).await.map(drop),
        _ => Err(fields.unknown()),
    }
}

async fn hidden(store: &dyn DatabaseStore, kind: HiddenKind, change: &str, fields: Fields<'_>) -> Result<()> {
    let (item_id, person) = (fields.text(kind.id_field())?, fields.or_empty("who_created"));
    match change {
        "add" => {
            let hidden = Hidden { id: fields.text("id")?.into(), item_id: item_id.into(), who_created: person.into() };
            store.hide(kind, &hidden).await.map(drop)
        }
        "remove" => store.show(kind, item_id, person).await,
        _ => Err(fields.unknown()),
    }
}

async fn column(store: &dyn DatabaseStore, change: &str, fields: Fields<'_>) -> Result<()> {
    match change {
        "upsert" => store.upsert_custom_column(fields.text("table_id")?, fields.text("id")?, &fields.whole::<CustomColumnInput>()?).await.map(drop),
        "delete" => store.delete_custom_column(fields.text("id")?).await,
        _ => Err(fields.unknown()),
    }
}

async fn row(store: &dyn DatabaseStore, change: &str, fields: Fields<'_>) -> Result<()> {
    let (table_id, row_id) = (fields.text("table_id")?, fields.text("row_id")?);
    match change {
        "create" => store.make_row(&fields.whole::<NewRow>()?).await.map(drop),
        "finish" => store.finish_row(table_id, row_id, &fields.clock()).await,
        "delete" => store.delete_row(table_id, row_id).await,
        "restore" => store.restore_row(table_id, row_id).await,
        "place" => store.place_row(table_id, row_id, fields.or_empty("after_id"), fields.or_empty("before_id")).await.map(drop),
        "touch" => store.touch_row(table_id, row_id, fields.text("when")?).await.map(drop),
        "patch" => {
            let base = Some(fields.value("base")).filter(|base| !base.is_null());
            store.patch_cell_at(table_id, row_id, fields.text("col_id")?, fields.value("value").clone(), base, &fields.clock()).await.map(drop)
        }
        _ => Err(fields.unknown()),
    }
}

async fn other(store: &dyn DatabaseStore, fields: Fields<'_>) -> Result<()> {
    match fields.0.operation.as_str() {
        "rows.batch_upsert" => import(store, fields).await,
        "matrix_cell.set" => {
            let (row_id, column_id, instance_id) = (fields.text("row_id")?, fields.text("col_id")?, fields.text("instance_id")?);
            store.set_matrix_cell(fields.text("table_id")?, row_id, column_id, instance_id, fields.value("value").clone()).await
        }
        "user.upsert" => store.upsert_user(fields.text("id")?, fields.optional("email")).await,
        "node_grant.set" => {
            let level = |key| AccessLevel::parse(fields.or_empty(key)).unwrap_or_default();
            let wanted = Access::new(level("level"), level("share_up_to"));
            store.set_node_grant(fields.text("table_id")?, fields.text("row_id")?, fields.text("principal")?, wanted, &fields.clock()).await.map(drop)
        }
        "ownership.take_over" => store.take_over_unowned(&serde_json::from_value(fields.0.payload.clone())?).await.map(drop),
        _ => Err(fields.unknown()),
    }
}

/// The rows of an import, but those that were changed since.
async fn import(store: &dyn DatabaseStore, fields: Fields<'_>) -> Result<()> {
    let table_id = fields.text("table_id")?;
    let rows = fields.value("rows").as_array().ok_or_else(|| fields.lacks("rows"))?;
    let row_ids: Vec<String> = rows.iter().filter_map(imported_id).collect();
    let stored = store.row_sync_states(table_id, &row_ids).await?;
    let is_changed_since = |row_id: &str| stored.get(row_id).is_some_and(|row| row.when_last_modified > Some(fields.0.when_created));
    let left: Vec<Value> = rows.iter().filter(|row| !imported_id(row).is_some_and(|id| is_changed_since(&id))).cloned().collect();
    store.upsert_rows_batch(table_id, &left).await.map(drop)
}

/// The id an import gives a row: its `id`, else its `github_id` (which may be a number).
fn imported_id(row: &Value) -> Option<String> {
    let id = [&row["id"], &row["github_id"]].into_iter().find(|id| !id.is_null())?;
    Some(id.as_str().map_or_else(|| id.to_string(), str::to_string))
}

// ── Reading a log entry ───────────────────────────────────────────────────────

/// What an operation was given.
#[derive(Clone, Copy)]
struct Fields<'a>(&'a PendingOperation);

impl<'a> Fields<'a> {
    fn value(self, key: &str) -> &'a Value {
        &self.0.payload[key]
    }

    fn optional(self, key: &str) -> Option<&'a str> {
        self.value(key).as_str()
    }

    fn or_empty(self, key: &str) -> &'a str {
        self.optional(key).unwrap_or_default()
    }

    fn text(self, key: &str) -> Result<&'a str> {
        self.optional(key).ok_or_else(|| self.lacks(key))
    }

    fn texts(self, key: &str) -> Result<Vec<String>> {
        let list = self.value(key).as_array().ok_or_else(|| self.lacks(key))?;
        Ok(list.iter().filter_map(|text| text.as_str().map(str::to_string)).collect())
    }

    fn whole<T: DeserializeOwned>(self) -> Result<T> {
        T::deserialize(&self.0.payload).map_err(|e| never(format!("its log entry cannot be read: {e}")))
    }

    /// When the change was made, by the clock of its device; for one that came with none, when it was logged.
    fn clock(self) -> String {
        let logged_at = || sync_model::hlc::format(self.0.when_created.timestamp_millis().max(0) as u64, 0, sync_model::hlc::SERVER_DEVICE);
        self.optional("hlc").filter(|hlc| !hlc.is_empty()).map_or_else(logged_at, str::to_string)
    }

    fn lacks(self, key: &str) -> anyhow::Error {
        never(format!("its log entry has no '{key}'"))
    }

    fn unknown(self) -> anyhow::Error {
        never(format!("this server knows no operation '{}'", self.0.operation))
    }
}

/// Trying again would not help.
fn never(reason: impl Into<String>) -> anyhow::Error {
    Refusal(reason.into()).into()
}

#[cfg(test)]
mod tests;
