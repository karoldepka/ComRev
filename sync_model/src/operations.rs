//! Ids of operations (changes of the data), and the memories built on them.
//!
//! Each operation gets a random id where the user makes it. The id travels with it: the device's queue, the server,
//! its operations log, and every event about it. So both ends can tell an operation they already know:
//! the page does not show its own change a second time when it comes back, and the server does not apply a change
//! again when a device sends it twice because the answer got lost.

use std::collections::{HashMap, HashSet, VecDeque};

/// Ids without special characters (a device's name in a timestamp must not hold its separator '-').
pub const ALPHANUMERIC: [char; 62] = [
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l',
    'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H',
    'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
];

/// Letters and digits only (an id may stand in an address or a log line), 21 of them: about 125 random bits.
const ID_ALPHABET: [char; 62] = ALPHANUMERIC;
const ID_LENGTH: usize = 21;

/// Random, not based on the time: no id can be guessed from another.
pub fn new_operation_id() -> String {
    nanoid::nanoid!(ID_LENGTH, &ID_ALPHABET)
}

/// Values by key, the oldest forgotten beyond `limit`.
struct Recent<V> {
    limit: usize,
    values: HashMap<String, V>,
    order: VecDeque<String>,
}

impl<V> Recent<V> {
    fn new(limit: usize) -> Self {
        Self {
            limit,
            values: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    /// False when `key` was there already (its value stays).
    fn add(&mut self, key: String, value: V) -> bool {
        if self.values.contains_key(&key) {
            return false;
        }
        self.order.push_back(key.clone());
        self.values.insert(key, value);
        while self.order.len() > self.limit {
            if let Some(oldest) = self.order.pop_front() {
                self.values.remove(&oldest);
            }
        }
        true
    }

    fn get(&self, key: &str) -> Option<&V> {
        self.values.get(key)
    }
}

/// What an event about an operation is to this page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Acquaintance {
    /// Not known yet: made elsewhere.
    New,
    /// Made by this page: on screen since the user did it.
    Own,
    /// This same event came before (the change was sent twice, or the stream moved to another tab).
    Seen,
}

impl Acquaintance {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Own => "own",
            Self::Seen => "seen",
        }
    }
}

const SEEN_EVENTS_LIMIT: usize = 20_000;

/// The operations a page made and the events it has processed.
pub struct PageOperations {
    own: HashSet<String>,
    seen: Recent<()>,
}

impl Default for PageOperations {
    fn default() -> Self {
        Self {
            own: HashSet::new(),
            seen: Recent::new(SEEN_EVENTS_LIMIT),
        }
    }
}

impl PageOperations {
    pub fn made_here(&mut self, operation_id: &str) {
        self.own.insert(operation_id.to_string());
    }

    /// Takes note of event number `part` of an operation and says whether the page knows it.
    pub fn meet(&mut self, operation_id: &str, part: u32) -> Acquaintance {
        if operation_id.is_empty() {
            return Acquaintance::New; // not from an operation with an id: nothing to compare
        }
        if !self.seen.add(format!("{operation_id}__{part}"), ()) {
            return Acquaintance::Seen;
        }
        if self.own.contains(operation_id) {
            Acquaintance::Own
        } else {
            Acquaintance::New
        }
    }
}

const APPLIED_LIMIT: usize = 20_000;

/// The answers a server gave to the operations it applied lately.
pub struct AppliedOperations(Recent<Vec<u8>>);

impl Default for AppliedOperations {
    fn default() -> Self {
        Self(Recent::new(APPLIED_LIMIT))
    }
}

impl AppliedOperations {
    pub fn remember(&mut self, operation_id: &str, answer: &[u8]) {
        if !operation_id.is_empty() {
            self.0.add(operation_id.to_string(), answer.to_vec());
        }
    }

    pub fn answer(&self, operation_id: &str) -> Option<Vec<u8>> {
        self.0.get(operation_id).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_random_letters_and_digits() {
        let ids: HashSet<String> =
            (0..1_000).map(|_| new_operation_id()).collect();
        assert_eq!(ids.len(), 1_000);
        assert!(ids.iter().all(|id| id.len() == ID_LENGTH
            && id.chars().all(|c| c.is_ascii_alphanumeric())));
    }

    #[test]
    fn a_page_knows_its_own_operations_and_each_event_once() {
        let mut page = PageOperations::default();
        page.made_here("mine");
        assert_eq!(page.meet("mine", 0), Acquaintance::Own);
        assert_eq!(page.meet("mine", 0), Acquaintance::Seen);
        assert_eq!(page.meet("mine", 1), Acquaintance::Own, "its second event");
        assert_eq!(page.meet("other", 0), Acquaintance::New);
        assert_eq!(page.meet("other", 0), Acquaintance::Seen);
        assert_eq!(page.meet("", 0), Acquaintance::New);
        assert_eq!(
            page.meet("", 0),
            Acquaintance::New,
            "no id: never taken for a repetition"
        );
    }

    #[test]
    fn the_oldest_are_forgotten_beyond_the_limit() {
        let mut recent = Recent::new(2);
        for key in ["a", "b", "c"] {
            assert!(recent.add(key.to_string(), key.len()));
        }
        assert!(recent.get("a").is_none());
        assert!(recent.get("b").is_some() && recent.get("c").is_some());
    }

    #[test]
    fn an_applied_operation_keeps_its_first_answer() {
        let mut applied = AppliedOperations::default();
        applied.remember("op", b"first");
        applied.remember("op", b"second");
        applied.remember("", b"none");
        assert_eq!(applied.answer("op").as_deref(), Some(&b"first"[..]));
        assert_eq!(applied.answer("other"), None);
        assert_eq!(applied.answer(""), None);
    }
}
