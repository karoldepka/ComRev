//! Which writes change who may do what, or where something belongs. What the server remembers of that (`AccessMemory`)
//! is read again after those, and only after those: most edits write a cell, which changes nothing of it.

use serde_json::Value;
use sync_model::access::{CLASS_OF_CLASSES, COLUMNS_SCOPE, TABLES_REGISTRY};
use sync_model::nesting::{PARENTS_FIELD, SUB_ITEMS_FIELD};

/// What of access a write changes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccessChange {
    Nothing,
    /// Where these nodes are: their classes, or the nodes above them. (Of a class it is where all its items are.)
    Nodes(Vec<String>),
    /// What one principal was given of one table or node.
    Grant { row_id: String, principal: String },
    /// Which classes columns belong to.
    Columns,
    /// What tables show, or which one is under which.
    Tables,
    Everything,
}

/// What a write (its name and payload, as in the operations log) changes of access.
pub fn of_write(operation: &str, payload: &Value) -> AccessChange {
    of_known_write(operation, payload).unwrap_or_else(|| {
        tracing::warn!("{operation}: it is not known what this changes of who may do what, so everything about it is read again");
        AccessChange::Everything
    })
}

fn of_known_write(operation: &str, payload: &Value) -> Option<AccessChange> {
    use AccessChange::*;
    let (scope, _) = operation.split_once('.')?;
    Some(match operation {
        "row.finish" | "row.touch" | "row.place" | "matrix_cell.set" => Nothing,
        "custom_column.upsert" | "custom_column.delete" => Columns,
        "row.create" if names_no_class_or_makes_one(payload) => Everything,
        "row.create" | "row.delete" | "row.restore" => of_row(payload),
        "row.patch" => of_cell(text(payload, "table_id"), text(payload, "col_id")),
        "many_to_many.set" => of_whole_relation(payload),
        "many_to_many.add" | "many_to_many.remove" | "many_to_many.place" | "many_to_many.remove_item" | "many_to_many.move" => of_relation(payload),
        "node_grant.set" => Grant { row_id: text(payload, "row_id").to_string(), principal: text(payload, "principal").to_string() },
        // Someone who put classes into tables may have been given access by an email that is known only now.
        "user.upsert" => Tables,
        "rows.batch_upsert" | "ownership.take_over" => Everything,
        _ => match scope {
            "flag" | "remark" | "hidden_row" | "hidden_column" => Nothing,
            "row_class" => Everything,
            _ => return None,
        },
    })
}

/// A row that was made, deleted or restored.
fn of_row(payload: &Value) -> AccessChange {
    match text(payload, "table_id") {
        // A table has a class with its id.
        TABLES_REGISTRY => AccessChange::Everything,
        COLUMNS_SCOPE => AccessChange::Columns,
        _ => AccessChange::Nodes(vec![text(payload, "row_id").to_string()]),
    }
}

/// (Without classes named, a new row gets the first one its table shows, whichever that is.)
fn names_no_class_or_makes_one(new_row: &Value) -> bool {
    text(new_row, "table_id") != COLUMNS_SCOPE && (new_row["class_ids"].is_null() || names_class_of_classes(&new_row["class_ids"]))
}

fn of_cell(table_id: &str, column_id: &str) -> AccessChange {
    match (table_id, column_id) {
        // Any of them: a table gets its entry in the registry with its first setting.
        (TABLES_REGISTRY, _) => AccessChange::Tables,
        (COLUMNS_SCOPE, "parent_child" | "parent_ids") => AccessChange::Columns,
        (COLUMNS_SCOPE, _) => AccessChange::Nothing,
        (_, "classes" | "parent_child" | "superclasses" | "part_of") => AccessChange::Everything,
        // What a class allows under its items is known with the tables and classes.
        (_, SUB_ITEMS_FIELD | PARENTS_FIELD) => AccessChange::Tables,
        _ => AccessChange::Nothing,
    }
}

/// Some items of a relation. (`many_to_many.move` names one item and the two lists.)
fn of_relation(payload: &Value) -> AccessChange {
    match (text(payload, "table_id"), text(payload, "field_id")) {
        (COLUMNS_SCOPE, _) => AccessChange::Columns,
        (TABLES_REGISTRY, _) => AccessChange::Tables,
        (_, "parent_child") => AccessChange::Nodes(ids(payload, "item_id", "item_ids")),
        (_, "classes") if names_class_of_classes(&payload["item_ids"]) || text(payload, "item_id") == CLASS_OF_CLASSES => AccessChange::Everything,
        (_, "classes") => {
            let rows = ["row_id", "from_row_id", "to_row_id"].map(|field| text(payload, field).to_string());
            AccessChange::Nodes(rows.into_iter().filter(|row_id| !row_id.is_empty()).collect())
        }
        // What a class inherits from shows its items too.
        (_, "superclasses" | "part_of") => AccessChange::Everything,
        _ => AccessChange::Nothing,
    }
}

/// A relation's new list: which children are gone from it is not said.
fn of_whole_relation(payload: &Value) -> AccessChange {
    match (of_relation(payload), text(payload, "field_id")) {
        (AccessChange::Nodes(_), "parent_child") => AccessChange::Everything,
        (change, _) => change,
    }
}

fn names_class_of_classes(class_ids: &Value) -> bool {
    class_ids.as_array().is_some_and(|class_ids| class_ids.iter().any(|class_id| class_id == CLASS_OF_CLASSES))
}

fn ids(payload: &Value, one: &str, several: &str) -> Vec<String> {
    let listed = payload[several].as_array().into_iter().flatten().filter_map(Value::as_str);
    listed.chain(payload[one].as_str()).map(str::to_string).collect()
}

fn text<'a>(payload: &'a Value, field: &str) -> &'a str {
    payload[field].as_str().unwrap_or_default()
}

/// The names of the writes in the store that sends them to all databases.
#[cfg(test)]
pub fn names_of_writes() -> Vec<&'static str> {
    use crate::hidden::HiddenKind;
    let source = [include_str!("multi_db.rs"), include_str!("multi_db/sharing.rs")];
    let calls = source.into_iter().flat_map(|source| source.split("self.write(").skip(1));
    let named = calls.filter_map(|call| call.trim_start().strip_prefix('"')?.split('"').next());
    let of_hidden = [HiddenKind::Rows, HiddenKind::Columns].into_iter().flat_map(|kind| <[&str; 2]>::from(kind.operations()));
    named.chain(of_hidden).collect()
}

#[cfg(test)]
mod tests {
    use super::AccessChange::*;
    use super::*;
    use serde_json::json;

    fn nodes(ids: &[&str]) -> AccessChange {
        Nodes(ids.iter().map(|id| id.to_string()).collect())
    }

    #[test]
    fn every_write_is_known() {
        let writes = names_of_writes();
        assert!(writes.len() > 25, "only {} found: is the store written differently now?", writes.len());
        let unknown: Vec<&str> = writes.into_iter().filter(|name| of_known_write(name, &json!({})).is_none()).collect();
        assert!(unknown.is_empty(), "say what these change of who may do what: {unknown:?}");
        assert_eq!(of_write("something.new", &json!({})), Everything);
    }

    #[test]
    fn an_ordinary_edit_changes_nothing_of_access() {
        assert_eq!(of_write("row.patch", &json!({ "table_id": "tasks", "row_id": "t1", "col_id": "full_name", "value": "A" })), Nothing);
        assert_eq!(of_write("row.touch", &json!({ "table_id": "tasks", "row_id": "t1" })), Nothing);
        assert_eq!(of_write("row.finish", &json!({ "table_id": "tasks", "row_id": "t1" })), Nothing);
        assert_eq!(of_write("many_to_many.add", &json!({ "table_id": "tasks", "row_id": "t1", "field_id": "people", "item_ids": ["ana"] })), Nothing);
        assert_eq!(of_write("remark.upsert", &json!({ "id": "r1" })), Nothing);
    }

    #[test]
    fn what_a_table_shows_is_read_again_after_its_settings_change() {
        assert_eq!(of_write("row.patch", &json!({ "table_id": "tables", "row_id": "plan", "col_id": "class_ids" })), Tables);
        assert_eq!(of_write("many_to_many.place", &json!({ "table_id": "tables", "row_id": "area", "field_id": "parent_child", "item_id": "plan" })), Tables);
        assert_eq!(of_write("row.create", &json!({ "table_id": "tables", "row_id": "plan" })), Everything);
    }

    #[test]
    fn a_node_is_looked_up_again_where_it_was_made_or_moved() {
        assert_eq!(of_write("row.create", &json!({ "table_id": "tasks", "row_id": "t1", "class_ids": ["task"] })), nodes(&["t1"]));
        for write in ["row.delete", "row.restore"] {
            assert_eq!(of_write(write, &json!({ "table_id": "tasks", "row_id": "t1" })), nodes(&["t1"]), "whether it is a class is known there");
        }
        let moved = json!({ "table_id": "nodes", "field_id": "parent_child", "item_id": "t1", "from_row_id": "a", "to_row_id": "b" });
        assert_eq!(of_write("many_to_many.move", &moved), nodes(&["t1"]), "the lists it left and came to are where they were");
        assert_eq!(of_write("many_to_many.set", &json!({ "table_id": "tasks", "row_id": "t1", "field_id": "classes", "item_ids": ["bug"] })), nodes(&["t1"]));
        assert_eq!(of_write("many_to_many.set", &json!({ "table_id": "tasks", "row_id": "t1", "field_id": "parent_child", "item_ids": ["t2"] })), Everything);
    }

    #[test]
    fn a_new_class_or_what_one_inherits_from_changes_everything() {
        assert_eq!(of_write("row.create", &json!({ "table_id": "nodes", "row_id": "bug", "class_ids": ["classes"] })), Everything);
        assert_eq!(of_write("row.create", &json!({ "table_id": "classes", "row_id": "bug", "class_ids": null })), Everything);
        assert_eq!(of_write("many_to_many.set", &json!({ "table_id": "tasks", "row_id": "t1", "field_id": "classes", "item_ids": ["classes"] })), Everything);
        assert_eq!(of_write("many_to_many.place", &json!({ "table_id": "nodes", "row_id": "bug", "field_id": "superclasses", "item_id": "task" })), Everything);
        assert_eq!(of_write("row.patch", &json!({ "table_id": "classes", "row_id": "bug", "col_id": "allow_sub_items_class_ids" })), Tables, "what may be under its items");
    }

    #[test]
    fn a_column_put_elsewhere_belongs_elsewhere() {
        assert_eq!(of_write("many_to_many.place", &json!({ "table_id": "columns", "row_id": "task", "field_id": "parent_child", "item_id": "due" })), Columns);
        assert_eq!(of_write("custom_column.upsert", &json!({ "id": "due", "table_id": "task" })), Columns);
        assert_eq!(of_write("row.patch", &json!({ "table_id": "columns", "row_id": "due", "col_id": "full_name" })), Nothing);
    }

    #[test]
    fn a_grant_concerns_who_it_was_given_to() {
        let grant = json!({ "table_id": "nodes", "row_id": "t1", "principal": "user:bob", "level": "edit" });
        assert_eq!(of_write("node_grant.set", &grant), Grant { row_id: "t1".into(), principal: "user:bob".into() });
    }
}
