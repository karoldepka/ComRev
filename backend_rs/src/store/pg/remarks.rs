//! Notes and comments in Postgres.

use anyhow::Result;
use sqlx::types::Json;
use sqlx::{Postgres, Transaction};

use super::{actor_id, PgStore};
use crate::remark::Remark;

/// Every database lists a remark's targets in the same order.
const REMARK: &str = "SELECT jsonb_build_object(
    'id', id, 'body', body, 'kind', kind, 'is_private', is_private, 'user_ids_can_read', user_ids_can_read,
    'resolved_at', resolved_at, 'who_created', who_created, 'when_created', when_created,
    'targets', COALESCE((SELECT jsonb_agg(jsonb_build_object('row_id', row_id, 'column_id', column_id, 'table_id', table_id, 'quote', quote)
                                          ORDER BY row_id COLLATE \"C\", column_id COLLATE \"C\")
                         FROM remark_targets WHERE remark_id = remarks.id), '[]'::jsonb)) FROM remarks";

impl PgStore {
    pub(super) async fn read_remarks(&self) -> Result<Vec<Remark>> {
        let remarks: Vec<Json<Remark>> =
            sqlx::query_scalar(&format!("{REMARK} ORDER BY when_created, id COLLATE \"C\"")).fetch_all(&self.pool).await?;
        Ok(remarks.into_iter().map(|Json(remark)| remark).collect())
    }

    pub(super) async fn read_remark(&self, id: &str) -> Result<Option<Remark>> {
        let remark: Option<Json<Remark>> =
            sqlx::query_scalar(&format!("{REMARK} WHERE id = $1")).bind(id).fetch_optional(&self.pool).await?;
        Ok(remark.map(|Json(remark)| remark))
    }

    /// Stores a remark whole. Who made it, and when, stays as it was.
    pub(super) async fn write_remark(&self, remark: &Remark) -> Result<Remark> {
        let person = actor_id();
        let mut transaction = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO remarks AS known (id, body, kind, is_private, user_ids_can_read, resolved_at, who_created, when_created, who_last_modified)
             VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, NOW()), $9)
             ON CONFLICT (id) DO UPDATE
               SET body = EXCLUDED.body, kind = EXCLUDED.kind, is_private = EXCLUDED.is_private,
                   user_ids_can_read = EXCLUDED.user_ids_can_read, resolved_at = EXCLUDED.resolved_at,
                   who_last_modified = COALESCE(EXCLUDED.who_last_modified, known.who_last_modified),
                   when_last_modified = NOW(), modify_count = known.modify_count + 1",
        )
        .bind(&remark.id)
        .bind(&remark.body)
        .bind(&remark.kind)
        .bind(remark.is_private)
        .bind(&remark.user_ids_can_read)
        .bind(remark.resolved_at)
        .bind(remark.who_created.as_ref().or(person.as_ref()))
        .bind(remark.when_created)
        .bind(&person)
        .execute(&mut *transaction)
        .await?;
        set_targets(&mut transaction, remark).await?;
        let Json(stored) = sqlx::query_scalar::<_, Json<Remark>>(&format!("{REMARK} WHERE id = $1"))
            .bind(&remark.id)
            .fetch_one(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(stored)
    }
}

async fn set_targets(transaction: &mut Transaction<'_, Postgres>, remark: &Remark) -> Result<()> {
    sqlx::query("DELETE FROM remark_targets WHERE remark_id = $1").bind(&remark.id).execute(&mut **transaction).await?;
    // Nothing on conflict: the same remark saved twice at once (sent again while the first try is still on its way).
    sqlx::query(
        "INSERT INTO remark_targets (remark_id, row_id, column_id, table_id, quote)
         SELECT $1, row_id, column_id, table_id, quote
         FROM jsonb_to_recordset($2) AS target(row_id TEXT, column_id TEXT, table_id TEXT, quote TEXT)
         ON CONFLICT DO NOTHING",
    )
    .bind(&remark.id)
    .bind(Json(&remark.targets))
    .execute(&mut **transaction)
    .await?;
    Ok(())
}
