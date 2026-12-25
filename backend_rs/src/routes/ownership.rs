//! Taking over what nobody owns, with the link the server made (see crate::ownership).

use axum::extract::State;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::app_state::AppState;
use crate::error::ApiResult;

#[derive(Deserialize)]
pub struct Taking {
    code: String,
    /// Tables and nodes that stay open to anyone with their link.
    #[serde(default)]
    open_ids: Vec<String>,
}

/// `POST /ownership`
pub async fn take_over(State(state): State<AppState>, Json(taking): Json<Taking>) -> ApiResult<Json<Value>> {
    let owned = state.take_over(&taking.code, taking.open_ids).await?;
    Ok(Json(json!({ "owned": owned })))
}
