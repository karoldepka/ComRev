//! Sending the queue: one change at a time, in order, again and again until the server answers.

use super::*;

// ── Flush logic ────────────────────────────────────────────────────────────────

/// The same queued op (re-enqueueing an id replaces it with a new seq).
pub(crate) fn is_same_op(queued: &QueuedOp, op: &QueuedOp) -> bool {
    queued.op_id == op.op_id && queued.seq == op.seq
}

/// A newer op with the same id was queued while `op` was in flight: its IDB record (same key) must stay.
pub(crate) fn is_superseded(inner: &Rc<RefCell<Inner>>, op: &QueuedOp) -> bool {
    inner.borrow().queue.iter().any(|queued| queued.op_id == op.op_id && queued.seq != op.seq)
}

pub(crate) const RETRY_MAX_DELAY_MS: u32 = 30_000;

/// How often each tab checks the device store for changes still to send that it does not know about.
pub(crate) const RESCAN_INTERVAL_MS: u32 = 15_000;

/// Brings this tab's queue in line with the device store (shared by all tabs): changes there that this tab does
/// not have (queued by another tab, or left by one that closed, crashed or got stuck) are taken over and sent;
/// newer versions of a change replace this tab's copy; taken-over changes gone from the store were sent by
/// whoever queued them. Sending a change twice is harmless (applying it again gives the same result).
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
    let (taken_over, finished_elsewhere, updated) = {
        let mut g = inner.borrow_mut();
        let stored_by_id: std::collections::HashMap<&str, &QueuedOp> =
            stored.iter().map(|op| (op.op_id.as_str(), op)).collect();
        let in_flight = in_flight_op(&g);

        let adopted = std::mem::take(&mut g.adopted);
        let before = g.queue.len();
        g.queue.retain(|op| {
            !adopted.contains(&op.op_id)
                || stored_by_id.contains_key(op.op_id.as_str())
                || in_flight.as_ref() == Some(&(op.op_id.clone(), op.seq))
        });
        let finished_elsewhere = before - g.queue.len();

        // A newer version of the same change (edited again in another tab) replaces this tab's copy, under a
        // fresh local seq so an ack of the older copy in flight never counts for it.
        let mut updated = 0;
        let mut next_seq = g.next_seq;
        for op in g.queue.iter_mut() {
            // The copy on its way stays as sent: its answer is about it (a later version follows it, see enqueue).
            if in_flight.as_ref() == Some(&(op.op_id.clone(), op.seq)) {
                continue;
            }
            if let Some(newer) = stored_by_id.get(op.op_id.as_str()).filter(|stored| stored.enqueued_at > op.enqueued_at) {
                *op = (*newer).clone();
                op.seq = next_seq;
                next_seq += 1;
                updated += 1;
            }
        }

        let known: std::collections::HashSet<String> = g.queue.iter().map(|op| op.op_id.clone()).collect();
        let mut missing: Vec<QueuedOp> = stored.iter().filter(|op| !known.contains(&op.op_id)).cloned().collect();
        missing.sort_by_key(|op| (op.enqueued_at, op.seq));
        let mut adopted: std::collections::HashSet<String> =
            adopted.into_iter().filter(|id| known.contains(id)).collect();
        for op in &mut missing {
            op.seq = next_seq;
            next_seq += 1;
            adopted.insert(op.op_id.clone());
        }
        let taken_over = missing.len();
        g.queue.extend(missing);
        g.adopted = adopted;
        g.next_seq = next_seq;
        (taken_over, finished_elsewhere, updated)
    };
    if taken_over + finished_elsewhere + updated > 0 {
        logger::info(
            "sync_core",
            &format!(
                "device queue rescan: taken over={taken_over} sent elsewhere={finished_elsewhere} newer versions={updated}"
            ),
        );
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
        // Peek the first op without holding the borrow across await
        let (base_url, op, db_ref) = {
            let g = inner.borrow();
            if g.queue.is_empty() {
                break;
            }
            (g.base_url.clone(), g.queue[0].clone(), g.db.clone())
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
                    // Persist success: remove this op (not a newer edit queued under the same id
                    // while it was in flight) from IDB, then from memory.
                    if !is_superseded(&inner, &op) {
                        if let Some(db) = &db_ref {
                            idb_delete_sent(db, &op).await;
                        }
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
                    if let Some(first) = g.queue.first_mut() {
                        first.retries += 1;
                        first.last_error = Some(format!("{:?}: {}", status.code(), status.message()));
                    }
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
        g.flushing = false;
        logger::debug(
            "sync_core",
            &format!("flush finished: queue_len={}", g.queue.len()),
        );
    }
}
