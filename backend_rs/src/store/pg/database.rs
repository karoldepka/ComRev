//! This database beside others: its log of operations, and taking over what another one knows.

use std::collections::HashMap;
use std::time::Duration;

use anyhow::Result;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde_json::Value;

use super::{merge, PgStore, BUILT_IN_FIELDS_SQL, ROW_POSITION_COL, TABLES_REGISTRY_ID};
use crate::ops_log;
use crate::store::{DatabaseStore, Grant, LoggedChange, LoggedItem, PendingOperation, RowSyncState};

#[async_trait]
impl DatabaseStore for PgStore {
    async fn begin_operation(&self, id: &str, operation: &str, payload: Value) {
        ops_log::begin(&self.pool, id, operation, payload).await;
    }

    async fn mark_applied(&self, id: &str) {
        ops_log::mark_applied(&self.pool, id).await;
    }

    async fn mark_skipped(&self, id: &str, reason: &str) {
        ops_log::mark_skipped(&self.pool, id, reason).await;
    }

    async fn pending_operations(&self, settled: Duration) -> Result<Vec<PendingOperation>> {
        ops_log::pending(&self.pool, settled).await
    }

    async fn latest_change(&self, item: &LoggedItem) -> Result<Option<LoggedChange>> {
        ops_log::latest_change(&self.pool, item).await
    }

    async fn reconcile_rows_batch(&self, table_id: &str, rows: &[Value]) -> Result<usize> {
        if rows.is_empty() {
            Ok(0)
        } else if table_id == TABLES_REGISTRY_ID {
            self.take_over_tables(rows).await
        } else {
            self.take_over_nodes(table_id, rows).await
        }
    }

    async fn row_sync_states(&self, table_id: &str, row_ids: &[String]) -> Result<HashMap<String, RowSyncState>> {
        if row_ids.is_empty() {
            Ok(HashMap::new())
        } else if table_id == TABLES_REGISTRY_ID {
            self.table_sync_states(row_ids).await
        } else {
            self.node_sync_states(row_ids).await
        }
    }

    async fn copy_grants(&self, grants: &[Grant]) -> Result<u64> {
        self.take_over_grants(grants).await
    }
}

/// A node with its cells' clocks: id, when deleted, when modified last, clocks, custom values, full name.
type NodeClocks = (String, Option<DateTime<Utc>>, Option<DateTime<Utc>>, Value, Value, Option<String>);

impl PgStore {
    async fn node_sync_states(&self, node_ids: &[String]) -> Result<HashMap<String, RowSyncState>> {
        let nodes: Vec<NodeClocks> =
            sqlx::query_as("SELECT id, when_deleted, when_last_modified, cell_hlc, custom_vals, full_name FROM nodes WHERE id = ANY($1)")
                .bind(node_ids)
                .fetch_all(&self.pool)
                .await?;
        Ok(nodes.into_iter().map(node_sync_state).collect())
    }

    async fn take_over_nodes(&self, table_id: &str, rows: &[Value]) -> Result<usize> {
        self.ensure_user_table(table_id).await?;
        self.make_columns_for(table_id, rows).await;
        let took: Vec<String> =
            sqlx::query_scalar(&take_over_sql()).bind(Value::Array(rows.to_vec())).fetch_all(&self.pool).await?;
        let row_ids: Vec<String> = rows.iter().filter_map(|row| row["id"].as_str().map(str::to_string)).collect();
        merge::reconcile_relation_assignments(&self.pool, table_id, &row_ids, rows).await?;
        tracing::info!(table_id, "take_over_nodes: {} of {} changed", took.len(), rows.len());
        Ok(took.len())
    }
}

/// Copies nodes as another database has them: creation metadata, relation fields and the manual-order key are columns,
/// not custom values. Cells are only overwritten by a copy that was modified later (and it keeps that time); fields it
/// lacks are left alone. When Created becomes the earliest one either database has, so both page the same rows alike.
fn take_over_sql() -> String {
    let newer = "(i.when_last_modified IS NOT NULL AND (t.when_last_modified IS NULL OR i.when_last_modified > t.when_last_modified))";
    format!(
        "WITH incoming AS (
           SELECT DISTINCT ON (row_id)
             COALESCE(r->>'id', r->>'github_id')        AS row_id,
             -- None when the row does not carry a name (a partial repair row): the stored name stays.
             COALESCE(NULLIF(r->>'full_name', ''), NULLIF(r->>'title', ''), NULLIF(r->>'name', '')) AS full_name,
             (r->>'when_created')::timestamptz           AS when_created,
             r->>'who_created'                           AS who_created,
             (r->>'when_last_modified')::timestamptz     AS when_last_modified,
             r->>'who_last_modified'                     AS who_last_modified,
             CASE WHEN jsonb_typeof(r->'classes') = 'array' THEN r->'classes' END           AS classes,
             CASE WHEN jsonb_typeof(r->'parent_child') = 'array' THEN r->'parent_child' END AS parent_child,
             NULLIF(r->>'{ROW_POSITION_COL}', '')        AS position,
             r ? '{ROW_POSITION_COL}'                    AS has_position,
             -- Physical columns and relation fields are not custom values.
             r - {BUILT_IN_FIELDS_SQL} AS custom_vals
           FROM jsonb_array_elements($1::jsonb) AS r
           WHERE COALESCE(r->>'id', r->>'github_id') IS NOT NULL
           ORDER BY row_id
         ),
         updated AS (
           UPDATE nodes AS t SET
             full_name          = CASE WHEN {newer} THEN COALESCE(NULLIF(i.full_name, ''), t.full_name) ELSE t.full_name END,
             custom_vals        = CASE WHEN {newer} THEN t.custom_vals || i.custom_vals ELSE t.custom_vals END,
             classes            = CASE WHEN {newer} THEN COALESCE(i.classes, t.classes) ELSE t.classes END,
             parent_child       = CASE WHEN {newer} THEN COALESCE(i.parent_child, t.parent_child) ELSE t.parent_child END,
             {ROW_POSITION_COL} = CASE WHEN {newer} AND i.has_position THEN i.position ELSE t.{ROW_POSITION_COL} END,
             who_last_modified  = CASE WHEN {newer} THEN COALESCE(i.who_last_modified, t.who_last_modified) ELSE t.who_last_modified END,
             when_last_modified = CASE WHEN {newer} THEN i.when_last_modified ELSE t.when_last_modified END,
             modify_count       = t.modify_count + CASE WHEN {newer} THEN 1 ELSE 0 END,
             when_created       = LEAST(t.when_created, COALESCE(i.when_created, t.when_created)),
             who_created        = CASE WHEN i.when_created < t.when_created THEN COALESCE(i.who_created, t.who_created)
                                       ELSE COALESCE(t.who_created, i.who_created) END
           FROM incoming AS i
           WHERE t.id = i.row_id AND ({newer} OR i.when_created < t.when_created)
           RETURNING t.id
         ),
         inserted AS (
           INSERT INTO nodes (id, full_name, custom_vals, classes, parent_child, {ROW_POSITION_COL},
                                when_created, who_created, when_last_modified, who_last_modified)
           SELECT row_id, COALESCE(full_name, ''), custom_vals, COALESCE(classes, '[]'::jsonb), COALESCE(parent_child, '[]'::jsonb),
                  position, COALESCE(when_created, NOW()), who_created, when_last_modified, who_last_modified
           FROM incoming AS i
           WHERE NOT EXISTS (SELECT 1 FROM nodes AS t WHERE t.id = i.row_id)
           ON CONFLICT (id) DO NOTHING
           RETURNING id
         )
         SELECT id FROM updated UNION ALL SELECT id FROM inserted"
    )
}

fn node_sync_state((id, when_deleted, when_last_modified, clocks, custom_vals, full_name): NodeClocks) -> (String, RowSyncState) {
    let clocks = clocks.as_object().into_iter().flatten();
    let cell_clocks: HashMap<String, String> = clocks.filter_map(|(column, clock)| Some((column.clone(), clock.as_str()?.to_string()))).collect();
    let value_of = |column: &String| match column.as_str() {
        "full_name" => Value::String(full_name.clone().unwrap_or_default()),
        _ => custom_vals.get(column).cloned().unwrap_or_default(),
    };
    let cell_values = cell_clocks.keys().map(|column| (column.clone(), value_of(column))).collect();
    (id, RowSyncState { when_deleted, when_last_modified, cell_clocks, cell_values })
}
