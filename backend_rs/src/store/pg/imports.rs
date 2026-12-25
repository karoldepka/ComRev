//! Rows that come many at once: an import, or a script that fetches them.

use std::time::Instant;

use anyhow::Result;
use serde_json::Value;

use super::{actor_id, add_class_to_nodes, AutoCreateColumnsStats, PgStore, BUILT_IN_FIELDS_SQL, COLUMNS_SCOPE, TABLES_REGISTRY_ID};
use crate::store::Refusal;

impl PgStore {
    /// Writes the rows into the table: those that are there get the new cells beside the ones they have.
    pub(super) async fn import_rows(&self, table_id: &str, rows: &[Value]) -> Result<usize> {
        if rows.is_empty() {
            return Ok(0);
        }
        if matches!(table_id, TABLES_REGISTRY_ID | COLUMNS_SCOPE) {
            return Err(Refusal(format!("{table_id} are made one by one, not in batches")).into());
        }
        self.ensure_user_table(table_id).await?;
        // Before the rows: the first import makes many indexes, and they are made sooner over a table without its rows.
        self.make_columns_for(table_id, rows).await;
        let started = Instant::now();
        let class_id = self.view_first_class(table_id).await?;
        let mut transaction = self.pool.begin().await?;
        let row_ids: Vec<String> =
            sqlx::query_scalar(&write_rows_sql()).bind(Value::Array(rows.to_vec())).bind(actor_id()).fetch_all(&mut *transaction).await?;
        // With the rows, or not at all: a row without its class is in no table.
        add_class_to_nodes(&mut transaction, &row_ids, &class_id).await?;
        transaction.commit().await?;
        tracing::info!(table_id, sent = rows.len(), written = row_ids.len(), "imported rows written in {}ms", started.elapsed().as_millis());
        Ok(row_ids.len())
    }

    /// A column for each field that has none yet. (Failing that, the values are stored all the same.)
    pub(super) async fn make_columns_for(&self, table_id: &str, rows: &[Value]) {
        let started = Instant::now();
        let mut stats = AutoCreateColumnsStats::default();
        let mut failed = 0;
        for row in rows {
            match self.auto_create_columns_from_row(table_id, row).await {
                Ok(of_row) => stats.add(of_row),
                Err(e) => {
                    failed += 1;
                    tracing::warn!(table_id, "columns for a row's fields could not be made: {e:#}");
                }
            }
        }
        tracing::info!(table_id, rows = rows.len(), failed, ?stats, "columns for the fields of rows made in {}ms", started.elapsed().as_millis());
    }
}

/// Rows of an import are told apart by their `id`, else their `github_id`.
fn write_rows_sql() -> String {
    format!(
        "WITH incoming AS (
           SELECT DISTINCT ON (row_id)
             COALESCE(r->>'id', r->>'github_id') AS row_id,
             COALESCE(NULLIF(r->>'full_name', ''), NULLIF(r->>'title', ''), NULLIF(r->>'name', ''), r->>'id', r->>'github_id') AS full_name,
             r - {BUILT_IN_FIELDS_SQL} AS custom_vals
           FROM jsonb_array_elements($1::jsonb) AS r
           WHERE COALESCE(r->>'id', r->>'github_id') IS NOT NULL
           ORDER BY row_id
         )
         INSERT INTO nodes AS known (id, full_name, custom_vals, when_created, when_last_modified, who_created, who_last_modified)
         SELECT row_id, full_name, custom_vals, NOW(), NOW(), $2, $2 FROM incoming
         ON CONFLICT (id) DO UPDATE SET
           full_name          = COALESCE(NULLIF(EXCLUDED.full_name, ''), known.full_name),
           custom_vals        = known.custom_vals || EXCLUDED.custom_vals,
           who_last_modified  = COALESCE(EXCLUDED.who_last_modified, known.who_last_modified),
           when_last_modified = NOW(),
           modify_count       = known.modify_count + 1
         RETURNING id"
    )
}
