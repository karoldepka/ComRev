//! The rows of a table, for programs: read page by page, and written one by one or many at once.

use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sync_model::proto::client_op::Payload;
use sync_model::proto::{CreateRowOp, DeleteRowOp};

use super::cell;
use crate::app_state::AppState;
use crate::error::ApiResult;
use crate::types::{PagedResponse, RowQuery};

/// `GET /tables/:table_id/data-rows?…`: a page of them (what can be asked for: see `RowQuery`).
pub async fn list(State(state): State<AppState>, Path(table_id): Path<String>, Query(asked): Query<HashMap<String, String>>) -> ApiResult<Json<PagedResponse>> {
    Ok(Json(state.reading_of(&[&table_id]).await?.rows(&table_id, RowQuery::from_map(&asked)).await?))
}

#[derive(Debug, Deserialize)]
pub struct NewRow {
    id: String,
    full_name: Option<String>,
    title: Option<String>,
    /// Its first cells.
    values: Option<Map<String, Value>>,
    /// When it was made, if not just now.
    when_created: Option<DateTime<Utc>>,
}

/// Who made it is whoever sends this: nobody can say it was someone else.
pub async fn create(State(state): State<AppState>, Path(table_id): Path<String>, Json(row): Json<NewRow>) -> ApiResult<(StatusCode, Json<Value>)> {
    let made = state.apply_and_read(Payload::CreateRow(making(table_id, row))).await?;
    Ok((StatusCode::CREATED, Json(made)))
}

fn making(table_id: String, row: NewRow) -> CreateRowOp {
    let mut values = row.values.unwrap_or_default();
    if let Some(name) = row.full_name.or(row.title) {
        values.insert("full_name".to_string(), name.into());
    }
    if let Some(when_created) = row.when_created {
        values.insert("when_created".to_string(), when_created.to_rfc3339().into());
    }
    CreateRowOp { table_id, row_id: row.id, values_json: Value::Object(values).to_string(), ..Default::default() }
}

#[derive(Debug, Deserialize)]
pub struct Import {
    rows: Vec<Value>,
}

/// Rows that are there already get the cells sent, the others are made; columns are made for cells that have none.
pub async fn import(State(state): State<AppState>, Path(table_id): Path<String>, Json(import): Json<Import>) -> ApiResult<Json<Value>> {
    let written = state.import_rows(&table_id, import.rows).await?;
    Ok(Json(json!({ "upserted": written })))
}

pub async fn delete(State(state): State<AppState>, Path((table_id, row_id)): Path<(String, String)>) -> ApiResult<StatusCode> {
    state.apply(Payload::DeleteRow(DeleteRowOp { table_id, row_id })).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
pub struct NewValue {
    col_id: String,
    value: Value,
}

pub async fn patch_cell(State(state): State<AppState>, Path((table_id, row_id)): Path<(String, String)>, Json(new): Json<NewValue>) -> ApiResult<StatusCode> {
    state.apply(cell(&table_id, &row_id, &new.col_id, new.value)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_row_is_named_by_its_name_or_its_title() {
        let made = |row: &str| -> Value {
            let op = making("tasks".into(), serde_json::from_str(row).unwrap());
            assert_eq!((op.table_id.as_str(), op.row_id.as_str()), ("tasks", "r1"));
            serde_json::from_str(&op.values_json).unwrap()
        };
        assert_eq!(made(r#"{"id":"r1","title":"Milk","values":{"due":5}}"#), json!({ "full_name": "Milk", "due": 5 }));
        assert_eq!(made(r#"{"id":"r1","full_name":"Buy milk","title":"Milk","values":null}"#), json!({ "full_name": "Buy milk" }));
        assert_eq!(made(r#"{"id":"r1","when_created":"2026-12-01T10:00:00+02:00"}"#), json!({ "when_created": "2026-12-01T08:00:00+00:00" }));
    }
}
