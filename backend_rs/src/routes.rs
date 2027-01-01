//! The REST interface: lists to read, files, what the server fetches for the app, and changes by programs. (The app sends
//! its own changes over gRPC, see `sync_backend`.) Whoever a request comes from (`auth`) reads and changes only what they
//! may: every handler goes through `AppState`, which asks.

mod classes;
mod columns;
mod files;
mod google_sheets;
mod history;
mod ownership;
mod rows;
mod sharing;
mod tables;

use std::time::Duration;

use axum::extract::{DefaultBodyLimit, Request, State};
use axum::middleware::{from_fn, from_fn_with_state};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use serde_json::{json, Value};
use sync_model::proto::client_op::Payload;
use sync_model::proto::PatchCellOp;
use tower_http::cors::{AllowHeaders, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::app_state::AppState;
use crate::auth::{self, Auth};
use crate::error::ApiResult;
use crate::file::MAX_FILE_BYTES;
use crate::{ai_fill_classes, url_preview, voicebox, web_tools, write_errors};

/// The most an import may send at once.
const MAX_IMPORT_BYTES: usize = 32 * 1024 * 1024;

pub fn router(state: AppState, auth: Auth) -> Router {
    Router::new()
        .route("/", get(root))
        .route("/health", get(health))
        .merge(tables_and_rows())
        .merge(files_and_tools())
        .route("/history", get(history::everywhere))
        .route("/recently-used", get(history::recently_used))
        .route("/sharing", get(sharing::who_has_access))
        .route("/ownership", post(ownership::take_over))
        .route("/NUKE__USER_DATA", delete(nuke_user_data))
        .route("/NUKE__DB", delete(nuke_db))
        .with_state(state)
        .layer(from_fn(write_errors::middleware))
        .layer(from_fn_with_state(auth, auth::rest_middleware))
        .layer(TraceLayer::new_for_http().make_span_with(span_of))
        .layer(from_any_site())
}

/// Pages of any site may ask (who they are is in the request, not in a cookie). Browsers remember for a while that they
/// may, instead of asking before each request.
pub fn from_any_site() -> CorsLayer {
    CorsLayer::permissive().allow_headers(AllowHeaders::mirror_request()).max_age(Duration::from_secs(2 * 3600))
}

fn tables_and_rows() -> Router<AppState> {
    Router::new()
        .route("/tables", get(tables::list).post(tables::create))
        .route("/tables/:table_id", get(tables::open).patch(tables::patch).delete(tables::delete))
        .route("/tables/:table_id/data-rows", get(rows::list))
        .route("/tables/:table_id/rows", post(rows::create))
        .route("/tables/:table_id/rows/batch-upsert", post(rows::import).layer(DefaultBodyLimit::max(MAX_IMPORT_BYTES)))
        .route("/tables/:table_id/rows/:row_id", delete(rows::delete))
        .route("/tables/:table_id/rows/:row_id/values", patch(rows::patch_cell))
        .route("/tables/:table_id/custom-columns", get(columns::list).post(columns::create))
        .route("/tables/:table_id/custom-columns/:column_id", patch(columns::patch))
        .route("/tables/:table_id/row-classes", get(classes::list).post(classes::create))
        .route("/tables/:table_id/row-classes/:class_id/superclasses", put(classes::set_superclasses))
        .route("/tables/:table_id/ai-fill-classes-stream", post(ai_fill_classes::fill))
        .route("/tables/:table_id/history", get(history::of_table))
        .route("/tables/:table_id/google-sheet", get(google_sheets::status).post(google_sheets::sync_now))
        .route("/hidden-columns", get(columns::hidden))
}

fn files_and_tools() -> Router<AppState> {
    Router::new()
        .route("/files/:id", get(files::get).put(files::put).layer(DefaultBodyLimit::max(MAX_FILE_BYTES)))
        .route("/files/:id/from-url", put(files::put_from_url))
        .route("/voicebox/render", post(voicebox::render))
        .route("/url-preview", get(url_preview::get))
        .route("/web-search", get(web_tools::search))
        .route("/page-text", get(web_tools::page_text))
}

/// What the log says of a request: its path only, as the rest of the address may hold what people look for.
fn span_of(request: &Request) -> tracing::Span {
    tracing::info_span!("request", method = %request.method(), path = request.uri().path())
}

/// One cell written: of a row, or of a table or column (their settings are cells too).
fn cell(table_id: &str, row_id: &str, column_id: &str, value: Value) -> Payload {
    Payload::PatchCell(PatchCellOp {
        table_id: table_id.to_string(),
        row_id: row_id.to_string(),
        col_id: column_id.to_string(),
        value_json: value.to_string(),
        ..Default::default()
    })
}

/// A parameter left empty is one not given.
fn given(text: Option<String>) -> Option<String> {
    text.filter(|text| !text.is_empty())
}

/// The root has no UI (the app is served elsewhere): it says what this is instead of a bare 404.
async fn root() -> Json<Value> {
    Json(json!({ "service": "structable backend", "status": "ok", "health": "/health", "tables": "/tables" }))
}

async fn health() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}

async fn nuke_user_data(State(state): State<AppState>) -> ApiResult<&'static str> {
    tracing::warn!("asked over HTTP to delete everything people entered");
    state.nuke_user_data().await?;
    Ok("everything people entered is deleted")
}

async fn nuke_db(State(state): State<AppState>) -> ApiResult<&'static str> {
    tracing::warn!("asked over HTTP to delete the whole database");
    state.nuke_db().await?;
    Ok("the whole database is deleted and made anew")
}
