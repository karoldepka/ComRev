use crate::store::{DataStore, PendingOp};
use serde_json::Value;
use std::sync::Arc;

/// Insert a pending ops log entry (applied_at = NULL). Idempotent: ON CONFLICT DO NOTHING.
pub async fn begin(pool: &sqlx::PgPool, id: &str, op: &str, payload: Value, tx_id: Option<&str>) {
    let result = sqlx::query(
        "INSERT INTO operations_log (id, op, payload, tx_id, applied_at)
         VALUES ($1, $2, $3, $4, NULL)
         ON CONFLICT (id) DO NOTHING",
    )
    .bind(id)
    .bind(op)
    .bind(payload)
    .bind(tx_id)
    .execute(pool)
    .await;

    if let Err(e) = result {
        tracing::warn!("ops_log begin failed for op={op} id={id}: {e}");
    }
}

/// Return all ops log entries with applied_at IS NULL, ordered by seq (insertion order).
pub async fn pending(pool: &sqlx::PgPool) -> anyhow::Result<Vec<PendingOp>> {
    let rows = sqlx::query_as::<
        _,
        (
            Option<i64>,
            String,
            String,
            serde_json::Value,
            chrono::DateTime<chrono::Utc>,
            Option<String>,
            Option<String>,
        ),
    >(
        "SELECT seq, id, op, payload, \
         COALESCE(when_created, NOW()) AS when_created, \
         who_created, tx_id \
         FROM operations_log WHERE applied_at IS NULL AND skipped_at IS NULL ORDER BY seq NULLS LAST, id",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(
            |(seq, id, op, payload, when_created, who_created, tx_id)| PendingOp {
                seq,
                id,
                op,
                payload,
                when_created,
                who_created,
                tx_id,
            },
        )
        .collect())
}

/// Dependency priority for replay ordering: tables must exist before rows, rows before cells.
fn op_priority(op: &str) -> u8 {
    match op {
        "table.create" | "table.patch" | "table.delete" => 0,
        "row.create" | "row.patch" | "rows.batch_upsert" | "row_class.create" => 1,
        _ => 2,
    }
}

/// Whether a DB error is a foreign-key violation (the parent record no longer exists).
fn is_fk_violation(e: &anyhow::Error) -> bool {
    let msg = e.to_string();
    msg.contains("foreign key constraint") || msg.contains("violates foreign key")
}

/// Whether a DB error is a CHECK-constraint violation: the op's data is not allowed, now or on any retry.
fn is_check_violation(e: &anyhow::Error) -> bool {
    e.to_string().contains("violates check constraint")
}

/// A replay that can never succeed: its target or a referenced record is gone, or its data is refused.
fn is_stale(e: &anyhow::Error) -> bool {
    is_fk_violation(e)
        || is_check_violation(e)
        || e.downcast_ref::<crate::store::MissingReference>().is_some()
        || e.downcast_ref::<crate::store::RowDeleted>().is_some()
        || e.downcast_ref::<crate::store::Refusal>().is_some()
}

tokio::task_local! {
    /// Set while crash recovery replays ops: the writes it performs must not be logged as new
    /// ops (a failing replay would otherwise add a pending op per restart, growing without bound).
    static REPLAYING: bool;
}

/// True inside crash-recovery replay.
pub fn is_replaying() -> bool {
    REPLAYING.try_with(|replaying| *replaying).unwrap_or(false)
}

/// Run `future` as crash-recovery replay does (tests of the no-relog rule).
#[cfg(test)]
pub async fn as_replay<F: std::future::Future>(future: F) -> F::Output {
    REPLAYING.scope(true, future).await
}

/// On startup: replay any ops that have applied_at = NULL (i.e. logged before a previous crash).
/// All store write methods are idempotent so replaying is always safe.
/// Blocks until all pending ops are replayed; the server must not serve reads until this returns.
pub async fn recover_pending(store: &Arc<dyn DataStore>) {
    let pending = match store.pending_ops().await {
        Ok(ops) => ops,
        Err(e) => {
            tracing::error!("crash recovery: failed to fetch pending ops: {e}");
            return;
        }
    };

    if pending.is_empty() {
        tracing::info!("crash recovery: no pending ops");
        return;
    }

    tracing::warn!("crash recovery: replaying {} pending op(s)", pending.len());

    // Sort by seq (DB insertion order) when available; fall back to op-type priority + id
    // for stores that don't emit seq (e.g. MongoDB, SurrealDB).
    let mut sorted = pending;
    sorted.sort_by_key(|op| (op.seq, op_priority(&op.op), op.id.clone()));

    REPLAYING
        .scope(true, async {
            for op in &sorted {
                match replay_op(store, op).await {
                    Ok(()) => store.mark_op_applied(&op.id).await,
                    Err(e) if is_stale(&e) => {
                        tracing::warn!(
                            op_id = %op.id, op_name = %op.op,
                            "crash recovery: op can never apply (record gone or data refused), skipping it: {e}"
                        );
                        store.mark_op_skipped(&op.id, &e.to_string()).await;
                    }
                    Err(e) => {
                        // Transient (e.g. DB unreachable): stays pending, retried next startup.
                        tracing::error!(op_id = %op.id, op_name = %op.op, "crash recovery: replay failed: {e}");
                    }
                }
            }
        })
        .await;
}

async fn replay_op(store: &Arc<dyn DataStore>, op: &PendingOp) -> anyhow::Result<()> {
    let p = &op.payload;
    tracing::info!(op_id = %op.id, op_name = %op.op, "replaying pending op");

    match op.op.as_str() {
        "flag.upsert" => {
            store
                .upsert_flag(str(p, "id")?, str(p, "key")?, str(p, "color")?)
                .await?;
        }
        "flag.delete" => {
            store.delete_flag(str(p, "key")?).await?;
        }
        "remark.upsert" => {
            let targets: Vec<crate::remark::RemarkTarget> = p["targets"]
                .as_array()
                .unwrap_or(&vec![])
                .iter()
                .filter_map(|t| {
                    Some(crate::remark::RemarkTarget {
                        row_id: t["row_id"].as_str()?.to_owned(),
                        column_id: t["column_id"].as_str()?.to_owned(),
                    })
                })
                .collect();
            let resolved_at = p["resolved_at"]
                .as_str()
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&chrono::Utc));
            store
                .upsert_remark(
                    str(p, "id")?,
                    str_or(p, "body", ""),
                    str_or(p, "kind", "note"),
                    p["is_private"].as_bool().unwrap_or(false),
                    &string_array(p, "user_ids_can_read")?,
                    resolved_at,
                    &targets,
                )
                .await?;
        }
        "remark.delete" => {
            store.delete_remark(str(p, "id")?).await?;
        }
        "row_class.create" => {
            store
                .create_row_class(
                    str(p, "table_id")?,
                    str(p, "id")?,
                    str(p, "name")?,
                    p["color"].as_str(),
                )
                .await?;
        }
        "row_class.delete" => {
            store
                .delete_row_class(str(p, "table_id")?, str(p, "id")?)
                .await?;
        }
        "many_to_many.add" => {
            let item_ids = string_array(p, "item_ids")?;
            store
                .add_many_to_many_assignments(
                    str(p, "table_id")?,
                    str(p, "row_id")?,
                    str(p, "field_id")?,
                    &item_ids,
                )
                .await?;
        }
        "many_to_many.remove" => {
            let item_ids = string_array(p, "item_ids")?;
            store
                .remove_many_to_many_assignments(
                    str(p, "table_id")?,
                    str(p, "row_id")?,
                    str(p, "field_id")?,
                    &item_ids,
                )
                .await?;
        }
        "many_to_many.place" => {
            store
                .place_many_to_many_item(
                    str(p, "table_id")?,
                    str(p, "row_id")?,
                    str(p, "field_id")?,
                    str(p, "item_id")?,
                    p["after_id"].as_str().unwrap_or(""),
                    p["before_id"].as_str().unwrap_or(""),
                )
                .await?;
        }
        "many_to_many.remove_item" => {
            store
                .remove_many_to_many_item(str(p, "table_id")?, str(p, "row_id")?, str(p, "field_id")?, str(p, "item_id")?)
                .await?;
        }
        "many_to_many.set" => {
            let item_ids = string_array(p, "item_ids")?;
            store
                .set_many_to_many_assignments(
                    str(p, "table_id")?,
                    str(p, "row_id")?,
                    str(p, "field_id")?,
                    &item_ids,
                )
                .await?;
        }
        "hidden_row.add" => {
            store
                .add_hidden_row(str(p, "id")?, str(p, "row_id")?)
                .await?;
        }
        "hidden_row.remove" => {
            store.remove_hidden_row(str(p, "row_id")?).await?;
        }
        "hidden_column.add" => {
            store
                .add_hidden_column(str(p, "id")?, str(p, "column_id")?)
                .await?;
        }
        "hidden_column.remove" => {
            store.remove_hidden_column(str(p, "column_id")?).await?;
        }
        "custom_column.upsert" => {
            let to_str_vec = |v: &serde_json::Value| -> Option<Vec<String>> {
                v.as_array().map(|arr| {
                    arr.iter()
                        .filter_map(|s| s.as_str().map(str::to_owned))
                        .collect()
                })
            };
            store
                .upsert_custom_column(
                    str(p, "table_id")?,
                    str(p, "id")?,
                    &crate::custom_column::CustomColumnInput {
                        title: p["title"].as_str().map(str::to_owned),
                        description: p["description"].as_str().map(str::to_owned),
                        expression: p["expression"].as_str().map(str::to_owned),
                        position_before: p["position_before"].as_str().map(str::to_owned),
                        position_after: p["position_after"].as_str().map(str::to_owned),
                        read_only: p["read_only"].as_bool().unwrap_or(false),
                        is_group: p["is_group"].as_bool().unwrap_or(false),
                        parent_ids: to_str_vec(&p["parent_ids"]).unwrap_or_default(),
                        source_path: to_str_vec(&p["source_path"]),
                        types: to_str_vec(&p["types"]),
                        data_types: to_str_vec(&p["data_types"]),
                        ref_table_id: p["ref_table_id"].as_str().map(str::to_owned),
                        ref_class_ids: to_str_vec(&p["ref_class_ids"]).unwrap_or_default(),
                    },
                )
                .await?;
        }
        "custom_column.delete" => {
            store.delete_custom_column(str(p, "id")?).await?;
        }
        "custom_column.freeze" => {
            store
                .set_table_column_frozen(
                    str(p, "table_id")?,
                    str(p, "column_id")?,
                    p["is_frozen"].as_bool().unwrap_or(false),
                )
                .await?;
        }
        "table.create" => {
            store
                .create_table(
                    str(p, "id")?,
                    str(p, "title")?,
                    p["tagline"].as_str(),
                    p["description"].as_str(),
                    p["who_created"].as_str(),
                )
                .await?;
        }
        "table.patch" => {
            store
                .patch_table(
                    str(p, "id")?,
                    p["title"].as_str(),
                    p["tagline"].as_str(),
                    p["description"].as_str(),
                    p["who_last_modified"].as_str(),
                )
                .await?;
        }
        "table.delete" => {
            store.delete_table(str(p, "id")?).await?;
        }
        "row.create" => {
            let when_created = p["when_created"]
                .as_str()
                .and_then(|ts| chrono::DateTime::parse_from_rfc3339(ts).ok())
                .map(|ts| ts.with_timezone(&chrono::Utc));
            store
                .create_row_at(
                    str(p, "table_id")?,
                    str(p, "row_id")?,
                    p["title"].as_str(),
                    p["who_created"].as_str(),
                    when_created,
                )
                .await?;
        }
        "row.delete" => {
            store.delete_row(str(p, "table_id")?, str(p, "row_id")?).await?;
        }
        "row.place" => {
            store
                .place_row(
                    str(p, "table_id")?,
                    str(p, "row_id")?,
                    p["after_id"].as_str().unwrap_or(""),
                    p["before_id"].as_str().unwrap_or(""),
                )
                .await?;
        }
        "row.restore" => {
            store.restore_row(str(p, "table_id")?, str(p, "row_id")?).await?;
        }
        "user.upsert" => {
            store.upsert_user(str(p, "id")?, p["email"].as_str()).await?;
        }
        "node_grant.set" => {
            store
                .set_node_grant(str(p, "table_id")?, str(p, "row_id")?, str(p, "principal")?, p["level"].as_str())
                .await?;
        }
        "matrix_cell.set" => {
            store
                .set_matrix_cell(
                    str(p, "table_id")?,
                    str(p, "row_id")?,
                    str(p, "col_id")?,
                    str(p, "instance_id")?,
                    p["value"].clone(),
                )
                .await?;
        }
        "row.patch" => {
            // With the device's timestamp when it had one: a replay never overwrites a later edit.
            let hlc = p["hlc"].as_str().map(str::to_owned).unwrap_or_else(crate::store::pg::server_hlc);
            store
                .patch_cell_at(
                    str(p, "table_id")?,
                    str(p, "row_id")?,
                    str(p, "col_id")?,
                    p["value"].clone(),
                    p.get("base").filter(|base| !base.is_null()),
                    &hlc,
                )
                .await?;
        }
        "many_to_many.move" => {
            let change: crate::store::RelationMove = serde_json::from_value(p.clone())?;
            store.move_relation_item(&change).await?;
        }
        "rows.batch_upsert" => {
            let table_id = str(p, "table_id")?;
            let rows = p["rows"]
                .as_array()
                .ok_or_else(|| anyhow::anyhow!("rows.batch_upsert payload missing 'rows'"))?
                .clone();
            store.upsert_rows_batch(table_id, &rows).await?;
        }
        other => {
            tracing::error!(op_id = %op.id, "crash recovery: unknown op '{}', skipping — DATA MAY NOT HAVE BEEN APPLIED", other);
            return Ok(());
        }
    }

    store.mark_op_applied(&op.id).await;
    Ok(())
}

fn str<'a>(p: &'a Value, key: &str) -> anyhow::Result<&'a str> {
    p[key]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("missing field '{key}' in op payload"))
}

fn str_or<'a>(p: &'a Value, key: &str, default: &'a str) -> &'a str {
    p[key].as_str().unwrap_or(default)
}

fn string_array(p: &Value, key: &str) -> anyhow::Result<Vec<String>> {
    p[key]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("missing array field '{key}' in op payload"))
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_owned))
                .collect()
        })
}

/// Mark an ops log entry as applied (applied_at = now()). Idempotent: no-op if already set.
/// The op will never apply (e.g. its data is refused): kept in the log with the reason, no longer pending.
pub async fn mark_skipped(pool: &sqlx::PgPool, id: &str, reason: &str) {
    let result = sqlx::query(
        "UPDATE operations_log SET skipped_at = NOW(), skip_reason = $2 WHERE id = $1 AND applied_at IS NULL",
    )
    .bind(id)
    .bind(reason)
    .execute(pool)
    .await;

    if let Err(e) = result {
        tracing::warn!("ops_log mark_skipped failed for id={id}: {e}");
    }
}

pub async fn mark_applied(pool: &sqlx::PgPool, id: &str) {
    let result = sqlx::query(
        "UPDATE operations_log SET applied_at = NOW() WHERE id = $1 AND applied_at IS NULL",
    )
    .bind(id)
    .execute(pool)
    .await;

    if let Err(e) = result {
        tracing::warn!("ops_log mark_applied failed for id={id}: {e}");
    }
}

#[cfg(test)]
mod stale_tests {
    use super::*;

    #[test]
    fn refused_data_and_missing_records_are_never_retried() {
        let check = anyhow::anyhow!("error returned from database: new row for relation \"custom_columns\" violates check constraint \"custom_columns_types_check\"");
        let fk = anyhow::anyhow!("insert violates foreign key constraint \"x\"");
        let transient = anyhow::anyhow!("connection refused");
        assert!(is_stale(&check));
        assert!(is_stale(&fk));
        assert!(!is_stale(&transient), "a network error is retried");
    }
}
