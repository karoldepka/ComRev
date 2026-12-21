//! The browser's databases on this device (IndexedDB): the sync queue's, and the operations kept for good.
//!
//! A browser may close a page's connection at any time (site data cleared, a storage fault, another tab replacing
//! the database). Everything here then connects again and repeats the work once, so one closed connection does not
//! leave every later change unstored. What was in the database may be gone by then: see `take_reconnected`.

use std::cell::{Cell, RefCell};
use std::future::Future;
use std::rc::Rc;

use rexie::{Direction, Index, KeyRange, ObjectStore, Rexie, TransactionMode};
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
/// Entries read at once while looking for a page of the newest ones.
const SCAN_CHUNK: u32 = 400;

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

    fn stores(&self) -> Vec<ObjectStore> {
        match self {
            Self::Queue => vec![
                ObjectStore::new(QUEUE).key_path("op_id").add_index(Index::new("seq", "seq")),
                ObjectStore::new(REJECTED).key_path("op_id"),
            ],
            Self::Operations => vec![
                ObjectStore::new(OPERATIONS)
                    .key_path("id")
                    .add_index(Index::new(BY_TIME, "when"))
                    .add_index(Index::new(BY_NODE, "node_ids").multi_entry(true)),
                ObjectStore::new(NODES).key_path("id"),
            ],
        }
    }
}

pub struct DeviceStore {
    database: Database,
    connection: RefCell<Rc<Rexie>>,
    reconnected: Cell<bool>,
}

impl DeviceStore {
    pub async fn open(database: Database) -> Result<Self, String> {
        let connection = RefCell::new(connect(&database).await?);
        Ok(Self { database, connection, reconnected: Cell::new(false) })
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

    fn connection(&self) -> Rc<Rexie> {
        self.connection.borrow().clone()
    }

    /// Does `work` on the connection; if that fails, once more on a new one.
    async fn connected<T, F: Future<Output = Result<T, String>>>(&self, work: impl Fn(Rc<Rexie>) -> F) -> Result<T, String> {
        let used = self.connection();
        match work(Rc::clone(&used)).await {
            Ok(done) => Ok(done),
            Err(error) => work(self.reconnect(&used, &error).await?).await,
        }
    }

    /// A new connection in place of `failed`, unless other work already replaced it.
    async fn reconnect(&self, failed: &Rc<Rexie>, error: &str) -> Result<Rc<Rexie>, String> {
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

async fn connect(database: &Database) -> Result<Rc<Rexie>, String> {
    let builder = Rexie::builder(database.name()).version(database.version());
    let opening = database.stores().into_iter().fold(builder, |builder, store| builder.add_object_store(store)).build();
    let opened = crate::within(OPEN_DEADLINE_MS, "open the device store", opening).await;
    opened.ok_or("the browser's storage does not answer")?.map(Rc::new).map_err(in_words)
}

fn in_words(error: impl std::fmt::Debug) -> String {
    format!("{error:?}")
}

fn open_store(connection: &Rexie, store_name: &str, mode: TransactionMode) -> Result<(rexie::Transaction, rexie::Store), String> {
    let transaction = connection.transaction(&[store_name], mode).map_err(in_words)?;
    let store = transaction.store(store_name).map_err(in_words)?;
    Ok((transaction, store))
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

async fn put_all(connection: &Rexie, store_name: &str, values: &[JsValue]) -> Result<(), String> {
    let (transaction, store) = open_store(connection, store_name, TransactionMode::ReadWrite)?;
    for value in values {
        store.put(value, None).await.map_err(in_words)?;
    }
    transaction.done().await.map_err(in_words)?;
    Ok(())
}

async fn merge_all(connection: &Rexie, store_name: &str, keys: &[JsValue], merged: &Merge<'_>) -> Result<(), String> {
    let (transaction, store) = open_store(connection, store_name, TransactionMode::ReadWrite)?;
    for (index, key) in keys.iter().enumerate() {
        let stored = store.get(key.clone()).await.map_err(in_words)?;
        store.put(&merged(index, stored)?, None).await.map_err(in_words)?;
    }
    transaction.done().await.map_err(in_words)?;
    Ok(())
}

async fn delete(connection: &Rexie, store_name: &str, key: &str) -> Result<(), String> {
    let (transaction, store) = open_store(connection, store_name, TransactionMode::ReadWrite)?;
    store.delete(JsValue::from_str(key)).await.map_err(in_words)?;
    transaction.done().await.map_err(in_words)?;
    Ok(())
}

async fn delete_if(connection: &Rexie, store_name: &str, key: &str, wanted: &dyn Fn(&JsValue) -> bool) -> Result<bool, String> {
    let (transaction, store) = open_store(connection, store_name, TransactionMode::ReadWrite)?;
    let key = JsValue::from_str(key);
    let stored = store.get(key.clone()).await.map_err(in_words)?;
    let delete = stored.as_ref().is_some_and(wanted);
    if delete {
        store.delete(key).await.map_err(in_words)?;
    }
    transaction.done().await.map_err(in_words)?;
    Ok(delete)
}

async fn clear(connection: &Rexie, store_name: &str) -> Result<(), String> {
    let (transaction, store) = open_store(connection, store_name, TransactionMode::ReadWrite)?;
    store.clear().await.map_err(in_words)?;
    transaction.done().await.map_err(in_words)?;
    Ok(())
}

async fn load_all(connection: &Rexie, store_name: &str) -> Result<Vec<JsValue>, String> {
    let (_transaction, store) = open_store(connection, store_name, TransactionMode::ReadOnly)?;
    store.get_all(None, None).await.map_err(in_words)
}

async fn load_each(connection: &Rexie, store_name: &str, keys: &[String]) -> Result<Vec<JsValue>, String> {
    let (_transaction, store) = open_store(connection, store_name, TransactionMode::ReadOnly)?;
    let mut values = Vec::new();
    for key in keys {
        values.extend(store.get(JsValue::from_str(key)).await.map_err(in_words)?);
    }
    Ok(values)
}

async fn load_indexed(connection: &Rexie, store_name: &str, index: &str, key: &str) -> Result<Vec<JsValue>, String> {
    let (_transaction, store) = open_store(connection, store_name, TransactionMode::ReadOnly)?;
    let range = KeyRange::only(&JsValue::from_str(key)).map_err(in_words)?;
    store.index(index).map_err(in_words)?.get_all(Some(range), None).await.map_err(in_words)
}

async fn load_last(
    connection: &Rexie,
    store_name: &str,
    index: &str,
    before: Option<&str>,
    limit: usize,
    wanted: &dyn Fn(&JsValue) -> bool,
) -> Result<Vec<JsValue>, String> {
    let (_transaction, store) = open_store(connection, store_name, TransactionMode::ReadOnly)?;
    let index = store.index(index).map_err(in_words)?;
    let mut found = Vec::new();
    let mut passed = 0;
    while found.len() < limit {
        let range = before.map(|before| KeyRange::upper_bound(&JsValue::from_str(before), Some(true))).transpose().map_err(in_words)?;
        let offset = (passed > 0).then_some(passed);
        let chunk = index.scan(range, Some(SCAN_CHUNK), offset, Some(Direction::Prev)).await.map_err(in_words)?;
        let read = chunk.len() as u32;
        passed += read;
        found.extend(chunk.into_iter().map(|(_key, value)| value).filter(wanted));
        if read < SCAN_CHUNK {
            break;
        }
    }
    found.truncate(limit);
    Ok(found)
}
