//! When a table is written into its sheet: a moment after its last change, so quick edits go together, and later and later
//! while it can not be.

use std::time::Duration;

use tokio::time::Instant;

/// How long changes are waited for.
#[derive(Debug, Clone, Copy)]
pub struct Pace {
    /// After the last change.
    pub quiet: Duration,
    /// After the first one, while more keep coming.
    pub most: Duration,
}

impl Default for Pace {
    fn default() -> Self {
        Self { quiet: Duration::from_secs(5), most: Duration::from_secs(15) }
    }
}

#[derive(Debug, Clone, Default)]
pub struct Plan {
    changed_since: Option<Instant>,
    due: Option<Instant>,
    failures: u32,
}

impl Plan {
    /// (None: there is nothing to write.)
    pub fn due(&self) -> Option<Instant> {
        self.due
    }

    pub fn changed(&mut self, now: Instant, pace: Pace) {
        let since = *self.changed_since.get_or_insert(now);
        // What failed is tried again with all that changed meanwhile, when its pause is over.
        if self.failures == 0 || self.due.is_none() {
            self.due = Some((now + pace.quiet).min(since + pace.most));
        }
    }

    /// Without waiting: it was just linked, or someone asks for it.
    pub fn at_once(&mut self, now: Instant) {
        self.changed_since.get_or_insert(now);
        self.due = Some(now);
    }

    /// What changes from now on is for the next time.
    pub fn started(&mut self) {
        (self.changed_since, self.due) = (None, None);
    }

    pub fn succeeded(&mut self) {
        self.failures = 0;
    }

    /// Returns after how long it is tried again.
    pub fn failed(&mut self, now: Instant, may_pass: bool) -> Duration {
        let pause = pause_after(self.failures, may_pass);
        self.failures += 1;
        self.changed_since.get_or_insert(now);
        self.due = Some(now + pause);
        pause
    }

    /// How often it failed in a row.
    pub fn failures(&self) -> u32 {
        self.failures
    }
}

/// What may pass by itself (Google out of reach) is tried again soon; what someone has to do something about (the sheet is
/// not shared) seldom. Without end, both.
fn pause_after(failures: u32, may_pass: bool) -> Duration {
    let (first, longest) = if may_pass { (5, 15 * 60) } else { (5 * 60, 60 * 60) };
    Duration::from_secs((first << failures.min(10)).min(longest))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PACE: Pace = Pace { quiet: Duration::from_secs(5), most: Duration::from_secs(15) };

    fn seconds(count: u64) -> Duration {
        Duration::from_secs(count)
    }

    #[tokio::test]
    async fn quick_edits_go_together_but_do_not_wait_forever() {
        let (start, mut plan) = (Instant::now(), Plan::default());
        assert_eq!(plan.due(), None);
        plan.changed(start, PACE);
        assert_eq!(plan.due(), Some(start + seconds(5)));
        plan.changed(start + seconds(4), PACE);
        assert_eq!(plan.due(), Some(start + seconds(9)));
        plan.changed(start + seconds(13), PACE);
        assert_eq!(plan.due(), Some(start + seconds(15)));
        plan.started();
        assert_eq!(plan.due(), None);
        plan.changed(start + seconds(16), PACE);
        plan.succeeded();
        assert_eq!(plan.due(), Some(start + seconds(21)), "what changed while it was written is for the next time");
    }

    #[tokio::test]
    async fn what_failed_is_tried_again_later_and_later_and_without_end() {
        let (now, mut plan) = (Instant::now(), Plan::default());
        let pauses: Vec<u64> = (0..50).map(|_| plan.failed(now, true).as_secs()).collect();
        assert_eq!((&pauses[..4], pauses[49]), ([5, 10, 20, 40].as_slice(), 15 * 60));
        assert_eq!(plan.due(), Some(now + seconds(15 * 60)));
        plan.changed(now, PACE);
        assert_eq!(plan.due(), Some(now + seconds(15 * 60)), "a change does not shorten the pause");
        plan.at_once(now);
        assert_eq!(plan.due(), Some(now), "but asking for it does");
        plan.started();
        plan.succeeded();
        assert_eq!((plan.failures(), plan.failed(now, false).as_secs()), (0, 5 * 60), "someone has to do something first");
    }
}
