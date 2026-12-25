//! The columns of a table: read, made and set up. (A column is a row of the list of columns: its settings are cells.)

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use sync_model::access::{COLUMNS_SCOPE, TABLES_REGISTRY};
use sync_model::proto::client_op::Payload;
use sync_model::proto::{CreateCustomColOp, HiddenCol, MoveRelationItemOp};

use super::cell;
use crate::app_state::AppState;
use crate::custom_column::{CustomColumn, CustomColumnInput};
use crate::error::{ApiError, ApiResult};
use crate::hidden::HiddenKind;
use crate::store::{COLUMN_FROZEN, PARENT_CHILD};

pub async fn list(State(state): State<AppState>, Path(table_id): Path<String>) -> ApiResult<Json<Vec<CustomColumn>>> {
    Ok(Json(state.reading_of(&[&table_id]).await?.columns(&table_id).await?))
}

/// The columns whoever asks has hidden for themselves.
pub async fn hidden(State(state): State<AppState>) -> ApiResult<Json<Vec<HiddenCol>>> {
    let hidden = state.reading().await?.hidden(HiddenKind::Columns).await?;
    Ok(Json(hidden.into_iter().map(HiddenCol::from).collect()))
}

#[derive(Debug, Deserialize)]
pub struct NewColumn {
    #[serde(default)]
    id: String,
    #[serde(flatten)]
    settings: CustomColumnInput,
}

pub async fn create(State(state): State<AppState>, Path(table_id): Path<String>, Json(new): Json<NewColumn>) -> ApiResult<(StatusCode, Json<CustomColumn>)> {
    let id = plain_id(&new.id);
    if id.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "a new column needs an id"));
    }
    let source_path = new.settings.source_path.clone().filter(|path| !path.is_empty());
    state.apply(Payload::CreateCustomCol(making(&table_id, &id, new.settings))).await?;
    if let Some(path) = source_path {
        state.apply(cell(COLUMNS_SCOPE, &id, "source_path", json!(path))).await?;
    }
    Ok((StatusCode::CREATED, Json(column_of(&state, &table_id, &id).await?)))
}

/// Ids are part of the names of indexes and of paths into JSON: of other characters than letters, digits, `_` and `-`
/// each becomes a `_`.
fn plain_id(id: &str) -> String {
    id.replace(|c: char| !c.is_alphanumeric() && c != '_' && c != '-', "_")
}

fn making(table_id: &str, id: &str, settings: CustomColumnInput) -> CreateCustomColOp {
    CreateCustomColOp {
        id: id.to_string(),
        table_id: table_id.to_string(),
        title: settings.title.unwrap_or_default(),
        description: settings.description.unwrap_or_default(),
        expression: settings.expression.unwrap_or_default(),
        position_after: settings.position_after.unwrap_or_default(),
        position_before: settings.position_before.unwrap_or_default(),
        types: settings.types.unwrap_or_default(),
        data_types: settings.data_types.unwrap_or_default(),
        ref_table_id: settings.ref_table_id.unwrap_or_default(),
        ref_class_ids: settings.ref_class_ids,
        is_group: settings.is_group,
        parent_ids: settings.parent_ids,
    }
}

/// What is to change (left out: stays).
#[derive(Debug, Default, Deserialize)]
pub struct ColumnChanges {
    /// In this table only.
    is_frozen: Option<bool>,
    /// `[]`: its values are kept under its own id.
    source_path: Option<Vec<String>>,
    title: Option<String>,
    types: Option<Vec<String>>,
    data_types: Option<Vec<String>>,
    is_group: Option<bool>,
    /// `[]`: in no group.
    parent_ids: Option<Vec<String>>,
    /// Its place in its group (or among those in none): right after this column; if that is gone, right before the other.
    position_after: Option<String>,
    position_before: Option<String>,
}

pub async fn patch(
    State(state): State<AppState>,
    Path((table_id, column_id)): Path<(String, String)>,
    Json(changes): Json<ColumnChanges>,
) -> ApiResult<Json<CustomColumn>> {
    let column = column_of(&state, &table_id, &column_id).await?;
    let operations = operations_for(&table_id, &column, changes);
    if operations.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "nothing to change"));
    }
    for operation in operations {
        state.apply(operation).await?;
    }
    Ok(Json(column_of(&state, &table_id, &column_id).await?))
}

async fn column_of(state: &AppState, table_id: &str, column_id: &str) -> ApiResult<CustomColumn> {
    let columns = state.reading_of(&[table_id]).await?.columns(table_id).await?;
    let column = columns.into_iter().find(|column| column.id == column_id);
    column.ok_or_else(|| ApiError::not_found(&format!("column '{column_id}' in this table")))
}

/// One for each setting, and one for its place.
fn operations_for(table_id: &str, column: &CustomColumn, changes: ColumnChanges) -> Vec<Payload> {
    let moved = move_of(table_id, column, &changes);
    let settings = [
        ("full_name", changes.title.map(Value::from)),
        ("source_path", changes.source_path.map(|path| if path.is_empty() { Value::Null } else { json!(path) })),
        ("types", changes.types.map(Value::from)),
        ("data_types", changes.data_types.map(Value::from)),
        ("is_group", changes.is_group.map(Value::from)),
    ];
    let settings = settings.into_iter().filter_map(|(setting, value)| Some(cell(COLUMNS_SCOPE, &column.id, setting, value?)));
    let frozen = changes.is_frozen.map(|frozen| cell(TABLES_REGISTRY, table_id, &format!("{COLUMN_FROZEN}{}", column.id), frozen.into()));
    settings.chain(frozen).chain(moved).collect()
}

fn move_of(table_id: &str, column: &CustomColumn, changes: &ColumnChanges) -> Option<Payload> {
    if changes.parent_ids.is_none() && changes.position_after.is_none() && changes.position_before.is_none() {
        return None;
    }
    let from = column.tree_parent_id.clone().unwrap_or_default();
    // In no group: at the top of what it belongs to.
    let top = || column.owner_ids.first().cloned().unwrap_or_else(|| table_id.to_string());
    let to = match &changes.parent_ids {
        Some(group_ids) => group_ids.first().cloned().unwrap_or_else(top),
        None if from.is_empty() => top(),
        None => from.clone(),
    };
    Some(Payload::MoveRelationItem(MoveRelationItemOp {
        table_id: COLUMNS_SCOPE.to_string(),
        field_id: PARENT_CHILD.to_string(),
        item_id: column.id.clone(),
        from_row_id: from,
        row_id: to,
        after_id: changes.position_after.clone().unwrap_or_default(),
        before_id: changes.position_before.clone().unwrap_or_default(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn operations(changes: &str) -> Vec<Payload> {
        let column = json!({ "id": "due", "read_only": false, "types": ["text"], "data_types": ["text"], "is_group": false, "parent_ids": [],
                             "is_frozen": false, "ref_class_ids": [], "tree_parent_id": "dates", "owner_ids": ["task"] });
        operations_for("plan", &serde_json::from_value(column).unwrap(), serde_json::from_str(changes).unwrap())
    }

    #[test]
    fn every_setting_is_a_cell_of_its_own() {
        let cells: Vec<(String, String, String, String)> = operations(r#"{"title":"Due","source_path":[],"types":["timestamptz"],"is_frozen":true}"#)
            .into_iter()
            .map(|operation| match operation {
                Payload::PatchCell(op) => (op.table_id, op.row_id, op.col_id, op.value_json),
                other => panic!("no cell: {other:?}"),
            })
            .collect();
        let expected = [
            ("columns", "due", "full_name", r#""Due""#),
            ("columns", "due", "source_path", "null"),
            ("columns", "due", "types", r#"["timestamptz"]"#),
            ("tables", "plan", "column_frozen__due", "true"),
        ];
        assert_eq!(cells, expected.map(|(table, row, column, value)| (table.into(), row.into(), column.into(), value.into())));
        assert!(operations("{}").is_empty());
    }

    #[test]
    fn a_new_place_is_a_move() {
        let moved = |changes: &str| match operations(changes).as_slice() {
            [Payload::MoveRelationItem(op)] => (op.from_row_id.clone(), op.row_id.clone(), op.after_id.clone(), op.before_id.clone()),
            other => panic!("no move: {other:?}"),
        };
        let texts = |from: &str, to: &str, after: &str, before: &str| (from.to_string(), to.to_string(), after.to_string(), before.to_string());
        assert_eq!(moved(r#"{"position_after":"start","position_before":"end"}"#), texts("dates", "dates", "start", "end"));
        assert_eq!(moved(r#"{"parent_ids":["money"]}"#), texts("dates", "money", "", ""));
        assert_eq!(moved(r#"{"parent_ids":[]}"#), texts("dates", "task", "", ""), "to the top of its class");
    }

    #[test]
    fn an_id_has_only_plain_characters() {
        assert_eq!(plain_id("stars diff.7d"), "stars_diff_7d");
        assert_eq!(plain_id("due-date_2"), "due-date_2");
    }
}
