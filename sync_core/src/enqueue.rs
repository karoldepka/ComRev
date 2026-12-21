//! Queuing a change: a later edit of the same thing replaces the earlier one while both wait.

use super::*;

// ── Enqueue helper ─────────────────────────────────────────────────────────────

pub(crate) fn dedup_val(data: &serde_json::Value, fallback: &str) -> String {
    if let Some(s) = data.get("id").and_then(|v| v.as_str()) {
        return s.to_string();
    }
    if let Some(s) = data.get("key").and_then(|v| v.as_str()) {
        return s.to_string();
    }
    if let Some(s) = data.get("column_id").and_then(|v| v.as_str()) {
        return s.to_string();
    }
    // One item of a relation list: repeated moves of it while queued collapse to the latest.
    if let (Some(table_id), Some(row_id), Some(field_id), Some(item_id)) = (
        data.get("table_id").and_then(|v| v.as_str()),
        data.get("row_id").and_then(|v| v.as_str()),
        data.get("field_id").and_then(|v| v.as_str()),
        data.get("item_id").and_then(|v| v.as_str()),
    ) {
        return format!("{table_id}:{row_id}:{field_id}:{item_id}");
    }
    // One person's access to a node: repeated changes while queued collapse to the latest level.
    if let (Some(table_id), Some(row_id), Some(principal)) = (
        data.get("table_id").and_then(|v| v.as_str()),
        data.get("row_id").and_then(|v| v.as_str()),
        data.get("principal").and_then(|v| v.as_str()),
    ) {
        return format!("{table_id}:{row_id}:{principal}");
    }
    // A matrix cell (row × instance): repeated edits of it while queued collapse to the latest value.
    if let (Some(table_id), Some(row_id), Some(col_id), Some(instance_id)) = (
        data.get("table_id").and_then(|v| v.as_str()),
        data.get("row_id").and_then(|v| v.as_str()),
        data.get("col_id").and_then(|v| v.as_str()),
        data.get("instance_id").and_then(|v| v.as_str()),
    ) {
        return format!("{table_id}:{row_id}:{col_id}:{instance_id}");
    }
    // A cell: repeated edits of it while queued collapse to the latest value.
    if let (Some(table_id), Some(row_id), Some(col_id)) = (
        data.get("table_id").and_then(|v| v.as_str()),
        data.get("row_id").and_then(|v| v.as_str()),
        data.get("col_id").and_then(|v| v.as_str()),
    ) {
        return format!("{table_id}:{row_id}:{col_id}");
    }
    if let (Some(table_id), Some(row_id), Some(field_id)) = (
        data.get("table_id").and_then(|v| v.as_str()),
        data.get("row_id").and_then(|v| v.as_str()),
        data.get("field_id").and_then(|v| v.as_str()),
    ) {
        return format!("{table_id}:{row_id}:{field_id}");
    }
    if let Some(row_id) = data.get("row_id").and_then(|v| v.as_str()) {
        return row_id.to_string();
    }
    fallback.to_string()
}

pub(crate) async fn enqueue(inner: Rc<RefCell<Inner>>, kind: &str, data: serde_json::Value) -> String {
    let operation_id = operations::new_operation_id();
    let op = {
        let mut g = inner.borrow_mut();
        g.operations.made_here(&operation_id);
        // Replace any existing op with same logical id (idempotent re-enqueue)
        let logical_id = format!("{kind}:{}", dedup_val(&data, &operation_id));
        let mut data = data;
        keep_edit_base(&g, &logical_id, &mut data);
        // The earlier version waiting is replaced; one on its way stays until the server answers: if sending it fails
        // it is sent again before this one, whose base (see keep_edit_base) is its value.
        let in_flight = in_flight_op(&g);
        g.queue.retain(|q| q.op_id != logical_id || in_flight.as_ref() == Some(&(q.op_id.clone(), q.seq)));

        let seq = g.next_seq;
        g.next_seq += 1;
        let now = js_sys::Date::now() as u64;
        let op = QueuedOp {
            op_id: logical_id.clone(),
            seq,
            retries: 0,
            kind: kind.to_string(),
            data,
            enqueued_at: now,
            last_error: None,
            hlc: g.clock.tick(now),
            operation_id,
        };
        g.queue.push(op.clone());
        logger::info(
            "sync_core",
            &format!(
                "queued op: op_id={} operation_id={} kind={} queue_len={}",
                op.op_id,
                op.operation_id,
                op.kind,
                g.queue.len()
            ),
        );
        op
    };
    emit_queue_change(&inner);

    // Persist to IDB (fire-and-forget; crash insurance)
    let db = inner.borrow().db.clone();
    if let Some(db) = &db {
        idb_put(&inner, db, &op).await;
        logger::debug(
            "sync_core",
            &format!("persisted queued op to idb: op_id={}", op.op_id),
        );
    } else {
        logger::warn(
            "sync_core",
            &format!(
                "queued op is memory-only until idb opens: op_id={}",
                op.op_id
            ),
        );
    }

    // Kick off flush
    do_flush(Rc::clone(&inner)).await;
    op.op_id
}

/// A queued change as the entry the server logs for it. `user_id`: who is signed in.
pub(crate) fn log_entry(op: &QueuedOp, user_id: Option<&str>) -> history::HistoryEntry {
    let made_at = log_time(op.enqueued_at);
    let change = history::WaitingChange {
        operation_id: &op.operation_id,
        kind: &op.kind,
        data: &op.data,
        hlc: &op.hlc,
        made_at: &made_at,
    };
    history::waiting_entry(change, user_id)
}

/// Keeps a change the server accepted on this device for good.
pub(crate) async fn keep_sent(inner: &Rc<RefCell<Inner>>, op: &QueuedOp) {
    let (kept, operation) = {
        let g = inner.borrow();
        let entry = log_entry(op, g.user_id.as_deref());
        (g.kept.clone(), KeptOperation::made_here(entry, &op.hlc, js_sys::Date::now() as u64))
    };
    let Err(error) = kept_operations::keep_sent(&kept, operation).await else { return };
    let told = std::mem::replace(&mut inner.borrow_mut().told_not_kept, true);
    if !told {
        emit_error(inner, &format!("This device can't keep the history of your changes (they are safe on the server). Reason: {error}"));
    }
}

/// A time (milliseconds since the epoch) as the operations log writes it: UTC, with microseconds.
pub(crate) fn log_time(ms: u64) -> String {
    let iso = String::from(js_sys::Date::new(&JsValue::from_f64(ms as f64)).to_iso_string());
    iso.replace('Z', "000Z")
}

/// A cell edited again before its earlier edit was sent: the two collapse into one op, which must still say
/// what the text was when the user started (the earlier edit's base), so the server merges against that. If
/// the earlier edit is already on its way, the server will have it: the new edit started from its value.
pub(crate) fn keep_edit_base(inner: &Inner, logical_id: &str, data: &mut serde_json::Value) {
    if data.get("base").is_none() {
        return;
    }
    // The latest earlier version (one waiting, else the one on its way).
    let Some(earlier) = inner.queue.iter().rev().find(|queued| queued.op_id == logical_id) else { return };
    let in_flight = in_flight_op(inner).is_some_and(|(op_id, seq)| op_id == earlier.op_id && seq == earlier.seq);
    let base = if in_flight { earlier.data.get("value") } else { earlier.data.get("base") };
    if let Some(base) = base {
        data["base"] = base.clone();
    }
}

/// The op being sent now (the first of the queue while a flush runs), as (op_id, seq).
pub(crate) fn in_flight_op(inner: &Inner) -> Option<(String, u64)> {
    if inner.flushing { inner.queue.first().map(|op| (op.op_id.clone(), op.seq)) } else { None }
}

/// Changes held in memory and on the device, each kept once: of two versions of one change (the same cell edited
/// again), the one made later.
pub(crate) fn newest_of_each(mut in_memory: Vec<QueuedOp>, mut on_device: Vec<QueuedOp>) -> (Vec<QueuedOp>, Vec<QueuedOp>) {
    let made_at: std::collections::HashMap<String, u64> = on_device.iter().map(|op| (op.op_id.clone(), op.enqueued_at)).collect();
    in_memory.retain(|op| made_at.get(&op.op_id).is_none_or(|stored| op.enqueued_at > *stored));
    on_device.retain(|op| !in_memory.iter().any(|newer| newer.op_id == op.op_id));
    (in_memory, on_device)
}

/// Opens the device store and takes over the changes waiting there; those queued in this tab meanwhile follow them.
pub(crate) async fn open_device_queue(inner: &Rc<RefCell<Inner>>) -> Result<(), String> {
    let db = Rc::new(DeviceStore::open(Database::Queue).await?);
    let stored = idb_load_all(&db).await?;
    let stored_count = stored.len();

    // Deduplicate: for each (kind, dedup_key) keep only the
    // latest op by seq. Old builds used random op_ids so the
    // same logical op could appear multiple times in IDB.
    let mut seen: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    for (i, op) in stored.iter().enumerate() {
        let key = format!("{}:{}", op.kind, dedup_val(&op.data, &op.op_id));
        seen.insert(key, i); // last write wins (highest seq)
    }
    let mut keep_indices: Vec<usize> = seen.values().copied().collect();
    keep_indices.sort_unstable();
    let kept: std::collections::HashSet<&str> = keep_indices
        .iter()
        .map(|&i| stored[i].op_id.as_str())
        .collect();

    // Delete stale duplicates from IDB asynchronously
    for op in &stored {
        if !kept.contains(op.op_id.as_str()) {
            idb_delete(&db, &op.op_id).await;
            logger::debug(
                "sync_core",
                &format!("deleted stale duplicate op from idb: op_id={}", op.op_id),
            );
        }
    }
    let deduped: Vec<QueuedOp> = keep_indices
        .into_iter()
        .map(|i| stored[i].clone())
        .collect();

    let rejected: Vec<RejectedOp> = db.load_all(device_store::REJECTED).await?;
    // Ops queued before the device store opened come after the stored (older) ones, in their
    // order, and are stored now: until this point they lived only in memory.
    let memory_only = {
        let mut g = inner.borrow_mut();
        g.db = Some(Rc::clone(&db));
        let (mut memory_only, deduped) = newest_of_each(g.queue.drain(..).collect(), deduped);
        let mut next_seq = deduped.iter().map(|o| o.seq + 1).max().unwrap_or(0);
        for op in &mut memory_only {
            op.seq = next_seq;
            next_seq += 1;
        }
        for op in deduped.iter().chain(memory_only.iter()) {
            g.clock.observe_hlc(&op.hlc);
        }
        g.queue = deduped;
        g.queue.extend(memory_only.iter().cloned());
        g.next_seq = next_seq;
        let refused_here = std::mem::replace(&mut g.rejected, rejected);
        for refused in refused_here {
            if !g.rejected.iter().any(|known| known.op.op_id == refused.op.op_id) {
                g.rejected.push(refused);
            }
        }
        logger::info(
            "sync_core",
            &format!(
                "sync queue restored: stored={} active_queue={} refused={}",
                stored_count,
                g.queue.len(),
                g.rejected.len()
            ),
        );
        memory_only
    };
    emit_queue_change(inner);
    for op in &memory_only {
        idb_put(inner, &db, op).await;
    }
    Ok(())
}
