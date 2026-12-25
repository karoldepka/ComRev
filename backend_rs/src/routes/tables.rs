//! The list of tables, and single tables. (A table is a row of the list of tables: its name and settings are cells.)

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use sync_model::access::TABLES_REGISTRY;
use sync_model::proto::client_op::Payload;
use sync_model::proto::{CreateRowOp, DeleteRowOp};

use super::cell;
use crate::app_state::AppState;
use crate::error::{ApiError, ApiResult};
use crate::reading::{ListedTable, OpenedTable};

#[derive(Debug, Deserialize)]
pub struct NewTable {
    /// Made up by whoever makes the table, so making it works offline and can be repeated.
    id: String,
    title: String,
    tagline: Option<String>,
    description: Option<String>,
}

/// What is to change (left out: stays).
#[derive(Debug, Deserialize)]
pub struct TableChanges {
    title: Option<String>,
    tagline: Option<String>,
    description: Option<String>,
}

pub async fn list(State(state): State<AppState>) -> ApiResult<Json<Vec<ListedTable>>> {
    Ok(Json(state.reading().await?.tables().await?))
}

/// One table, as its link opens it: also one that is not in the list, or a class that has no table.
pub async fn open(State(state): State<AppState>, Path(table_id): Path<String>) -> ApiResult<Json<OpenedTable>> {
    let reading = state.reading_of(&[&table_id]).await?;
    let table = reading.table(&table_id).await?;
    table.map(Json).ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, reading.unknown_or_hidden("table").to_string()))
}

/// Programs make their table before each run: one that is there stays as it is.
pub async fn create(State(state): State<AppState>, Json(table): Json<NewTable>) -> ApiResult<(StatusCode, Json<OpenedTable>)> {
    let known = state.reading_of(&[&table.id]).await?.table(&table.id).await?;
    if let Some(known) = known.filter(|known| known.registered && known.when_deleted.is_none()) {
        return Ok((StatusCode::OK, Json(known)));
    }
    let table_id = table.id.clone();
    state.apply(Payload::CreateRow(making(table))).await?;
    let made = open(State(state), Path(table_id)).await?;
    Ok((StatusCode::CREATED, made))
}

fn making(table: NewTable) -> CreateRowOp {
    let mut values = json!({ "full_name": table.title });
    for (setting, value) in [("tagline", table.tagline), ("description", table.description)] {
        if let Some(value) = value {
            values[setting] = value.into();
        }
    }
    CreateRowOp { table_id: TABLES_REGISTRY.to_string(), row_id: table.id, values_json: values.to_string(), ..Default::default() }
}

pub async fn patch(State(state): State<AppState>, Path(table_id): Path<String>, Json(changes): Json<TableChanges>) -> ApiResult<Json<OpenedTable>> {
    let settings = [("full_name", changes.title), ("tagline", changes.tagline), ("description", changes.description)];
    for (setting, value) in settings {
        if let Some(value) = value {
            state.apply(cell(TABLES_REGISTRY, &table_id, setting, value.into())).await?;
        }
    }
    open(State(state), Path(table_id)).await
}

/// It goes to the recycle bin; its items stay.
pub async fn delete(State(state): State<AppState>, Path(table_id): Path<String>) -> ApiResult<StatusCode> {
    state.apply(Payload::DeleteRow(DeleteRowOp { table_id: TABLES_REGISTRY.to_string(), row_id: table_id })).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_table_brings_only_what_it_was_given() {
        let table: NewTable = serde_json::from_str(r#"{"id":"t1","title":"Tasks","tagline":"Mine","who_created":"eve"}"#).unwrap();
        let op = making(table);
        assert_eq!((op.table_id.as_str(), op.row_id.as_str()), ("tables", "t1"));
        assert_eq!(serde_json::from_str::<serde_json::Value>(&op.values_json).unwrap(), json!({ "full_name": "Tasks", "tagline": "Mine" }));
    }
}
