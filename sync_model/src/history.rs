//! The operations log, as every peer keeps it: one entry type, and the rules for what an operation touched,
//! which entries a history shows, and who may read them. The server runs them on its database, a device on its own
//! store, so both answer "what happened to this table / node / cell" alike. Nothing here reads a database.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What an edit touched, for the history views: the table (view) it was made in, the node and column of a
/// cell, and every node involved (the edited node, a moved node and both its parents, a remark's targets…).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct EditTargets {
    pub table_id: Option<String>,
    pub row_id: Option<String>,
    pub column_id: Option<String>,
    pub node_ids: Vec<String>,
}

/// One operation as logged: what was done (`op`, `payload`), by whom, on which device, when, and what it touched.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub id: String,
    pub op: String,
    /// RFC 3339, UTC, microseconds: compares in time order as text.
    pub when: String,
    /// The signed-in user; None when it was made signed out.
    pub who: Option<String>,
    /// The device (browser) it was made on; None: the server itself, or logged before devices were recorded.
    pub device_id: Option<String>,
    pub table_id: Option<String>,
    pub row_id: Option<String>,
    pub column_id: Option<String>,
    pub node_ids: Vec<String>,
    pub payload: Value,
}

/// Which edits a history lists (newest first), and which page of them.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HistoryQuery {
    pub table_ids: Option<Vec<String>>,
    pub row_id: Option<String>,
    pub column_id: Option<String>,
    /// Only this user's edits.
    pub who: Option<String>,
    /// Only edits made before this time (`HistoryEntry::when`): the next, older page.
    pub before: Option<String>,
    pub limit: i64,
}

/// What a query covers. A node's or cell's edits are listed whatever table they were made in.
#[derive(Debug, PartialEq)]
pub enum HistoryScope<'a> {
    Cell { row_id: &'a str, column_id: &'a str },
    Node(&'a str),
    Tables(&'a [String]),
    Everything,
}

/// Operations that are bookkeeping, not someone's edit (store repairs, sign-in records, the end of making a row, opening a
/// node).
pub const NOT_EDITS: &[&str] = &["rows.batch_reconcile", "user.upsert", "row.finish", "row.touch"];

/// Most entries one page holds.
pub const MAX_PAGE_SIZE: i64 = 500;

impl HistoryQuery {
    pub fn scope(&self) -> HistoryScope<'_> {
        match (&self.row_id, &self.column_id, &self.table_ids) {
            (Some(row_id), Some(column_id), _) => HistoryScope::Cell { row_id, column_id },
            (Some(row_id), None, _) => HistoryScope::Node(row_id),
            (None, _, Some(table_ids)) => HistoryScope::Tables(table_ids),
            (None, _, None) => HistoryScope::Everything,
        }
    }

    pub fn page_size(&self) -> i64 {
        self.limit.clamp(1, MAX_PAGE_SIZE)
    }

    /// Whether `entry` belongs to this history (on any page up to `before`).
    pub fn matches(&self, entry: &HistoryEntry) -> bool {
        let in_scope = match self.scope() {
            HistoryScope::Cell { row_id, column_id } => {
                entry.row_id.as_deref() == Some(row_id) && entry.column_id.as_deref() == Some(column_id)
            }
            HistoryScope::Node(row_id) => entry.node_ids.iter().any(|id| id == row_id),
            HistoryScope::Tables(table_ids) => entry.table_id.as_ref().is_some_and(|id| table_ids.contains(id)),
            HistoryScope::Everything => true,
        };
        in_scope
            && !NOT_EDITS.contains(&entry.op.as_str())
            && self.who.as_ref().map_or(true, |who| entry.who.as_ref() == Some(who))
            && self.before.as_ref().map_or(true, |before| entry.when < *before)
    }

    /// Every one of `entries` (in any order) that belongs to this history, newest first.
    pub fn all(&self, entries: impl IntoIterator<Item = HistoryEntry>) -> Vec<HistoryEntry> {
        let mut matching: Vec<HistoryEntry> = entries.into_iter().filter(|entry| self.matches(entry)).collect();
        matching.sort_by(|a, b| (&b.when, &b.id).cmp(&(&a.when, &a.id)));
        matching
    }

    /// One page of `entries` (in any order), newest first: what the server's database answers for the same log.
    pub fn page(&self, entries: impl IntoIterator<Item = HistoryEntry>) -> Vec<HistoryEntry> {
        let mut page = self.all(entries);
        page.truncate(self.page_size() as usize);
        page
    }

    /// `before` for the page after this one; None when this was the oldest.
    pub fn next_before(&self, page: &[HistoryEntry]) -> Option<String> {
        (page.len() as i64 >= self.page_size()).then(|| page.last().map(|entry| entry.when.clone())).flatten()
    }
}

/// Operations by which a person uses the node they name in `row_id`: opening it, or editing it. Not a move (its
/// `row_id` is the new parent), nor deleting it.
pub const NODE_USES: &[&str] = &["row.touch", "row.create", "row.patch", "row.restore", "row.place", "matrix_cell.set", "remark.upsert"];

/// The registry of tables and the columns: what they list is set up there, no node one goes back to.
pub const TABLES_OF_NO_NODES: &[&str] = &["tables", "columns"];

/// A node someone used, when they last did, and in which table.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UsedNode {
    pub row_id: String,
    pub table_id: String,
    /// As `HistoryEntry::when`.
    pub when: String,
    /// It was deleted then: used until that, not listed any more (unless used again: restored).
    #[serde(skip)]
    pub deleted: bool,
}

/// Whose recently used nodes, and where. An import or another program's edit is no one's use: only what was done on a
/// device (in a browser) counts.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct UsesQuery {
    /// The signed-in user; None: who is not signed in.
    pub who: Option<String>,
    /// Only what was used in this table.
    pub table_id: Option<String>,
    pub limit: usize,
}

impl UsesQuery {
    /// The use of a node (or its deletion) that `entry` is, if it is one of these.
    pub fn use_in(&self, entry: &HistoryEntry) -> Option<UsedNode> {
        let row_id = entry.row_id.as_ref()?;
        let table_id = entry.table_id.as_ref()?;
        let asked = entry.who == self.who && self.table_id.as_ref().map_or(true, |asked| asked == table_id);
        if TABLES_OF_NO_NODES.contains(&table_id.as_str()) {
            return None;
        }
        let deleted = entry.op == "row.delete";
        let is_use = entry.device_id.is_some() && (deleted || NODE_USES.contains(&entry.op.as_str()));
        (asked && is_use).then(|| UsedNode { row_id: row_id.clone(), table_id: table_id.clone(), when: entry.when.clone(), deleted })
    }

    /// The nodes used last, the latest first, each once (with its latest use), from `uses` in any order.
    pub fn latest(&self, uses: impl IntoIterator<Item = UsedNode>) -> Vec<UsedNode> {
        let mut uses: Vec<UsedNode> = uses.into_iter().collect();
        uses.sort_by(|a, b| (&b.when, &b.row_id).cmp(&(&a.when, &a.row_id)));
        let mut seen = HashSet::new();
        uses.retain(|used| seen.insert(used.row_id.clone()) && !used.deleted);
        uses.truncate(self.limit);
        uses
    }
}

/// Node ids an import lists at most (the payload keeps them all).
const MAX_LISTED_NODES: usize = 1000;

fn text_field(payload: &Value, key: &str) -> Option<String> {
    payload.get(key).and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_owned)
}

fn text_list(value: Option<&Value>) -> impl Iterator<Item = String> + '_ {
    value.and_then(Value::as_array).into_iter().flatten().filter_map(|item| item.as_str().map(str::to_owned))
}

/// The targets of op `op` from its logged payload.
pub fn edit_targets(op: &str, payload: &Value) -> EditTargets {
    let field = |key: &str| text_field(payload, key);
    let mut targets = EditTargets {
        table_id: match op {
            "table.create" | "table.patch" | "table.delete" => field("id"),
            _ => field("table_id"),
        },
        row_id: field("row_id").or_else(|| field("to_row_id")),
        column_id: field("col_id").or_else(|| field("column_id")).or_else(|| field("field_id")),
        node_ids: Vec::new(),
    };
    let mut nodes: Vec<String> = ["row_id", "item_id", "from_row_id", "to_row_id", "parent_id"].iter().filter_map(|key| field(key)).collect();
    // A column is an object too: its edits (upsert and delete name it `id`) are its history, as a node's are.
    if op.starts_with("custom_column.") {
        if targets.column_id.is_none() {
            targets.column_id = field("id");
        }
        nodes.extend(targets.column_id.clone());
    }
    nodes.extend(text_list(payload.get("item_ids")));
    if op == "remark.upsert" {
        let remark_targets = payload.get("targets").and_then(Value::as_array).cloned().unwrap_or_default();
        nodes.extend(remark_targets.iter().filter_map(|target| text_field(target, "row_id")));
        // One target: the remark is about that cell (or node).
        if let [only] = remark_targets.as_slice() {
            targets.row_id = text_field(only, "row_id");
            targets.column_id = text_field(only, "column_id");
        }
    }
    if op.starts_with("rows.batch") {
        let rows = payload.get("rows").and_then(Value::as_array).into_iter().flatten();
        nodes.extend(rows.filter_map(|row| text_field(row, "id")).take(MAX_LISTED_NODES));
    }
    let mut seen = HashSet::new();
    nodes.retain(|id| seen.insert(id.clone()));
    targets.node_ids = nodes;
    targets
}

/// A change made on this device that the server does not have yet, as it waits in the device's queue.
#[derive(Debug, Clone, Copy)]
pub struct WaitingChange<'a> {
    pub operation_id: &'a str,
    /// The queue's name of the operation (`patch_cell`), see `logged_as`.
    pub kind: &'a str,
    pub data: &'a Value,
    pub hlc: &'a str,
    /// When it was made, written as `HistoryEntry::when`.
    pub made_at: &'a str,
}

/// `data` with its field `from` named `to`.
fn with_renamed(data: &Value, from: &str, to: &str) -> Value {
    let mut renamed = data.clone();
    if let Some(fields) = renamed.as_object_mut() {
        if let Some(value) = fields.remove(from) {
            fields.insert(to.into(), value);
        }
    }
    renamed
}

/// What the server logs for a queued change: the operation's name and payload. None: an operation unknown here.
fn logged_as(kind: &str, data: &Value) -> Option<(&'static str, Value)> {
    let op = match kind {
        "create_row" => {
            let title = &data["values"]["full_name"];
            let mut payload = serde_json::json!({ "table_id": data["table_id"], "row_id": data["id"], "title": title });
            // (The server logs its place under a node as a write of its own.)
            if let Some(parent_id) = text_field(data, "parent_id") {
                payload["parent_id"] = parent_id.into();
            }
            return Some(("row.create", payload));
        }
        "move_relation_item" => return Some(("many_to_many.move", with_renamed(data, "row_id", "to_row_id"))),
        "delete_row" => "row.delete",
        "restore_row" => "row.restore",
        "touch_row" => "row.touch",
        "place_row" => "row.place",
        "patch_cell" => "row.patch",
        "set_matrix_cell" => "matrix_cell.set",
        "set_node_grant" => "node_grant.set",
        "place_relation_item" => "many_to_many.place",
        "remove_relation_item" => "many_to_many.remove_item",
        "set_many_to_many" => "many_to_many.set",
        "upsert_remark" => "remark.upsert",
        "delete_remark" => "remark.delete",
        "upsert_flag" => "flag.upsert",
        "delete_flag" => "flag.delete",
        "add_hidden_row" => "hidden_row.add",
        "remove_hidden_row" => "hidden_row.remove",
        "add_hidden_col" => "hidden_column.add",
        "remove_hidden_col" => "hidden_column.remove",
        "create_custom_col" => "custom_column.upsert",
        "delete_custom_col" => "custom_column.delete",
        "create_row_class" => "row_class.create",
        "delete_row_class" => "row_class.delete",
        _ => return None,
    };
    Some((op, data.clone()))
}

/// A waiting change as the log entry the server will write for it (same id, so the two are one edit in a history).
/// `who`: the signed-in user, as whom it will be sent. An operation unknown here keeps the queue's name.
pub fn waiting_entry(change: WaitingChange, who: Option<&str>) -> HistoryEntry {
    let (op, payload) = match logged_as(change.kind, change.data) {
        Some((op, payload)) => (op.to_string(), payload),
        None => (change.kind.to_string(), change.data.clone()),
    };
    let EditTargets { table_id, row_id, column_id, node_ids } = edit_targets(&op, &payload);
    HistoryEntry {
        id: change.operation_id.to_string(),
        op,
        when: change.made_at.to_string(),
        who: who.map(str::to_owned),
        device_id: crate::hlc::device(change.hlc).map(str::to_owned),
        table_id,
        row_id,
        column_id,
        node_ids,
        payload,
    }
}

/// What stands for the text of a private note to those who may not read it.
const PRIVATE_TEXT: &str = "(private)";

/// Whether `entry` is a copy without the text of a private note (see `redacted`).
pub fn is_redacted(entry: &HistoryEntry) -> bool {
    entry.op.starts_with("remark.") && entry.payload["body"] == PRIVATE_TEXT
}

/// A private note or comment, or one for some people only, shows its text only to who wrote it and to those people.
pub fn redacted(mut entry: HistoryEntry, reader: Option<&str>) -> HistoryEntry {
    let payload = &entry.payload;
    let readers = payload.get("user_ids_can_read").and_then(Value::as_array).filter(|ids| !ids.is_empty());
    let private = entry.op.starts_with("remark.") && (payload["is_private"] == true || readers.is_some());
    let may_read = |reader: &str| entry.who.as_deref() == Some(reader) || readers.is_some_and(|ids| ids.iter().any(|id| id == reader));
    if private && !reader.is_some_and(may_read) {
        if let Some(payload) = entry.payload.as_object_mut() {
            payload.insert("body".into(), Value::String(PRIVATE_TEXT.into()));
        }
    }
    entry
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_cell_edit_targets_its_cell() {
        let targets = edit_targets("row.patch", &json!({"table_id": "t1", "row_id": "n1", "col_id": "note", "value": "x"}));
        assert_eq!(targets, EditTargets { table_id: Some("t1".into()), row_id: Some("n1".into()), column_id: Some("note".into()), node_ids: vec!["n1".into()] });
    }

    #[test]
    fn a_move_targets_the_node_and_both_parents() {
        let payload = json!({"table_id": "t1", "field_id": "parent_child", "item_id": "a", "from_row_id": "c", "to_row_id": "b", "hlc": "1"});
        let targets = edit_targets("many_to_many.move", &payload);
        assert_eq!(targets.row_id.as_deref(), Some("b"));
        assert_eq!(targets.node_ids, vec!["a", "c", "b"]);
    }

    #[test]
    fn a_remark_on_one_cell_targets_that_cell() {
        let payload = json!({"id": "r1", "body": "hi", "targets": [{"row_id": "n1", "column_id": "status"}]});
        let targets = edit_targets("remark.upsert", &payload);
        assert_eq!((targets.row_id.as_deref(), targets.column_id.as_deref()), (Some("n1"), Some("status")));
        assert_eq!(targets.node_ids, vec!["n1"]);
    }

    #[test]
    fn a_column_edit_targets_the_column_as_a_node() {
        let upsert = edit_targets("custom_column.upsert", &json!({"id": "c1", "table_id": "t1", "title": "Type"}));
        assert_eq!((upsert.table_id.as_deref(), upsert.column_id.as_deref()), (Some("t1"), Some("c1")));
        assert_eq!(upsert.node_ids, vec!["c1"]);
        assert_eq!(edit_targets("custom_column.set_title", &json!({"column_id": "c2", "title": "T"})).node_ids, vec!["c2"]);
    }

    #[test]
    fn a_table_edit_targets_the_table_and_an_import_its_rows() {
        assert_eq!(edit_targets("table.patch", &json!({"id": "t1", "title": "T"})).table_id.as_deref(), Some("t1"));
        let import = edit_targets("rows.batch_upsert", &json!({"table_id": "t1", "rows": [{"id": "a"}, {"id": "b"}, {"id": "a"}]}));
        assert_eq!(import.node_ids, vec!["a", "b"]);
    }

    fn remark(who: &str, payload: Value) -> HistoryEntry {
        HistoryEntry { id: "e1".into(), op: "remark.upsert".into(), who: Some(who.into()), payload, ..Default::default() }
    }

    #[test]
    fn a_private_note_is_shown_only_to_its_author_and_readers() {
        let note = || remark("ana", json!({"body": "secret", "is_private": true, "user_ids_can_read": ["bo"]}));
        assert_eq!(redacted(note(), Some("ana")).payload["body"], "secret");
        assert_eq!(redacted(note(), Some("bo")).payload["body"], "secret");
        assert_eq!(redacted(note(), Some("cy")).payload["body"], "(private)");
        assert_eq!(redacted(note(), None).payload["body"], "(private)");
        let for_bo = || remark("ana", json!({"body": "secret", "is_private": false, "user_ids_can_read": ["bo"]}));
        assert_eq!((redacted(for_bo(), Some("bo")).payload["body"].clone(), redacted(for_bo(), Some("cy")).payload["body"].clone()), (json!("secret"), json!("(private)")));
        let public = remark("ana", json!({"body": "hello", "is_private": false, "user_ids_can_read": []}));
        assert_eq!(redacted(public, Some("cy")).payload["body"], "hello");
    }

    /// A cell edit in `table`, at second `second`, by `who`.
    fn cell_edit(table: &str, row: &str, column: &str, second: u32, who: Option<&str>) -> HistoryEntry {
        HistoryEntry {
            id: format!("{table}{row}{column}{second}"),
            op: "row.patch".into(),
            when: format!("2026-12-16T10:00:{second:02}.000000Z"),
            who: who.map(str::to_owned),
            table_id: Some(table.into()),
            row_id: Some(row.into()),
            column_id: Some(column.into()),
            node_ids: vec![row.into()],
            ..Default::default()
        }
    }

    fn seconds(page: &[HistoryEntry]) -> Vec<&str> {
        page.iter().map(|entry| &entry.when[17..19]).collect()
    }

    #[test]
    fn a_history_covers_a_cell_a_node_a_table_a_person_or_everything() {
        let log = || {
            vec![
                cell_edit("t1", "n1", "note", 1, Some("ana")),
                cell_edit("t2", "n1", "note", 2, None),
                cell_edit("t1", "n1", "price", 3, Some("bo")),
                cell_edit("t1", "n2", "note", 4, Some("ana")),
                HistoryEntry { op: "user.upsert".into(), ..cell_edit("t1", "n1", "note", 5, None) },
            ]
        };
        let query = HistoryQuery { limit: 100, ..Default::default() };
        let of_node = HistoryQuery { row_id: Some("n1".into()), ..query.clone() };
        let of_cell = HistoryQuery { column_id: Some("note".into()), ..of_node.clone() };
        let of_table = HistoryQuery { table_ids: Some(vec!["t1".into()]), ..query.clone() };
        let of_ana = HistoryQuery { who: Some("ana".into()), ..query.clone() };
        assert_eq!(seconds(&of_cell.page(log())), ["02", "01"], "whatever table it was edited in");
        assert_eq!(seconds(&of_node.page(log())), ["03", "02", "01"]);
        assert_eq!(seconds(&of_table.page(log())), ["04", "03", "01"]);
        assert_eq!(seconds(&of_ana.page(log())), ["04", "01"]);
        assert_eq!(seconds(&query.page(log())), ["04", "03", "02", "01"]);
    }

    const CLOCK: &str = "1796640074140-00000-I3S5qbFf";
    const MADE_AT: &str = "2026-12-07T10:41:14.140000Z";

    fn waiting(kind: &str, data: Value) -> HistoryEntry {
        waiting_entry(WaitingChange { operation_id: "op1", kind, data: &data, hlc: CLOCK, made_at: MADE_AT }, Some("ana"))
    }

    #[test]
    fn a_waiting_edit_is_the_entry_the_server_will_log() {
        let data = json!({"table_id": "t1", "row_id": "n1", "col_id": "note", "value": "x", "base": "w"});
        let expected = HistoryEntry {
            id: "op1".into(),
            op: "row.patch".into(),
            when: MADE_AT.into(),
            who: Some("ana".into()),
            device_id: Some("I3S5qbFf".into()),
            table_id: Some("t1".into()),
            row_id: Some("n1".into()),
            column_id: Some("note".into()),
            node_ids: vec!["n1".into()],
            payload: data.clone(),
        };
        assert_eq!(waiting("patch_cell", data), expected);
    }

    #[test]
    fn a_waiting_creation_and_move_name_their_nodes_as_the_server_does() {
        let created = waiting("create_row", json!({"id": "n1", "table_id": "t1", "values": {"full_name": "Milk", "note": "x"}}));
        assert_eq!((created.op.as_str(), created.row_id.as_deref()), ("row.create", Some("n1")));
        assert_eq!(created.payload, json!({"table_id": "t1", "row_id": "n1", "title": "Milk"}));
        let made = waiting("create_row", json!({"table_id": "t1", "id": "a", "values": {"full_name": "Milk"}, "parent_id": "b"}));
        assert_eq!((made.payload["parent_id"].as_str(), made.node_ids), (Some("b"), vec!["a".to_string(), "b".into()]));
        let moved = waiting("move_relation_item", json!({"table_id": "t1", "field_id": "parent_child", "item_id": "a", "from_row_id": "c", "row_id": "b"}));
        assert_eq!((moved.op.as_str(), moved.payload["to_row_id"].as_str()), ("many_to_many.move", Some("b")));
        assert_eq!(moved.node_ids, vec!["a", "c", "b"]);
    }

    #[test]
    fn opening_a_node_is_no_edit_in_its_history() {
        let touched = waiting("touch_row", json!({"table_id": "t1", "row_id": "n1", "when": MADE_AT}));
        assert_eq!((touched.op.as_str(), touched.node_ids.clone()), ("row.touch", vec!["n1".to_string()]));
        let of_node = HistoryQuery { row_id: Some("n1".into()), ..Default::default() };
        assert!(of_node.all([touched]).is_empty());
    }

    /// `cell_edit` on a device, as operation `op`.
    fn done(op: &str, table: &str, row: &str, second: u32, who: Option<&str>) -> HistoryEntry {
        HistoryEntry { op: op.into(), device_id: Some("I3S5qbFf".into()), ..cell_edit(table, row, "note", second, who) }
    }

    fn rows_used(query: &UsesQuery, log: &[HistoryEntry]) -> Vec<String> {
        query.latest(log.iter().filter_map(|entry| query.use_in(entry))).into_iter().map(|used| used.row_id).collect()
    }

    #[test]
    fn the_recently_used_are_what_this_person_opened_or_edited_on_a_device() {
        let log = [
            done("row.patch", "t1", "edited", 1, Some("ana")),
            done("row.touch", "t2", "opened", 2, Some("ana")),
            done("row.patch", "t1", "of_bo", 3, Some("bo")),
            done("row.patch", "t1", "deleted", 3, Some("ana")),
            done("row.delete", "t1", "deleted", 4, Some("ana")),
            done("many_to_many.move", "t1", "new_parent", 5, Some("ana")),
            done("row.patch", "tables", "a_table", 6, Some("ana")),
            done("row.patch", "columns", "a_column", 6, Some("ana")),
            done("row.patch", "t1", "signed_out", 6, None),
            cell_edit("t1", "imported", "stars", 7, None),
        ];
        let of_ana = UsesQuery { who: Some("ana".into()), limit: 10, ..Default::default() };
        assert_eq!(rows_used(&of_ana, &log), ["opened", "edited"]);
        assert_eq!(rows_used(&UsesQuery { table_id: Some("t1".into()), ..of_ana.clone() }, &log), ["edited"]);
        assert_eq!(rows_used(&UsesQuery { who: None, ..of_ana }, &log), ["signed_out"], "an import has no device: no one's use");
    }

    #[test]
    fn a_node_used_often_is_listed_once_by_its_last_use() {
        let log = [
            done("row.touch", "t1", "a", 1, None),
            done("row.patch", "t2", "a", 5, None),
            done("row.patch", "t1", "b", 3, None),
            done("row.patch", "t1", "c", 2, None),
        ];
        let query = UsesQuery { limit: 2, ..Default::default() };
        let used = query.latest(log.iter().filter_map(|entry| query.use_in(entry)));
        assert_eq!(used.iter().map(|node| (node.row_id.as_str(), node.table_id.as_str())).collect::<Vec<_>>(), [("a", "t2"), ("b", "t1")]);
    }

    #[test]
    fn a_change_still_waiting_is_a_use_too() {
        let query = UsesQuery { who: Some("ana".into()), limit: 5, ..Default::default() };
        let touched = waiting("touch_row", json!({"table_id": "t1", "row_id": "n1", "when": MADE_AT}));
        assert_eq!(query.use_in(&touched), Some(UsedNode { row_id: "n1".into(), table_id: "t1".into(), when: MADE_AT.into(), deleted: false }));
    }

    #[test]
    fn a_history_lists_all_waiting_edits_however_many() {
        let edits = (0..MAX_PAGE_SIZE + 5).map(|_| waiting("patch_cell", json!({"table_id": "t1", "row_id": "n1", "col_id": "note"})));
        let of_node = HistoryQuery { row_id: Some("n1".into()), ..Default::default() };
        assert_eq!(of_node.all(edits).len() as i64, MAX_PAGE_SIZE + 5);
        assert!(of_node.all([waiting("patch_cell", json!({"table_id": "t1", "row_id": "n2", "col_id": "note"}))]).is_empty());
    }

    #[test]
    fn pages_follow_each_other_without_gaps() {
        let log = || (1..=5).map(|second| cell_edit("t1", "n1", "note", second, None));
        let mut query = HistoryQuery { limit: 2, ..Default::default() };
        let mut pages = Vec::new();
        loop {
            let page = query.page(log());
            pages.push(seconds(&page).join(" "));
            query.before = query.next_before(&page);
            if query.before.is_none() {
                break;
            }
        }
        assert_eq!(pages, ["05 04", "03 02", "01"]);
    }
}
