//! The log every database keeps of the operations done in it: who did what, when, on which device. People read it as the
//! history. After a crash it says what may not have been done (`replay`), and between two databases which of them knows
//! something later (`latest_change`).

mod replay;

use std::time::Duration;

use anyhow::Result;
use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;
use sync_model::history::edit_targets;
use sync_model::service::{current_actor, current_edit_clock};

use crate::store::{LoggedChange, LoggedItem, PendingOperation};

pub use replay::{replay_pending, Replayed};

/// Logs an operation as not done yet, with who does it (the signed-in user, and the device) and what it touches
/// (`edit_targets`). One that is logged already stays as it is.
pub async fn begin(pool: &PgPool, id: &str, operation: &str, payload: Value) {
    let targets = edit_targets(operation, &payload);
    let hlc = Some(current_edit_clock()).filter(|clock| !clock.is_empty());
    let result = sqlx::query(
        "INSERT INTO operations_log (id, op, payload, who_created, table_id, row_id, column_id, node_ids, device_id, hlc, targets_filled)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true)
         ON CONFLICT (id) DO NOTHING",
    )
    .bind(id)
    .bind(operation)
    .bind(payload)
    .bind(current_actor().map(|actor| actor.user_id))
    .bind(targets.table_id)
    .bind(targets.row_id)
    .bind(targets.column_id)
    .bind(targets.node_ids)
    .bind(hlc.as_deref().and_then(sync_model::hlc::device))
    .bind(&hlc)
    .execute(pool)
    .await;
    if let Err(e) = result {
        tracing::warn!("operations log: {operation} {id} could not be logged: {e}");
    }
}

/// It is done. (Also one that was given up before: it was sent again, and now it works.)
pub async fn mark_applied(pool: &PgPool, id: &str) {
    let marked = "UPDATE operations_log SET applied_at = NOW(), skipped_at = NULL, skip_reason = NULL WHERE id = $1 AND applied_at IS NULL";
    if let Err(e) = sqlx::query(marked).bind(id).execute(pool).await {
        tracing::warn!("operations log: {id} could not be marked as applied: {e}");
    }
}

/// It can never be done as it is (its data is refused, say): kept with the reason, and not tried again.
pub async fn mark_skipped(pool: &PgPool, id: &str, reason: &str) {
    let marked = "UPDATE operations_log SET skipped_at = NOW(), skip_reason = $2 WHERE id = $1 AND applied_at IS NULL";
    if let Err(e) = sqlx::query(marked).bind(id).bind(reason).execute(pool).await {
        tracing::warn!("operations log: {id} could not be marked as skipped: {e}");
    }
}

/// The operations not known to be done, in the order they were logged, but for those logged less than `settled` ago.
pub async fn pending(pool: &PgPool, settled: Duration) -> Result<Vec<PendingOperation>> {
    let entries: Vec<(String, String, Value, DateTime<Utc>, Option<String>)> = sqlx::query_as(
        "SELECT id, op, payload, when_created, who_created FROM operations_log
          WHERE applied_at IS NULL AND skipped_at IS NULL AND when_created <= NOW() - make_interval(secs => $1) ORDER BY seq",
    )
    .bind(settled.as_secs_f64())
    .fetch_all(pool)
    .await?;
    let pending = entries.into_iter().map(|(id, operation, payload, when_created, who_created)| PendingOperation {
        id,
        operation,
        payload,
        when_created,
        who_created,
    });
    Ok(pending.collect())
}

/// The latest operation on `item` that was not given up.
pub async fn latest_change(pool: &PgPool, item: &LoggedItem) -> Result<Option<LoggedChange>> {
    // First found, then sorted: to look for one that is not there, going back in time, would read the whole log.
    let latest: Option<(bool, DateTime<Utc>)> = sqlx::query_as(
        "WITH changes AS MATERIALIZED (
           SELECT seq, op, when_created FROM operations_log WHERE op = ANY($1) AND payload @> $2 AND skipped_at IS NULL
         )
         SELECT op = $3, when_created FROM changes ORDER BY seq DESC LIMIT 1",
    )
    .bind(item.operations)
    .bind(&item.named)
    .bind(item.removal)
    .fetch_optional(pool)
    .await?;
    Ok(latest.map(|(is_removal, when)| LoggedChange { is_removal, when }))
}

/// Entries per backfill batch.
const BACKFILL_BATCH: i64 = 200;
/// Tries per batch before the backfill stops (it resumes at the next start).
const BACKFILL_TRIES: u32 = 3;

/// Fills in what each entry logged before targets were recorded touched (`edit_targets`), so the history views
/// list old edits too (their author stays unknown). In batches, in the background; each entry once.
pub async fn backfill_edit_targets(pool: PgPool) {
    let started = std::time::Instant::now();
    let mut filled = 0;
    let mut failures = 0;
    loop {
        // An import's payload holds whole rows: only their ids are needed.
        let batch: Vec<(String, String, Value)> = match sqlx::query_as(
            "SELECT id, op,
                    CASE WHEN op LIKE 'rows.batch%'
                         THEN jsonb_build_object('table_id', payload->'table_id', 'rows',
                                (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', row_value->'id')), '[]'::jsonb)
                                   FROM jsonb_array_elements(COALESCE(payload->'rows', '[]'::jsonb)) AS row_value))
                         ELSE payload END
               FROM operations_log WHERE NOT targets_filled ORDER BY seq LIMIT $1",
        )
        .bind(BACKFILL_BATCH)
        .fetch_all(&pool)
        .await
        {
            Ok(batch) => batch,
            Err(e) => {
                failures += 1;
                tracing::warn!("ops_log backfill: reading entries failed (try {failures}/{BACKFILL_TRIES}) after {filled} filled: {e}");
                if failures >= BACKFILL_TRIES {
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_secs(5 * u64::from(failures))).await;
                continue;
            }
        };
        if batch.is_empty() {
            break;
        }
        let targets: Vec<Value> = batch
            .iter()
            .map(|(id, op, payload)| {
                let targets = edit_targets(op, payload);
                serde_json::json!({
                    "id": id, "table_id": targets.table_id, "row_id": targets.row_id,
                    "column_id": targets.column_id, "node_ids": targets.node_ids,
                })
            })
            .collect();
        let updated = sqlx::query(
            "UPDATE operations_log AS o
                SET table_id = t.table_id, row_id = t.row_id, column_id = t.column_id,
                    node_ids = ARRAY(SELECT jsonb_array_elements_text(t.node_ids)), targets_filled = true
               FROM jsonb_to_recordset($1) AS t(id text, table_id text, row_id text, column_id text, node_ids jsonb)
              WHERE o.id = t.id",
        )
        .bind(Value::Array(targets))
        .execute(&pool)
        .await;
        match updated {
            Ok(result) => filled += result.rows_affected(),
            Err(e) => {
                tracing::warn!("ops_log backfill: writing targets failed after {filled} filled: {e}");
                return;
            }
        }
    }
    if filled > 0 {
        tracing::info!("ops_log backfill: targets of {filled} older entries filled in {}ms", started.elapsed().as_millis());
    }
}
