//! How the stores speak of the log of operations (see ops_log).

use chrono::{DateTime, Utc};
use serde_json::Value;

/// An operation that is logged but not known to be applied: the server stopped, or the database failed, in between.
#[derive(Debug, Clone)]
pub struct PendingOperation {
    pub id: String,
    pub operation: String,
    pub payload: Value,
    pub when_created: DateTime<Utc>,
    /// Who did it (None: someone signed out, or it is not known).
    pub who_created: Option<String>,
}

/// Something of which the log can tell how it was changed last.
#[derive(Debug, Clone, PartialEq)]
pub struct LoggedItem {
    /// The operations that change it.
    pub operations: &'static [&'static str],
    /// The one of them that removes it ('': none does).
    pub removal: &'static str,
    /// The fields of their payloads that name it.
    pub named: Value,
}

/// The latest operation on such an item.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LoggedChange {
    pub is_removal: bool,
    pub when: DateTime<Utc>,
}

impl LoggedItem {
    /// What an operation changes, with all the operations that would replace or undo that change. None where the order
    /// does not matter: the change carries a clock (a cell, a move, a grant), or counts only when it is the later one.
    pub fn of(operation: &str, payload: &Value) -> Option<Self> {
        let (operations, removal, fields): (&[&str], &str, &[&str]) = match operation {
            "flag.upsert" | "flag.delete" => (&["flag.upsert", "flag.delete"], "flag.delete", &["key"]),
            "remark.upsert" | "remark.delete" => (&["remark.upsert", "remark.delete"], "remark.delete", &["id"]),
            "hidden_row.add" | "hidden_row.remove" => (&["hidden_row.add", "hidden_row.remove"], "hidden_row.remove", &["row_id", "who_created"]),
            "hidden_column.add" | "hidden_column.remove" => {
                (&["hidden_column.add", "hidden_column.remove"], "hidden_column.remove", &["column_id", "who_created"])
            }
            "custom_column.upsert" | "custom_column.delete" => (&["custom_column.upsert", "custom_column.delete"], "custom_column.delete", &["id"]),
            "row_class.create" | "row_class.delete" => (&["row_class.create", "row_class.delete"], "row_class.delete", &["id"]),
            "row.create" | "row.delete" | "row.restore" => (&["row.create", "row.delete", "row.restore"], "row.delete", &["row_id"]),
            "row.place" => (&["row.place"], "", &["row_id"]),
            "matrix_cell.set" => (&["matrix_cell.set"], "", &["row_id", "col_id", "instance_id"]),
            "user.upsert" => (&["user.upsert"], "", &["id"]),
            "many_to_many.place" | "many_to_many.remove_item" => {
                (&["many_to_many.place", "many_to_many.remove_item"], "many_to_many.remove_item", &["row_id", "field_id", "item_id"])
            }
            // Items added to a list stand beside others added to it later.
            "many_to_many.add" | "many_to_many.remove" => (&["many_to_many.set"], "", &["row_id", "field_id"]),
            "many_to_many.set" => (
                &["many_to_many.set", "many_to_many.add", "many_to_many.remove", "many_to_many.place", "many_to_many.remove_item"],
                "",
                &["row_id", "field_id"],
            ),
            _ => return None,
        };
        let named = fields.iter().map(|field| (field.to_string(), payload[*field].clone())).collect();
        Some(Self { operations, removal, named: Value::Object(named) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_operation_names_what_later_ones_may_change() {
        let red = json!({ "id": "f1", "key": "t1:due", "color": "red" });
        let flag = LoggedItem::of("flag.upsert", &red).unwrap();
        assert_eq!((flag.removal, &flag.named), ("flag.delete", &json!({ "key": "t1:due" })));
        assert_eq!(LoggedItem::of("flag.delete", &json!({ "key": "t1:due" })), Some(flag));
        assert_eq!(LoggedItem::of("row.patch", &json!({ "row_id": "t1", "hlc": "1" })), None, "a cell's clock tells the order");
    }

    #[test]
    fn an_item_added_to_a_list_is_replaced_only_by_a_new_list() {
        let added = json!({ "table_id": "tasks", "row_id": "t1", "field_id": "tags", "item_ids": ["a"] });
        let list = LoggedItem::of("many_to_many.add", &added).unwrap();
        assert_eq!((list.operations, list.named), (&["many_to_many.set"][..], json!({ "row_id": "t1", "field_id": "tags" })));
    }
}
