// Pluggable persistence layer.
//
// Add a new backend by implementing `DataStore` and adding a URL-prefix branch in `open()`.

use anyhow::Result;
use async_trait::async_trait;
use std::sync::Arc;

use crate::custom_column::CustomColumn;

/// An ops log entry that has not yet been applied (applied_at IS NULL).
#[derive(Debug, Clone)]
pub struct PendingOp {
    /// DB-generated monotonic serial — authoritative insertion order for replay.
    pub seq: Option<i64>,
    pub id: String,
    pub op: String,
    pub payload: serde_json::Value,
    pub when_created: chrono::DateTime<chrono::Utc>,
    pub who_created: Option<String>,
    /// Populated for future transaction-grouped crash recovery; not yet consumed by the replayer.
    #[allow(dead_code)]
    pub tx_id: Option<String>,
}

/// Audit fields every object carries (physical columns on every row table and on `tables`).
const AUDIT_COLUMNS: [(&str, &str, &str); 4] = [
    ("when_created", "When Created", "timestamptz"),
    ("when_last_modified", "When Last Modified", "timestamptz"),
    ("who_created", "Who Created", "text"),
    ("who_last_modified", "Who Last Modified", "text"),
];

/// A built-in (physical, non-custom) column definition; read-only unless changed by the caller.
fn builtin_column(id: &str, title: &str, ty: &str) -> CustomColumn {
    CustomColumn {
        id: id.to_string(),
        title: Some(title.to_string()),
        description: None,
        expression: None,
        position_before: None,
        position_after: None,
        read_only: true,
        types: vec![ty.to_string()],
        source_path: None,
        data_types: vec![if ty == "integer" { "numeric" } else { "text" }.to_string()],
        is_group: false,
        parent_ids: vec![],
        is_frozen: id == "full_name",
        ref_table_id: None,
        ref_class_ids: vec![],
        tree_parent_id: None,
        owner_ids: vec![],
        class_distance: 0,
        required: false,
    }
}

pub fn table_registry_columns() -> Vec<CustomColumn> {
    let mut columns = vec![
        builtin_column("full_name", "Full Name", "text"),
        builtin_column("description", "Description", "text"),
        // Ids are for links and advanced use: after the names, not first.
        builtin_column("id", "ID", "text"),
    ];
    columns.extend(audit_columns());
    columns.push(builtin_column("modify_count", "Modify count", "integer"));
    columns
}

/// Read-only audit columns (When Created, When Last Modified, Who Created, Who Last Modified).
pub fn audit_columns() -> Vec<CustomColumn> {
    AUDIT_COLUMNS.iter().map(|(id, title, ty)| builtin_column(id, title, ty)).collect()
}

/// When a node was last opened or edited (nodes only: tables have none).
pub const WHEN_LAST_TOUCHED: &str = "when_last_touched";

/// A node's audit columns: the common ones, with When Last Touched after When Last Modified.
pub fn row_audit_columns() -> Vec<CustomColumn> {
    let mut columns = audit_columns();
    let touched = CustomColumn {
        description: Some("When it was last opened or edited: newest first, the recently used.".to_string()),
        ..builtin_column(WHEN_LAST_TOUCHED, "When Last Touched", "timestamptz")
    };
    let after_modified = columns.iter().position(|column| column.id == "when_last_modified").map_or(columns.len(), |at| at + 1);
    columns.insert(after_modified, touched);
    columns
}

/// When the thing a row is about really happened (a payment, a meeting), which may differ from When Created.
pub const WHEN_HAPPENED: &str = "when_happened";

/// Built-in columns every row has that people fill in themselves (kept with the custom values): after their own
/// columns, before the audit fields.
pub fn row_event_columns() -> Vec<CustomColumn> {
    vec![CustomColumn {
        description: Some("When it really happened, which may differ from When Created.".to_string()),
        read_only: false,
        ..builtin_column(WHEN_HAPPENED, "When Really Happened", "timestamptz")
    }]
}

/// Every class a node is an instance of, inherited ones too (its classes and all their superclasses). Worked out
/// by the store whenever classes or the class tree change; indexed, so all instances of a class (subclasses
/// included) are one lookup. Never written by people.
pub const EFFECTIVE_CLASSES: &str = "effective_classes";

/// The class list a node is stored with: each row's classes as a reference to the classes table (shown by name).
pub const CLASSES_TABLE_ID: &str = "classes";

/// Built-in columns worked out from other values (read-only): after the user's columns, before the audit fields.
pub fn derived_columns() -> Vec<CustomColumn> {
    vec![CustomColumn {
        description: Some("Its classes and every class they inherit from.".to_string()),
        ref_table_id: Some(CLASSES_TABLE_ID.to_string()),
        data_types: vec!["jsonb".to_string()],
        ..builtin_column(EFFECTIVE_CLASSES, "Effective Classes", "reference")
    }]
}

/// The built-in column every row has with this id (Full Name, When Created…), if any.
pub fn builtin_row_column(id: &str) -> Option<CustomColumn> {
    row_builtin_columns()
        .into_iter()
        .chain(row_event_columns())
        .chain(derived_columns())
        .chain(row_audit_columns())
        .find(|column| column.id == id)
}

/// Columns for the "tables" meta-table view.
/// `title` and `description` are editable; all others are read-only.
pub fn table_view_columns() -> Vec<CustomColumn> {
    table_registry_columns()
        .into_iter()
        .map(|mut c| {
            if c.id == "full_name" || c.id == "description" {
                c.read_only = false;
            }
            if c.id == "full_name" {
                c.is_frozen = true;
            }
            c
        })
        .collect()
}

pub fn row_builtin_columns() -> Vec<CustomColumn> {
    vec![CustomColumn {
        description: Some("Human-readable row name stored as a physical column.".to_string()),
        read_only: false,
        ..builtin_column("full_name", "Full Name", "text")
    }]
}

/// A write referenced a row/table/class that does not exist. Retrying cannot succeed, so
/// crash recovery treats such ops as stale instead of replaying them on every startup.
#[derive(Debug)]
pub struct MissingReference(pub String);

impl std::fmt::Display for MissingReference {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for MissingReference {}

/// A write targeted a soft-deleted row. Like `MissingReference`, retrying cannot succeed.
#[derive(Debug)]
pub struct RowDeleted {
    pub table_id: String,
    pub row_id: String,
}

impl std::fmt::Display for RowDeleted {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "row '{}' in table '{}' was deleted", self.row_id, self.table_id)
    }
}

impl std::error::Error for RowDeleted {}

/// A write that is not allowed as it stands (e.g. a move that would put a node inside itself): sending it
/// again gives the same answer. The message is for people.
#[derive(Debug)]
pub struct Refusal(pub String);

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Refusal {}

/// What a timestamped cell write did.
#[derive(Debug, Clone, PartialEq)]
pub enum CellWrite {
    Written,
    /// A later edit of the cell is stored: not written. The cell's current value.
    Older { current: serde_json::Value },
    /// The text was edited meanwhile elsewhere (since the edit's base): both edits merged into `value`.
    Merged { value: serde_json::Value },
    /// Edited meanwhile elsewhere and both cannot stand: the cell shows `value`, and `values` (all in conflict)
    /// are kept in the cell `field` of the same row, stamped `field_hlc` (see sync_model::conflict).
    Conflict { value: serde_json::Value, values: serde_json::Value, field: String, field_hlc: String },
}

/// How a store holds a row, for comparing stores (`row_sync_states`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RowSyncState {
    /// When the row was deleted; None: live.
    pub when_deleted: Option<chrono::DateTime<chrono::Utc>>,
    /// When each cell was last edited (hybrid logical clock), by column id; cells never edited have none.
    pub cell_clocks: std::collections::HashMap<String, String>,
    /// The value of each cell that has a clock, read with the clocks (a page read earlier may be older: a
    /// write landing in between must not make a stale value look like the later edit).
    pub cell_values: std::collections::HashMap<String, serde_json::Value>,
}

/// A node as a history names it: its current name and classes (for its link and class icons).
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct NodeSummary {
    pub full_name: String,
    pub classes: Vec<String>,
}

/// A node someone used lately, as it is now.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct RecentNode {
    #[serde(flatten)]
    pub used: sync_model::history::UsedNode,
    #[serde(flatten)]
    pub node: NodeSummary,
}

/// A page of history with the nodes its entries touch, as they are now.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HistoryPage {
    pub entries: Vec<sync_model::history::HistoryEntry>,
    pub nodes: std::collections::HashMap<String, NodeSummary>,
}

/// One item moved from one relation list to another (a node to another parent). See `move_relation_item`.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct RelationMove {
    pub table_id: String,
    pub field_id: String,
    pub item_id: String,
    /// The list it is moved from (empty: it was in none, e.g. a top-level node).
    pub from_row_id: String,
    pub to_row_id: String,
    pub after_id: String,
    pub before_id: String,
    /// When the move was made (hybrid logical clock): of concurrent moves of the item, the later wins.
    pub hlc: String,
}

/// What a move did: `applied` false when a later move of the item was applied already. `lists`: the
/// resulting lists it touched (row id, items), for everyone's screens (the sender's too, when not applied).
#[derive(Debug, Clone, Default)]
pub struct MoveOutcome {
    pub applied: bool,
    pub lists: Vec<(String, Vec<String>)>,
}

pub mod pg;
mod pg_schema;
#[cfg(test)]
pub mod tests_integration;
#[cfg(test)]
pub mod tests_sync;

pub use pg::PgStore;

#[async_trait]
pub trait DataStore: Send + Sync {
    async fn ensure_schema(&self) -> Result<()>;

    /// Delete all user data while keeping the schema (tables, indexes, triggers
    /// remain intact).  Much faster than `nuke_db` and the schema does not need
    /// to be re-applied afterwards.  IRREVERSIBLE.
    async fn nuke_user_data(&self) -> Result<()>;

    /// Drop every table / collection and recreate the schema from scratch.
    /// Use `nuke_user_data` instead when you only need to clear rows.  IRREVERSIBLE.
    async fn nuke_db(&self) -> Result<()>;

    // ── Flags ─────────────────────────────────────────────────────────────────

    async fn list_flags(&self) -> Result<Vec<crate::flag::CellFlag>>;
    async fn upsert_flag(&self, id: &str, key: &str, color: &str) -> Result<crate::flag::CellFlag>;
    async fn delete_flag(&self, key: &str) -> Result<()>;

    // ── Remarks ───────────────────────────────────────────────────────────────

    async fn list_remarks(&self) -> Result<Vec<crate::remark::Remark>>;
    async fn upsert_remark(
        &self,
        id: &str,
        body: &str,
        kind: &str,
        is_private: bool,
        user_ids_can_read: &[String],
        resolved_at: Option<chrono::DateTime<chrono::Utc>>,
        targets: &[crate::remark::RemarkTarget],
    ) -> Result<crate::remark::Remark>;
    async fn delete_remark(&self, id: &str) -> Result<()>;

    // ── Row classes ───────────────────────────────────────────────────────────

    async fn list_row_classes(&self, table_id: &str) -> Result<Vec<crate::row_class::RowClass>>;
    async fn create_row_class(
        &self,
        table_id: &str,
        id: &str,
        name: &str,
        color: Option<&str>,
    ) -> Result<crate::row_class::RowClass>;
    async fn delete_row_class(&self, table_id: &str, id: &str) -> Result<()>;
    /// Return the full RowClass objects assigned to a row for field_id="classes".
    async fn get_row_class_assignments(
        &self,
        table_id: &str,
        row_id: &str,
    ) -> Result<Vec<crate::row_class::RowClass>>;

    async fn list_row_class_superclasses(
        &self,
        table_id: &str,
        class_id: &str,
    ) -> Result<Vec<crate::row_class::RowClass>>;

    async fn set_row_class_superclasses(
        &self,
        table_id: &str,
        class_id: &str,
        superclass_ids: &[String],
    ) -> Result<()>;

    /// Add items to a many-to-many field and sync the denormalized JSONB column.
    /// `field_id` must be a valid identifier (e.g. "classes").
    async fn add_many_to_many_assignments(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_ids: &[String],
    ) -> Result<()>;

    /// Remove items from a many-to-many field and sync the denormalized JSONB column.
    async fn remove_many_to_many_assignments(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_ids: &[String],
    ) -> Result<()>;

    /// Put ONE item of an ordered relation list (e.g. a child in `parent_child`) right after `after_id`;
    /// if `after_id` is no longer in the list, right before `before_id`; else first when `after_id` is empty,
    /// last otherwise. Writes only that item's position key, so concurrent edits of other items survive.
    /// Returns the resulting list.
    async fn place_many_to_many_item(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_id: &str,
        after_id: &str,
        before_id: &str,
    ) -> Result<Vec<String>>;

    /// Remove ONE item from a relation list; returns the resulting list.
    async fn remove_many_to_many_item(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_id: &str,
    ) -> Result<Vec<String>>;

    /// Atomically replace all items assigned to a many-to-many field and sync
    /// the denormalized JSONB column on the row.
    async fn set_many_to_many_assignments(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_ids: &[String],
    ) -> Result<()>;

    // ── Hidden rows ───────────────────────────────────────────────────────────
    async fn list_hidden_rows(&self) -> Result<Vec<crate::hidden_row::HiddenRow>>;
    async fn add_hidden_row(&self, id: &str, row_id: &str) -> Result<crate::hidden_row::HiddenRow>;
    async fn remove_hidden_row(&self, row_id: &str) -> Result<()>;

    // ── Hidden columns ────────────────────────────────────────────────────────
    async fn list_hidden_columns(&self) -> Result<Vec<crate::hidden_column::HiddenColumn>>;
    async fn add_hidden_column(
        &self,
        id: &str,
        column_id: &str,
    ) -> Result<crate::hidden_column::HiddenColumn>;
    async fn remove_hidden_column(&self, column_id: &str) -> Result<()>;

    // ── Custom columns ────────────────────────────────────────────────────────

    async fn list_custom_columns(
        &self,
        table_id: &str,
    ) -> Result<Vec<crate::custom_column::CustomColumn>>;
    async fn upsert_custom_column(
        &self,
        table_id: &str,
        id: &str,
        input: &crate::custom_column::CustomColumnInput,
    ) -> Result<crate::custom_column::CustomColumn>;
    async fn delete_custom_column(&self, id: &str) -> Result<()>;
    async fn set_table_column_frozen(
        &self,
        table_id: &str,
        column_id: &str,
        is_frozen: bool,
    ) -> Result<crate::custom_column::CustomColumn>;

    /// Directly set (or clear) the source_path for a column. None = clear.
    async fn set_column_source_path(
        &self,
        column_id: &str,
        path: Option<&[String]>,
    ) -> Result<crate::custom_column::CustomColumn>;

    /// Set (or clear) the title for a column. None = clear (set to NULL).
    async fn set_column_title(
        &self,
        column_id: &str,
        title: Option<&str>,
    ) -> Result<crate::custom_column::CustomColumn>;

    // ── Tables registry ───────────────────────────────────────────────────────

    async fn list_tables(&self) -> Result<Vec<crate::table::Table>>;
    async fn create_table(
        &self,
        id: &str,
        title: &str,
        tagline: Option<&str>,
        description: Option<&str>,
        who_created: Option<&str>,
    ) -> Result<crate::table::Table>;
    async fn patch_table(
        &self,
        id: &str,
        title: Option<&str>,
        tagline: Option<&str>,
        description: Option<&str>,
        who_last_modified: Option<&str>,
    ) -> Result<crate::table::Table>;
    async fn delete_table(&self, id: &str) -> Result<()>;

    // ── Rows / items ──────────────────────────────────────────────────────────

    async fn list_data_rows(
        &self,
        table_id: &str,
        params: &crate::types::RowQuery,
    ) -> Result<crate::types::PagedResponse>;

    /// Create a new row (idempotent: if `row_id` already exists the existing row is returned), created now.
    #[cfg(test)]
    async fn create_row(
        &self,
        table_id: &str,
        row_id: &str,
        title: Option<&str>,
        who_created: Option<&str>,
    ) -> Result<serde_json::Value> {
        self.create_row_at(table_id, row_id, title, who_created, None).await
    }

    /// `create_row` with the time the user created it (offline clients send it later); None = now.
    /// Both when_created and when_last_modified start at that time (never in the future).
    async fn create_row_at(
        &self,
        table_id: &str,
        row_id: &str,
        title: Option<&str>,
        who_created: Option<&str>,
        when_created: Option<chrono::DateTime<chrono::Utc>>,
    ) -> Result<serde_json::Value>;

    /// Soft-delete a row by setting when_deleted = NOW(). Idempotent.
    async fn delete_row(&self, table_id: &str, row_id: &str) -> Result<()>;

    /// Put a row in the table's manual order right after `after_id` (if gone: right before `before_id`; else
    /// first when `after_id` is empty, last otherwise). Writes only this row's `position` key; a table whose
    /// rows lack (valid) keys gets them once, in their current manual order. Returns the new key.
    async fn place_row(&self, table_id: &str, row_id: &str, after_id: &str, before_id: &str) -> Result<String>;

    /// Undo a soft delete (the row comes back where it was: parents still list it). Idempotent.
    async fn restore_row(&self, table_id: &str, row_id: &str) -> Result<()>;

    /// The row was opened (or worked in) at `when` (RFC 3339): its `when_last_touched` becomes that time unless a
    /// later one is stored (never later than now). No edit: `when_last_modified` stays. Returns the stored time
    /// (empty: no such node, nothing stamped).
    async fn touch_row(&self, table_id: &str, row_id: &str, when: &str) -> Result<String>;

    /// Updates a single column value for a row without touching other columns.
    /// Implementations must ensure concurrent edits to different columns do not overwrite each other.
    async fn patch_row_value(
        &self,
        table_id: &str,
        row_id: &str,
        col_id: &str,
        value: serde_json::Value,
    ) -> Result<()>;

    /// Writes one cell unless a later edit of it (by hybrid logical clock `hlc`) is stored already: the
    /// later edit of a cell wins whatever order edits arrive in. Children (`parent_child`) are only added
    /// (a node's other children are never dropped). With `base` (the value the edit started from), a text
    /// edited meanwhile elsewhere gets both edits merged word by word. Default: written unconditionally.
    async fn patch_cell_at(
        &self,
        table_id: &str,
        row_id: &str,
        col_id: &str,
        value: serde_json::Value,
        base: Option<&serde_json::Value>,
        hlc: &str,
    ) -> Result<CellWrite> {
        let _ = (hlc, base);
        self.patch_row_value(table_id, row_id, col_id, value).await.map(|()| CellWrite::Written)
    }

    /// Moves one item between relation lists in one step. The item's entry keeps its identity (and the
    /// lists it came from): of concurrent moves of it, the later (by `hlc`) wins, wherever the earlier put it.
    /// A move that would put a node inside itself, or into a deleted node, is refused (`Refusal`).
    async fn move_relation_item(&self, change: &RelationMove) -> Result<MoveOutcome> {
        let _ = change;
        anyhow::bail!("this store cannot move relation items")
    }

    /// Sets one matrix cell (value of `row_id` at `instance_id` in matrix column `column_id`);
    /// a JSON null deletes it. Different cells never overwrite each other.
    async fn set_matrix_cell(
        &self,
        table_id: &str,
        row_id: &str,
        column_id: &str,
        instance_id: &str,
        value: serde_json::Value,
    ) -> Result<()>;

    /// Records a signed-in user (id from the auth token) and when they were last seen.
    async fn upsert_user(&self, id: &str, email: Option<&str>) -> Result<()>;
    /// Emails of known users, by user id (users without one are left out).
    async fn user_emails(&self, user_ids: &[String]) -> Result<std::collections::HashMap<String, String>>;

    // ── Sharing ──────────────────────────────────────────────────────────────
    // A node is (table_id, row_id); a whole table is row `<table id>` of the "tables" registry.

    /// Gives `principal` `level` on the node (None removes the grant).
    async fn set_node_grant(&self, table_id: &str, row_id: &str, principal: &str, level: Option<&str>) -> Result<()>;
    /// Grants on the node and on every ancestor (parent rows up the tree, then its table and the
    /// tables above it); `row_id` None = start at the table.
    async fn grants_up_tree(&self, table_id: &str, row_id: Option<&str>) -> Result<Vec<crate::sharing::NodeGrant>>;
    /// Highest `access_rank` (0 none … 6 owner) any of `principals` has on the node, inherited from ancestors.
    async fn access_rank(&self, principals: &[String], table_id: &str, row_id: Option<&str>) -> Result<i32>;
    /// Tables in which `principals` can see the whole table or at least one node.
    async fn readable_table_ids(&self, principals: &[String]) -> Result<Vec<String>>;

    /// Applied edits matching `query`, newest first (the edit history views).
    async fn edit_history(&self, query: &sync_model::history::HistoryQuery) -> Result<HistoryPage> {
        let _ = query;
        anyhow::bail!("this store keeps no edit history")
    }

    /// The nodes (not deleted) someone opened or edited last, the latest first.
    async fn recently_used(&self, query: &sync_model::history::UsesQuery) -> Result<Vec<RecentNode>> {
        let _ = query;
        anyhow::bail!("this store keeps no log of what was used")
    }

    // ── Ops log ──────────────────────────────────────────────────────────────
    // Both methods are fire-and-forget; errors are logged internally.
    // `id` is a nanoid shared across all stores for a single logical operation.
    // `tx_id` groups related operations from one client transaction; None for standalone ops.

    /// Insert a pending log entry (applied_at = NULL) before the write. Idempotent.
    async fn begin_ops_log(
        &self,
        id: &str,
        op: &str,
        payload: serde_json::Value,
        tx_id: Option<&str>,
    );

    /// Mark the log entry applied (applied_at = now()) after a successful write. Idempotent.
    async fn mark_op_applied(&self, id: &str);
    /// The op can never apply (refused data, record gone): no longer pending, kept with the reason.
    async fn mark_op_skipped(&self, id: &str, reason: &str);

    /// Return all ops log entries that have not yet been applied (applied_at IS NULL).
    /// Used at startup to replay any ops that were logged before a crash.
    async fn pending_ops(&self) -> anyhow::Result<Vec<PendingOp>>;

    /// Store a cell file. Idempotent per id (re-uploads of the same id are no-ops).
    async fn put_file(&self, _file: &crate::file::StoredFile) -> Result<()> {
        anyhow::bail!("this store does not support files")
    }

    /// Load a cell file, `None` if unknown or deleted.
    async fn get_file(&self, _id: &str) -> Result<Option<crate::file::StoredFile>> {
        anyhow::bail!("this store does not support files")
    }

    /// Upsert a batch of rows into any table. Each element is a JSON object; the row id is taken
    /// from the "id" field (falling back to "github_id" as a string). Everything becomes custom_values.
    async fn upsert_rows_batch(&self, table_id: &str, rows: &[serde_json::Value]) -> Result<usize>;

    /// Reconcile-upsert: like upsert_rows_batch but only overwrites a row if the incoming
    /// `when_last_modified` is strictly newer than the stored one, and preserves the incoming
    /// timestamp rather than bumping it to NOW().
    async fn reconcile_rows_batch(&self, table_id: &str, rows: &[serde_json::Value]) -> Result<usize>;

    /// For comparing stores: of `row_ids`, the rows this store has (deleted ones too), each with whether it is
    /// deleted and its cells' edit clocks. Default: none known (stores then repair rows whole, by edit time).
    async fn row_sync_states(
        &self,
        table_id: &str,
        row_ids: &[String],
    ) -> Result<std::collections::HashMap<String, RowSyncState>> {
        let _ = (table_id, row_ids);
        Ok(std::collections::HashMap::new())
    }
}

pub mod multi_db;
mod row_repair;
mod divergence_log;

/// Open a Postgres store scoped to an isolated schema.
///
/// Creates the schema if it doesn't exist and pins the search_path on every
/// connection. Intended for integration tests: each test generates a unique
/// schema name, enabling parallel runs without data interference.
/// Call `DROP SCHEMA … CASCADE` to clean up after the test.
#[cfg(test)]
pub async fn open_pg_isolated(db_id: &str, url: &str, schema: &str) -> Result<Arc<dyn DataStore>> {
    let pg = Arc::new(pg::PgStore::connect_with_schema(db_id, url, schema, 1).await?);
    Ok(Arc::new(multi_db::MultiStore::new(vec![pg], None)))
}

/// Construct a Postgres store from a DB URL (must start with `postgres://` or `postgresql://`).
pub async fn open(db_id: &str, url: &str) -> Result<Arc<dyn DataStore>> {
    let short = url.split('@').last().unwrap_or(url);
    tracing::debug!(db_id, url = short, "store: opening connection");
    // Covers postgres:// and postgresql://
    Ok(Arc::new(PgStore::connect(db_id, url).await?))
}

/// Construct a MultiStore from a list of `(db_id, url)` pairs. All stores have equal standing.
/// Always returns a MultiStore (even for one entry) so ops log wrapping is guaranteed.
/// Stores that fail to connect are logged and skipped; at least one must succeed.
pub async fn open_all(
    entries: &[(&str, &str)],
    event_tx: Option<crate::sync_service::EventTx>,
) -> Result<Arc<dyn DataStore>> {
    anyhow::ensure!(!entries.is_empty(), "DB_URLS must contain at least one URL");
    let mut stores = Vec::with_capacity(entries.len());
    let mut names  = Vec::with_capacity(entries.len());
    for (db_id, url) in entries {
        let short = url.split('@').last().unwrap_or(url);
        match open(db_id, url).await {
            Ok(s) => {
                tracing::info!(db_id, url = short, "store: connected");
                stores.push(s);
                names.push(db_id.to_string());
            }
            Err(e) => {
                tracing::error!(db_id, url = short, error = %e, "store: connection failed, skipping");
            }
        }
    }
    anyhow::ensure!(
        !stores.is_empty(),
        "all {} store connection(s) failed — cannot start",
        entries.len()
    );
    tracing::info!(
        connected = stores.len(),
        attempted = entries.len(),
        "store: open_all complete"
    );
    Ok(Arc::new(multi_db::MultiStore::new_named(stores, names, event_tx)))
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── table_registry_columns ────────────────────────────────────────────────

    #[test]
    fn registry_columns_non_empty() {
        assert!(!table_registry_columns().is_empty());
    }

    #[test]
    fn registry_columns_include_id_and_full_name() {
        let cols = table_registry_columns();
        let ids: Vec<&str> = cols.iter().map(|c| c.id.as_str()).collect();
        assert!(ids.contains(&"id"), "missing id column");
        assert!(ids.contains(&"full_name"), "missing full_name column");
    }

    #[test]
    fn registry_columns_all_read_only() {
        for col in table_registry_columns() {
            assert!(col.read_only, "column '{}' should be read_only", col.id);
        }
    }

    #[test]
    fn registry_columns_full_name_is_frozen() {
        let cols = table_registry_columns();
        let full_name = cols
            .iter()
            .find(|c| c.id == "full_name")
            .expect("full_name column missing");
        assert!(full_name.is_frozen, "full_name column should be frozen");
    }

    #[test]
    fn registry_columns_non_full_name_not_frozen() {
        for col in table_registry_columns() {
            if col.id != "full_name" {
                assert!(!col.is_frozen, "column '{}' should not be frozen", col.id);
            }
        }
    }

    #[test]
    fn registry_columns_all_have_titles() {
        for col in table_registry_columns() {
            assert!(col.title.is_some(), "column '{}' missing title", col.id);
        }
    }

    #[test]
    fn registry_columns_have_valid_types() {
        let valid = [
            "text",
            "timestamptz",
            "integer",
            "numeric",
            "boolean",
            "array",
            "jsonb",
            "url",
            "rating",
        ];
        for col in table_registry_columns() {
            for t in &col.types {
                assert!(
                    valid.contains(&t.as_str()),
                    "column '{}' has unknown type '{t}'",
                    col.id
                );
            }
        }
    }

    #[test]
    fn registry_columns_no_groups_no_parents() {
        for col in table_registry_columns() {
            assert!(
                !col.is_group,
                "registry column '{}' should not be a group",
                col.id
            );
            assert!(
                col.parent_ids.is_empty(),
                "registry column '{}' should have no parents",
                col.id
            );
        }
    }
}
