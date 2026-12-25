//! The server's live events: one connection for as long as the page wants it, opened again when it breaks, and at
//! once when someone else signs in (the server sends each connection only what its user may see).

use super::*;
use futures_channel::oneshot;

/// Pauses between attempts to connect: 1 s, 2 s, 4 s … this at most.
const RECONNECT_MAX_PAUSE_MS: u32 = 30_000;

/// The server says something at least every 20 s. A connection silent for so long is lost, although nobody said so (the
/// computer slept, the network changed).
const SILENCE_MS: u32 = 50_000;

/// Silent for so long it may be lost: not worth waiting for when someone comes back to the page.
const LATE_MS: f64 = 25_000.0;

/// How the connection stands.
#[derive(Default)]
pub(crate) struct EventStream {
    /// The page wants the server's events in this tab (another tab may hold the one stream they share).
    wanted: bool,
    /// They are being followed (until that notices they are no longer wanted).
    followed: bool,
    /// Events are coming in.
    connected: bool,
    /// When the server was heard last (this device's clock, ms).
    heard_at: f64,
    /// Attempts to connect in a row that failed.
    failed_attempts: u32,
    /// Changes made elsewhere may have passed unheard: once connected, the page reads again what it shows.
    missed: bool,
    /// Ends the connection, or the pause before the next one.
    interrupt: Option<oneshot::Sender<()>>,
}

impl EventStream {
    /// Whether to begin following (false: that goes on already). `missed`: another tab followed them until now.
    pub(crate) fn want(&mut self, missed: bool) -> bool {
        self.wanted = true;
        self.missed |= missed;
        !std::mem::replace(&mut self.followed, true)
    }

    /// Whether to connect (again); no: following ends here.
    fn goes_on(&mut self) -> bool {
        self.followed = self.wanted;
        self.wanted
    }

    pub(crate) fn stop(&mut self) {
        self.wanted = false;
        self.reopen();
    }

    /// Ends the connection and connects again now: it was opened for someone else.
    pub(crate) fn reopen(&mut self) {
        if let Some(interrupt) = self.interrupt.take() {
            let _ = interrupt.send(());
        }
    }

    /// Connects now instead of at the end of the pause, or of the silence of a lost connection; a working one stays.
    pub(crate) fn hurry(&mut self, now: f64) {
        if !self.connected || now - self.heard_at > LATE_MS {
            self.failed_attempts = 0;
            self.reopen();
        }
    }

    /// The next connection begins: resolves when it is to end before its time.
    fn begin(&mut self) -> oneshot::Receiver<()> {
        let (interrupt, interrupted) = oneshot::channel();
        self.interrupt = Some(interrupt);
        self.connected = false;
        interrupted
    }

    /// Whether changes may have passed unheard before this connection. Every later one follows a break.
    fn connect(&mut self, now: f64) -> bool {
        self.connected = true;
        self.heard_at = now;
        self.failed_attempts = 0;
        std::mem::replace(&mut self.missed, true)
    }

    /// The connection ended or did not come about: how long to wait before the next.
    fn pause_ms(&mut self) -> u32 {
        self.missed = true;
        self.connected = false;
        let pause = 1_000u32.saturating_mul(1 << self.failed_attempts.min(5)).min(RECONNECT_MAX_PAUSE_MS);
        self.failed_attempts += 1;
        pause
    }
}

/// Follows the server's events until the page no longer wants them.
pub(crate) async fn follow_server_events(inner: Rc<RefCell<Inner>>) {
    while goes_on(&inner) {
        let interrupted = inner.borrow_mut().event_stream.begin();
        let turn = std::pin::pin!(async {
            hear_events(&inner).await;
            let pause_ms = inner.borrow_mut().event_stream.pause_ms();
            TimeoutFuture::new(pause_ms).await;
        });
        // Interrupted, the turn is dropped, which cancels its request.
        futures_util::future::select(turn, interrupted).await;
    }
    logger::info("sync_core", "server events: no longer followed in this tab");
}

fn goes_on(inner: &Rc<RefCell<Inner>>) -> bool {
    inner.borrow_mut().event_stream.goes_on()
}

/// One connection, from asking for it to its end.
async fn hear_events(inner: &Rc<RefCell<Inner>>) {
    let base_url = inner.borrow().base_url.clone();
    let mut client = grpc_client(&base_url);
    let request = tonic::Request::new(SubscribeRequest { client_id: nanoid::nanoid!() });
    let answer = within(OP_DEADLINE_MS, "subscribe", client.subscribe(request)).await;
    let mut events = match answer.unwrap_or_else(|| Err(tonic::Status::deadline_exceeded("no answer from the server in time"))) {
        Ok(response) => response.into_inner(),
        Err(status) => {
            logger::warn("sync_core", &format!("server events: could not connect: {status}"));
            return tell_if_token_refused(&status);
        }
    };
    let missed = inner.borrow_mut().event_stream.connect(js_sys::Date::now());
    logger::info("sync_core", &format!("server events: connected (changes may have been missed: {missed})"));
    if missed {
        emit_event(inner, RESYNC_EVENT_JSON);
    }
    // The server answers: what waits here goes out now, not at the end of its own pause.
    wasm_bindgen_futures::spawn_local(do_flush(Rc::clone(inner)));
    loop {
        let Some(heard) = within(SILENCE_MS, "server events", events.message()).await else { return };
        match heard {
            Ok(Some(event)) => {
                inner.borrow_mut().event_stream.heard_at = js_sys::Date::now();
                pass_on(inner, &event);
            }
            Ok(None) => return logger::info("sync_core", "server events: the server ended the stream"),
            Err(status) => return logger::warn("sync_core", &format!("server events: connection lost: {status}")),
        }
    }
}

fn pass_on(inner: &Rc<RefCell<Inner>>, event: &ServerEvent) {
    match serde_json::to_string(event) {
        Ok(json) => {
            logger::debug("sync_core", &format!("received server event: {json}"));
            emit_event(inner, &json);
        }
        Err(e) => logger::error("sync_core", &format!("a server event could not be passed to the page: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whether whoever waits was told to stop.
    fn is_told(interrupted: &mut oneshot::Receiver<()>) -> bool {
        matches!(interrupted.try_recv(), Ok(Some(())))
    }

    #[test]
    fn the_page_reads_again_after_every_break_but_not_at_the_start() {
        let mut stream = EventStream::default();
        let _interrupted = stream.begin();
        assert!(!stream.connect(0.0), "connected at the first attempt: nothing passed unheard");
        stream.pause_ms();
        let _interrupted = stream.begin();
        assert!(stream.connect(0.0), "the connection broke in between");
        stream.reopen();
        let _interrupted = stream.begin();
        assert!(stream.connect(0.0), "someone else signed in: other things are theirs to see");
    }

    #[test]
    fn taking_the_stream_over_from_another_tab_counts_as_a_break() {
        let mut stream = EventStream::default();
        assert!(stream.want(true));
        let _interrupted = stream.begin();
        assert!(stream.connect(0.0));
    }

    #[test]
    fn a_first_connection_that_took_several_attempts_counts_as_a_break() {
        let mut stream = EventStream::default();
        let _interrupted = stream.begin();
        stream.pause_ms();
        let _interrupted = stream.begin();
        assert!(stream.connect(0.0));
    }

    #[test]
    fn pauses_grow_and_start_over_once_connected() {
        let mut stream = EventStream::default();
        let pauses: Vec<u32> = (0..7).map(|_| stream.pause_ms()).collect();
        assert_eq!(pauses, [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
        stream.connect(0.0);
        assert_eq!(stream.pause_ms(), 1_000);
    }

    #[test]
    fn hurrying_ends_a_pause_but_not_a_connection() {
        let mut stream = EventStream::default();
        let mut pause = stream.begin();
        stream.hurry(0.0);
        assert!(is_told(&mut pause));
        let mut connection = stream.begin();
        stream.connect(1_000.0);
        stream.hurry(2_000.0);
        assert!(!is_told(&mut connection));
        stream.reopen();
        assert!(is_told(&mut connection));
    }

    #[test]
    fn hurrying_does_not_wait_for_a_connection_that_went_silent() {
        let mut stream = EventStream::default();
        let mut connection = stream.begin();
        stream.connect(0.0);
        stream.hurry(3_600_000.0);
        assert!(is_told(&mut connection), "the computer slept for an hour");
    }

    #[test]
    fn it_is_followed_once_however_often_it_is_wanted() {
        let mut stream = EventStream::default();
        assert!(stream.want(false));
        assert!(!stream.want(false));
        let mut connection = stream.begin();
        stream.stop();
        assert!(is_told(&mut connection));
        assert!(!stream.want(false), "wanted again before the end was noticed: it just goes on");
        assert!(stream.goes_on());
        stream.stop();
        assert!(!stream.goes_on());
        assert!(stream.want(false));
    }
}
