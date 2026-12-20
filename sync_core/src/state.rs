//! The client's state, and its callbacks into JavaScript.

use super::*;

// ── Inner state ────────────────────────────────────────────────────────────────

pub(crate) struct Inner {
    pub(crate) base_url: String,
    pub(crate) queue: Vec<QueuedOp>,
    /// Refused by the server, waiting for the user's Retry or Discard (also in IDB).
    pub(crate) rejected: Vec<RejectedOp>,
    pub(crate) flushing: bool,
    pub(crate) db: Option<Rc<DeviceStore>>,
    pub(crate) on_queue_change: Option<js_sys::Function>,
    pub(crate) on_error: Option<js_sys::Function>,
    pub(crate) on_event: Option<js_sys::Function>,
    pub(crate) next_seq: u64,
    /// This device's hybrid logical clock: stamps each op with when the user did it.
    pub(crate) clock: hlc::Clock,
    /// Ops taken over from the device store that this tab did not queue (another tab, an earlier session):
    /// when one disappears from the store, whoever queued it has sent it.
    pub(crate) adopted: std::collections::HashSet<String>,
    /// The operations made in this tab and the server events it has processed.
    pub(crate) operations: operations::PageOperations,
    /// Who is signed in: changes are sent, and histories read, as them.
    pub(crate) user_id: Option<String>,
    /// Operations kept on this device (its own that were sent, others' it was shown).
    pub(crate) kept: KeptOperations,
    /// The user was told that operations can't be kept here: once is enough.
    pub(crate) told_not_kept: bool,
}

/// Edits per page of a history read from this device (the server's pages are as long).
pub(crate) const HISTORY_PAGE_SIZE: i64 = 100;

/// Event (not from the server) telling the page to reload what it shows: the stream was down for a while.
pub(crate) const RESYNC_EVENT_JSON: &str = r#"{"resync":{}}"#;

/// Ids without special characters (a device's name in a timestamp must not hold its separator '-').
pub(crate) const ALPHANUMERIC: [char; 62] = [
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l',
    'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H',
    'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
];

impl Inner {
    pub(crate) fn new(base_url: String) -> Self {
        Inner {
            base_url,
            queue: Vec::new(),
            rejected: Vec::new(),
            flushing: false,
            db: None,
            on_queue_change: None,
            on_error: None,
            on_event: None,
            next_seq: 0,
            clock: hlc::Clock::new(nanoid::nanoid!(8, &ALPHANUMERIC)),
            adopted: std::collections::HashSet::new(),
            operations: operations::PageOperations::default(),
            user_id: None,
            kept: KeptOperations::default(),
            told_not_kept: false,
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

pub(crate) fn emit_queue_change(inner: &Rc<RefCell<Inner>>) {
    let (cb, len) = {
        let g = inner.borrow();
        (g.on_queue_change.clone(), g.queue.len() as u32)
    };
    call_js("queue change", cb, &JsValue::from(len));
}

pub(crate) fn emit_error(inner: &Rc<RefCell<Inner>>, msg: &str) {
    let cb = inner.borrow().on_error.clone();
    call_js("error", cb, &JsValue::from_str(msg));
}

pub(crate) fn emit_event(inner: &Rc<RefCell<Inner>>, event_json: &str) {
    let cb = inner.borrow().on_event.clone();
    call_js("event", cb, &JsValue::from_str(event_json));
}
