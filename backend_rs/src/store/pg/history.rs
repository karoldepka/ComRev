//! The edit history: applied edits from the operations log, by table, node, cell or user, newest first.

use super::*;
use crate::store::{HistoryEntry, HistoryPage, HistoryQuery, NodeSummary};

/// Ops that are bookkeeping, not someone's edit (store repairs, sign-in records).
const NOT_EDITS: &[&str] = &["rows.batch_reconcile", "user.upsert"];

impl PgStore {
    pub(super) async fn read_edit_history(&self, query: &HistoryQuery) -> Result<HistoryPage> {
        let started = std::time::Instant::now();
        // An import's payload holds every row: the history shows how many instead.
        let mut qb = QueryBuilder::new(
            "SELECT id, op, when_created AS when, who_created AS who, table_id, row_id, column_id, node_ids,
                    CASE WHEN op LIKE 'rows.batch%'
                         THEN (payload - 'rows') || jsonb_build_object('row_count', jsonb_array_length(COALESCE(payload->'rows', '[]'::jsonb)))
                         ELSE payload END AS payload
               FROM operations_log
              WHERE applied_at IS NOT NULL AND op <> ALL(",
        );
        qb.push_bind(NOT_EDITS.iter().map(|op| op.to_string()).collect::<Vec<_>>()).push(")");
        match (&query.row_id, &query.column_id) {
            (Some(row_id), Some(column_id)) => {
                qb.push(" AND row_id = ").push_bind(row_id).push(" AND column_id = ").push_bind(column_id);
            }
            (Some(row_id), None) => {
                qb.push(" AND node_ids @> ARRAY[").push_bind(row_id).push("]::text[]");
            }
            _ => {
                if let Some(table_ids) = &query.table_ids {
                    qb.push(" AND table_id = ANY(").push_bind(table_ids).push(")");
                }
            }
        }
        if let Some(who) = &query.who {
            qb.push(" AND who_created = ").push_bind(who);
        }
        if let Some(before) = query.before {
            qb.push(" AND when_created < ").push_bind(before);
        }
        qb.push(" ORDER BY when_created DESC, id DESC LIMIT ").push_bind(query.limit.clamp(1, 500));
        let entries: Vec<HistoryEntry> = qb.build_query_as().fetch_all(&self.pool).await?;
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
