//! Edit history (REST): every applied edit is in the operations log with who made it, when, and what it
//! touched (`ops_log::edit_targets`). Views: one cell, one node, one table, and everything the reader can see
//! (optionally one person's edits), newest first, a page at a time.

use std::collections::HashMap;

use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sync_core::access::AccessLevel;
use sync_core::service::{current_actor, describe_node};

use crate::{
    data_row::AppState,
    error::db_err,
    sharing::{request_level, request_principals},
    store::{DataStore, HistoryEntry, HistoryQuery, NodeSummary},
};

/// Edits per page.
const PAGE_SIZE: i64 = 100;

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
        before: params.before,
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
    let query = HistoryQuery { table_ids: Some(table_ids), who: non_empty(&params.who), before: params.before, limit: PAGE_SIZE, ..Default::default() };
    read(store, &query).await.map(Json)
}

async fn read(store: &dyn DataStore, query: &HistoryQuery) -> Result<HistoryResponse, Refused> {
    let page = store.edit_history(query).await.map_err(|e| db_err("history", e))?;
    let mut user_ids: Vec<String> = page.entries.iter().filter_map(|entry| entry.who.clone()).collect();
    user_ids.sort();
    user_ids.dedup();
    let emails = store.user_emails(&user_ids).await.map_err(|e| db_err("history", e))?;
    let next_before = (page.entries.len() as i64 >= query.limit)
        .then(|| page.entries.last().map(|entry| entry.when.to_rfc3339_opts(chrono::SecondsFormat::Micros, true)))
        .flatten();
    let reader = current_actor().map(|actor| actor.user_id);
    let entries = page
        .entries
        .into_iter()
        .map(|entry| HistoryEntryView { who_email: entry.who.as_ref().and_then(|id| emails.get(id).cloned()), entry: redacted(entry, reader.as_deref()) })
        .collect();
    Ok(HistoryResponse { entries, nodes: page.nodes, next_before })
}

/// A private note or comment shows its text only to who wrote it and who it was shared with.
fn redacted(mut entry: HistoryEntry, reader: Option<&str>) -> HistoryEntry {
    let payload = &entry.payload;
    let private = entry.op.starts_with("remark.") && payload.get("is_private").and_then(|p| p.as_bool()).unwrap_or(false);
    let may_read = |reader: &str| {
        entry.who.as_deref() == Some(reader)
            || payload.get("user_ids_can_read").and_then(|ids| ids.as_array()).is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(reader)))
    };
    if private && !reader.is_some_and(may_read) {
        if let Some(payload) = entry.payload.as_object_mut() {
            payload.insert("body".into(), serde_json::Value::String("(private)".into()));
        }
    }
    entry
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn remark(who: &str, payload: serde_json::Value) -> HistoryEntry {
        HistoryEntry {
            id: "e1".into(),
            op: "remark.upsert".into(),
            when: Utc::now(),
            who: Some(who.into()),
            table_id: None,
            row_id: None,
            column_id: None,
            node_ids: vec![],
            payload,
        }
    }

    #[test]
    fn a_private_note_is_shown_only_to_its_author_and_readers() {
        let note = || remark("ana", json!({"body": "secret", "is_private": true, "user_ids_can_read": ["bo"]}));
        assert_eq!(redacted(note(), Some("ana")).payload["body"], "secret");
        assert_eq!(redacted(note(), Some("bo")).payload["body"], "secret");
        assert_eq!(redacted(note(), Some("cy")).payload["body"], "(private)");
        assert_eq!(redacted(note(), None).payload["body"], "(private)");
        let public = remark("ana", json!({"body": "hello", "is_private": false}));
        assert_eq!(redacted(public, Some("cy")).payload["body"], "hello");
    }
}
