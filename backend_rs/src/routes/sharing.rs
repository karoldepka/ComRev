//! Who has access, for the Share dialog. (Giving and taking it is an operation like any other change.)

use axum::extract::{Query, State};
use axum::Json;
use serde::Deserialize;

use super::given;
use crate::app_state::AppState;
use crate::error::ApiResult;
use crate::reading::WhoHasAccess;

#[derive(Debug, Deserialize)]
pub struct Shared {
    table_id: String,
    /// None: the whole table.
    row_id: Option<String>,
}

/// `GET /sharing?table_id=…&row_id=…`
pub async fn who_has_access(State(state): State<AppState>, Query(shared): Query<Shared>) -> ApiResult<Json<WhoHasAccess>> {
    let row_id = given(shared.row_id);
    let reading = state.reading_of(&[&shared.table_id, row_id.as_deref().unwrap_or_default()]).await?;
    Ok(Json(reading.who_has_access(&shared.table_id, row_id.as_deref()).await?))
}
