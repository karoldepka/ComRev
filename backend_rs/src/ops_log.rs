use crate::store::{DataStore, PendingOp};
use serde_json::Value;
use std::sync::Arc;

/// What an edit touched, for the history views: the table (view) it was made in, the node and column of a
/// cell, and every node involved (the edited node, a moved node and both its parents, a remark's targets…).
#[derive(Debug, Default, PartialEq)]
pub struct EditTargets {
    pub table_id: Option<String>,
    pub row_id: Option<String>,
    pub column_id: Option<String>,
    pub node_ids: Vec<String>,
}

/// Node ids an import lists at most (the payload keeps them all).
const MAX_LISTED_NODES: usize = 1000;

fn text_field(payload: &Value, key: &str) -> Option<String> {
    payload.get(key).and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_owned)
}

fn text_list(value: Option<&Value>) -> impl Iterator<Item = String> + '_ {
    value.and_then(Value::as_array).into_iter().flatten().filter_map(|item| item.as_str().map(str::to_owned))
}

/// The targets of op `op` from its logged payload (see `MultiStore`'s `fan_out!` payloads).
pub fn edit_targets(op: &str, payload: &Value) -> EditTargets {
    let field = |key: &str| text_field(payload, key);
    let mut targets = EditTargets {
        table_id: match op {
            "table.create" | "table.patch" | "table.delete" => field("id"),
            _ => field("table_id"),
        },
        row_id: field("row_id").or_else(|| field("to_row_id")),
        column_id: field("col_id").or_else(|| field("column_id")).or_else(|| field("field_id")),
        node_ids: Vec::new(),
    };
    let mut nodes: Vec<String> = ["row_id", "item_id", "from_row_id", "to_row_id"].iter().filter_map(|key| field(key)).collect();
    // A column is an object too: its edits (upsert and delete name it `id`) are its history, as a node's are.
    if op.starts_with("custom_column.") {
        if targets.column_id.is_none() {
            targets.column_id = field("id");
        }
        nodes.extend(targets.column_id.clone());
    }
    nodes.extend(text_list(payload.get("item_ids")));
    if op == "remark.upsert" {
        let remark_targets = payload.get("targets").and_then(Value::as_array).cloned().unwrap_or_default();
        nodes.extend(remark_targets.iter().filter_map(|target| text_field(target, "row_id")));
        // One target: the remark is about that cell (or node).
        if let [only] = remark_targets.as_slice() {
            targets.row_id = text_field(only, "row_id");
            targets.column_id = text_field(only, "column_id");
        }
    }
    if op.starts_with("rows.batch") {
        let rows = payload.get("rows").and_then(Value::as_array).into_iter().flatten();
        nodes.extend(rows.filter_map(|row| text_field(row, "id")).take(MAX_LISTED_NODES));
    }
    let mut seen = std::collections::HashSet::new();
    nodes.retain(|id| seen.insert(id.clone()));
    targets.node_ids = nodes;
    targets
}

/// Insert a pending ops log entry (applied_at = NULL), with who made it (the signed-in user) and what it
/// touched (`edit_targets`). Idempotent: ON CONFLICT DO NOTHING.
pub async fn begin(pool: &sqlx::PgPool, id: &str, op: &str, payload: Value, tx_id: Option<&str>) {
    let targets = edit_targets(op, &payload);
    let who = crate::auth::current_actor().map(|actor| actor.user_id);
    let result = sqlx::query(
        "INSERT INTO operations_log (id, op, payload, tx_id, applied_at, who_created, table_id, row_id, column_id, node_ids, targets_filled)
         VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8, $9, true)
         ON CONFLICT (id) DO NOTHING",
    )
    .bind(id)
    .bind(op)
    .bind(payload)
    .bind(tx_id)
    .bind(who)
    .bind(targets.table_id)
    .bind(targets.row_id)
    .bind(targets.column_id)
    .bind(targets.node_ids)
    .execute(pool)
    .await;

    if let Err(e) = result {
        tracing::warn!("ops_log begin failed for op={op} id={id}: {e}");
    }
}

/// Entries per backfill batch.
const BACKFILL_BATCH: i64 = 200;
/// Tries per batch before the backfill stops (it resumes at the next start).
const BACKFILL_TRIES: u32 = 3;

/// Fills in what each entry logged before targets were recorded touched (`edit_targets`), so the history views
/// list old edits too (their author stays unknown). In batches, in the background; each entry once.
pub async fn backfill_edit_targets(pool: sqlx::PgPool) {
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
                        table_id: t["table_id"].as_str().unwrap_or("").to_owned(),
                        quote: t["quote"].as_str().unwrap_or("").to_owned(),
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

#[cfg(test)]
mod edit_target_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_cell_edit_targets_its_cell() {
        let targets = edit_targets("row.patch", &json!({"table_id": "t1", "row_id": "n1", "col_id": "note", "value": "x"}));
        assert_eq!(targets, EditTargets { table_id: Some("t1".into()), row_id: Some("n1".into()), column_id: Some("note".into()), node_ids: vec!["n1".into()] });
    }

    #[test]
    fn a_move_targets_the_node_and_both_parents() {
        let payload = json!({"table_id": "t1", "field_id": "parent_child", "item_id": "a", "from_row_id": "c", "to_row_id": "b", "hlc": "1"});
        let targets = edit_targets("many_to_many.move", &payload);
        assert_eq!(targets.row_id.as_deref(), Some("b"));
        assert_eq!(targets.node_ids, vec!["a", "c", "b"]);
    }

    #[test]
    fn a_remark_on_one_cell_targets_that_cell() {
        let payload = json!({"id": "r1", "body": "hi", "targets": [{"row_id": "n1", "column_id": "status"}]});
        let targets = edit_targets("remark.upsert", &payload);
        assert_eq!((targets.row_id.as_deref(), targets.column_id.as_deref()), (Some("n1"), Some("status")));
        assert_eq!(targets.node_ids, vec!["n1"]);
    }

    #[test]
    fn a_column_edit_targets_the_column_as_a_node() {
        let upsert = edit_targets("custom_column.upsert", &json!({"id": "c1", "table_id": "t1", "title": "Type"}));
        assert_eq!((upsert.table_id.as_deref(), upsert.column_id.as_deref()), (Some("t1"), Some("c1")));
        assert_eq!(upsert.node_ids, vec!["c1"]);
        assert_eq!(edit_targets("custom_column.set_title", &json!({"column_id": "c2", "title": "T"})).node_ids, vec!["c2"]);
    }

    #[test]
    fn a_table_edit_targets_the_table_and_an_import_its_rows() {
        assert_eq!(edit_targets("table.patch", &json!({"id": "t1", "title": "T"})).table_id.as_deref(), Some("t1"));
        let import = edit_targets("rows.batch_upsert", &json!({"table_id": "t1", "rows": [{"id": "a"}, {"id": "b"}, {"id": "a"}]}));
        assert_eq!(import.node_ids, vec!["a", "b"]);
    }
}
