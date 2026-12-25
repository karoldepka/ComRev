//! The client's state, and its callbacks into JavaScript.

use super::*;

// ── Inner state ────────────────────────────────────────────────────────────────

pub(crate) struct Inner {
    pub(crate) base_url: String,
    pub(crate) queue: Vec<QueuedOp>,
    /// Refused by the server, waiting for the user's Retry or Discard (also in IDB).
    pub(crate) rejected: Vec<RejectedOp>,
    /// Refused changes being taken out of the device store (their op_ids), as the user retried or discarded them.
    pub(crate) leaving_rejected: std::collections::HashSet<String>,
    pub(crate) flushing: bool,
    /// The changes on their way to the server now (their op_ids).
    pub(crate) sending: std::collections::HashSet<String>,
    /// How many changes the next request may take (see flush.rs).
    pub(crate) batch_size: usize,
    pub(crate) db: Option<Rc<DeviceStore>>,
    /// Changes to be written to the device's store next, and whether a write is under way.
    pub(crate) to_store: Vec<ToStore>,
    pub(crate) storing: bool,
    /// Why this device could not store the last changes, in plain words (None: it could).
    pub(crate) storage_fault: Option<String>,
    pub(crate) on_queue_change: Option<js_sys::Function>,
    pub(crate) on_sent: Option<js_sys::Function>,
    pub(crate) on_refused: Option<js_sys::Function>,
    pub(crate) on_event: Option<js_sys::Function>,
    pub(crate) event_stream: EventStream,
    pub(crate) next_seq: u64,
    /// This device's hybrid logical clock: stamps each op with when the user did it.
    pub(crate) clock: hlc::Clock,
    /// Ops taken over from the device store that this tab did not queue (another tab, an earlier session):
    /// when one disappears from the store, whoever queued it has sent it.
    pub(crate) adopted: std::collections::HashSet<String>,
    /// The operations made in this tab and the server events it has processed.
    pub(crate) operations: operations::PageOperations,
    /// Who is signed in: changes are made and sent, and histories read, as them.
    pub(crate) user_id: Option<String>,
    /// Operations kept on this device (its own that were sent, others' it was shown).
    pub(crate) kept: KeptOperations,
}

/// Edits per page of a history read from this device (the server's pages are as long).
pub(crate) const HISTORY_PAGE_SIZE: i64 = 100;

/// Event (not from the server) telling the page to reload what it shows: the stream was down for a while.
pub(crate) const RESYNC_EVENT_JSON: &str = r#"{"resync":{}}"#;

pub(crate) use sync_model::operations::ALPHANUMERIC;

impl Inner {
    /// The device store can't be opened. (While it opens, that is not known yet.)
    pub(crate) fn has_no_store(&self) -> bool {
        self.db.is_none() && self.storage_fault.is_some()
    }

    pub(crate) fn is_sending(&self, op: &QueuedOp) -> bool {
        self.sending.contains(&op.op_id)
    }

    /// The changes to send as whoever is signed in; those someone else made here wait for them.
    pub(crate) fn own_queue(&self) -> impl Iterator<Item = &QueuedOp> {
        self.queue.iter().filter(|op| !self.is_others(op))
    }

    /// The refused changes of whoever is signed in.
    pub(crate) fn own_rejected(&self) -> impl Iterator<Item = &RejectedOp> {
        self.rejected.iter().filter(|refused| !self.is_others(&refused.op))
    }

    pub(crate) fn is_others(&self, op: &QueuedOp) -> bool {
        op.is_of_someone_else(self.user_id.as_deref())
    }

    /// How many changes on this device wait for someone else to sign in again.
    pub(crate) fn others_waiting(&self) -> usize {
        self.queue.iter().chain(self.rejected.iter().map(|refused| &refused.op)).filter(|op| self.is_others(op)).count()
    }

    pub(crate) fn new(base_url: String) -> Self {
        Inner {
            base_url,
            queue: Vec::new(),
            rejected: Vec::new(),
            leaving_rejected: std::collections::HashSet::new(),
            flushing: false,
            sending: std::collections::HashSet::new(),
            batch_size: 1,
            db: None,
            to_store: Vec::new(),
            storing: false,
            storage_fault: None,
            on_queue_change: None,
            on_sent: None,
            on_refused: None,
            on_event: None,
            event_stream: EventStream::default(),
            next_seq: 0,
            clock: hlc::Clock::new(nanoid::nanoid!(8, &ALPHANUMERIC)),
            adopted: std::collections::HashSet::new(),
            operations: operations::PageOperations::default(),
            user_id: None,
            kept: KeptOperations::default(),
        }
    }
}

// ── Callbacks into JS ──────────────────────────────────────────────────────────
// Called with no borrow of `inner` held: a callback reads the client back (queue summary) or queues a change,
// which would panic on a held borrow (and the panic was swallowed, so the status silently went stale).

pub(crate) fn call_js(what: &str, cb: Option<js_sys::Function>, arg: &JsValue) {
    if let Some(cb) = cb {
        if let Err(e) = cb.call1(&JsValue::NULL, arg) {
            logger::error("sync_core", &format!("{what} callback failed: {e:?}"));
        }
    }
}

/// The server has this change now.
pub(crate) fn emit_sent(inner: &Rc<RefCell<Inner>>, op: &QueuedOp) {
    let cb = inner.borrow().on_sent.clone();
    call_js("sent change", cb, &JsValue::from_str(&op.as_json().to_string()));
}

/// The queue, or how sending something in it goes, is no longer as the page last read it.
pub(crate) fn emit_queue_change(inner: &Rc<RefCell<Inner>>) {
    let (cb, len) = {
        let g = inner.borrow();
        (g.on_queue_change.clone(), g.own_queue().count() as u32)
    };
    call_js("queue change", cb, &JsValue::from(len));
}

/// The server refused this change (it is among those refused now).
pub(crate) fn emit_refused(inner: &Rc<RefCell<Inner>>, op: &QueuedOp) {
    let cb = inner.borrow().on_refused.clone();
    call_js("refused change", cb, &JsValue::from_str(&op.op_id));
}

pub(crate) fn emit_event(inner: &Rc<RefCell<Inner>>, event_json: &str) {
    let cb = inner.borrow().on_event.clone();
    call_js("event", cb, &JsValue::from_str(event_json));
}
