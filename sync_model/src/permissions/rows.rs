//! Rows on their way in (what a new one is made of) and out (what is told of one to whom).

use super::{ids_in, CLASSES_FIELD, GOOGLE_SHEET_FIELD, KEPT_FIELDS};
use crate::access::{Sharing, COLUMNS_SCOPE, TABLES_REGISTRY};
use crate::proto::CreateRowOp;

type Values = serde_json::Map<String, serde_json::Value>;

const WHEN_CREATED: &str = "when_created";

/// Who made or changed something last, and who may read it: told only to those who may edit it.
const FIELDS_FOR_EDITORS: [&str; 3] = ["who_created", "who_last_modified", "user_ids_can_read"];

/// The cells a new row comes with; what the server keeps itself (when it was made…) is no cell.
pub fn new_row_values(op: &CreateRowOp) -> Result<Values, String> {
    if op.values_json.is_empty() {
        return Ok(Values::new());
    }
    let values: serde_json::Value = serde_json::from_str(&op.values_json).map_err(|error| format!("the values are no JSON: {error}"))?;
    match values {
        serde_json::Value::Object(values) => Ok(values.into_iter().filter(|(field_id, _)| !KEPT_FIELDS.contains(&field_id.as_str())).collect()),
        serde_json::Value::Null => Ok(Values::new()),
        _ => Err("the values of a new item must be an object".to_string()),
    }
}

fn when_made(op: &CreateRowOp) -> Option<serde_json::Value> {
    let mut values: Values = serde_json::from_str(&op.values_json).ok()?;
    values.remove(WHEN_CREATED).filter(serde_json::Value::is_string)
}

/// The classes a new row gets: those it names, else the first its table shows.
pub fn class_ids_of_new_row(op: &CreateRowOp, values: &Values, sharing: &Sharing) -> Vec<String> {
    match values.get(CLASSES_FIELD) {
        Some(class_ids) => ids_in(class_ids),
        None => vec![first_class_of(&op.table_id, sharing).to_string()],
    }
}

/// The class of a new item of a table that names none: the first it shows, else the one with its id.
pub(super) fn first_class_of<'a>(table_id: &'a str, sharing: &'a Sharing) -> &'a str {
    let first = sharing.table(table_id).and_then(|table| table.class_ids.first());
    first.map_or(table_id, String::as_str)
}

/// The operation as the store gets it: only with the cells it may bring, and a node with its classes named, so they
/// are the ones that were checked. When it was made is known to the device only (offline, or in another app before it
/// was imported); who made it is known to the server.
pub fn as_it_is_made(op: CreateRowOp, sharing: &Sharing) -> Result<CreateRowOp, String> {
    let mut values = new_row_values(&op)?;
    values.extend(when_made(&op).map(|when| (WHEN_CREATED.to_string(), when)));
    if op.table_id != TABLES_REGISTRY && op.table_id != COLUMNS_SCOPE {
        values.insert(CLASSES_FIELD.to_string(), class_ids_of_new_row(&op, &values, sharing).into());
    }
    Ok(CreateRowOp { values_json: serde_json::Value::Object(values).to_string(), ..op })
}

/// Whether a field is told only to those who may edit the row. Looking for its values, or sorting by them, would tell
/// it too.
pub fn is_for_editors(field_id: &str) -> bool {
    FIELDS_FOR_EDITORS.contains(&field_id)
}

/// Takes out of a row what only its editors are told: who made and changed it, and (of a table) where else it is kept.
pub fn without_people(row: &mut serde_json::Value) {
    if let Some(fields) = row.as_object_mut() {
        fields.retain(|field_id, _| !is_for_editors(field_id));
        if let Some(options) = fields.get_mut("view_options") {
            without_google_sheet(options);
        }
    }
}

/// Takes out of a table's view options in which Google Sheet it is kept.
pub fn without_google_sheet(view_options: &mut serde_json::Value) {
    if let Some(options) = view_options.as_object_mut() {
        options.remove(GOOGLE_SHEET_FIELD);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::test_helpers::*;

    fn made(table_id: &str, values: &str) -> serde_json::Value {
        let sharing = sharing(&[("plan", shared_table(&["milestone", "task"], &[])), ("empty", shared_table(&[], &[]))]);
        let op = CreateRowOp { table_id: table_id.into(), row_id: "n".into(), values_json: values.into(), ..Default::default() };
        serde_json::from_str(&as_it_is_made(op, &sharing).unwrap().values_json).unwrap()
    }

    #[test]
    fn a_new_row_names_its_classes() {
        assert_eq!(made("plan", r#"{"full_name":"A"}"#), serde_json::json!({ "full_name": "A", "classes": ["milestone"] }));
        assert_eq!(made("plan", r#"{"classes":["bug"]}"#), serde_json::json!({ "classes": ["bug"] }));
        assert_eq!(made("plan", r#"{"classes":[]}"#), serde_json::json!({ "classes": [] }), "none on purpose");
        assert_eq!(made("no_table", ""), serde_json::json!({ "classes": ["no_table"] }), "the view of a class");
        assert_eq!(made("empty", ""), serde_json::json!({ "classes": ["empty"] }));
        assert_eq!(made(TABLES_REGISTRY, r#"{"full_name":"T"}"#), serde_json::json!({ "full_name": "T" }), "a table is no item");
    }

    #[test]
    fn who_made_a_row_is_not_told_by_its_sender_nor_to_its_viewers() {
        let sent = r#"{"who_created":"eve","when_created":"2020-01-01T00:00:00Z","effective_classes":["x"],"classes":[]}"#;
        assert_eq!(made("plan", sent), serde_json::json!({ "when_created": "2020-01-01T00:00:00Z", "classes": [] }), "but when it was made is");
        assert_eq!(made("plan", r#"{"when_created":5,"classes":[]}"#), serde_json::json!({ "classes": [] }));
        let mut row = serde_json::json!({ "id": "n", "full_name": "A", "who_created": "ana", "who_last_modified": "bob", "user_ids_can_read": ["ana"] });
        without_people(&mut row);
        assert_eq!(row, serde_json::json!({ "id": "n", "full_name": "A" }));
        let mut table = serde_json::json!({ "id": "t", "view_options": { "google_sheet": { "spreadsheet_id": "x" }, "pivots": {} } });
        without_people(&mut table);
        assert_eq!(table, serde_json::json!({ "id": "t", "view_options": { "pivots": {} } }));
    }
}
