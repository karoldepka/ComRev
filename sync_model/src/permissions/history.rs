//! Who may read what was done (the operations log).

use super::{is_told_of_grant, manages, Subject, PARENT_CHILD};
use crate::access::{AccessLevel, Accesses, COLUMNS_SCOPE, TABLES_REGISTRY};
use crate::history::HistoryEntry;

/// What an edit was about.
pub fn subjects_of_edit(entry: &HistoryEntry) -> Vec<Subject> {
    let (table_id, op) = (entry.table_id.as_deref().unwrap_or_default(), entry.op.as_str());
    let text = |key: &str| entry.payload.get(key).and_then(|value| value.as_str());
    let of_table = || (!table_id.is_empty()).then(|| Subject::Table(table_id.to_string())).into_iter().collect();
    // An import names only the first of its rows.
    if op.starts_with("rows.batch") {
        return of_table();
    }
    if op.starts_with("flag.") {
        return text("key").map(Subject::of_flag).into_iter().collect();
    }
    if op.starts_with("row_class.") {
        return text("id").map(|id| Subject::Class(id.to_string())).into_iter().collect();
    }
    if op == "node_grant.set" {
        return text("row_id").map(|row_id| Subject::of_grant(table_id, row_id)).into_iter().collect();
    }
    // A remark's history is about its targets' cells, as the remark itself is.
    if op == "remark.upsert" {
        let targets = entry.payload.get("targets").and_then(|targets| targets.as_array()).into_iter().flatten();
        let subjects: Vec<Subject> = targets
            .filter_map(|target| {
                let field = |key: &str| target.get(key).and_then(|value| value.as_str()).unwrap_or_default();
                match (field("row_id"), field("column_id")) {
                    ("", "") => Some(Subject::Table(field("table_id").to_string())),
                    ("", column_id) => Some(Subject::Header { table_id: field("table_id").to_string(), column_id: column_id.to_string() }),
                    (row_id, column_id) => Some(Subject::of_cell(field("table_id"), row_id, column_id)),
                }
            })
            .collect();
        if !subjects.is_empty() {
            return subjects;
        }
    }
    // A list is a cell of its row: whoever may edit an item in it need not know of that row. A move in the tree is
    // about the item as well.
    let is_cell = op.starts_with("many_to_many.") && entry.column_id.as_deref() != Some(PARENT_CHILD);
    let rows: Vec<&str> = match is_cell {
        true => ["row_id", "from_row_id", "to_row_id"].into_iter().filter_map(text).filter(|id| !id.is_empty()).collect(),
        false => entry.node_ids.iter().map(String::as_str).collect(),
    };
    // An edit of one cell (or of a list in one) is about that cell: its row and its column. A column's own edits
    // are about the column, which is a row of the columns list.
    let of_cell = entry.column_id.as_deref().filter(|_| !op.starts_with("custom_column.") && table_id != COLUMNS_SCOPE);
    match rows.is_empty() {
        true => of_table(),
        false if table_id == TABLES_REGISTRY => rows.into_iter().map(|id| Subject::Table(id.to_string())).collect(),
        false => rows
            .into_iter()
            .map(|id| match of_cell {
                Some(column_id) => Subject::of_cell(table_id, id, column_id),
                None => Subject::Row(id.to_string()),
            })
            .collect(),
    }
}

/// Whether someone may read of an edit: their own, and those of something they may edit. Who was given access is told
/// as the access itself is, and what someone hid for themselves only to them.
pub fn may_read_edit(entry: &HistoryEntry, person: Option<&str>, principals: &[String], accesses: &Accesses) -> bool {
    if person.is_some() && entry.who.as_deref() == person {
        return true;
    }
    if entry.op.starts_with("hidden_") && entry.who.is_some() {
        return false;
    }
    let may_read = |subject: &Subject| match entry.op.as_str() {
        "node_grant.set" => {
            let principal = entry.payload.get("principal").and_then(|principal| principal.as_str()).unwrap_or_default();
            is_told_of_grant(principal, entry.who.as_deref(), person, principals, manages(subject, accesses))
        }
        _ => subject.access(accesses).level() >= AccessLevel::Edit,
    };
    subjects_of_edit(entry).iter().any(may_read)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::test_helpers::*;
    use crate::access::{principals_of, Places, COLUMNS_SCOPE};
    use crate::history::{edit_targets, EditTargets};
    use serde_json::json;
    use AccessLevel::{Admin, Edit, View};

    fn entry(op: &str, who: &str, payload: serde_json::Value) -> HistoryEntry {
        let EditTargets { table_id, row_id, column_id, node_ids } = edit_targets(op, &payload);
        HistoryEntry { op: op.into(), who: (!who.is_empty()).then(|| who.into()), table_id, row_id, column_id, node_ids, payload, ..Default::default() }
    }

    /// Bob may edit tasks and look at bugs; `secret` is something he knows nothing of.
    fn bob_reads(entry: &HistoryEntry) -> bool {
        let granted = granted(&[("task", table(Edit, &["task"])), ("bug", table(View, &["bug"])), ("plan", table(Admin, &["plan"]))], &[]);
        let places = Places {
            nodes: places(&[("t1", &["task"], &[]), ("b1", &["bug"], &[]), ("secret", &["other"], &[])]),
            column_owners: [("due", "task"), ("severity", "bug")].map(|(id, owner)| (id.to_string(), texts(&[owner]))).into(),
            ..Default::default()
        };
        may_read_edit(entry, Some("bob"), &principals_of(Some("bob"), None), &Accesses::new(&granted, &places))
    }

    #[test]
    fn edits_are_read_by_who_may_edit_what_they_were_about() {
        let patch = |row_id: &str| entry("row.patch", "ana", json!({ "table_id": "task", "row_id": row_id, "col_id": "due", "value": 1 }));
        assert!(bob_reads(&patch("t1")));
        assert!(!bob_reads(&patch("b1")), "seeing it is not enough");
        assert!(!bob_reads(&patch("secret")), "made on a table he may edit, of an item he may not see");
        let of_table = |id: &str| entry("row.patch", "ana", json!({ "table_id": "tables", "row_id": id, "col_id": "tagline" }));
        assert!(bob_reads(&of_table("task")) && !bob_reads(&of_table("bug")));
        let of_column = |id: &str| entry("custom_column.upsert", "ana", json!({ "table_id": "task", "id": id }));
        assert!(bob_reads(&of_column("due")) && !bob_reads(&of_column("severity")));
        let import = |id: &str| entry("rows.batch_upsert", "", json!({ "table_id": id, "rows": [{ "id": "t1" }] }));
        assert!(bob_reads(&import("task")) && !bob_reads(&import("bug")));
        let flag = |key: &str| entry("flag.upsert", "ana", json!({ "key": key, "color": "red" }));
        assert!(bob_reads(&flag("t1:due")) && bob_reads(&flag("header:due")) && !bob_reads(&flag("b1:due")));
        let class = |id: &str| entry("row_class.create", "ana", json!({ "table_id": "classes", "id": id }));
        assert!(bob_reads(&class("task")) && !bob_reads(&class("bug")));
        assert!(!bob_reads(&entry("remark.delete", "ana", json!({ "id": "r1" }))), "about nothing that is known");
        assert!(bob_reads(&entry("remark.delete", "bob", json!({ "id": "r1" }))), "but he did this himself");
    }

    #[test]
    fn a_list_belongs_to_its_row_and_a_place_in_the_tree_to_the_item_too() {
        let listed = |row_id: &str, field_id: &str| entry("many_to_many.set", "ana", json!({ "table_id": "task", "row_id": row_id, "field_id": field_id, "item_ids": ["t1"] }));
        assert!(!bob_reads(&listed("secret", "blocks")), "something hidden links to his task");
        assert!(bob_reads(&listed("secret", "parent_child")) && bob_reads(&listed("t1", "blocks")));
        let moved = |field_id: &str| {
            let payload = json!({ "table_id": "task", "from_row_id": "t1", "to_row_id": "secret", "item_id": "b1", "field_id": field_id });
            entry("many_to_many.move", "ana", payload)
        };
        assert!(bob_reads(&moved("blocks")), "taken out of his task's list");
        let of_columns = |parent_id: &str| entry("many_to_many.place", "ana", json!({ "table_id": COLUMNS_SCOPE, "row_id": parent_id, "item_id": "severity", "field_id": "parent_child" }));
        assert!(bob_reads(&of_columns("task")) && !bob_reads(&of_columns("bug")));
    }

    #[test]
    fn who_was_given_access_is_read_by_who_manages_it_and_whose_it_is() {
        let grant = |table_id: &str, who: &str, principal: &str| {
            entry("node_grant.set", who, json!({ "table_id": "tables", "row_id": table_id, "principal": principal, "level": "edit" }))
        };
        assert!(bob_reads(&grant("plan", "ana", "user:cid")));
        assert!(!bob_reads(&grant("task", "ana", "user:cid")), "editing is not managing");
        assert!(bob_reads(&grant("task", "ana", "user:bob")) && bob_reads(&grant("task", "bob", "user:cid")));
        assert!(!bob_reads(&grant("task", "ana", "public")));
    }

    #[test]
    fn what_someone_hides_for_themselves_is_their_own() {
        let hidden = |who: &str| entry("hidden_row.add", who, json!({ "id": "h", "row_id": "t1" }));
        assert!(bob_reads(&hidden("bob")) && !bob_reads(&hidden("ana")));
        assert!(bob_reads(&hidden("")), "signed out there is one list for all");
    }
}
