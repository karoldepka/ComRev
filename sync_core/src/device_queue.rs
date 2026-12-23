//! The queue on this device (IndexedDB) and the refused changes kept there.

use super::*;

// ── IDB helpers ────────────────────────────────────────────────────────────────

/// Stores a queued op on the device. A failure is logged and reported: the op then lives only in memory, so the
/// user must know (closing the tab would lose it).
pub(crate) async fn idb_put(inner: &Rc<RefCell<Inner>>, db: &DeviceStore, op: &QueuedOp) {
    if let Err(e) = db.put(device_store::QUEUE, op).await {
        logger::error("sync_core", &format!("could not store op on this device: op_id={} error={e}", op.op_id));
        emit_error(inner, &format!(
            "This device could not store a change ({}). It is kept in this tab until it reaches the server: keep the tab open. Reason: {e}",
            describe_op(&op.kind, &op.data)
        ));
    }
    store_again_after_reconnect(inner, db).await;
}

/// After the browser closed the device store and it was opened again, it may be empty: everything this tab still
/// holds (waiting and refused changes) is written again. Returns whether that was needed.
pub(crate) async fn store_again_after_reconnect(inner: &Rc<RefCell<Inner>>, db: &DeviceStore) -> bool {
    if !db.take_reconnected() {
        return false;
    }
    let (queue, rejected) = {
        let g = inner.borrow();
        (g.queue.clone(), g.rejected.clone())
    };
    logger::info("sync_core", &format!("device store opened again: storing waiting={} refused={}", queue.len(), rejected.len()));
    for op in &queue {
        // Sent (and removed) while the ones before it were written: stays removed.
        if !inner.borrow().queue.iter().any(|queued| is_same_op(queued, op)) {
            continue;
        }
        if let Err(e) = db.put(device_store::QUEUE, op).await {
            logger::error("sync_core", &format!("could not store op again on this device: op_id={} error={e}", op.op_id));
        }
    }
    for refused in &rejected {
        if let Err(e) = db.put(device_store::REJECTED, refused).await {
            logger::error("sync_core", &format!("could not store refused op again on this device: op_id={} error={e}", refused.op.op_id));
        }
    }
    true
}

/// Whether what the device store holds under an op's id is this very op, not a later edit that took over its record
/// (the tab that made it edited again, while this one had taken it over and sent it).
pub(crate) fn is_stored_copy(stored: &QueuedOp, sent: &QueuedOp) -> bool {
    stored.operation_id == sent.operation_id
}

/// Removes an op the server has (or refused) from the device, unless a later edit took over its record meanwhile: that
/// one still has to go out. A failure only means it may be sent again (ops are idempotent), so it is logged.
pub(crate) async fn idb_delete_sent(db: &DeviceStore, op: &QueuedOp) {
    let this_op = |stored: &JsValue| {
        device_store::from_object::<QueuedOp>(stored).map_or(true, |stored| is_stored_copy(&stored, op))
    };
    match db.delete_if(device_store::QUEUE, &op.op_id, &this_op).await {
        Ok(true) => {}
        Ok(false) => logger::info("sync_core", &format!("a later edit stored by another tab stays to be sent: op_id={}", op.op_id)),
        Err(e) => logger::warn("sync_core", &format!("could not remove sent op from this device: op_id={} error={e}", op.op_id)),
    }
}

/// Changes in the order to send them: as they were made, in whichever tab, as their clocks say (hlc.rs: it never steps
/// back, as the device's own clock may).
pub(crate) fn in_queue_order(ops: &mut [QueuedOp]) {
    ops.sort_by(|a, b| (&a.hlc, a.seq).cmp(&(&b.hlc, b.seq)));
}

/// The changes waiting on the device, oldest first. An error means they are not known, never that there are none.
pub(crate) async fn idb_load_all(db: &DeviceStore) -> Result<Vec<QueuedOp>, String> {
    let mut ops: Vec<QueuedOp> = db.load_all(device_store::QUEUE).await?;
    in_queue_order(&mut ops);
    Ok(ops)
}

/// Moves a refused op to the rejected store (on the device and in memory): kept and shown, never dropped. Of several
/// refused edits of one thing the last is kept: it started from the earlier ones (`start_before`).
pub(crate) async fn keep_rejected(inner: &Rc<RefCell<Inner>>, db: Option<&DeviceStore>, op: &QueuedOp, reason: &str) {
    let rejected = RejectedOp { op: op.clone(), reason: reason.to_string(), rejected_at: js_sys::Date::now() as u64 };
    if let Some(db) = db {
        if let Err(e) = db.put(device_store::REJECTED, &rejected).await {
            logger::error("sync_core", &format!("could not store refused op on this device: op_id={} error={e}", op.op_id));
        }
    }
    let replaced = replace_rejected(&mut inner.borrow_mut(), rejected);
    for op_id in replaced.iter().filter(|op_id| **op_id != op.op_id) {
        forget_rejected(db, op_id).await;
    }
}

/// Adds a refused change to those shown, in place of earlier ones of the same thing (returned: their records).
pub(crate) fn replace_rejected(inner: &mut Inner, rejected: RejectedOp) -> Vec<String> {
    let is_earlier = |known: &RejectedOp| known.op.target() == rejected.op.target();
    let replaced = inner.rejected.iter().filter(|known| is_earlier(known)).map(|known| known.op.op_id.clone()).collect();
    inner.rejected.retain(|known| !is_earlier(known));
    inner.rejected.push(rejected);
    replaced
}

async fn forget_rejected(db: Option<&DeviceStore>, op_id: &str) {
    let Some(db) = db else { return };
    if let Err(e) = db.delete(device_store::REJECTED, op_id).await {
        logger::warn("sync_core", &format!("could not remove refused op from this device: op_id={op_id} error={e}"));
    }
}

/// `refused` never reaches the server: the edits of the same cell queued after it that started from its value start
/// where it did. Returns those this changed.
pub(crate) fn go_on_without(inner: &mut Inner, refused: &QueuedOp) -> Vec<QueuedOp> {
    let mut changed = Vec::new();
    for next in inner.queue.iter_mut().filter(|queued| queued.target() == refused.target() && !is_same_op(queued, refused)) {
        if start_before(refused, &mut next.data) {
            changed.push(next.clone());
        }
    }
    changed
}

/// Attempts after which an op the server keeps failing to apply (storage trouble, not a refusal) is kept as
/// refused (Retry / Discard) instead of holding back every change queued after it (~2 min of back-off).
pub(crate) const SERVER_FAILURE_LIMIT: u32 = 8;

/// The op won't go out as it is: kept as refused (on the device and shown), out of the queue, reported.
pub(crate) async fn refuse_op(inner: &Rc<RefCell<Inner>>, db: Option<&DeviceStore>, op: &QueuedOp, reason: &str) {
    keep_rejected(inner, db, op, reason).await;
    if let Some(db) = db {
        idb_delete_sent(db, op).await;
    }
    inner.borrow_mut().queue.retain(|q| !is_same_op(q, op));
    let changed = go_on_without(&mut inner.borrow_mut(), op);
    if let Some(db) = db {
        for next in &changed {
            idb_put(inner, db, next).await;
        }
    }
    emit_error(inner, &format!("Op {} rejected: {reason}", op.op_id));
    emit_queue_change(inner);
}

/// Takes a refused op out of the rejected store (to retry or discard it).
pub(crate) async fn take_rejected(inner: &Rc<RefCell<Inner>>, op_id: &str) -> Option<RejectedOp> {
    let (taken, db) = {
        let mut g = inner.borrow_mut();
        let index = g.rejected.iter().position(|r| r.op.op_id == op_id)?;
        (g.rejected.remove(index), g.db.clone())
    };
    forget_rejected(db.as_deref(), op_id).await;
    emit_queue_change(inner);
    Some(taken)
}
