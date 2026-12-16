//! The browser's database on this device (IndexedDB), as the sync queue uses it.
//!
//! A browser may close a page's connection at any time (site data cleared, a storage fault, another tab replacing
//! the database). Everything here then connects again and repeats the work once, so one closed connection does not
//! leave every later change unstored. What was in the database may be gone by then: see `take_reconnected`.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use rexie::{Index, ObjectStore, Rexie, TransactionMode};
use serde::{de::DeserializeOwned, Serialize};
use structable_logger as logger;
use wasm_bindgen::prelude::*;

const DATABASE: &str = "structable_sync";
/// Changes waiting to be sent.
pub const QUEUE: &str = "ops";
/// Changes the server refused, waiting for the user's Retry or Discard.
pub const REJECTED: &str = "rejected";

/// Some browsers never answer an open request.
const OPEN_DEADLINE_MS: u32 = 5_000;

pub struct DeviceStore {
    connection: RefCell<Rc<Rexie>>,
    reconnected: Cell<bool>,
}

impl DeviceStore {
    pub async fn open() -> Result<Self, String> {
        Ok(Self { connection: RefCell::new(connect().await?), reconnected: Cell::new(false) })
    }

    /// Whether the connection was replaced since the last call: the database may have been emptied, so what must be
    /// in it has to be written again.
    pub fn take_reconnected(&self) -> bool {
        self.reconnected.take()
    }

    pub async fn put<T: Serialize>(&self, store_name: &str, value: &T) -> Result<(), String> {
        let used = self.connection();
        match put(&used, store_name, value).await {
            Ok(()) => Ok(()),
            Err(error) => {
                let again = self.reconnect(&used, &error).await?;
                put(&again, store_name, value).await
            }
        }
    }

    pub async fn delete(&self, store_name: &str, key: &str) -> Result<(), String> {
        let used = self.connection();
        match delete(&used, store_name, key).await {
            Ok(()) => Ok(()),
            Err(error) => {
                let again = self.reconnect(&used, &error).await?;
                delete(&again, store_name, key).await
            }
        }
    }

    /// Everything in a store; entries that can't be understood are logged (and left in place), never silently
    /// skipped. An error means "not known", never "empty".
    pub async fn load_all<T: DeserializeOwned>(&self, store_name: &str) -> Result<Vec<T>, String> {
        let used = self.connection();
        let values = match load_all(&used, store_name).await {
            Ok(values) => values,
            Err(error) => {
                let again = self.reconnect(&used, &error).await?;
                load_all(&again, store_name).await?
            }
        };
        Ok(values.into_iter().filter_map(|value| understood(store_name, value)).collect())
    }

    fn connection(&self) -> Rc<Rexie> {
        self.connection.borrow().clone()
    }

    /// A new connection in place of `failed`, unless other work already replaced it.
    async fn reconnect(&self, failed: &Rc<Rexie>, error: &str) -> Result<Rc<Rexie>, String> {
        let current = self.connection();
        if !Rc::ptr_eq(&current, failed) {
            return Ok(current);
        }
        logger::warn("sync_core", &format!("device store: connecting again after: {error}"));
        let connection = connect().await.map_err(|again| format!("{error}; connecting again failed: {again}"))?;
        self.connection.replace(Rc::clone(&connection));
        self.reconnected.set(true);
        Ok(connection)
    }
}

async fn connect() -> Result<Rc<Rexie>, String> {
    let opening = Rexie::builder(DATABASE)
        .version(2)
        .add_object_store(ObjectStore::new(QUEUE).key_path("op_id").add_index(Index::new("seq", "seq")))
        .add_object_store(ObjectStore::new(REJECTED).key_path("op_id"))
        .build();
    let opened = crate::within(OPEN_DEADLINE_MS, "open the device store", opening).await;
    opened.ok_or("the browser's storage does not answer")?.map(Rc::new).map_err(|e| format!("{e:?}"))
}

async fn put<T: Serialize>(connection: &Rexie, store_name: &str, value: &T) -> Result<(), String> {
    let transaction = connection.transaction(&[store_name], TransactionMode::ReadWrite).map_err(|e| format!("{e:?}"))?;
    let store = transaction.store(store_name).map_err(|e| format!("{e:?}"))?;
    // Plain JS objects (maps too): the store's key path (op_id) must be a property. The default serializer
    // turns maps (e.g. a flattened struct) into JS Map objects, which have none.
    let value = value.serialize(&serde_wasm_bindgen::Serializer::json_compatible()).map_err(|e| format!("{e:?}"))?;
    store.put(&value, None).await.map_err(|e| format!("{e:?}"))?;
    transaction.done().await.map_err(|e| format!("{e:?}"))?;
    Ok(())
}

async fn delete(connection: &Rexie, store_name: &str, key: &str) -> Result<(), String> {
    let transaction = connection.transaction(&[store_name], TransactionMode::ReadWrite).map_err(|e| format!("{e:?}"))?;
    let store = transaction.store(store_name).map_err(|e| format!("{e:?}"))?;
    store.delete(JsValue::from_str(key)).await.map_err(|e| format!("{e:?}"))?;
    transaction.done().await.map_err(|e| format!("{e:?}"))?;
    Ok(())
}

async fn load_all(connection: &Rexie, store_name: &str) -> Result<Vec<JsValue>, String> {
    let transaction = connection.transaction(&[store_name], TransactionMode::ReadOnly).map_err(|e| format!("{e:?}"))?;
    let store = transaction.store(store_name).map_err(|e| format!("{e:?}"))?;
    store.get_all(None, None).await.map_err(|e| format!("{e:?}"))
}

fn understood<T: DeserializeOwned>(store_name: &str, value: JsValue) -> Option<T> {
    serde_wasm_bindgen::from_value(value)
        .map_err(|e| logger::error("sync_core", &format!("unreadable entry in device store '{store_name}' (left there): {e:?}")))
        .ok()
}
