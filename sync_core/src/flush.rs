//! Sending the queue: one change at a time, in order, again and again until the server answers.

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
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Rescanned {
    pub(crate) taken_over: usize,
    pub(crate) sent_elsewhere: usize,
    pub(crate) newer_versions: usize,
}

/// Brings this tab's queue in line with what the device store (shared by all tabs) holds: changes there that this tab
/// does not have (queued by another tab, or left by one that closed, crashed or got stuck) are taken over; newer
/// versions of a taken-over change replace this tab's copy; taken-over changes gone from the store were sent by whoever
/// queued them. What was made in this tab stays as it is: only this tab writes its records.
pub(crate) fn take_over(inner: &mut Inner, stored: Vec<QueuedOp>) -> Rescanned {
    let mut stored_by_id: std::collections::HashMap<String, QueuedOp> = stored.into_iter().map(|op| (op.op_id.clone(), op)).collect();
    let adopted = std::mem::take(&mut inner.adopted);
    let sending = inner.sending.clone();
    let is_sending = |op: &QueuedOp| sending.as_ref() == Some(&op.op_id);
    let before = inner.queue.len();
    inner.queue.retain(|op| !adopted.contains(&op.op_id) || stored_by_id.contains_key(&op.op_id) || is_sending(op));
    let sent_elsewhere = before - inner.queue.len();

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
    Rescanned { taken_over, sent_elsewhere, newer_versions }
}

/// Takes over what the device store has for this tab to send (`take_over`). Sending a change twice is harmless (the
/// server knows it by its operation id).
pub(crate) async fn rescan_device_queue(inner: &Rc<RefCell<Inner>>) {
    let db = inner.borrow().db.clone();
    let Some(db) = db else {
        // The store did not open when the page loaded: it may by now.
        if let Err(e) = open_device_queue(inner).await {
            logger::debug("sync_core", &format!("device store still unavailable: {e}"));
        }
        return;
    };
    let stored = match idb_load_all(&db).await {
        Ok(stored) => stored,
        // Not known what is there: nothing may be taken for sent elsewhere.
        Err(e) => return logger::error("sync_core", &format!("device queue rescan skipped: {e}")),
    };
    if store_again_after_reconnect(inner, &db).await {
        return;
    }
    let rescanned = take_over(&mut inner.borrow_mut(), stored);
    if rescanned != Rescanned::default() {
        logger::info("sync_core", &format!("device queue rescan: {rescanned:?}"));
        emit_queue_change(inner);
    }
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

/// Takes the first queued change to send it. From now on the server may have it, whatever comes of this attempt.
pub(crate) fn begin_sending_first(inner: &mut Inner) -> Option<QueuedOp> {
    let first = inner.queue.first_mut()?;
    if first.stage == Stage::Waiting {
        first.stage = Stage::SendingBegan;
    }
    let op = first.clone();
    inner.sending = Some(op.op_id.clone());
    Some(op)
}

pub(crate) async fn do_flush(inner: Rc<RefCell<Inner>>) {
    // Guard: don't run multiple flushes concurrently
    {
        let mut g = inner.borrow_mut();
        if g.flushing || g.queue.is_empty() {
            logger::debug(
                "sync_core",
                &format!(
                    "flush skipped: flushing={} queue_len={}",
                    g.flushing,
                    g.queue.len()
                ),
            );
            return;
        }
        logger::debug(
            "sync_core",
            &format!("flush started: queue_len={}", g.queue.len()),
        );
        g.flushing = true;
    }

    loop {
        // The first op, without holding the borrow across await
        let (base_url, op, db_ref) = {
            let mut g = inner.borrow_mut();
            let Some(op) = begin_sending_first(&mut g) else { break };
            (g.base_url.clone(), op, g.db.clone())
        };

        let Some(client_op) = op.clone().into_client_op() else {
            // Malformed op — drop it
            logger::warn(
                "sync_core",
                &format!("dropping malformed op: op_id={} kind={}", op.op_id, op.kind),
            );
            inner.borrow_mut().queue.remove(0);
            emit_queue_change(&inner);
            continue;
        };

        let mut client = grpc_client(&base_url);
        logger::debug(
            "sync_core",
            &format!(
                "sending op: op_id={} kind={} retries={}",
                op.op_id, op.kind, op.retries
            ),
        );
        let sent = within(OP_DEADLINE_MS, &format!("apply_op {}", op.op_id), client.apply_op(tonic::Request::new(client_op))).await;
        // No answer in time: retried like a network error (applying an op twice gives the same result).
        match sent.unwrap_or_else(|| Err(tonic::Status::deadline_exceeded("no answer from the server in time"))) {
            Ok(resp) => {
                let result = resp.into_inner();
                // Later edits here come after what the server has seen (a device clock running slow).
                inner.borrow_mut().clock.observe(result.server_time_ms);
                if result.ok {
                    logger::info(
                        "sync_core",
                        &format!("op acknowledged: op_id={} kind={}", op.op_id, op.kind),
                    );
                    // Kept first: after a crash before the next step it is sent and kept again, never missing.
                    keep_sent(&inner, &op).await;
                    // Persist success: remove this op from IDB, then from memory.
                    if let Some(db) = &db_ref {
                        idb_delete_sent(db, &op).await;
                    }
                    inner.borrow_mut().queue.retain(|q| !is_same_op(q, &op));
                    emit_queue_change(&inner);

                    // Emit ack as server event
                    let ack_json = serde_json::json!({
                        "ack": { "op_id": op.op_id, "response": result.response }
                    });
                    emit_event(&inner, &ack_json.to_string());
                } else {
                    logger::warn(
                        "sync_core",
                        &format!(
                            "op rejected: op_id={} kind={} error={}",
                            op.op_id, op.kind, result.error
                        ),
                    );
                    // Definite refusal: kept in the rejected store (Retry / Discard), reported, never dropped.
                    refuse_op(&inner, db_ref.as_deref(), &op, &result.error).await;
                }
            }
            Err(status) => {
                // Network error — log, back off and retry
                logger::warn(
                    "sync_core",
                    &format!(
                        "apply_op '{}' failed (attempt {}): {status}",
                        op.op_id,
                        op.retries + 1,
                    ),
                );
                // The server got it but could not apply it now (Aborted: e.g. its database timed out): retried,
                // but after SERVER_FAILURE_LIMIT attempts kept as refused so the changes after it go out.
                if status.code() == tonic::Code::Aborted && op.retries + 1 >= SERVER_FAILURE_LIMIT {
                    let reason = format!("the server could not apply it ({} attempts): {}", op.retries + 1, status.message());
                    refuse_op(&inner, db_ref.as_deref(), &op, &reason).await;
                    continue;
                }
                // Retry forever, backing off (1s, 2s, 4s … 30s) so an offline device doesn't spin;
                // coming back online triggers an immediate flush (trigger_flush on the 'online' event).
                let delay_ms = {
                    let mut g = inner.borrow_mut();
                    if let Some(failed) = g.queue.iter_mut().find(|queued| is_same_op(queued, &op)) {
                        failed.retries += 1;
                        failed.last_error = Some(format!("{:?}: {}", status.code(), status.message()));
                    }
                    g.sending = None;
                    g.flushing = false;
                    retry_delay_ms(op.retries)
                };
                let inner2 = Rc::clone(&inner);
                wasm_bindgen_futures::spawn_local(async move {
                    TimeoutFuture::new(delay_ms).await;
                    do_flush(inner2).await;
                });
                return;
            }
        }
    }

    {
        let mut g = inner.borrow_mut();
        g.sending = None;
        g.flushing = false;
        logger::debug(
            "sync_core",
            &format!("flush finished: queue_len={}", g.queue.len()),
        );
    }
}
