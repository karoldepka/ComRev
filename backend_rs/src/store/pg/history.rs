//! The edit history: applied edits from the operations log, by table, node, cell or user, newest first.

use super::*;
use crate::store::{HistoryPage, NodeSummary, RecentNode};
use sync_model::history::{HistoryEntry, HistoryQuery, HistoryScope, UsedNode, UsesQuery, NODE_USES, NOT_EDITS, TABLES_OF_NO_NODES};

/// The latest uses looked through for the nodes in them: someone typing long in one cell uses one node all the while.
const USES_READ: i64 = 3000;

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

/// A list as a query takes it.
fn texts(list: &[&str]) -> Vec<String> {
    list.iter().map(|text| text.to_string()).collect()
}

/// A time as every log entry writes it (`HistoryEntry::when`).
fn log_time(when: chrono::DateTime<chrono::Utc>) -> String {
    when.to_rfc3339_opts(chrono::SecondsFormat::Micros, true)
}

impl From<LoggedEdit> for HistoryEntry {
    fn from(edit: LoggedEdit) -> Self {
        Self {
            id: edit.id,
            op: edit.op,
            when: log_time(edit.when_created),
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
        qb.push_bind(texts(NOT_EDITS)).push(")");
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

    /// The same rules as `UsesQuery`, as SQL (by `idx_ops_log_user_history`: one person's operations, latest first).
    pub(super) async fn read_recently_used(&self, query: &UsesQuery) -> Result<Vec<RecentNode>> {
        let started = std::time::Instant::now();
        let mut qb = QueryBuilder::new(
            "WITH uses AS (SELECT table_id, row_id, when_created FROM operations_log
              WHERE applied_at IS NOT NULL AND device_id IS NOT NULL AND row_id IS NOT NULL AND table_id IS NOT NULL AND op = ANY(",
        );
        qb.push_bind(texts(NODE_USES)).push(") AND table_id <> ALL(").push_bind(texts(TABLES_OF_NO_NODES)).push(")");
        match &query.who {
            Some(who) => qb.push(" AND who_created = ").push_bind(who),
            None => qb.push(" AND who_created IS NULL"),
        };
        if let Some(table_id) = &query.table_id {
            qb.push(" AND table_id = ").push_bind(table_id);
        }
        qb.push(" ORDER BY when_created DESC LIMIT ").push_bind(USES_READ);
        qb.push(format!(
            "), latest AS (SELECT DISTINCT ON (row_id) table_id, row_id, when_created FROM uses ORDER BY row_id, when_created DESC)
             SELECT latest.table_id, latest.row_id, latest.when_created, node.full_name, COALESCE(node.classes, '[]'::jsonb)
               FROM latest JOIN {} AS node ON node.id = latest.row_id AND node.when_deleted IS NULL
              ORDER BY latest.when_created DESC, latest.row_id DESC LIMIT ",
            user_table_ident(NODES_SCOPE)
        ));
        qb.push_bind(query.limit as i64);
        let found: Vec<(String, String, chrono::DateTime<chrono::Utc>, String, serde_json::Value)> =
            qb.build_query_as().fetch_all(&self.pool).await?;
        tracing::info!(nodes = found.len(), "recently used read in {}ms", started.elapsed().as_millis());
        Ok(found
            .into_iter()
            .map(|(table_id, row_id, when, full_name, classes)| RecentNode {
                used: UsedNode { row_id, table_id, when: log_time(when), deleted: false },
                node: NodeSummary { full_name, classes: serde_json::from_value(classes).unwrap_or_default() },
            })
            .collect())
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
