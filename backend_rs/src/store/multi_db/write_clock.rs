//! Which writes are on their way, so a difference between the databases is not taken for lost data meanwhile: a write
//! lands in them one after another (one is often seconds behind), and a read in between sees it in one only.

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// How long after a write the databases may still be catching up (one from another server process, which this one does
/// not see, say).
const SETTLING: Duration = Duration::from_secs(10);

#[derive(Default)]
pub(super) struct WriteClock {
    in_flight: AtomicUsize,
    started: AtomicU64,
    last_finished_ms: AtomicU64,
}

/// The clock when a read began.
#[derive(Clone, Copy)]
pub(super) struct ReadMark {
    started: u64,
    busy: bool,
    at_ms: u64,
}

/// A write on its way; done when dropped.
pub(super) struct WriteInProgress(Arc<WriteClock>);

impl Drop for WriteInProgress {
    fn drop(&mut self) {
        self.0.last_finished_ms.store(now_ms(), Ordering::SeqCst);
        self.0.in_flight.fetch_sub(1, Ordering::SeqCst);
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_millis() as u64).unwrap_or(0)
}

impl WriteClock {
    pub(super) fn begin(self: &Arc<Self>) -> WriteInProgress {
        self.in_flight.fetch_add(1, Ordering::SeqCst);
        self.started.fetch_add(1, Ordering::SeqCst);
        WriteInProgress(Arc::clone(self))
    }

    pub(super) fn mark(&self) -> ReadMark {
        ReadMark { started: self.started.load(Ordering::SeqCst), busy: self.in_flight.load(Ordering::SeqCst) > 0, at_ms: now_ms() }
    }

    /// Whether a write was on its way during the read, or ended just before it.
    pub(super) fn overlapped(&self, read: ReadMark) -> bool {
        read.busy
            || self.in_flight.load(Ordering::SeqCst) > 0
            || self.started.load(Ordering::SeqCst) != read.started
            || self.last_finished_ms.load(Ordering::SeqCst) + SETTLING.as_millis() as u64 > read.at_ms
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn databases_differing_during_or_just_after_a_write_is_no_divergence() {
        let clock = Arc::new(WriteClock::default());
        assert!(!clock.overlapped(clock.mark()), "no write ever: a difference is a divergence");

        let before = clock.mark();
        let write = clock.begin();
        assert!(clock.overlapped(before), "a write began during the read");
        let during = clock.mark();
        drop(write);
        assert!(clock.overlapped(during), "the read began while a write was on its way");
        assert!(clock.overlapped(clock.mark()), "a write ended just before the read (the databases may be settling)");

        let long_after = ReadMark { at_ms: now_ms() + SETTLING.as_millis() as u64, ..clock.mark() };
        assert!(!clock.overlapped(long_after), "well after the last write: a difference is a divergence");
    }
}
