//! Edit history (REST): every applied edit is in the operations log with who made it, when, and what it
//! touched (rules shared with the devices: `sync_model::history`). Views: one cell, one node, one table, and everything the reader can see
//! (optionally one person's edits), newest first, a page at a time.

use std::collections::HashMap;

use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sync_model::access::AccessLevel;
use sync_model::history::{redacted, HistoryEntry, HistoryQuery, UsesQuery};
use sync_model::service::{current_actor, describe_node};

use crate::{
    data_row::AppState,
    error::db_err,
    sharing::{request_level, request_principals},
    store::{DataStore, NodeSummary, RecentNode},
};

/// Edits per page.
const PAGE_SIZE: i64 = 100;
/// Recently used nodes given when not told how many, and at most.
const RECENT_NODES: usize = 20;
const MAX_RECENT_NODES: usize = 100;

#[derive(Debug, Default, Deserialize)]
pub struct HistoryParams {
    /// A node's edits (with `column_id`: one cell's).
    pub row_id: Option<String>,
    pub column_id: Option<String>,
    /// Only this user's edits.
    pub who: Option<String>,
    /// The next (older) page: `next_before` of the previous one.
    pub before: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
pub struct HistoryEntryView {
    #[serde(flatten)]
    pub entry: HistoryEntry,
    pub who_email: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct HistoryResponse {
    pub entries: Vec<HistoryEntryView>,
    /// The nodes the entries touch, as they are now (name, classes).
    pub nodes: HashMap<String, NodeSummary>,
    /// Pass as `before` for older edits; None: this was the oldest page.
    pub next_before: Option<String>,
}

type Refused = (StatusCode, String);

impl HistoryParams {
    /// `before` as the entries write their time.
    fn before_text(&self) -> Option<String> {
        self.before.map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Micros, true))
    }
}

fn non_empty(value: &Option<String>) -> Option<String> {
    value.as_deref().filter(|text| !text.is_empty()).map(str::to_owned)
}

/// GET /tables/:table_id/history — the table's edits, or (row_id) a node's, or (row_id + column_id) a cell's.
pub async fn for_table(
    State(state): State<AppState>,
    Path(table_id): Path<String>,
    Query(params): Query<HistoryParams>,
) -> Result<Json<HistoryResponse>, Refused> {
    let store = &*state.store;
    let row_id = non_empty(&params.row_id);
    let level = request_level(store, &table_id, row_id.as_deref()).await.map_err(|e| db_err("history", e))?;
    if level < AccessLevel::View {
        return Err((StatusCode::FORBIDDEN, format!("not allowed: {} is not shared with you", describe_node(&table_id, row_id.as_deref()))));
    }
    let query = HistoryQuery {
        table_ids: Some(vec![table_id]),
        column_id: row_id.as_ref().and(non_empty(&params.column_id)),
        row_id,
        who: non_empty(&params.who),
        before: params.before_text(),
        limit: PAGE_SIZE,
    };
    read(store, &query).await.map(Json)
}

/// GET /history — edits in every table the reader can see whole (with `who`: one person's).
pub async fn everywhere(State(state): State<AppState>, Query(params): Query<HistoryParams>) -> Result<Json<HistoryResponse>, Refused> {
    let store = &*state.store;
    let mut table_ids = Vec::new();
    for table_id in store.readable_table_ids(&request_principals()).await.map_err(|e| db_err("history", e))? {
        // A table shared only in part: its other nodes' edits are not the reader's to see.
        if request_level(store, &table_id, None).await.map_err(|e| db_err("history", e))? >= AccessLevel::View {
            table_ids.push(table_id);
        }
    }
    let query = HistoryQuery { table_ids: Some(table_ids), who: non_empty(&params.who), before: params.before_text(), limit: PAGE_SIZE, ..Default::default() };
    read(store, &query).await.map(Json)
}

#[derive(Debug, Default, Deserialize)]
pub struct RecentParams {
    /// Only what was used in this table.
    pub table_id: Option<String>,
    pub limit: Option<usize>,
}

/// GET /recently-used — the nodes the reader opened or edited last, the latest first (signed out: what was done so).
/// Not those they have no access to any more.
pub async fn recently_used(State(state): State<AppState>, Query(params): Query<RecentParams>) -> Result<Json<Vec<RecentNode>>, Refused> {
    let store = &*state.store;
    let query = UsesQuery {
        who: current_actor().map(|actor| actor.user_id),
        table_id: non_empty(&params.table_id),
        limit: params.limit.unwrap_or(RECENT_NODES).clamp(1, MAX_RECENT_NODES),
    };
    let nodes = store.recently_used(&query).await.map_err(|e| db_err("recently_used", e))?;
    let levels = futures::future::join_all(nodes.iter().map(|node| request_level(store, &node.used.table_id, Some(&node.used.row_id)))).await;
    let mut readable = Vec::with_capacity(nodes.len());
    for (node, level) in nodes.into_iter().zip(levels) {
        if level.map_err(|e| db_err("recently_used", e))? >= AccessLevel::View {
            readable.push(node);
        }
    }
    Ok(Json(readable))
}

async fn read(store: &dyn DataStore, query: &HistoryQuery) -> Result<HistoryResponse, Refused> {
    let page = store.edit_history(query).await.map_err(|e| db_err("history", e))?;
    let mut user_ids: Vec<String> = page.entries.iter().filter_map(|entry| entry.who.clone()).collect();
    user_ids.sort();
    user_ids.dedup();
    let emails = store.user_emails(&user_ids).await.map_err(|e| db_err("history", e))?;
    let next_before = query.next_before(&page.entries);
    let reader = current_actor().map(|actor| actor.user_id);
    let entries = page
        .entries
        .into_iter()
        .map(|entry| HistoryEntryView { who_email: entry.who.as_ref().and_then(|id| emails.get(id).cloned()), entry: redacted(entry, reader.as_deref()) })
        .collect();
    Ok(HistoryResponse { entries, nodes: page.nodes, next_before })
}
