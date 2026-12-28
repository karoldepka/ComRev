//! Sending the queue: in order, several changes in a request, again and again until the server answers.

use prost::Message;

use super::*;

// ── Flush logic ────────────────────────────────────────────────────────────────

/// The same queued op, not an edit that took over its record.
pub(crate) fn is_same_op(queued: &QueuedOp, op: &QueuedOp) -> bool {
    queued.op_id == op.op_id && queued.operation_id == op.operation_id
}

pub(crate) const RETRY_MAX_DELAY_MS: u32 = 30_000;

/// How often each tab checks the device store for changes still to send that it does not know about.
pub(crate) const RESCAN_INTERVAL_MS: u32 = 15_000;

/// What a look at the device store changed in this tab's queue.
#[derive(Debug, Default)]
pub(crate) struct Rescanned {
    pub(crate) taken_over: usize,
    pub(crate) newer_versions: usize,
    /// Those whoever queued them has sent (or was refused).
    pub(crate) gone: Vec<QueuedOp>,
}

impl Rescanned {
    pub(crate) fn is_nothing(&self) -> bool {
        self.taken_over + self.newer_versions + self.gone.len() == 0
    }
}

/// Brings this tab's queue in line with what the device store (shared by all tabs) holds: changes there that this tab
/// does not have (queued by another tab, or left by one that closed, crashed or got stuck) are taken over; newer
/// versions of a taken-over change replace this tab's copy; taken-over changes gone from the store were sent by whoever
/// queued them. What was made in this tab stays as it is: only this tab writes its records.
pub(crate) fn take_over(inner: &mut Inner, stored: Vec<QueuedOp>) -> Rescanned {
    let mut stored_by_id: std::collections::HashMap<String, QueuedOp> = stored.into_iter().map(|op| (op.op_id.clone(), op)).collect();
    let adopted = std::mem::take(&mut inner.adopted);
    let sending = inner.sending.clone();
    let is_sending = |op: &QueuedOp| sending.contains(&op.op_id);
    let is_gone = |op: &QueuedOp| adopted.contains(&op.op_id) && !stored_by_id.contains_key(&op.op_id) && !is_sending(op);
    let (gone, kept): (Vec<QueuedOp>, Vec<QueuedOp>) = std::mem::take(&mut inner.queue).into_iter().partition(is_gone);
    inner.queue = kept;

    let mut newer_versions = 0;
    for op in inner.queue.iter_mut() {
        let Some(on_device) = stored_by_id.remove(&op.op_id) else { continue };
        // The copy on its way stays as sent: its answer is about it.
        if op.stage != Stage::FromDevice || is_sending(op) || on_device.hlc <= op.hlc {
            continue;
        }
        *op = QueuedOp { seq: inner.next_seq, ..on_device };
        inner.next_seq += 1;
        newer_versions += 1;
    }

    let mut missing: Vec<QueuedOp> = stored_by_id.into_values().collect();
    in_queue_order(&mut missing);
    let taken_over = missing.len();
    inner.adopted = inner.queue.iter().filter(|op| adopted.contains(&op.op_id)).map(|op| op.op_id.clone()).collect();
    for mut op in missing {
        op.seq = inner.next_seq;
        inner.next_seq += 1;
        inner.adopted.insert(op.op_id.clone());
        inner.queue.push(op);
    }
    Rescanned { taken_over, newer_versions, gone }
}

/// Takes over what the device store has for this tab to send (`take_over`). Sending a change twice is harmless (the
/// server knows it by its operation id).
pub(crate) async fn rescan_device_queue(inner: &Rc<RefCell<Inner>>) {
    let db = inner.borrow().db.clone();
    let Some(db) = db else {
        // The store did not open when the page loaded: it may by now.
        if let Err(e) = open_device_queue(inner).await {
            logger::debug("sync_core", &format!("device store still unavailable: {e}"));
            note_unavailable(&mut inner.borrow_mut(), &e);
        }
        return;
    };
    let stored = match idb_load_all(&db).await {
        Ok(stored) => stored,
        // Not known what is there: nothing may be taken for sent elsewhere.
        Err(e) => return logger::error("sync_core", &format!("device queue rescan skipped: {e}")),
    };
    if store_again_after_reconnect(inner, &db) {
        return;
    }
    store_left_out(Rc::clone(inner)).await;
    let rescanned = take_over(&mut inner.borrow_mut(), stored);
    let refusals_changed = match db.load_all::<RejectedOp>(device_store::REJECTED).await {
        Ok(stored) => follow_rejected(&mut inner.borrow_mut(), stored),
        Err(e) => {
            logger::error("sync_core", &format!("refused changes not read again: {e}"));
            false
        }
    };
    if rescanned.is_nothing() && !refusals_changed {
        return;
    }
    logger::info(
        "sync_core",
        &format!(
            "device queue rescan: taken over={} newer versions={} gone={} refusals changed={refusals_changed}",
            rescanned.taken_over,
            rescanned.newer_versions,
            rescanned.gone.len()
        ),
    );
    let was_refused = |op: &QueuedOp| inner.borrow().rejected.iter().any(|refused| refused.op.op_id == op.op_id);
    for op in rescanned.gone.iter().filter(|op| !was_refused(op)) {
        emit_sent(inner, op);
    }
    emit_queue_change(inner);
}

/// Rescan the device store now and then for the rest of the tab's life, sending whatever is found.
pub(crate) async fn keep_rescanning(inner: Rc<RefCell<Inner>>) {
    loop {
        TimeoutFuture::new(RESCAN_INTERVAL_MS).await;
        rescan_device_queue(&inner).await;
        if !inner.borrow().queue.is_empty() {
            do_flush(Rc::clone(&inner)).await;
        }
    }
}

/// 1s, 2s, 4s … capped at 30s.
pub(crate) fn retry_delay_ms(previous_retries: u32) -> u32 {
    1_000u32.saturating_mul(1u32 << previous_retries.min(5)).min(RETRY_MAX_DELAY_MS)
}

/// How many changes go out in one request, and how large they may be together (a larger one goes alone).
pub(crate) const MAX_BATCH: usize = 64;
const MAX_BATCH_BYTES: usize = 512 * 1024;

/// What goes out next.
pub(crate) enum Next {
    Nothing,
    /// Changes for one request, as the server takes them.
    Batch(Vec<(QueuedOp, ClientOp)>),
    /// Queued by a later version of the app (another tab's, say): this one cannot send it.
    Unknown(QueuedOp),
}

/// Takes the first queued changes of whoever is signed in, to send them. From now on the server may have them, whatever
/// comes of this attempt; therefore one at a time until the server answers, then twice as many each time.
///
/// Never two edits of the same thing: when the first is refused, the second starts from what the server has instead.
pub(crate) fn begin_sending(inner: &mut Inner) -> Next {
    let mut batch: Vec<(QueuedOp, ClientOp)> = Vec::new();
    let mut targets = std::collections::HashSet::new();
    let mut bytes = 0;
    for op in inner.own_queue().take(inner.batch_size) {
        let Some(message) = op.clone().into_client_op() else {
            if batch.is_empty() {
                return Next::Unknown(op.clone());
            }
            break;
        };
        bytes += message.encoded_len();
        if !targets.insert(op.target()) || (bytes > MAX_BATCH_BYTES && !batch.is_empty()) {
            break;
        }
        batch.push((op.clone(), message));
    }
    if batch.is_empty() {
        return Next::Nothing;
    }
    inner.sending = batch.iter().map(|(op, _)| op.op_id.clone()).collect();
    let sending = &inner.sending;
    for op in inner.queue.iter_mut().filter(|op| op.stage == Stage::Waiting && sending.contains(&op.op_id)) {
        op.stage = Stage::SendingBegan;
    }
    Next::Batch(batch)
}

/// Sends what waits, in its order, until nothing does. Not while that goes on already.
pub(crate) async fn do_flush(inner: Rc<RefCell<Inner>>) {
    if !begin_flush(&mut inner.borrow_mut()) {
        return;
    }
    loop {
        let next = begin_sending(&mut inner.borrow_mut());
        let db = inner.borrow().db.clone();
        match next {
            Next::Nothing => break,
            // Kept and shown, like any the server refuses.
            Next::Unknown(op) => refuse_op(&inner, db.as_deref(), &op, "this version of the app cannot send this kind of change").await,
            Next::Batch(batch) => {
                emit_queue_change(&inner);
                let Err((op, status)) = send(&inner, batch).await else {
                    let mut g = inner.borrow_mut();
                    g.batch_size = (g.batch_size * 2).min(MAX_BATCH);
                    continue;
                };
                inner.borrow_mut().batch_size = 1;
                tell_if_token_refused(&status);
                if !is_given_up(&op, &status) {
                    return try_later(&inner, &op, &status);
                }
                let reason = format!("the server could not apply it ({} attempts): {}", op.retries + 1, status.message());
                refuse_op(&inner, db.as_deref(), &op, &reason).await;
            }
        }
    }
    let mut g = inner.borrow_mut();
    end_flush(&mut g);
    logger::debug("sync_core", &format!("flush finished: queue_len={}", g.queue.len()));
}

fn begin_flush(inner: &mut Inner) -> bool {
    let to_send = inner.own_queue().count();
    if inner.flushing || to_send == 0 {
        logger::debug("sync_core", &format!("flush skipped: flushing={} to_send={to_send}", inner.flushing));
        return false;
    }
    logger::debug("sync_core", &format!("flush started: to_send={to_send}"));
    inner.flushing = true;
    true
}

fn end_flush(inner: &mut Inner) {
    inner.sending.clear();
    inner.flushing = false;
}

/// Sends the changes in one request and deals with each answer as it comes. An error: the first change without one,
/// and why; it and those after it stay to be sent again (doing a change twice gives the same result).
async fn send(inner: &Rc<RefCell<Inner>>, batch: Vec<(QueuedOp, ClientOp)>) -> Result<(), (QueuedOp, tonic::Status)> {
    let (ops, messages): (Vec<QueuedOp>, Vec<ClientOp>) = batch.into_iter().unzip();
    let mut client = grpc_client(&inner.borrow().base_url);
    let what = format!("sending {} changes from {}", ops.len(), ops[0].op_id);
    logger::debug("sync_core", &format!("{what}: kind={} retries={}", ops[0].kind, ops[0].retries));
    let mut answers = match in_time(&what, client.apply_ops(tonic::Request::new(ClientOps { ops: messages }))).await {
        Ok(response) => response.into_inner(),
        Err(status) => return Err((ops[0].clone(), status)),
    };
    for op in ops {
        let answer = in_time(&what, answers.message()).await;
        match answer.and_then(|answer| answer.ok_or_else(|| tonic::Status::unavailable("the server's answer ended too early"))) {
            Ok(answer) => take_answer(inner, &op, answer).await,
            Err(status) => return Err((op, status)),
        }
    }
    Ok(())
}

async fn in_time<T>(what: &str, answer: impl std::future::Future<Output = Result<T, tonic::Status>>) -> Result<T, tonic::Status> {
    within(OP_DEADLINE_MS, what, answer).await.unwrap_or_else(|| Err(tonic::Status::deadline_exceeded("no answer from the server in time")))
}

/// The server has the change, or refused it for good.
async fn take_answer(inner: &Rc<RefCell<Inner>>, op: &QueuedOp, answer: OpResult) {
    // Later edits here come after what the server has seen (a device clock running slow).
    inner.borrow_mut().clock.observe(answer.server_time_ms);
    let db = inner.borrow().db.clone();
    if !answer.ok {
        logger::warn("sync_core", &format!("op rejected: op_id={} kind={} error={}", op.op_id, op.kind, answer.error));
        // Kept in the rejected store (Retry / Discard), reported, never dropped.
        refuse_op(inner, db.as_deref(), op, &answer.error).await;
        inner.borrow_mut().sending.remove(&op.op_id);
        return;
    }
    logger::info("sync_core", &format!("op acknowledged: op_id={} kind={}", op.op_id, op.kind));
    let (tidied, sent) = (Rc::clone(inner), op.clone());
    storage_first("taking a sent change from the queue on this device", async move {
        // Kept first: after a crash before the next step it is sent and kept again, never missing.
        keep_sent(&tidied, &sent).await;
        if let Some(db) = &db {
            idb_delete_sent(&tidied, db, &sent).await;
        }
    })
    .await;
    {
        let mut g = inner.borrow_mut();
        g.queue.retain(|queued| !is_same_op(queued, op));
        g.sending.remove(&op.op_id);
    }
    emit_sent(inner, op);
    emit_queue_change(inner);
    let acknowledged = serde_json::json!({ "ack": { "op_id": op.op_id, "response": answer.response } });
    emit_event(inner, &acknowledged.to_string());
}

/// The server got it but could not apply it now (Aborted: e.g. its database timed out), and again and again: kept as
/// refused, so the changes after it go out.
fn is_given_up(op: &QueuedOp, status: &tonic::Status) -> bool {
    status.code() == tonic::Code::Aborted && op.retries + 1 >= SERVER_FAILURE_LIMIT
}

/// Sends again after a while, forever: 1s, 2s, 4s … 30s, so an offline device doesn't spin (coming back online sends at
/// once: trigger_flush).
fn try_later(inner: &Rc<RefCell<Inner>>, op: &QueuedOp, status: &tonic::Status) {
    logger::warn("sync_core", &format!("sending '{}' failed (attempt {}): {status}", op.op_id, op.retries + 1));
    {
        let mut g = inner.borrow_mut();
        if let Some(failed) = g.queue.iter_mut().find(|queued| is_same_op(queued, op)) {
            failed.retries += 1;
            failed.last_error = Some(format!("{:?}: {}", status.code(), status.message()));
        }
        end_flush(&mut g);
    }
    emit_queue_change(inner);
    let (inner, delay_ms) = (Rc::clone(inner), retry_delay_ms(op.retries));
    wasm_bindgen_futures::spawn_local(async move {
        TimeoutFuture::new(delay_ms).await;
        do_flush(inner).await;
    });
}
