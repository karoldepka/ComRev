//! A new row: what it is made of, and which of the cells it brings are still to be written once it is there. (What it may
//! bring at all is decided before: `sync_model::permissions::as_it_is_made`.)

use anyhow::Result;
use chrono::{DateTime, Utc};
use serde_json::{Map, Value};
use sync_model::access::{COLUMNS_SCOPE, TABLES_REGISTRY};
use sync_model::proto::CreateRowOp;
use sync_model::service::refused;

use crate::store::{is_table_setting, NewRow, CLASSES_FIELD, PARENT_CHILD};

type Cells = Map<String, Value>;

/// What names a row. (`title`: as it was called before.)
const NAMES: [&str; 2] = ["full_name", "title"];
const WHEN_CREATED: &str = "when_created";
/// Kept with a table for the server itself: who put each class into it, and when each of its cells was edited.
const OF_THE_SERVER: [&str; 2] = ["class_givers", "cell_hlc"];

/// The row that an operation makes, and the cells it brings.
pub fn new_row(op: &CreateRowOp) -> Result<(NewRow, Cells)> {
    let mut cells = match op.values_json.as_str() {
        "" => Cells::new(),
        values => serde_json::from_str(values).map_err(|error| refused(format!("the values of the new item can't be read: {error}")))?,
    };
    let names: Vec<Value> = NAMES.iter().filter_map(|field| cells.remove(*field)).collect();
    let when_created = cells.remove(WHEN_CREATED);
    let is_node = ![TABLES_REGISTRY, COLUMNS_SCOPE].contains(&op.table_id.as_str());
    let row = NewRow {
        table_id: op.table_id.clone(),
        row_id: op.row_id.clone(),
        full_name: names.iter().find_map(Value::as_str).map(str::to_string),
        class_ids: if is_node { cells.remove(CLASSES_FIELD).and_then(|class_ids| serde_json::from_value(class_ids).ok()) } else { None },
        who_created: None,
        when_created: when_created.as_ref().and_then(Value::as_str).and_then(time),
    };
    Ok((row, cells))
}

fn time(text: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(text).ok().map(|time| time.with_timezone(&Utc))
}

/// Those of the cells that the row, as it is stored, does not hold already.
pub fn remaining_cells(table_id: &str, stored: &Value, cells: Cells) -> Vec<(String, Value)> {
    let is_known = |column_id: &str| {
        let is_known = table_id != TABLES_REGISTRY || column_id == PARENT_CHILD || is_table_setting(column_id);
        if !is_known {
            // A copy of a table brings everything its original shows.
            tracing::warn!(column_id, "a new table comes with something no table has: left out");
        }
        is_known
    };
    cells.into_iter().filter(|(column_id, value)| stored.get(column_id) != Some(value) && is_known(column_id)).collect()
}

/// Takes out of a row what only the server itself needs.
pub fn without_kept(row: &mut Value) {
    if let Some(fields) = row.as_object_mut() {
        fields.retain(|field_id, _| !OF_THE_SERVER.contains(&field_id.as_str()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::BTreeSet;

    fn made(table_id: &str, values: &str) -> (NewRow, Value) {
        let op = CreateRowOp { table_id: table_id.into(), row_id: "n1".into(), values_json: values.into(), ..Default::default() };
        let (row, cells) = new_row(&op).unwrap();
        (row, Value::Object(cells))
    }

    #[test]
    fn a_new_row_is_named_and_dated_by_its_values_and_the_rest_are_cells() {
        let (row, cells) = made("tasks", r#"{"full_name":"Buy milk","title":"Milk","when_created":"2026-12-01T10:00:00+02:00","classes":["task"],"due":5}"#);
        assert_eq!((row.full_name.as_deref(), row.class_ids), (Some("Buy milk"), Some(vec!["task".to_string()])));
        assert_eq!(row.when_created, Some("2026-12-01T08:00:00Z".parse().unwrap()));
        assert_eq!(cells, json!({ "due": 5 }));
        let (row, cells) = made("tasks", r#"{"title":"Milk","full_name":null,"when_created":"yesterday"}"#);
        assert_eq!((row.full_name.as_deref(), row.class_ids, row.when_created), (Some("Milk"), None, None));
        assert_eq!(cells, json!({}));
        assert_eq!(made("tasks", "").0.full_name, None);
    }

    #[test]
    fn values_that_can_not_be_read_are_refused() {
        let op = CreateRowOp { values_json: "[1]".into(), ..Default::default() };
        assert!(new_row(&op).unwrap_err().downcast_ref::<sync_model::service::Refused>().is_some());
    }

    #[test]
    fn cells_that_are_there_already_are_not_written_again() {
        let (_, Value::Object(cells)) = made("tasks", r#"{"due":5,"done":true,"note":null}"#) else { unreachable!() };
        assert_eq!(remaining_cells("tasks", &json!({ "due": 5, "done": false }), cells), [("done".to_string(), json!(true)), ("note".to_string(), json!(null))]);
    }

    #[test]
    fn a_table_gets_only_what_tables_have() {
        let values = r#"{"tagline":"Mine","class_ids":["task"],"parent_child":["t2"],"view_options":{},"classes":["x"],"column_frozen__due":true}"#;
        let (row, Value::Object(cells)) = made(TABLES_REGISTRY, values) else { unreachable!() };
        assert_eq!(row.class_ids, None, "a table is no item");
        let ids: BTreeSet<String> = remaining_cells(TABLES_REGISTRY, &json!({}), cells).into_iter().map(|(column_id, _)| column_id).collect();
        assert_eq!(Vec::from_iter(ids), ["class_ids", "column_frozen__due", "parent_child", "tagline"]);
    }

    #[test]
    fn what_the_server_keeps_for_itself_is_not_told() {
        let mut row = json!({ "id": "t1", "class_givers": { "task": "user:ana" }, "cell_hlc": {}, "class_ids": ["task"] });
        without_kept(&mut row);
        assert_eq!(row, json!({ "id": "t1", "class_ids": ["task"] }));
    }
}
