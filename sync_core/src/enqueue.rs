//! Queuing a change: a later edit of the same thing replaces the earlier one while that was never sent.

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

/// What a change changes (the same for every edit of one cell); `operation_id`: when its data name nothing.
pub(crate) fn target(kind: &str, data: &serde_json::Value, operation_id: &str) -> String {
    format!("{kind}:{}", dedup_val(data, operation_id))
}

/// Puts a change at the end of the queue. An earlier edit of the same thing made in this tab is replaced as long as
/// it was never sent; once its sending began it stays, and goes out (again) before this one, which starts from it.
pub(crate) fn queue_change(inner: &mut Inner, kind: &str, mut data: serde_json::Value, operation_id: String, now: u64) -> QueuedOp {
    inner.operations.made_here(&operation_id);
    let target = target(kind, &data, &operation_id);
    let mut op_id = format!("{operation_id}/{target}");
    let is_earlier = |queued: &QueuedOp| queued.stage != Stage::FromDevice && queued.target() == target && !inner.is_others(queued);
    let earlier = inner.queue.iter().rposition(is_earlier);
    if let Some(earlier) = earlier {
        keep_edit_base(&inner.queue[earlier], &mut data);
        if inner.queue[earlier].stage == Stage::Waiting && (kind != MOVE_ITEM || takes_over_move(&inner.queue[earlier..], &mut data)) {
            op_id = inner.queue.remove(earlier).op_id;
        }
    }
    for refused in inner.own_rejected().filter(|refused| refused.op.target() == target) {
        start_before(&refused.op, &mut data);
    }
    let op = QueuedOp {
        op_id,
        seq: next_seq(inner),
        retries: 0,
        kind: kind.to_string(),
        data,
        enqueued_at: now,
        last_error: None,
        hlc: inner.clock.tick(now),
        operation_id,
        user_id: inner.user_id.clone(),
        stage: Stage::Waiting,
        only_here: inner.has_no_store(),
    };
    inner.queue.push(op.clone());
    op
}

const MOVE_ITEM: &str = "move_relation_item";

/// Whether a move replaces the first of `queue`, a move of the same item to the same place that was never sent: only
/// when it is what the item did last, and the new move goes on from there. It then starts where that one did. Else
/// the moves in between would start from where the item, for the server, never was: it would be in two places.
fn takes_over_move(queue: &[QueuedOp], data: &mut serde_json::Value) -> bool {
    let item = |data: &serde_json::Value| ["table_id", "field_id", "item_id"].map(|field| data.get(field).cloned());
    let Some((earlier, since)) = queue.split_first() else { return false };
    if data.get("from_row_id") != earlier.data.get("row_id") || since.iter().any(|op| item(&op.data) == item(data)) {
        return false;
    }
    data["from_row_id"] = earlier.data["from_row_id"].clone();
    true
}

/// Queues a refused change again. It counts as made now, unless a later edit of the same thing waits: then it goes
/// before that one, as the earlier edit it is.
pub(crate) fn queue_again(inner: &mut Inner, refused: QueuedOp, operation_id: String, now: u64) -> QueuedOp {
    inner.operations.made_here(&operation_id);
    let later_edit = inner.queue.iter().position(|queued| queued.target() == refused.target());
    let (enqueued_at, hlc) = match later_edit {
        Some(_) => (refused.enqueued_at, refused.hlc.clone()),
        None => (now, inner.clock.tick(now)),
    };
    let op = QueuedOp {
        op_id: format!("{operation_id}/{}", refused.target()),
        seq: next_seq(inner),
        retries: 0,
        enqueued_at,
        last_error: None,
        hlc,
        operation_id,
        stage: Stage::Waiting,
        only_here: inner.has_no_store(),
        ..refused
    };
    inner.queue.insert(later_edit.unwrap_or(inner.queue.len()), op.clone());
    op
}

fn next_seq(inner: &mut Inner) -> u64 {
    inner.next_seq += 1;
    inner.next_seq - 1
}

pub(crate) async fn enqueue(inner: Rc<RefCell<Inner>>, kind: &str, data: serde_json::Value) -> String {
    let op = queue_change(&mut inner.borrow_mut(), kind, data, operations::new_operation_id(), js_sys::Date::now() as u64);
    store_and_send(inner, op).await
}

/// Sends a refused change again.
pub(crate) async fn enqueue_again(inner: Rc<RefCell<Inner>>, refused: QueuedOp) -> String {
    let op = queue_again(&mut inner.borrow_mut(), refused, operations::new_operation_id(), js_sys::Date::now() as u64);
    store_and_send(inner, op).await
}

/// A change just queued: shown as waiting, stored on the device, then sent.
async fn store_and_send(inner: Rc<RefCell<Inner>>, op: QueuedOp) -> String {
    logger::info(
        "sync_core",
        &format!(
            "queued op: op_id={} operation_id={} kind={} queue_len={}",
            op.op_id,
            op.operation_id,
            op.kind,
            inner.borrow().queue.len()
        ),
    );
    emit_queue_change(&inner);

    // On this device first: whatever comes of sending it, it is not lost.
    let has_store = inner.borrow().db.is_some();
    if has_store {
        let (inner, op) = (Rc::clone(&inner), op.clone());
        storage_first("storing a change", async move { idb_put(&inner, &op).await }).await;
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

/// A queued change as the entry the server logs for it. `user_id`: who is signed in (and sends what was made signed out).
pub(crate) fn log_entry(op: &QueuedOp, user_id: Option<&str>) -> history::HistoryEntry {
    let made_at = log_time(op.enqueued_at);
    let change = history::WaitingChange {
        operation_id: &op.operation_id,
        kind: &op.kind,
        data: &op.data,
        hlc: &op.hlc,
        made_at: &made_at,
    };
    history::waiting_entry(change, op.user_id.as_deref().or(user_id))
}

/// Keeps a change the server accepted on this device for good.
pub(crate) async fn keep_sent(inner: &Rc<RefCell<Inner>>, op: &QueuedOp) {
    let (kept, operation) = {
        let g = inner.borrow();
        let entry = log_entry(op, g.user_id.as_deref());
        (g.kept.clone(), KeptOperation::made_here(entry, &op.hlc, js_sys::Date::now() as u64))
    };
    if let Err(error) = kept_operations::keep_sent(&kept, operation).await {
        logger::warn("sync_core", &format!("this device can't keep the history of changes (they are safe on the server): {error}"));
    }
}

/// A time (milliseconds since the epoch) as the operations log writes it: UTC, with microseconds.
pub(crate) fn log_time(ms: u64) -> String {
    let iso = String::from(js_sys::Date::new(&JsValue::from_f64(ms as f64)).to_iso_string());
    iso.replace('Z', "000Z")
}

/// The base (what the text was when the user started) of an edit that follows `earlier`, an edit of the same cell made
/// in this tab. Replacing one that was never sent, it starts where that one did; following one the server will have, it
/// starts from its value. An edit from elsewhere (`Stage::FromDevice`) says nothing about what the user saw here.
pub(crate) fn keep_edit_base(earlier: &QueuedOp, data: &mut serde_json::Value) {
    if data.get("base").is_none() {
        return;
    }
    let base = if earlier.stage == Stage::Waiting { earlier.data.get("base") } else { earlier.data.get("value") };
    if let Some(base) = base {
        data["base"] = base.clone();
    }
}

/// An edit that started from what `earlier` made of the cell, while the server does not have `earlier` (it refused
/// it): the edit starts where `earlier` did, so what it says about the cell includes the words of `earlier`. Returns
/// whether that changed the edit.
pub(crate) fn start_before(earlier: &QueuedOp, data: &mut serde_json::Value) -> bool {
    let (Some(base), Some(earlier_base)) = (data.get("base"), earlier.data.get("base")) else { return false };
    if Some(base) != earlier.data.get("value") || base == earlier_base {
        return false;
    }
    data["base"] = earlier_base.clone();
    true
}

/// Opens the device store and takes over the changes waiting there; those queued in this tab meanwhile follow them.
pub(crate) async fn open_device_queue(inner: &Rc<RefCell<Inner>>) -> Result<(), String> {
    let db = Rc::new(DeviceStore::open(Database::Queue).await?);
    let stored = idb_load_all(&db).await?;
    let stored_count = stored.len();
    let rejected: Vec<RejectedOp> = db.load_all(device_store::REJECTED).await?;
    // Ops queued before the device store opened come after the stored (older) ones, in their
    // order, and are stored now: until this point they lived only in memory.
    let memory_only = {
        let mut g = inner.borrow_mut();
        g.db = Some(Rc::clone(&db));
        g.storage_fault = None;
        let mut memory_only: Vec<QueuedOp> = g.queue.drain(..).collect();
        let mut next_seq = stored.iter().map(|op| op.seq + 1).max().unwrap_or(0);
        for op in &mut memory_only {
            op.seq = next_seq;
            next_seq += 1;
        }
        for op in stored.iter().chain(memory_only.iter()) {
            g.clock.observe_hlc(&op.hlc);
        }
        g.queue = stored;
        g.queue.extend(memory_only.iter().cloned());
        g.next_seq = next_seq;
        follow_rejected(&mut g, rejected);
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
    let storing = memory_only.iter().map(|op| idb_put(inner, op));
    futures_util::future::join_all(storing).await;
    Ok(())
}
