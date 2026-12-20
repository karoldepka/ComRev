use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::{data_row::AppState, error::db_err};

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct Table {
    pub id: String,
    pub title: String,
    pub tagline: Option<String>,
    pub description: Option<String>,
    pub who_created: Option<String>,
    pub when_created: DateTime<Utc>,
    pub who_last_modified: Option<String>,
    pub when_last_modified: DateTime<Utc>,
    pub modify_count: i32,
    /// The classes whose nodes this table (a view) shows; by default the class with the table's id.
    #[sqlx(default)]
    pub class_ids: Option<Vec<String>>,
    /// View options, e.g. `{"child_class_ids": [...]}` (which classes may be children of its nodes).
    #[sqlx(default)]
    pub view_options: Option<serde_json::Value>,
}

/// Only user-editable fields; id and audit timestamps are server-managed.
#[derive(Debug, Deserialize)]
pub struct CreateTable {
    /// Client provides the nanoid so creation works offline.
    pub id: String,
    pub title: String,
    pub tagline: Option<String>,
    pub description: Option<String>,
    pub who_created: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PatchTable {
    pub title: Option<String>,
    pub tagline: Option<String>,
    pub description: Option<String>,
    pub who_last_modified: Option<String>,
}

/// Tables the caller can see (the whole table, or at least one node shared with them).
pub async fn list(State(state): State<AppState>) -> Result<Json<Vec<Table>>, (StatusCode, String)> {
    let tables = state.store.list_tables().await.map_err(|e| db_err("table", e))?;
    let readable = state
        .store
        .readable_table_ids(&crate::sharing::request_principals())
        .await
        .map_err(|e| db_err("table", e))?;
    Ok(Json(tables.into_iter().filter(|table| readable.contains(&table.id)).collect()))
}

pub async fn create(
    State(state): State<AppState>,
    Json(body): Json<CreateTable>,
) -> Result<(StatusCode, Json<Table>), (StatusCode, String)> {
    let t = state
        .store
        .create_table(
            &body.id,
            &body.title,
            body.tagline.as_deref(),
            body.description.as_deref(),
            body.who_created.as_deref(),
        )
        .await
        .map_err(|e| db_err("table", e))?;
    // Same rule as a table created through the queue: the creator owns it (signed out: everyone edits it).
    let actor = sync_model::service::current_actor();
    let grants = sync_model::service::creator_grants(
        &state,
        &crate::sharing::request_principals(),
        actor.as_ref(),
        sync_model::service::TABLES_REGISTRY,
        &body.id,
    )
    .await
    .map_err(|e| db_err("table", e))?;
    for grant in grants {
        state
            .store
            .set_node_grant(&grant.table_id, &grant.row_id, &grant.principal, Some(&grant.level))
            .await
            .map_err(|e| db_err("table", e))?;
    }
    Ok((StatusCode::CREATED, Json(t)))
}

pub async fn patch(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<PatchTable>,
) -> Result<Json<Table>, (StatusCode, String)> {
    let t = state
        .store
        .patch_table(
            &id,
            body.title.as_deref(),
            body.tagline.as_deref(),
            body.description.as_deref(),
            body.who_last_modified.as_deref(),
        )
        .await
        .map_err(|e| db_err("table", e))?;
    Ok(Json(t))
}

pub async fn delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, (StatusCode, String)> {
    state
        .store
        .delete_table(&id)
        .await
        .map_err(|e| db_err("table", e))?;
    Ok(StatusCode::NO_CONTENT)
}
