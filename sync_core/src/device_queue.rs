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

/// Removes a sent op from the device; a failure only means it may be sent again (ops are idempotent), so it is logged.
pub(crate) async fn idb_delete(db: &DeviceStore, op_id: &str) {
    if let Err(e) = db.delete(device_store::QUEUE, op_id).await {
        logger::warn("sync_core", &format!("could not remove sent op from this device: op_id={op_id} error={e}"));
    }
}

/// The changes waiting on the device, oldest first. An error means they are not known, never that there are none.
pub(crate) async fn idb_load_all(db: &DeviceStore) -> Result<Vec<QueuedOp>, String> {
    let mut ops: Vec<QueuedOp> = db.load_all(device_store::QUEUE).await?;
    ops.sort_by_key(|o| o.seq);
    Ok(ops)
}

/// Moves a refused op to the rejected store (on the device and in memory): kept and shown, never dropped.
pub(crate) async fn keep_rejected(inner: &Rc<RefCell<Inner>>, db: Option<&DeviceStore>, op: &QueuedOp, reason: &str) {
    let rejected = RejectedOp { op: op.clone(), reason: reason.to_string(), rejected_at: js_sys::Date::now() as u64 };
    if let Some(db) = db {
        if let Err(e) = db.put(device_store::REJECTED, &rejected).await {
            logger::error("sync_core", &format!("could not store refused op on this device: op_id={} error={e}", op.op_id));
        }
    }
    let mut g = inner.borrow_mut();
    g.rejected.retain(|r| r.op.op_id != op.op_id);
    g.rejected.push(rejected);
}

/// Attempts after which an op the server keeps failing to apply (storage trouble, not a refusal) is kept as
/// refused (Retry / Discard) instead of holding back every change queued after it (~2 min of back-off).
pub(crate) const SERVER_FAILURE_LIMIT: u32 = 8;

/// The op won't go out as it is: kept as refused (on the device and shown), out of the queue, reported.
pub(crate) async fn refuse_op(inner: &Rc<RefCell<Inner>>, db: Option<&DeviceStore>, op: &QueuedOp, reason: &str) {
    keep_rejected(inner, db, op, reason).await;
    // A newer op under the same id still goes out.
    if !is_superseded(inner, op) {
        if let Some(db) = db {
            idb_delete(db, &op.op_id).await;
        }
    }
    inner.borrow_mut().queue.retain(|q| !is_same_op(q, op));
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
    if let Some(db) = &db {
        if let Err(e) = db.delete(device_store::REJECTED, op_id).await {
            logger::warn("sync_core", &format!("could not remove refused op from this device: op_id={op_id} error={e}"));
        }
    }
    emit_queue_change(inner);
    Some(taken)
}
