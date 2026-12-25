//! The queue on this device (IndexedDB) and the refused changes kept there.

use super::*;

// ── IDB helpers ────────────────────────────────────────────────────────────────

/// A queued change to be written to the device's store, and whom to tell when that is over.
pub(crate) struct ToStore {
    pub(crate) op: QueuedOp,
    done: js_sys::Function,
}

/// Changes written together at most: more would keep a slow device from answering in time.
const STORED_AT_ONCE: usize = 250;

/// Stores a queued change on the device; returns when that is over (one that could not be stored is marked as being in
/// this tab only). Changes that come while others are being written are written together, next: each write waits for the
/// disk, so one by one a big paste took many seconds.
pub(crate) async fn idb_put(inner: &Rc<RefCell<Inner>>, op: &QueuedOp) {
    let stored = js_sys::Promise::new(&mut |done, _| inner.borrow_mut().to_store.push(ToStore { op: op.clone(), done }));
    if !std::mem::replace(&mut inner.borrow_mut().storing, true) {
        wasm_bindgen_futures::spawn_local(store_waiting(Rc::clone(inner)));
    }
    // It is only ever fulfilled.
    let _ = wasm_bindgen_futures::JsFuture::from(stored).await;
}

/// Writes the changes waiting for that until there are none.
async fn store_waiting(inner: Rc<RefCell<Inner>>) {
    loop {
        let (batch, db) = {
            let mut g = inner.borrow_mut();
            let count = g.to_store.len().min(STORED_AT_ONCE);
            let batch: Vec<ToStore> = g.to_store.drain(..count).collect();
            g.storing = !batch.is_empty();
            (batch, g.db.clone())
        };
        if batch.is_empty() {
            return;
        }
        if let Some(db) = &db {
            let ops: Vec<&QueuedOp> = batch.iter().map(|waiting| &waiting.op).collect();
            let left_out = store_together(&inner, db, &ops).await;
            let is_news = note_left_out(&mut inner.borrow_mut(), &ops, &left_out);
            store_again_after_reconnect(&inner, db);
            if is_news {
                emit_queue_change(&inner);
            }
        }
        batch.iter().for_each(told_done);
    }
}

fn told_done(stored: &ToStore) {
    if let Err(e) = stored.done.call0(&JsValue::NULL) {
        logger::error("sync_core", &format!("could not tell that a change is stored: {e:?}"));
    }
}

/// Changes this device could not store (their op_ids), with the reason.
pub(crate) type LeftOut = std::collections::HashMap<String, String>;

/// Writes these changes at once, or if that fails one by one (one may be too large for the room there is). Returns those
/// that could not be stored.
async fn store_together(inner: &Rc<RefCell<Inner>>, db: &DeviceStore, ops: &[&QueuedOp]) -> LeftOut {
    let Err(together) = db.put_all(device_store::QUEUE, ops).await else { return LeftOut::new() };
    logger::warn("sync_core", &format!("could not store {} changes at once: {together}", ops.len()));
    // The others would only wait for the same silence.
    if ops.len() == 1 || together == device_store::NO_ANSWER {
        return ops.iter().map(|op| (op.op_id.clone(), together.clone())).collect();
    }
    let mut left_out = LeftOut::new();
    for op in ops {
        // Sent (and removed) meanwhile: stays removed.
        if !inner.borrow().queue.iter().any(|queued| is_same_op(queued, op)) {
            continue;
        }
        if let Err(e) = db.put(device_store::QUEUE, op).await {
            logger::error("sync_core", &format!("could not store op on this device: op_id={} error={e}", op.op_id));
            left_out.insert(op.op_id.clone(), e);
        }
    }
    left_out
}

/// Marks which of these changes, just written to the device, it could not store. Returns whether that is news.
pub(crate) fn note_left_out(inner: &mut Inner, ops: &[&QueuedOp], left_out: &LeftOut) -> bool {
    let fault = left_out.values().next().map(|error| plain_fault(error).to_owned());
    let mut is_news = std::mem::replace(&mut inner.storage_fault, fault.clone()) != fault;
    let written: std::collections::HashSet<&str> = ops.iter().map(|op| op.op_id.as_str()).collect();
    for queued in inner.queue.iter_mut().filter(|queued| written.contains(queued.op_id.as_str())) {
        let only_here = left_out.contains_key(&queued.op_id);
        is_news |= std::mem::replace(&mut queued.only_here, only_here) != only_here;
    }
    is_news
}

/// Why this device can't store changes, for people (the error itself is in the log).
pub(crate) fn plain_fault(error: &str) -> &'static str {
    if error.contains(device_store::FULL) {
        "the browser's storage is full"
    } else if error.contains(device_store::NO_ANSWER) {
        device_store::NO_ANSWER
    } else {
        "the browser's storage does not work"
    }
}

/// The device store can't be opened: everything is in this tab only, until it can.
pub(crate) fn note_unavailable(inner: &mut Inner, error: &str) {
    inner.storage_fault = Some(plain_fault(error).to_owned());
    inner.queue.iter_mut().for_each(|op| op.only_here = true);
}

/// Tries once more to store what this device could not, or what may be gone from it.
pub(crate) async fn store_left_out(inner: Rc<RefCell<Inner>>) {
    let (waiting, refused, db) = {
        let g = inner.borrow();
        let waiting: Vec<QueuedOp> = g.queue.iter().filter(|op| op.only_here).cloned().collect();
        let refused: Vec<RejectedOp> = g.rejected.iter().filter(|refused| !refused.on_device).cloned().collect();
        (waiting, refused, g.db.clone())
    };
    let Some(db) = db else { return };
    if waiting.is_empty() && refused.is_empty() {
        return;
    }
    logger::info("sync_core", &format!("storing on this device again: waiting={} refused={}", waiting.len(), refused.len()));
    futures_util::future::join_all(waiting.iter().map(|op| idb_put(&inner, op))).await;
    for refused in &refused {
        store_refused(&inner, &db, refused).await;
    }
    emit_queue_change(&inner);
}

/// Stores a refused change again, unless it was sent again or discarded meanwhile.
async fn store_refused(inner: &Rc<RefCell<Inner>>, db: &DeviceStore, refused: &RejectedOp) {
    let is_it = |known: &RejectedOp| known.op.op_id == refused.op.op_id;
    if !inner.borrow().rejected.iter().any(is_it) {
        return;
    }
    match db.put(device_store::REJECTED, refused).await {
        Ok(()) => inner.borrow_mut().rejected.iter_mut().filter(|known| is_it(known)).for_each(|known| known.on_device = true),
        Err(e) => logger::error("sync_core", &format!("could not store refused op again on this device: op_id={} error={e}", refused.op.op_id)),
    }
}

/// After the browser closed the device store and it was opened again, it may be empty: everything this tab still
/// holds (waiting and refused changes) is written again. Returns whether that is needed.
pub(crate) fn store_again_after_reconnect(inner: &Rc<RefCell<Inner>>, db: &DeviceStore) -> bool {
    if !db.take_reconnected() {
        return false;
    }
    {
        let mut g = inner.borrow_mut();
        g.queue.iter_mut().for_each(|op| op.only_here = true);
        g.rejected.iter_mut().for_each(|refused| refused.on_device = false);
    }
    wasm_bindgen_futures::spawn_local(store_left_out(Rc::clone(inner)));
    true
}

/// Whether what the device store holds under an op's id is this very op (or an earlier edit it replaced), not a later
/// edit that took over its record (the tab that made it edited again, while this one had taken it over and sent it).
pub(crate) fn is_no_later(stored: &QueuedOp, sent: &QueuedOp) -> bool {
    stored.hlc <= sent.hlc
}

/// Removes an op the server has (or refused) from the device, unless a later edit took over its record meanwhile: that
/// one still has to go out. A failure only means it may be sent again (ops are idempotent), so it is logged.
pub(crate) async fn idb_delete_sent(inner: &Rc<RefCell<Inner>>, db: &DeviceStore, op: &QueuedOp) {
    // Not written yet: it must not be after this.
    let not_written = take_from_waiting(&mut inner.borrow_mut().to_store, op);
    not_written.iter().for_each(told_done);
    let no_later = |stored: &JsValue| {
        device_store::from_object::<QueuedOp>(stored).map_or(true, |stored| is_no_later(&stored, op))
    };
    match db.delete_if(device_store::QUEUE, &op.op_id, &no_later).await {
        Ok(true) => {}
        Ok(false) => logger::debug("sync_core", &format!("nothing to remove from this device, or a later edit that stays to be sent: op_id={}", op.op_id)),
        Err(e) => logger::warn("sync_core", &format!("could not remove sent op from this device: op_id={} error={e}", op.op_id)),
    }
}

fn take_from_waiting(to_store: &mut Vec<ToStore>, op: &QueuedOp) -> Vec<ToStore> {
    let (taken, kept) = std::mem::take(to_store).into_iter().partition(|waiting| is_same_op(&waiting.op, op));
    *to_store = kept;
    taken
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
    let mut rejected = RejectedOp { op: op.clone(), reason: reason.to_string(), rejected_at: js_sys::Date::now() as u64, on_device: false };
    if let Some(db) = db {
        match db.put(device_store::REJECTED, &rejected).await {
            Ok(()) => rejected.on_device = true,
            Err(e) => logger::error("sync_core", &format!("could not store refused op on this device: op_id={} error={e}", op.op_id)),
        }
    }
    let replaced = replace_rejected(&mut inner.borrow_mut(), rejected);
    for op_id in replaced.iter().filter(|op_id| **op_id != op.op_id) {
        forget_rejected(db, op_id).await;
    }
}

/// Adds a refused change to those shown, in place of the same person's earlier ones of the same thing (returned: their
/// records).
pub(crate) fn replace_rejected(inner: &mut Inner, rejected: RejectedOp) -> Vec<String> {
    let is_earlier = |known: &RejectedOp| known.op.target() == rejected.op.target() && known.op.user_id == rejected.op.user_id;
    let replaced = inner.rejected.iter().filter(|known| is_earlier(known)).map(|known| known.op.op_id.clone()).collect();
    inner.rejected.retain(|known| !is_earlier(known));
    inner.rejected.push(rejected);
    replaced
}

/// Brings the refused changes shown here in line with those on the device (`stored`), which all tabs share: those
/// refused in another tab are added, those sent again or discarded there go. Returns whether that changed anything.
pub(crate) fn follow_rejected(inner: &mut Inner, stored: Vec<RejectedOp>) -> bool {
    let shown_before = inner.rejected.len();
    inner.rejected.retain(|known| !known.on_device || stored.iter().any(|refused| refused.op.op_id == known.op.op_id));
    let mut changed = inner.rejected.len() != shown_before;
    for refused in stored {
        let known = inner.rejected.iter().any(|known| known.op.op_id == refused.op.op_id);
        if !known && !inner.leaving_rejected.contains(&refused.op.op_id) {
            inner.rejected.push(RejectedOp { on_device: true, ..refused });
            changed = true;
        }
    }
    changed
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
    let is_next = |queued: &QueuedOp| queued.target() == refused.target() && queued.user_id == refused.user_id && !is_same_op(queued, refused);
    for next in inner.queue.iter_mut().filter(|queued| is_next(queued)) {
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
        idb_delete_sent(inner, db, op).await;
    }
    inner.borrow_mut().queue.retain(|q| !is_same_op(q, op));
    let changed = go_on_without(&mut inner.borrow_mut(), op);
    if db.is_some() {
        for next in &changed {
            idb_put(inner, next).await;
        }
    }
    logger::error("sync_core", &format!("change refused: op_id={} reason={reason}", op.op_id));
    emit_refused(inner, op);
    emit_queue_change(inner);
}

/// Takes a refused op out of the rejected store (to retry or discard it).
pub(crate) async fn take_rejected(inner: &Rc<RefCell<Inner>>, op_id: &str) -> Option<RejectedOp> {
    let (taken, db) = {
        let mut g = inner.borrow_mut();
        let index = g.rejected.iter().position(|r| r.op.op_id == op_id)?;
        g.leaving_rejected.insert(op_id.to_string());
        (g.rejected.remove(index), g.db.clone())
    };
    forget_rejected(db.as_deref(), op_id).await;
    inner.borrow_mut().leaving_rejected.remove(op_id);
    emit_queue_change(inner);
    Some(taken)
}
