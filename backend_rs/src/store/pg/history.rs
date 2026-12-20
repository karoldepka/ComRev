//! The edit history: applied edits from the operations log, by table, node, cell or user, newest first.

use super::*;
use crate::store::{HistoryPage, NodeSummary};
use sync_model::history::{HistoryEntry, HistoryQuery, HistoryScope, NOT_EDITS};

/// A log entry as the database returns it.
#[derive(sqlx::FromRow)]
struct LoggedEdit {
    id: String,
    op: String,
    when_created: chrono::DateTime<chrono::Utc>,
    who_created: Option<String>,
    device_id: Option<String>,
    table_id: Option<String>,
    row_id: Option<String>,
    column_id: Option<String>,
    node_ids: Vec<String>,
    payload: serde_json::Value,
}

impl From<LoggedEdit> for HistoryEntry {
    fn from(edit: LoggedEdit) -> Self {
        Self {
            id: edit.id,
            op: edit.op,
            when: edit.when_created.to_rfc3339_opts(chrono::SecondsFormat::Micros, true),
            who: edit.who_created,
            device_id: edit.device_id,
            table_id: edit.table_id,
            row_id: edit.row_id,
            column_id: edit.column_id,
            node_ids: edit.node_ids,
            payload: edit.payload,
        }
    }
}

impl PgStore {
    pub(super) async fn read_edit_history(&self, query: &HistoryQuery) -> Result<HistoryPage> {
        let started = std::time::Instant::now();
        // An import's payload holds every row: the history shows how many instead.
        let mut qb = QueryBuilder::new(
            "SELECT id, op, when_created, who_created, device_id, table_id, row_id, column_id, node_ids,
                    CASE WHEN op LIKE 'rows.batch%'
                         THEN (payload - 'rows') || jsonb_build_object('row_count', jsonb_array_length(COALESCE(payload->'rows', '[]'::jsonb)))
                         ELSE payload END AS payload
               FROM operations_log
              WHERE applied_at IS NOT NULL AND op <> ALL(",
        );
        qb.push_bind(NOT_EDITS.iter().map(|op| op.to_string()).collect::<Vec<_>>()).push(")");
        // The same rules as HistoryQuery::matches, as SQL.
        match query.scope() {
            HistoryScope::Cell { row_id, column_id } => {
                qb.push(" AND row_id = ").push_bind(row_id).push(" AND column_id = ").push_bind(column_id);
            }
            HistoryScope::Node(row_id) => {
                qb.push(" AND node_ids @> ARRAY[").push_bind(row_id).push("]::text[]");
            }
            HistoryScope::Tables(table_ids) => {
                qb.push(" AND table_id = ANY(").push_bind(table_ids).push(")");
            }
            HistoryScope::Everything => {}
        }
        if let Some(who) = &query.who {
            qb.push(" AND who_created = ").push_bind(who);
        }
        if let Some(before) = &query.before {
            qb.push(" AND when_created < ").push_bind(before).push("::timestamptz");
        }
        qb.push(" ORDER BY when_created DESC, id DESC LIMIT ").push_bind(query.page_size());
        let edits: Vec<LoggedEdit> = qb.build_query_as().fetch_all(&self.pool).await?;
        let entries: Vec<HistoryEntry> = edits.into_iter().map(HistoryEntry::from).collect();
        let nodes = self.node_summaries(&entries).await?;
        tracing::info!(entries = entries.len(), "edit history read in {}ms", started.elapsed().as_millis());
        Ok(HistoryPage { entries, nodes })
    }

    /// The nodes the entries touch as they are now (deleted ones too: a history names what was deleted).
    async fn node_summaries(&self, entries: &[HistoryEntry]) -> Result<std::collections::HashMap<String, NodeSummary>> {
        let mut ids: Vec<&String> = entries.iter().flat_map(|entry| entry.node_ids.iter()).collect();
        ids.sort();
        ids.dedup();
        if ids.is_empty() {
            return Ok(Default::default());
        }
        let nodes: Vec<(String, String, serde_json::Value)> = sqlx::query_as(&format!(
            "SELECT id, full_name, COALESCE(classes, '[]'::jsonb) FROM {} WHERE id = ANY($1)",
            user_table_ident(NODES_SCOPE)
        ))
        .bind(ids)
        .fetch_all(&self.pool)
        .await?;
        Ok(nodes
            .into_iter()
            .map(|(id, full_name, classes)| {
                let classes = serde_json::from_value(classes).unwrap_or_default();
                (id, NodeSummary { full_name, classes })
            })
            .collect())
    }
}
