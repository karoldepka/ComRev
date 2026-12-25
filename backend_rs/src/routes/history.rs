//! What was edited, and what was used last.

use axum::extract::{Path, Query, State};
use axum::Json;
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Deserialize;

use super::given;
use crate::app_state::AppState;
use crate::error::ApiResult;
use crate::reading::{History, HistoryOf};
use crate::store::RecentNode;

const RECENT_NODES: usize = 20;
const MOST_RECENT_NODES: usize = 100;

#[derive(Debug, Default, Deserialize)]
pub struct HistoryParams {
    /// Of one node (with `column_id`: of one cell).
    row_id: Option<String>,
    column_id: Option<String>,
    /// Only this user's edits.
    who: Option<String>,
    /// For the next, older page: `next_before` of the one before.
    before: Option<DateTime<Utc>>,
}

impl HistoryParams {
    fn of(self, table_id: Option<String>) -> HistoryOf {
        HistoryOf {
            table_id,
            row_id: given(self.row_id),
            column_id: given(self.column_id),
            who: given(self.who),
            // As the entries write their time.
            before: self.before.map(|time| time.to_rfc3339_opts(SecondsFormat::Micros, true)),
        }
    }
}

/// `GET /tables/:table_id/history`: of a table, a node or a cell.
pub async fn of_table(State(state): State<AppState>, Path(table_id): Path<String>, Query(params): Query<HistoryParams>) -> ApiResult<Json<History>> {
    let reading = state.reading_of(&[&table_id, params.row_id.as_deref().unwrap_or_default()]).await?;
    Ok(Json(reading.history(params.of(Some(table_id))).await?))
}

/// `GET /history`: of everything its reader may edit (with `who`: one person's).
pub async fn everywhere(State(state): State<AppState>, Query(params): Query<HistoryParams>) -> ApiResult<Json<History>> {
    Ok(Json(state.reading().await?.history(HistoryOf { row_id: None, column_id: None, ..params.of(None) }).await?))
}

#[derive(Debug, Default, Deserialize)]
pub struct RecentParams {
    /// Only what was used in this table.
    table_id: Option<String>,
    limit: Option<usize>,
}

/// `GET /recently-used`: the nodes its reader opened or edited last, the latest first.
pub async fn recently_used(State(state): State<AppState>, Query(params): Query<RecentParams>) -> ApiResult<Json<Vec<RecentNode>>> {
    let limit = params.limit.unwrap_or(RECENT_NODES).clamp(1, MOST_RECENT_NODES);
    Ok(Json(state.reading().await?.recently_used(given(params.table_id), limit).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_left_empty_is_not_asked_for() {
        let params = HistoryParams { row_id: Some("n1".into()), column_id: Some(String::new()), before: "2026-12-24T10:00:00.5+01:00".parse().ok(), ..Default::default() };
        let of = params.of(Some("tasks".into()));
        assert_eq!((of.row_id.as_deref(), of.column_id, of.who), (Some("n1"), None, None));
        assert_eq!(of.before.as_deref(), Some("2026-12-24T09:00:00.500000Z"));
    }
}
