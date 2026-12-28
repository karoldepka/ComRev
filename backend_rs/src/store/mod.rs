//! Where everything is kept. A database is added by implementing `DatabaseStore` for it and opening it in `open`.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use async_trait::async_trait;
use serde_json::Value;
use sync_model::history::{HistoryQuery, UsesQuery};
use sync_model::service::Announcer;

use crate::custom_column::{CustomColumn, CustomColumnInput};
use crate::file::StoredFile;
use crate::flag::CellFlag;
use crate::hidden::{Hidden, HiddenKind};
use crate::remark::Remark;
use crate::row_class::RowClass;
use crate::table::Table;
use crate::types::{PagedResponse, RowQuery};

pub mod access;
mod access_changes;
mod access_memory;
mod builtin_columns;
#[cfg(test)]
mod database_tools;
mod divergence_log;
mod errors;
#[cfg(test)]
pub mod fake_database;
mod logged;
pub mod multi_db;
pub mod pg;
mod pg_filters;
mod pg_schema;
mod records;
mod row_repair;
mod table_entry;
#[cfg(test)]
pub mod test_databases;
#[cfg(test)]
mod tests_filters;
#[cfg(test)]
mod tests_integration;
#[cfg(test)]
mod tests_sharing;
#[cfg(test)]
mod tests_sync;

pub use access::{Grant, SharingStore};
#[cfg(test)]
pub use access_changes::names_of_writes;
pub use builtin_columns::*;
pub use errors::{definite_reason, MissingReference, Refusal, RowDeleted};
pub use logged::{LoggedChange, LoggedItem, PendingOperation};
pub use multi_db::MultiStore;
pub use pg::PgStore;
pub use records::*;
pub use table_entry::{is_table_setting, COLUMN_FROZEN};

/// The relation between a node and the nodes under it.
pub const PARENT_CHILD: &str = "parent_child";
/// The relation between a node and its classes.
pub const CLASSES_FIELD: &str = "classes";

/// Where the app keeps everything: one database, or several as one (`MultiStore`).
#[async_trait]
pub trait DataStore: SharingStore {
    /// Brings its tables, indexes and functions up to date.
    async fn ensure_schema(&self) -> Result<()>;
    /// Deletes all data people entered, for good. The schema stays, which is faster than `nuke_db`.
    async fn nuke_user_data(&self) -> Result<()>;
    /// Deletes everything, for good, and makes the schema anew.
    async fn nuke_db(&self) -> Result<()>;

    // ── Flags ─────────────────────────────────────────────────────────────────

    async fn list_flags(&self) -> Result<Vec<CellFlag>>;
    async fn upsert_flag(&self, id: &str, key: &str, color: &str) -> Result<CellFlag>;
    async fn delete_flag(&self, key: &str) -> Result<()>;

    // ── Remarks ───────────────────────────────────────────────────────────────

    async fn list_remarks(&self) -> Result<Vec<Remark>>;
    async fn stored_remark(&self, id: &str) -> Result<Option<Remark>>;
    /// Makes a remark, or changes it: who made it and when stays as it was then. Returns it as it is stored.
    async fn upsert_remark(&self, remark: &Remark) -> Result<Remark>;
    async fn delete_remark(&self, id: &str) -> Result<()>;

    // ── Classes ───────────────────────────────────────────────────────────────

    async fn list_row_classes(&self, table_id: &str) -> Result<Vec<RowClass>>;
    async fn create_row_class(&self, table_id: &str, id: &str, name: &str, color: Option<&str>) -> Result<RowClass>;
    async fn delete_row_class(&self, table_id: &str, id: &str) -> Result<()>;

    // ── Relations ─────────────────────────────────────────────────────────────
    // A relation is a list of items in a field of a row: its classes, its children (`parent_child`), a tag list…

    async fn add_many_to_many_assignments(&self, table_id: &str, row_id: &str, field_id: &str, item_ids: &[String]) -> Result<()>;
    async fn remove_many_to_many_assignments(&self, table_id: &str, row_id: &str, field_id: &str, item_ids: &[String]) -> Result<()>;
    /// Replaces the whole list in one step.
    async fn set_many_to_many_assignments(&self, table_id: &str, row_id: &str, field_id: &str, item_ids: &[String]) -> Result<()>;
    /// Puts one item of an ordered list (a child, say) right after `after_id`; if that is no longer in the list, right
    /// before `before_id`; else first when `after_id` is empty, last otherwise. Only that item's position key is written,
    /// so edits of other items at the same time survive. Returns the resulting list.
    async fn place_many_to_many_item(&self, table_id: &str, row_id: &str, field_id: &str, item_id: &str, after_id: &str, before_id: &str) -> Result<Vec<String>>;
    /// Removes one item. Returns the resulting list.
    async fn remove_many_to_many_item(&self, table_id: &str, row_id: &str, field_id: &str, item_id: &str) -> Result<Vec<String>>;
    /// Moves one item from a list to another in one step. Its entry keeps its identity, and the lists it came from: of
    /// moves of it at the same time the later (by `hlc`) wins, wherever the earlier put it. A move that would put a node
    /// inside itself, or into a deleted one, is refused (`Refusal`).
    async fn move_relation_item(&self, change: &RelationMove) -> Result<MoveOutcome>;

    // ── Hidden rows and columns ───────────────────────────────────────────────
    // Each person hides for themselves (`person`: their user id, '' for everyone signed out).

    async fn list_hidden(&self, kind: HiddenKind, person: &str) -> Result<Vec<Hidden>>;
    /// Hides one, unless that person has hidden it already. Returns it as it is stored.
    async fn hide(&self, kind: HiddenKind, hidden: &Hidden) -> Result<Hidden>;
    async fn show(&self, kind: HiddenKind, item_id: &str, person: &str) -> Result<()>;

    // ── Columns ───────────────────────────────────────────────────────────────

    async fn list_custom_columns(&self, table_id: &str) -> Result<Vec<CustomColumn>>;
    async fn upsert_custom_column(&self, table_id: &str, id: &str, input: &CustomColumnInput) -> Result<CustomColumn>;
    async fn delete_custom_column(&self, id: &str) -> Result<()>;

    // ── Rows and tables ───────────────────────────────────────────────────────
    // A table is a row of the registry of tables (`tables`), and is made, changed and deleted as one.

    /// The tables that are not deleted.
    async fn list_tables(&self) -> Result<Vec<Table>>;
    async fn list_data_rows(&self, table_id: &str, query: &RowQuery) -> Result<PagedResponse>;
    /// One row as the lists show it, also when it is deleted. None: there is none.
    async fn stored_row(&self, table_id: &str, row_id: &str) -> Result<Option<Value>>;

    /// Makes a row, or completes one whose making was cut short; one that is there already stays as it is. Returns it
    /// as it is stored.
    async fn make_row(&self, row: &NewRow) -> Result<Value>;
    /// The cells a row was made with are written: they are part of its making, no edit after it, so its times of the last
    /// change and touch are when it was made. Unless a cell of it was edited after `hlc`, the clock of its making (it was
    /// there already).
    async fn finish_row(&self, table_id: &str, row_id: &str, hlc: &str) -> Result<()>;
    /// It is kept, marked as deleted: the recycle bin has it.
    async fn delete_row(&self, table_id: &str, row_id: &str) -> Result<()>;
    /// Undoes `delete_row`: it comes back where it was (its parents still list it).
    async fn restore_row(&self, table_id: &str, row_id: &str) -> Result<()>;
    /// Puts a row into the table's manual order, as `place_many_to_many_item` does in a list. Rows of a table that have no
    /// (valid) keys get them once, in the order they are in now. Returns the row's new key.
    async fn place_row(&self, table_id: &str, row_id: &str, after_id: &str, before_id: &str) -> Result<String>;
    /// The row was opened, or worked in, at `when` (RFC 3339): that becomes its `when_last_touched`, unless a later time is
    /// stored (never later than now). It is no edit: `when_last_modified` stays. Returns the stored time ('': there is
    /// no such node, and nothing is stamped).
    async fn touch_row(&self, table_id: &str, row_id: &str, when: &str) -> Result<String>;

    /// `patch_cell_at`, as an edit made now.
    async fn patch_row_value(&self, table_id: &str, row_id: &str, col_id: &str, value: Value) -> Result<()>;
    /// Writes one cell, unless a later edit of it (by the hybrid logical clock `hlc`) is stored already: the later edit of
    /// a cell wins in whatever order they arrive. Edits of other cells are never lost. Children (`parent_child`) are only
    /// added. With `base` (the value the edit started from), a text edited elsewhere meanwhile gets both edits, merged
    /// word by word.
    async fn patch_cell_at(&self, table_id: &str, row_id: &str, col_id: &str, value: Value, base: Option<&Value>, hlc: &str) -> Result<CellWrite>;
    /// Sets the value of `row_id` at `instance_id` in the matrix column `column_id` (null: none).
    async fn set_matrix_cell(&self, table_id: &str, row_id: &str, column_id: &str, instance_id: &str, value: Value) -> Result<()>;
    /// Writes many rows at once (an import). Each is a JSON object with an `id` (else a `github_id`); its other fields are
    /// cells, for which columns are made where they are missing.
    async fn upsert_rows_batch(&self, table_id: &str, rows: &[Value]) -> Result<usize>;

    // ── People and history ────────────────────────────────────────────────────

    /// Notes that someone is signed in: their id (from the auth token), their email, and when they were seen last.
    async fn upsert_user(&self, id: &str, email: Option<&str>) -> Result<()>;
    /// The emails of these users, by user id (who has none is left out).
    async fn user_emails(&self, user_ids: &[String]) -> Result<HashMap<String, String>>;
    /// The edits that `query` asks for, newest first.
    async fn edit_history(&self, query: &HistoryQuery) -> Result<HistoryPage>;
    /// The nodes (not deleted) someone opened or edited last, the latest first.
    async fn recently_used(&self, query: &UsesQuery) -> Result<Vec<RecentNode>>;

    // ── Files ─────────────────────────────────────────────────────────────────

    /// Stores a file of a cell. One that is there already (by its id) stays as it is.
    async fn put_file(&self, file: &StoredFile) -> Result<()>;
    /// None: there is none, or it was deleted.
    async fn get_file(&self, id: &str) -> Result<Option<StoredFile>>;

    // ── For tests ─────────────────────────────────────────────────────────────

    #[cfg(test)]
    async fn create_table(&self, id: &str, title: &str) -> Result<Value> {
        self.create_row(pg::TABLES_REGISTRY_ID, id, Some(title), None).await
    }

    #[cfg(test)]
    async fn create_row(&self, table_id: &str, row_id: &str, title: Option<&str>, who_created: Option<&str>) -> Result<Value> {
        let row = NewRow {
            table_id: table_id.to_string(),
            row_id: row_id.to_string(),
            full_name: title.map(str::to_string),
            who_created: who_created.map(str::to_string),
            ..Default::default()
        };
        self.make_row(&row).await
    }
}

/// A store that is one database: it keeps a log of its operations, and can be compared with another one.
#[async_trait]
pub trait DatabaseStore: DataStore {
    // ── The log of operations (see ops_log) ───────────────────────────────────
    // An operation is logged while it is written. The databases log it under the same id; one that is logged already
    // stays as it is.

    /// (A failure is only told to the server's log: the write itself counts.)
    async fn begin_operation(&self, id: &str, operation: &str, payload: Value);
    async fn mark_applied(&self, id: &str);
    /// It can never be applied: kept with the reason, and not tried again.
    async fn mark_skipped(&self, id: &str, reason: &str);
    /// Those not known to be applied, in the order they were logged, but for those logged less than `settled` ago.
    async fn pending_operations(&self, settled: Duration) -> Result<Vec<PendingOperation>>;
    /// The latest change of an item that is logged, done or still to be done.
    async fn latest_change(&self, item: &LoggedItem) -> Result<Option<LoggedChange>>;

    // ── Comparing it with another one ─────────────────────────────────────────

    /// Takes rows over as another database has them: the cells of a row it knows only when that copy was changed later
    /// (`when_last_modified`, which is kept). Of tables it takes over what is later, setting by setting.
    async fn reconcile_rows_batch(&self, table_id: &str, rows: &[Value]) -> Result<usize>;
    /// Of `row_ids` those it has, deleted ones too, each with when it was deleted and its cells' clocks.
    async fn row_sync_states(&self, table_id: &str, row_ids: &[String]) -> Result<HashMap<String, RowSyncState>>;
    /// Stores grants as another database has them, where this one has none or an earlier one. Returns how many.
    async fn copy_grants(&self, grants: &[Grant]) -> Result<u64>;
}

/// Opens a Postgres database (its URL starts with `postgres://` or `postgresql://`).
pub async fn open(db_id: &str, url: &str) -> Result<Arc<dyn DatabaseStore>> {
    tracing::debug!(db_id, url = without_login(url), "store: opening connection");
    Ok(Arc::new(PgStore::connect(db_id, url).await?))
}

fn without_login(url: &str) -> &str {
    url.rsplit('@').next().unwrap_or(url)
}

/// Opens all databases (`(db_id, url)`) as one store, in which they have equal standing. Those that cannot be reached
/// are left out; at least one must answer. `announcer` tells of problems between them.
pub async fn open_all(entries: &[(&str, &str)], announcer: Announcer) -> Result<Arc<MultiStore>> {
    anyhow::ensure!(!entries.is_empty(), "DB_URLS must contain at least one URL");
    let mut stores = Vec::with_capacity(entries.len());
    let mut names = Vec::with_capacity(entries.len());
    for (db_id, url) in entries {
        match open(db_id, url).await {
            Ok(store) => {
                tracing::info!(db_id, url = without_login(url), "store: connected");
                stores.push(store);
                names.push(db_id.to_string());
            }
            Err(e) => tracing::error!(db_id, url = without_login(url), error = %e, "store: connection failed, skipping"),
        }
    }
    anyhow::ensure!(!stores.is_empty(), "all {} store connection(s) failed — cannot start", entries.len());
    tracing::info!(connected = stores.len(), attempted = entries.len(), "store: open_all complete");
    Ok(Arc::new(MultiStore::new_named(stores, names, announcer)))
}
