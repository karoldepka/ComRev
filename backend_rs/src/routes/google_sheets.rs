//! How a table gets into its Google Sheet, for the dialog where it is linked. (Linking and unlinking is writing the
//! table's setting `google_sheet`, like any other change.)

use axum::extract::{Path, State};
use axum::Json;

use crate::app_state::AppState;
use crate::error::ApiResult;
use crate::google_sheets::SheetAnswer;

/// `GET /tables/:table_id/google-sheet`
pub async fn status(State(state): State<AppState>, Path(table_id): Path<String>) -> ApiResult<Json<SheetAnswer>> {
    Ok(Json(state.google_sheets_of(&table_id).await?.answer(&table_id)))
}

/// `POST /tables/:table_id/google-sheet`: writes it now, without waiting for a change or for the next try.
pub async fn sync_now(State(state): State<AppState>, Path(table_id): Path<String>) -> ApiResult<Json<SheetAnswer>> {
    let google_sheets = state.google_sheets_of(&table_id).await?;
    google_sheets.write_soon(&table_id);
    Ok(Json(google_sheets.answer(&table_id)))
}
