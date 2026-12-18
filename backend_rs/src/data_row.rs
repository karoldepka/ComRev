use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use serde::Deserialize;
use std::{collections::HashMap, sync::Arc};

use crate::{error::db_err, store::DataStore};

// ─── App state ────────────────────────────────────────────────────────────────

#[derive(Clone)]
pub struct AppState {
    pub store: Arc<dyn DataStore>,
    pub event_tx: crate::sync_service::EventTx,
}

// ─── Error wrapper ────────────────────────────────────────────────────────────

pub struct ApiError(anyhow::Error);

impl IntoResponse for ApiError {
    fn into_response(self) -> axum::response::Response {
        tracing::error!("{}", self.0);
        (StatusCode::INTERNAL_SERVER_ERROR, self.0.to_string()).into_response()
    }
}

impl<E: Into<anyhow::Error>> From<E> for ApiError {
    fn from(e: E) -> Self {
        Self(e.into())
    }
}

// ─── Handler ──────────────────────────────────────────────────────────────────

pub async fn list_data_rows(
    _state: State<AppState>,
    _raw: Query<HashMap<String, String>>,
) -> Result<Json<crate::types::PagedResponse>, ApiError> {
    // Legacy route — callers must migrate to /tables/:table_id/data-rows.
    Err(ApiError(anyhow::anyhow!(
        "Use /tables/:table_id/data-rows — table_id is required"
    )))
}

pub async fn list_data_rows_for_table(
    State(state): State<AppState>,
    Path(table_id): Path<String>,
    Query(raw): Query<HashMap<String, String>>,
) -> Result<Json<crate::types::PagedResponse>, ApiError> {
    let mut params = crate::types::RowQuery::from_map(&raw);
    params.readable_by = Some(crate::sharing::request_principals());
    tracing::debug!(%table_id, ?raw, "list rows requested");
    let page = state.store.list_data_rows(&table_id, &params).await?;
    tracing::info!(
        total = page.total,
        page = page.page,
        per_page = page.per_page,
        "list rows completed"
    );
    Ok(Json(page))
}

// ─── Handlers ─────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct CreateRowBody {
    pub id: String,
    pub full_name: Option<String>,
    pub title: Option<String>,
    /// Initial cell values; `full_name`/`title` name the row, `when_created` is when the user created it
    /// (clients queue creations offline), every other key is written as a cell (e.g. `position`).
    pub values: Option<serde_json::Value>,
    pub who_created: Option<String>,
    pub when_created: Option<chrono::DateTime<chrono::Utc>>,
}

/// `values` keys that describe the new row itself rather than cells to write.
const CREATE_ROW_META_KEYS: &[&str] = &["id", "full_name", "title", "when_created", "who_created", "when_last_modified"];

/// Create a row with its initial values (shared by REST and the sync queue): `values.full_name` (or
/// `title`) names it, `values.when_created` is when the user created it, every other key is written as a cell.
pub async fn create_row_with_values(
    store: &Arc<dyn DataStore>,
    table_id: &str,
    row_id: &str,
    full_name: Option<&str>,
    who_created: Option<&str>,
    when_created: Option<chrono::DateTime<chrono::Utc>>,
    values: Option<&serde_json::Map<String, serde_json::Value>>,
) -> anyhow::Result<serde_json::Value> {
    let text = |key: &str| values.and_then(|values| values.get(key)).and_then(|v| v.as_str());
    let when_created = when_created.or_else(|| {
        text("when_created")
            .and_then(|ts| chrono::DateTime::parse_from_rfc3339(ts).ok())
            .map(|ts| ts.with_timezone(&chrono::Utc))
    });
    let full_name = full_name.or_else(|| text("full_name")).or_else(|| text("title"));
    let mut row = store.create_row_at(table_id, row_id, full_name, who_created, when_created).await?;
    for (col_id, value) in values.into_iter().flatten() {
        // A value the new row has already (its view's class, usually) needs no write of its own.
        // Effective classes are worked out by the store from the classes (a copied node may carry the old ones).
        if CREATE_ROW_META_KEYS.contains(&col_id.as_str()) || col_id == crate::store::EFFECTIVE_CLASSES || row.get(col_id) == Some(value) {
            continue;
        }
        store.patch_row_value(table_id, row_id, col_id, value.clone()).await?;
        if let Some(fields) = row.as_object_mut() {
            fields.insert(col_id.clone(), value.clone());
        }
    }
    Ok(row)
}

pub async fn create_row(
    State(state): State<AppState>,
    Path(table_id): Path<String>,
    Json(body): Json<CreateRowBody>,
) -> Result<(StatusCode, axum::Json<serde_json::Value>), (StatusCode, String)> {
    let row = create_row_with_values(
        &state.store,
        &table_id,
        &body.id,
        body.full_name.as_deref().or(body.title.as_deref()),
        body.who_created.as_deref(),
        body.when_created,
        body.values.as_ref().and_then(|values| values.as_object()),
    )
    .await
    .map_err(|e| db_err("row.create", e))?;
    Ok((StatusCode::CREATED, axum::Json(row)))
}

#[derive(Deserialize)]
pub struct BatchUpsertRowsBody {
    pub rows: Vec<serde_json::Value>,
}

pub async fn batch_upsert_rows(
    State(state): State<AppState>,
    Path(table_id): Path<String>,
    Json(body): Json<BatchUpsertRowsBody>,
) -> Result<(StatusCode, Json<serde_json::Value>), (StatusCode, String)> {
    let count = state
        .store
        .upsert_rows_batch(&table_id, &body.rows)
        .await
        .map_err(|e| db_err("rows_batch", e))?;
    Ok((
        StatusCode::OK,
        Json(serde_json::json!({ "upserted": count })),
    ))
}

#[derive(Deserialize)]
pub struct PatchCellValueBody {
    pub col_id: String,
    pub value: serde_json::Value,
}

pub async fn delete_row(
    State(state): State<AppState>,
    Path((table_id, row_id)): Path<(String, String)>,
) -> Result<StatusCode, (StatusCode, String)> {
    tracing::info!(%table_id, %row_id, "delete row requested");
    state
        .store
        .delete_row(&table_id, &row_id)
        .await
        .map_err(|e| db_err("row.delete", e))?;
    let _ = state.event_tx.send(crate::sync_service::row_deleted_event(&table_id, &row_id));
    Ok(StatusCode::NO_CONTENT)
}

pub async fn patch_cell_value(
    State(state): State<AppState>,
    Path((table_id, row_id)): Path<(String, String)>,
    Json(body): Json<PatchCellValueBody>,
) -> Result<StatusCode, (StatusCode, String)> {
    tracing::info!(%table_id, %row_id, col_id = %body.col_id, "patch cell value requested");
    let value_json = body.value.to_string();
    state
        .store
        .patch_row_value(&table_id, &row_id, &body.col_id, body.value)
        .await
        .map_err(|e| db_err("row.patch", e))?;
    let _ = state.event_tx.send(
        crate::sync_service::cell_value_event(&table_id, &row_id, &body.col_id, value_json),
    );
    tracing::debug!(%table_id, %row_id, col_id = %body.col_id, "patch cell value completed");
    Ok(StatusCode::NO_CONTENT)
}
