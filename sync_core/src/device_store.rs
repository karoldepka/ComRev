//! The browser's databases on this device (IndexedDB): the sync queue's, and the operations kept for good.
//!
//! A browser may close a page's connection at any time (site data cleared, a storage fault, another tab replacing
//! the database). Everything here then connects again and repeats the work once, so one closed connection does not
//! leave every later change unstored. What was in the database may be gone by then: see `take_reconnected`.
//!
//! Written means: the browser says the whole transaction is. One it took back (the storage is full, say) is an error,
//! though no single write in it failed.

use std::cell::{Cell, RefCell};
use std::future::Future;
use std::rc::Rc;

use futures_util::future::{select, Either};
use gloo_timers::future::TimeoutFuture;
use idb::builder::{DatabaseBuilder, IndexBuilder, ObjectStoreBuilder};
use idb::{CursorDirection, KeyPath, KeyRange, ObjectStore, Query, Transaction, TransactionResult};
use serde::{de::DeserializeOwned, Serialize};
use structable_logger as logger;
use wasm_bindgen::prelude::*;

/// Changes waiting to be sent.
pub const QUEUE: &str = "ops";
/// Changes the server refused, waiting for the user's Retry or Discard.
pub const REJECTED: &str = "rejected";
/// Operations kept for good (see kept_operations.rs), by id.
pub const OPERATIONS: &str = "operations";
/// The nodes those operations touch, as last named by the server, by id.
pub const NODES: &str = "nodes";

/// Indexes of `OPERATIONS`.
pub const BY_TIME: &str = "when";
pub const BY_NODE: &str = "node_ids";

/// Some browsers never answer an open request.
const OPEN_DEADLINE_MS: u32 = 5_000;
/// Nor do some answer what is asked of an open one (a disk that hangs). Changes go out once they are stored, so the
/// queue can't wait for that forever.
const QUEUE_DEADLINE_MS: u32 = 10_000;
/// After that the storage is left alone this long: asking it for every change would delay each by the deadline.
const SILENCE_MS: f64 = 30_000.0;
/// A timer that rings this much too late says that the device slept (or the browser froze the page) meanwhile, which is
/// no silence of the storage.
const SLEPT_MS: f64 = 1_000.0;
/// The error when it passed.
pub const NO_ANSWER: &str = "the browser's storage does not answer";
/// In the error when there is no room.
pub const FULL: &str = "QuotaExceededError";

/// Written once the system has taken it over: enough for a removal (a change sent twice is harmless).
const RELAXED: &str = "relaxed";

/// How long an answer owed since then may still take (milliseconds); None: no longer.
fn time_left(unanswered_since: f64, deadline_ms: u32, now: f64) -> Option<u32> {
    let left_ms = unanswered_since + f64::from(deadline_ms) - now;
    (left_ms > 0.0).then_some(left_ms.ceil() as u32)
}

/// Whether the device slept while a timer ran.
fn has_slept(started_at: f64, timer_ms: u32, now: f64) -> bool {
    now - started_at - f64::from(timer_ms) > SLEPT_MS
}

/// Whether an error stands for now: on another connection it would be the same.
fn is_lasting(error: &str) -> bool {
    error == NO_ANSWER || error.contains(FULL)
}

/// The databases. Two, because a new store needs a version upgrade, which any tab still open on the older version
/// blocks: the queue must never wait for that.
pub enum Database {
    Queue,
    Operations,
}

impl Database {
    fn name(&self) -> &'static str {
        match self {
            Self::Queue => "structable_sync",
            Self::Operations => "structable_operations",
        }
    }

    fn version(&self) -> u32 {
        match self {
            Self::Queue => 2,
            Self::Operations => 1,
        }
    }

    fn stores(&self) -> Vec<ObjectStoreBuilder> {
        let store = |name: &str, key: &str| ObjectStoreBuilder::new(name).key_path(Some(KeyPath::new_single(key)));
        let index = |name: &str, key: &str| IndexBuilder::new(name.to_owned(), KeyPath::new_single(key));
        match self {
            Self::Queue => vec![store(QUEUE, "op_id").add_index(index("seq", "seq")), store(REJECTED, "op_id")],
            Self::Operations => vec![
                store(OPERATIONS, "id").add_index(index(BY_TIME, "when")).add_index(index(BY_NODE, "node_ids").multi_entry(true)),
                store(NODES, "id"),
            ],
        }
    }

    /// Unsent changes are nowhere else: they count as written when they are on the disk, not when the system has taken
    /// them over (a power cut would lose those). What is kept only to look at can be read again.
    fn durability(&self) -> &'static str {
        match self {
            Self::Queue => "strict",
            Self::Operations => RELAXED,
        }
    }

    fn deadline_ms(&self) -> Option<u32> {
        match self {
            Self::Queue => Some(QUEUE_DEADLINE_MS),
            Self::Operations => None,
        }
    }
}

pub struct DeviceStore {
    database: Database,
    connection: RefCell<Rc<Connection>>,
    reconnected: Cell<bool>,
    /// Until when it is left alone, as it did not answer (milliseconds since the epoch).
    silent_until: Cell<f64>,
    /// Held once more by each piece of work that waits for an answer.
    waiting: Rc<()>,
    /// Since when those get none: the start of the first of them, or the last answer if that came later.
    unanswered_since: Cell<f64>,
}

impl DeviceStore {
    pub async fn open(database: Database) -> Result<Self, String> {
        let connection = RefCell::new(connect(&database).await?);
        Ok(Self {
            database,
            connection,
            reconnected: Cell::new(false),
            silent_until: Cell::new(0.0),
            waiting: Rc::new(()),
            unanswered_since: Cell::new(0.0),
        })
    }

    /// Whether the connection was replaced since the last call: the database may have been emptied, so what must be
    /// in it has to be written again.
    pub fn take_reconnected(&self) -> bool {
        self.reconnected.take()
    }

    pub async fn put<T: Serialize>(&self, store_name: &str, value: &T) -> Result<(), String> {
        self.put_all(store_name, std::slice::from_ref(value)).await
    }

    /// Writes all the values, or none.
    pub async fn put_all<T: Serialize>(&self, store_name: &str, values: &[T]) -> Result<(), String> {
        let values = as_objects(values)?;
        let values = values.as_slice();
        self.connected(|connection| async move { put_all(&connection, store_name, values).await }).await
    }

    /// Writes all the values, or none, each as `merge` makes it from the one stored under its key (if any) and itself.
    pub async fn merge_all<T: Serialize + DeserializeOwned>(
        &self,
        store_name: &str,
        values: &[T],
        key_of: fn(&T) -> &str,
        merge: fn(Option<T>, &T) -> T,
    ) -> Result<(), String> {
        let keys: Vec<JsValue> = values.iter().map(|value| JsValue::from_str(key_of(value))).collect();
        let keys = keys.as_slice();
        let merged = |index: usize, stored: Option<JsValue>| {
            as_object(&merge(stored.and_then(|stored| understood(store_name, &stored)), &values[index]))
        };
        let merged: &Merge = &merged;
        self.connected(|connection| async move { merge_all(&connection, store_name, keys, merged).await }).await
    }

    /// Each value stored under these keys as `revise` makes it, or gone (None), all in one transaction.
    pub async fn revise_all<T: Serialize + DeserializeOwned>(&self, store_name: &str, keys: &[String], revise: impl Fn(T) -> Option<T>) -> Result<(), String> {
        // One that can't be understood stays as it is.
        let revised = |stored: JsValue| match understood(store_name, &stored) {
            Some(value) => revise(value).as_ref().map(as_object).transpose(),
            None => Ok(Some(stored)),
        };
        let revised: &Revise = &revised;
        self.connected(|connection| async move { revise_all(&connection, store_name, keys, revised).await }).await
    }

    pub async fn delete(&self, store_name: &str, key: &str) -> Result<(), String> {
        self.connected(|connection| async move { delete(&connection, store_name, key).await }).await
    }

    /// Deletes the value under `key` only if `wanted` says so of it, in one transaction (another tab may have put a
    /// newer value there meanwhile). Returns whether it was deleted.
    pub async fn delete_if(&self, store_name: &str, key: &str, wanted: &dyn Fn(&JsValue) -> bool) -> Result<bool, String> {
        self.connected(|connection| async move { delete_if(&connection, store_name, key, wanted).await }).await
    }

    pub async fn clear(&self, store_name: &str) -> Result<(), String> {
        self.connected(|connection| async move { clear(&connection, store_name).await }).await
    }

    /// Everything in a store; entries that can't be understood are logged (and left in place), never silently
    /// skipped. An error means "not known", never "empty".
    pub async fn load_all<T: DeserializeOwned>(&self, store_name: &str) -> Result<Vec<T>, String> {
        let values = self.connected(|connection| async move { load_all(&connection, store_name).await }).await?;
        Ok(all_understood(store_name, &values))
    }

    /// The values stored under these keys (those there are).
    pub async fn load_each<T: DeserializeOwned>(&self, store_name: &str, keys: &[String]) -> Result<Vec<T>, String> {
        let values = self.connected(|connection| async move { load_each(&connection, store_name, keys).await }).await?;
        Ok(all_understood(store_name, &values))
    }

    /// The values that have `key` in an index.
    pub async fn load_indexed<T: DeserializeOwned>(&self, store_name: &str, index: &str, key: &str) -> Result<Vec<T>, String> {
        let values = self.connected(|connection| async move { load_indexed(&connection, store_name, index, key).await }).await?;
        Ok(all_understood(store_name, &values))
    }

    /// The last `limit` of the wanted values in an index's order (those below `before`, when given), last one first.
    pub async fn load_last<T: DeserializeOwned>(
        &self,
        store_name: &str,
        index: &str,
        before: Option<&str>,
        limit: usize,
        wanted: impl Fn(&T) -> bool,
    ) -> Result<Vec<T>, String> {
        let wanted = |value: &JsValue| understood(store_name, value).is_some_and(|value| wanted(&value));
        let wanted: &dyn Fn(&JsValue) -> bool = &wanted;
        let values = self
            .connected(|connection| async move { load_last(&connection, store_name, index, before, limit, wanted).await })
            .await?;
        Ok(all_understood(store_name, &values))
    }

    fn connection(&self) -> Rc<Connection> {
        self.connection.borrow().clone()
    }

    /// Does `work` on the connection; if that fails, once more on a new one (where that may help).
    async fn connected<T, F: Future<Output = Result<T, String>>>(&self, work: impl Fn(Rc<Connection>) -> F) -> Result<T, String> {
        let used = self.connection();
        match self.in_time(work(Rc::clone(&used))).await {
            Err(error) if !is_lasting(&error) => self.in_time(work(self.reconnect(&used, &error).await?)).await,
            done => done,
        }
    }

    /// `work`'s result, unless the store gives no answer at all for too long: then everything that waits for one ends at
    /// the same time, however lately it began.
    async fn in_time<T>(&self, work: impl Future<Output = Result<T, String>>) -> Result<T, String> {
        let Some(deadline_ms) = self.database.deadline_ms() else { return work.await };
        let begun_at = js_sys::Date::now();
        if begun_at < self.silent_until.get() {
            return Err(NO_ANSWER.to_owned());
        }
        let _waiting = Rc::clone(&self.waiting);
        let is_first = Rc::strong_count(&self.waiting) == 2;
        if is_first {
            self.unanswered_since.set(begun_at);
        }
        let mut work = std::pin::pin!(work);
        // Once: timers of a page in the background ring late too, again and again.
        let mut may_have_slept = true;
        loop {
            let now = js_sys::Date::now();
            // A device clock set back meanwhile must not prolong it.
            self.unanswered_since.set(self.unanswered_since.get().min(now));
            let Some(left_ms) = time_left(self.unanswered_since.get(), deadline_ms, now) else { break };
            let timer = std::pin::pin!(TimeoutFuture::new(left_ms));
            // Other work may have had its answer when the timer rings: then this one has more time.
            if let Either::Left((done, _)) = select(work.as_mut(), timer).await {
                self.unanswered_since.set(js_sys::Date::now());
                return done;
            }
            let rang_at = js_sys::Date::now();
            if may_have_slept && has_slept(now, left_ms, rang_at) {
                may_have_slept = false;
                self.unanswered_since.set(rang_at);
            }
        }
        logger::warn("sync_core", &format!("device store: no answer for {deadline_ms} ms; left alone for a while"));
        self.silent_until.set(js_sys::Date::now() + SILENCE_MS);
        Err(NO_ANSWER.to_owned())
    }

    /// A new connection in place of `failed`, unless other work already replaced it.
    async fn reconnect(&self, failed: &Rc<Connection>, error: &str) -> Result<Rc<Connection>, String> {
        let current = self.connection();
        if !Rc::ptr_eq(&current, failed) {
            return Ok(current);
        }
        logger::warn("sync_core", &format!("device store: connecting again after: {error}"));
        let connection = connect(&self.database).await.map_err(|again| format!("{error}; connecting again failed: {again}"))?;
        self.connection.replace(Rc::clone(&connection));
        self.reconnected.set(true);
        Ok(connection)
    }
}

#[wasm_bindgen]
extern "C" {
    /// `IDBDatabase`, for a transaction with options (web-sys has that as unstable only).
    type DatabaseHandle;

    #[wasm_bindgen(method, catch)]
    fn transaction(this: &DatabaseHandle, store_name: &str, mode: &str, options: &JsValue) -> Result<JsValue, JsValue>;
}

struct Connection {
    database: DatabaseHandle,
    /// How sure what is written is to be on the disk (`IDBTransactionOptions.durability`).
    durability: &'static str,
}

async fn connect(database: &Database) -> Result<Rc<Connection>, String> {
    let builder = DatabaseBuilder::new(database.name()).version(database.version());
    let opening = database.stores().into_iter().fold(builder, |builder, store| builder.add_object_store(store)).build();
    let opened = crate::within(OPEN_DEADLINE_MS, "open the device store", opening).await;
    let opened = opened.ok_or(NO_ANSWER)?.map_err(in_words)?;
    Ok(Rc::new(Connection { database: JsValue::from(opened).unchecked_into(), durability: database.durability() }))
}

fn in_words(error: impl std::fmt::Debug) -> String {
    format!("{error:?}")
}

/// A transaction on one store.
struct Work {
    /// The browser's own object behind `transaction`.
    handle: JsValue,
    transaction: Transaction,
    store: ObjectStore,
}

impl Connection {
    fn read(&self, store_name: &str) -> Result<ObjectStore, String> {
        Ok(self.begin(store_name, "readonly", RELAXED)?.store)
    }

    fn write(&self, store_name: &str) -> Result<Work, String> {
        self.begin(store_name, "readwrite", self.durability)
    }

    fn remove(&self, store_name: &str) -> Result<Work, String> {
        self.begin(store_name, "readwrite", RELAXED)
    }

    fn begin(&self, store_name: &str, mode: &str, durability: &str) -> Result<Work, String> {
        let options = as_object(&serde_json::json!({ "durability": durability }))?;
        let handle = self.database.transaction(store_name, mode, &options).map_err(in_words)?;
        let transaction = Transaction::try_from(handle.clone()).map_err(in_words)?;
        let store = transaction.object_store(store_name).map_err(in_words)?;
        Ok(Work { handle, transaction, store })
    }
}

impl Work {
    /// Waits until everything in it is written. An error means that nothing is.
    async fn written(self) -> Result<(), String> {
        match self.transaction.await.map_err(in_words)? {
            TransactionResult::Committed => Ok(()),
            TransactionResult::Aborted => {
                let reason = js_sys::Reflect::get(&self.handle, &"error".into()).unwrap_or(JsValue::NULL);
                Err(format!("the browser took the write back: {reason:?}"))
            }
        }
    }
}

// The work on the database is on plain JS values, not on each type anew: compiled per type, it made the WASM a sixth
// larger. The types are turned into values and back here, by JSON (which also keeps maps plain objects, whose key path
// is a property).

fn as_object<T: Serialize>(value: &T) -> Result<JsValue, String> {
    let json = serde_json::to_string(value).map_err(in_words)?;
    js_sys::JSON::parse(&json).map_err(in_words)
}

fn as_objects<T: Serialize>(values: &[T]) -> Result<Vec<JsValue>, String> {
    values.iter().map(as_object).collect()
}

pub fn from_object<T: DeserializeOwned>(value: &JsValue) -> Result<T, String> {
    let json = String::from(js_sys::JSON::stringify(value).map_err(in_words)?);
    serde_json::from_str(&json).map_err(in_words)
}

fn understood<T: DeserializeOwned>(store_name: &str, value: &JsValue) -> Option<T> {
    from_object(value)
        .map_err(|e| logger::error("sync_core", &format!("unreadable entry in device store '{store_name}' (left there): {e}")))
        .ok()
}

fn all_understood<T: DeserializeOwned>(store_name: &str, values: &[JsValue]) -> Vec<T> {
    values.iter().filter_map(|value| understood(store_name, value)).collect()
}

/// What to store in place of the value number `index` of those given and the one stored under its key.
type Merge<'a> = dyn Fn(usize, Option<JsValue>) -> Result<JsValue, String> + 'a;

/// What to store in place of a value; None: nothing.
type Revise<'a> = dyn Fn(JsValue) -> Result<Option<JsValue>, String> + 'a;

/// A request to the database, asked and answered.
macro_rules! ask {
    ($request:expr) => {
        $request.map_err(in_words)?.await.map_err(in_words)?
    };
}

async fn put_all(connection: &Connection, store_name: &str, values: &[JsValue]) -> Result<(), String> {
    let work = connection.write(store_name)?;
    for value in values {
        // Not waited for one by one: if one fails, the whole transaction does.
        work.store.put(value, None).map_err(in_words)?;
    }
    work.written().await
}

async fn merge_all(connection: &Connection, store_name: &str, keys: &[JsValue], merged: &Merge<'_>) -> Result<(), String> {
    let work = connection.write(store_name)?;
    for (index, key) in keys.iter().enumerate() {
        let stored = ask!(work.store.get(key.clone()));
        ask!(work.store.put(&merged(index, stored)?, None));
    }
    work.written().await
}

async fn revise_all(connection: &Connection, store_name: &str, keys: &[String], revised: &Revise<'_>) -> Result<(), String> {
    let work = connection.write(store_name)?;
    for key in keys {
        let key = JsValue::from_str(key);
        let Some(stored) = ask!(work.store.get(key.clone())) else { continue };
        match revised(stored)? {
            Some(value) => ask!(work.store.put(&value, None)),
            None => {
                ask!(work.store.delete(key));
                JsValue::UNDEFINED
            }
        };
    }
    work.written().await
}

async fn delete(connection: &Connection, store_name: &str, key: &str) -> Result<(), String> {
    let work = connection.remove(store_name)?;
    ask!(work.store.delete(JsValue::from_str(key)));
    work.written().await
}

async fn delete_if(connection: &Connection, store_name: &str, key: &str, wanted: &dyn Fn(&JsValue) -> bool) -> Result<bool, String> {
    let work = connection.remove(store_name)?;
    let key = JsValue::from_str(key);
    let delete = ask!(work.store.get(key.clone())).as_ref().is_some_and(wanted);
    if delete {
        ask!(work.store.delete(key));
    }
    work.written().await?;
    Ok(delete)
}

async fn clear(connection: &Connection, store_name: &str) -> Result<(), String> {
    let work = connection.write(store_name)?;
    ask!(work.store.clear());
    work.written().await
}

async fn load_all(connection: &Connection, store_name: &str) -> Result<Vec<JsValue>, String> {
    Ok(ask!(connection.read(store_name)?.get_all(None, None)))
}

async fn load_each(connection: &Connection, store_name: &str, keys: &[String]) -> Result<Vec<JsValue>, String> {
    let store = connection.read(store_name)?;
    let mut values = Vec::new();
    for key in keys {
        values.extend(ask!(store.get(JsValue::from_str(key))));
    }
    Ok(values)
}

async fn load_indexed(connection: &Connection, store_name: &str, index: &str, key: &str) -> Result<Vec<JsValue>, String> {
    let index = connection.read(store_name)?.index(index).map_err(in_words)?;
    Ok(ask!(index.get_all(Some(Query::from(JsValue::from_str(key))), None)))
}

async fn load_last(
    connection: &Connection,
    store_name: &str,
    index: &str,
    before: Option<&str>,
    limit: usize,
    wanted: &dyn Fn(&JsValue) -> bool,
) -> Result<Vec<JsValue>, String> {
    let index = connection.read(store_name)?.index(index).map_err(in_words)?;
    let below = before.map(|before| KeyRange::upper_bound(&JsValue::from_str(before), Some(true))).transpose().map_err(in_words)?;
    let mut found = Vec::new();
    let Some(cursor) = ask!(index.open_cursor(below.map(Query::from), Some(CursorDirection::Prev))) else { return Ok(found) };
    let mut cursor = cursor.into_managed();
    while found.len() < limit {
        let Some(value) = cursor.value().map_err(in_words)? else { break };
        if wanted(&value) {
            found.push(value);
        }
        cursor.next(None).await.map_err(in_words)?;
    }
    Ok(found)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_awaited_from_when_it_was_first_owed() {
        assert_eq!(time_left(1_000.0, 10_000, 1_000.0), Some(10_000), "just asked");
        assert_eq!(time_left(1_000.0, 10_000, 9_500.0), Some(1_500), "asked later than what already waits");
        assert_eq!(time_left(1_000.0, 10_000, 11_000.0), None);
        assert_eq!(time_left(1_000.0, 10_000, 60_000.0), None);
    }

    #[test]
    fn a_timer_that_rings_much_too_late_says_that_the_device_slept() {
        assert!(!has_slept(1_000.0, 10_000, 11_000.0));
        assert!(!has_slept(1_000.0, 10_000, 11_900.0), "a busy page");
        assert!(has_slept(1_000.0, 10_000, 3_600_000.0));
        assert!(!has_slept(1_000.0, 10_000, 500.0), "the clock was set back");
    }

    #[test]
    fn a_fault_that_stands_is_not_tried_on_another_connection() {
        assert!(is_lasting(NO_ANSWER));
        assert!(is_lasting("QuotaExceededError: no room"));
        assert!(!is_lasting("InvalidStateError: the connection is closing"));
    }
}
