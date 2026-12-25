//! The classes: read, made, and put under others.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use sync_model::proto::client_op::Payload;
use sync_model::proto::{CreateRowClassOp, SetManyToManyOp};

use crate::app_state::AppState;
use crate::error::ApiResult;
use crate::row_class::RowClass;

pub async fn list(State(state): State<AppState>, Path(table_id): Path<String>) -> ApiResult<Json<Vec<RowClass>>> {
    Ok(Json(state.reading_of(&[&table_id]).await?.row_classes(&table_id).await?))
}

#[derive(Debug, Deserialize)]
pub struct NewClass {
    id: String,
    name: String,
    color: Option<String>,
}

pub async fn create(State(state): State<AppState>, Path(table_id): Path<String>, Json(new): Json<NewClass>) -> ApiResult<(StatusCode, Json<RowClass>)> {
    let operation = CreateRowClassOp { id: new.id, table_id, name: new.name, color: new.color.unwrap_or_default() };
    Ok((StatusCode::CREATED, Json(state.apply_and_read(Payload::CreateRowClass(operation)).await?)))
}

#[derive(Debug, Deserialize)]
pub struct Superclasses {
    superclass_ids: Vec<String>,
}

/// What a class inherits from: these, and nothing else.
pub async fn set_superclasses(
    State(state): State<AppState>,
    Path((table_id, class_id)): Path<(String, String)>,
    Json(new): Json<Superclasses>,
) -> ApiResult<StatusCode> {
    let operation = SetManyToManyOp { table_id, row_id: class_id, field_id: "superclasses".to_string(), item_ids: new.superclass_ids };
    state.apply(Payload::SetManyToMany(operation)).await?;
    Ok(StatusCode::NO_CONTENT)
}
