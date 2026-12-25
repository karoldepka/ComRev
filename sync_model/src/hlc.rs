//! Hybrid logical clock: when an edit was made, comparable across devices, so the later edit of a cell (or
//! move of a node) wins whatever order the ops reach the server in (one was made offline, one was retried…).
//!
//! A timestamp is `"<ms since epoch, 13 digits>-<counter, 5 digits>-<device>"`, compared as a string.
//! The counter orders edits within one millisecond; the device breaks ties between devices. A device never
//! issues a timestamp below one it issued or saw from the server, so a clock running slow still orders its
//! own edits after what it has seen.

/// How far ahead of the server's clock a device's timestamp may be. A device whose clock runs fast would
/// otherwise win every conflict until real time caught up.
pub const MAX_CLOCK_AHEAD_MS: u64 = 5 * 60 * 1000;

/// Device name the server uses for its own timestamps (writes that came with none).
pub const SERVER_DEVICE: &str = "server";

pub fn format(ms: u64, counter: u32, device: &str) -> String {
    format!("{ms:013}-{counter:05}-{device}")
}

/// The milliseconds part of a timestamp (None when it is not one).
pub fn millis(hlc: &str) -> Option<u64> {
    let (ms, rest) = hlc.split_once('-')?;
    (ms.len() == 13 && rest.len() > 6)
        .then(|| ms.parse().ok())
        .flatten()
}

/// The first timestamp after another one: of the server, for a change that has to come after it.
pub fn just_after(hlc: &str) -> String {
    let counter = hlc.split('-').nth(1).and_then(|counter| counter.parse::<u32>().ok()).unwrap_or_default();
    format(millis(hlc).unwrap_or_default(), counter + 1, SERVER_DEVICE)
}

/// The device that made a timestamp (None when it is not one).
pub fn device(hlc: &str) -> Option<&str> {
    millis(hlc)?;
    hlc.splitn(3, '-')
        .nth(2)
        .filter(|device| !device.is_empty())
}

/// The timestamp the server records for an op: the device's own, unless it is missing, malformed or too far
/// ahead of the server's clock (then the server's time).
pub fn effective(client_hlc: &str, server_now_ms: u64) -> String {
    match millis(client_hlc) {
        Some(ms) if ms <= server_now_ms + MAX_CLOCK_AHEAD_MS => {
            client_hlc.to_string()
        }
        _ => format(server_now_ms, 0, SERVER_DEVICE),
    }
}

/// One device's clock.
#[derive(Debug, Clone)]
pub struct Clock {
    device: String,
    last_ms: u64,
    counter: u32,
}

impl Clock {
    pub fn new(device: impl Into<String>) -> Self {
        Self {
            device: device.into(),
            last_ms: 0,
            counter: 0,
        }
    }

    /// A new timestamp, after every one issued or observed before.
    pub fn tick(&mut self, wall_ms: u64) -> String {
        if wall_ms > self.last_ms {
            self.last_ms = wall_ms;
            self.counter = 0;
        } else {
            self.counter += 1;
        }
        format(self.last_ms, self.counter, &self.device)
    }

    /// Another clock's time was seen (e.g. the server's): later timestamps come after it.
    pub fn observe(&mut self, other_ms: u64) {
        if other_ms > self.last_ms {
            self.last_ms = other_ms;
            self.counter = 0;
        }
    }

    /// Continues after a timestamp issued before (e.g. by a queued op from before a reload).
    pub fn observe_hlc(&mut self, hlc: &str) {
        if let Some(ms) = millis(hlc) {
            self.observe(ms);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn later_ticks_compare_greater_even_within_one_millisecond() {
        let mut clock = Clock::new("a");
        let first = clock.tick(1_000);
        let second = clock.tick(1_000);
        let third = clock.tick(999); // the wall clock stepped back
        assert!(first < second && second < third, "{first} {second} {third}");
    }

    #[test]
    fn a_slow_clock_orders_after_what_it_has_seen() {
        let mut clock = Clock::new("slow");
        clock.observe(5_000_000);
        let stamp = clock.tick(1_000);
        assert!(stamp > format(5_000_000, 0, "server"), "{stamp}");
    }

    #[test]
    fn ties_between_devices_are_broken_by_device() {
        assert!(format(1_000, 0, "a") < format(1_000, 0, "b"));
        assert!(format(999, 7, "z") < format(1_000, 0, "a"));
    }

    #[test]
    fn the_server_keeps_good_stamps_and_replaces_bad_or_far_future_ones() {
        let now = 10_000_000;
        let good = format(now - 60_000, 3, "dev");
        assert_eq!(effective(&good, now), good);
        assert_eq!(effective("", now), format(now, 0, SERVER_DEVICE));
        assert_eq!(effective("garbage", now), format(now, 0, SERVER_DEVICE));
        let far_future = format(now + MAX_CLOCK_AHEAD_MS + 1, 0, "fast");
        assert_eq!(effective(&far_future, now), format(now, 0, SERVER_DEVICE));
        assert_eq!(millis(&good), Some(now - 60_000));
        assert_eq!(device(&good), Some("dev"));
        assert_eq!(device("garbage"), None);
    }

    #[test]
    fn just_after_a_stamp_comes_the_servers_own() {
        let stamp = format(1_000, 7, "zoe");
        assert!(just_after(&stamp) > stamp && just_after(&stamp) < format(1_001, 0, "a"));
        assert!(just_after("") > String::new());
    }
}
