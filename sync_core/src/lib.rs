// sync_core — offline-first sync layer.
//
// When compiled to WASM: exposes SyncClient to JavaScript via wasm-bindgen.
// All mutations are queued in IndexedDB before being sent via gRPC-Web.
//
// The rules both ends share (protocol, operations, clocks, access, conflicts, history, text merging) are in
// sync_model, re-exported here under their old paths; the server runs them there too (backend_rs).

/// The browser's database on this device: the queue survives closing the tab.
mod device_store;

/// The operations kept on this device for good.
mod kept_operations;

/// CRDT spike (Loro): the outline as a movable tree, cell text as collaborative text.
#[cfg(feature = "crdt")]
pub mod crdt;

use std::cell::RefCell;
use std::rc::Rc;

use gloo_timers::future::TimeoutFuture;
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::future_to_promise;

pub use sync_model::{access, conflict, history, hlc, operations, proto, text_merge};

use device_store::{Database, DeviceStore};
use kept_operations::{KeptOperation, KeptOperations};
use proto::{client_op::Payload as OpPayload, sync_client::SyncClient as GrpcSyncClient, *};
use structable_logger as logger;
use tonic_web_wasm_client::Client as WasmTransport;

// ── The client, in parts ─────────────────────────────────────────────────────

mod queued_op;
use queued_op::*;
mod state;
use state::*;
mod device_queue;
use device_queue::*;
mod transport;
use transport::*;
mod event_stream;
use event_stream::*;
mod flush;
use flush::*;
mod enqueue;
mod sharing;
use enqueue::*;

// ── Public SyncClient ──────────────────────────────────────────────────────────

#[wasm_bindgen]
pub struct SyncClient {
    inner: Rc<RefCell<Inner>>,
}

#[wasm_bindgen]
impl SyncClient {
    #[wasm_bindgen(constructor)]
    pub fn new(base_url: String) -> SyncClient {
        logger::info(
            "sync_core",
            &format!("creating sync client: base_url={base_url}"),
        );
        SyncClient {
            inner: Rc::new(RefCell::new(Inner::new(base_url))),
        }
    }

    /// Open IDB, load any persisted ops and start sending them (without waiting for that).
    /// Returns a Promise<void>.
    pub fn init(&self) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            logger::info("sync_core", "initializing sync client");
            if let Err(e) = open_device_queue(&inner).await {
                // Unavailable (private browsing etc.): the queue is memory-only, and the user must know.
                logger::error("sync_core", &format!("device store unavailable, queue is memory-only: {e}"));
                note_unavailable(&mut inner.borrow_mut(), &e);
                emit_queue_change(&inner);
            }
            // Send anything already queued in the background: the client is ready as soon as the queue is
            // restored, so the views can read (and show this device's copies) without waiting for the network.
            wasm_bindgen_futures::spawn_local(do_flush(Rc::clone(&inner)));
            wasm_bindgen_futures::spawn_local(keep_rescanning(Rc::clone(&inner)));
            Ok(JsValue::UNDEFINED)
        })
    }

    // ── Callbacks ────────────────────────────────────────────────────────────

    pub fn set_on_queue_change(&self, cb: js_sys::Function) {
        logger::debug("sync_core", "registered queue change callback");
        self.inner.borrow_mut().on_queue_change = Some(cb);
    }

    /// Called with each change the server took (a JSON string, as in the queue's summary).
    pub fn set_on_sent(&self, cb: js_sys::Function) {
        self.inner.borrow_mut().on_sent = Some(cb);
    }

    /// Called with the id of each change the server refuses.
    pub fn set_on_refused(&self, cb: js_sys::Function) {
        self.inner.borrow_mut().on_refused = Some(cb);
    }

    /// Why this device can't store changes now, in plain words (undefined: it can). Those it could not store say so
    /// (`only_here` in the summaries); storing them is tried again every now and then.
    pub fn storage_fault(&self) -> Option<String> {
        self.inner.borrow().storage_fault.clone()
    }

    /// Called with each event (a JSON string): this tab's own (acks of its changes), and the server's while its
    /// stream is held here (`open_event_stream`).
    pub fn set_on_event(&self, cb: js_sys::Function) {
        self.inner.borrow_mut().on_event = Some(cb);
    }

    /// Called when the server does not take the access token given (`set_signed_in`): a new one is needed.
    pub fn set_on_token_refused(&self, cb: js_sys::Function) {
        ON_TOKEN_REFUSED.with(|current| *current.borrow_mut() = Some(cb));
    }

    /// Follows the server's events in this tab, as whoever is signed in, until `close_event_stream`. After every break
    /// (and when someone else signs in) the page gets `{"resync":{}}`: what changed meanwhile is not told.
    /// `missed`: another tab held the stream until now, so something may have passed unheard already.
    pub fn open_event_stream(&self, missed: bool) {
        if self.inner.borrow_mut().event_stream.want(missed) {
            wasm_bindgen_futures::spawn_local(follow_server_events(Rc::clone(&self.inner)));
        }
    }

    /// Another tab holds the stream from now on.
    pub fn close_event_stream(&self) {
        self.inner.borrow_mut().event_stream.stop();
    }

    /// The network may be back (or the tab awake again): connects and sends now, not at the end of a pause.
    pub fn hurry(&self) {
        self.inner.borrow_mut().event_stream.hurry(js_sys::Date::now());
        self.trigger_flush();
    }

    /// Whether this tab knows the operation behind a server event: "own" (made here), "seen" (this event came
    /// before) or "new". Asking takes note of the event, so ask once per event. `hlc`: the clock of the edit it is
    /// about: what this device does next comes after it, even when its own clock runs behind.
    pub fn meet_operation(&self, operation_id: &str, part: u32, hlc: Option<String>) -> String {
        let mut inner = self.inner.borrow_mut();
        if let Some(hlc) = hlc {
            inner.clock.observe_hlc(&hlc);
        }
        inner.operations.meet(operation_id, part).as_str().to_string()
    }

    /// How many changes of whoever is signed in wait to be sent.
    pub fn queue_length(&self) -> u32 {
        self.inner.borrow().own_queue().count() as u32
    }

    /// How many changes others made on this device: they wait until those sign in here again.
    pub fn others_waiting(&self) -> u32 {
        self.inner.borrow().others_waiting() as u32
    }

    /// The signed-in user and their access token (None when signed out); later requests carry it, and the server's
    /// events come as they are for them. Does not send what waits (it may be called before init).
    pub fn set_signed_in(&self, user_id: Option<String>, token: Option<String>) {
        let is_new_token = AUTH_TOKEN.with(|current| current.replace(token.clone()) != token);
        let is_someone_else = {
            let mut inner = self.inner.borrow_mut();
            let is_someone_else = inner.user_id != user_id;
            inner.user_id = user_id;
            if is_someone_else {
                inner.event_stream.reopen();
            } else if is_new_token {
                inner.event_stream.hurry(js_sys::Date::now());
            }
            is_someone_else
        };
        if is_someone_else {
            emit_queue_change(&self.inner);
        }
    }

    /// The links this device has (as the header that shows them): the server's events come with what those open.
    pub fn set_links(&self, header: String) {
        if LINKS.with(|current| current.replace(header.clone()) != header) {
            self.inner.borrow_mut().event_stream.reopen();
        }
    }

    /// Check the device store for changes still to send (another tab's, an earlier session's), then send.
    pub fn rescan(&self) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            rescan_device_queue(&inner).await;
            wasm_bindgen_futures::spawn_local(do_flush(Rc::clone(&inner)));
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Kick off a flush without awaiting it — safe to call from JS event handlers.
    pub fn trigger_flush(&self) {
        logger::debug("sync_core", "manual flush triggered");
        let inner = Rc::clone(&self.inner);
        wasm_bindgen_futures::spawn_local(async move {
            do_flush(inner).await;
        });
    }

    /// Returns a JSON string: the changes the server refused, `[{ …as in the queue's summary, "reason", "rejected_at" }, …]`.
    pub fn get_rejected_summary(&self) -> String {
        let g = self.inner.borrow();
        let items: Vec<serde_json::Value> = g
            .own_rejected()
            .map(|rejected| {
                let mut change = rejected.op.as_json();
                change["reason"] = rejected.reason.as_str().into();
                change["rejected_at"] = rejected.rejected_at.into();
                change["only_here"] = (!rejected.on_device).into();
                change
            })
            .collect();
        serde_json::to_string(&items).unwrap_or_else(|e| {
            logger::error("sync_core", &format!("could not list refused changes: {e}"));
            "[]".to_string()
        })
    }

    /// Sends a refused change again (as a new change; before a later edit of the same thing, else last).
    pub fn retry_rejected(&self, op_id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let Some(rejected) = take_rejected(&inner, &op_id).await else {
                return Err(JsValue::from_str(&format!("no refused change {op_id}")));
            };
            logger::info("sync_core", &format!("retrying refused op: op_id={op_id}"));
            enqueue_again(inner, rejected.op).await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Drops a refused change for good (the user chose to).
    pub fn discard_rejected(&self, op_id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            match take_rejected(&inner, &op_id).await {
                Some(_) => {
                    logger::info("sync_core", &format!("discarded refused op: op_id={op_id}"));
                    Ok(JsValue::UNDEFINED)
                }
                None => Err(JsValue::from_str(&format!("no refused change {op_id}"))),
            }
        })
    }

    /// Returns a JSON string: the changes waiting to be sent, `[{ "id", "target", "description", "enqueued_at", "hlc",
    /// "kind", "data", "retries", "last_error", "sending", "only_here" }, …]`, in the order they go out.
    pub fn get_queue_summary(&self) -> String {
        let g = self.inner.borrow();
        let items: Vec<serde_json::Value> = g
            .own_queue()
            .map(|op| {
                let mut change = op.as_json();
                change["sending"] = g.is_sending(op).into();
                change["only_here"] = op.only_here.into();
                change
            })
            .collect();
        serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_string())
    }

    /// The changes still waiting here that belong to a history (a cell's, node's, table's, person's, or without any:
    /// everything), newest first, as JSON log entries (`history::HistoryEntry`).
    pub fn waiting_history(
        &self,
        table_id: Option<String>,
        row_id: Option<String>,
        column_id: Option<String>,
        who: Option<String>,
    ) -> Result<String, JsValue> {
        let query = history::HistoryQuery { table_ids: table_id.map(|id| vec![id]), row_id, column_id, who, ..Default::default() };
        let inner = self.inner.borrow();
        let entries = inner.own_queue().map(|op| log_entry(op, inner.user_id.as_deref()));
        serde_json::to_string(&query.all(entries)).map_err(|e| JsValue::from_str(&format!("could not list waiting edits: {e}")))
    }

    /// A page of a history (chosen as for `waiting_history`) from the operations kept on this device, as JSON like the
    /// server's (`GET /history`). `before`: `next_before` of the page before it.
    pub fn kept_history(
        &self,
        table_id: Option<String>,
        row_id: Option<String>,
        column_id: Option<String>,
        who: Option<String>,
        before: Option<String>,
    ) -> js_sys::Promise {
        let table_ids = table_id.map(|id| vec![id]);
        let query = history::HistoryQuery { table_ids, row_id, column_id, who, before, limit: HISTORY_PAGE_SIZE };
        let (kept, reader) = self.kept_and_reader();
        future_to_promise(async move {
            let page = kept.page(&query, reader.as_deref()).await.map_err(js_error)?;
            serde_json::to_string(&page).map(JsValue::from).map_err(js_error)
        })
    }

    /// The nodes the signed-in user opened or edited last in this browser (in `table_id`, or anywhere), the latest
    /// first, as JSON like the server's (`GET /recently-used`); a node not known here by name comes without one.
    pub fn recently_used(&self, table_id: Option<String>, limit: usize) -> js_sys::Promise {
        let (kept, reader) = self.kept_and_reader();
        let query = history::UsesQuery { who: reader.clone(), table_id, limit };
        let waiting: Vec<history::UsedNode> =
            self.inner.borrow().own_queue().filter_map(|op| query.use_in(&log_entry(op, reader.as_deref()))).collect();
        future_to_promise(async move {
            let used = kept.recently_used(&query, waiting, reader.as_deref()).await.map_err(js_error)?;
            serde_json::to_string(&used).map(JsValue::from).map_err(js_error)
        })
    }

    /// Keeps what a page of the server's history (JSON) told the signed-in user, for good.
    pub fn keep_history(&self, page_json: &str) -> js_sys::Promise {
        let page = serde_json::from_str(page_json).map_err(js_error);
        let (kept, reader) = self.kept_and_reader();
        future_to_promise(async move {
            kept.keep_page(page?, reader.as_deref(), js_sys::Date::now() as u64).await.map_err(js_error)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    fn kept_and_reader(&self) -> (KeptOperations, Option<String>) {
        let inner = self.inner.borrow();
        (inner.kept.clone(), inner.user_id.clone())
    }

    // ── Mutation methods ──────────────────────────────────────────────────────

    pub fn upsert_flag(&self, key: String, color: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "upsert_flag",
                serde_json::json!({
                    "id": nanoid::nanoid!(), "key": key, "color": color,
                }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    pub fn delete_flag(&self, key: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(inner, "delete_flag", serde_json::json!({ "key": key })).await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Returns Promise<string> — the remark id (either the provided existing_id or a new nanoid).
    pub fn upsert_remark(
        &self,
        existing_id: JsValue,
        kind: String,
        body: String,
        targets_json: String,
    ) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let id = if existing_id.is_null() || existing_id.is_undefined() {
                nanoid::nanoid!()
            } else {
                existing_id.as_string().unwrap_or_else(|| nanoid::nanoid!())
            };
            let targets: serde_json::Value =
                serde_json::from_str(&targets_json).unwrap_or(serde_json::Value::Array(vec![]));
            enqueue(
                inner,
                "upsert_remark",
                serde_json::json!({
                    "id": id, "kind": kind, "body": body, "targets": targets,
                }),
            )
            .await;
            Ok(JsValue::from_str(&id))
        })
    }

    pub fn delete_remark(&self, id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(inner, "delete_remark", serde_json::json!({ "id": id })).await;
            Ok(JsValue::UNDEFINED)
        })
    }

    pub fn add_hidden_row(&self, row_id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "add_hidden_row",
                serde_json::json!({ "id": nanoid::nanoid!(), "row_id": row_id }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    pub fn remove_hidden_row(&self, row_id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(inner, "remove_hidden_row", serde_json::json!({ "row_id": row_id })).await;
            Ok(JsValue::UNDEFINED)
        })
    }

    pub fn add_hidden_column(&self, column_id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "add_hidden_col",
                serde_json::json!({
                    "id": nanoid::nanoid!(), "column_id": column_id,
                }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    pub fn remove_hidden_column(&self, column_id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "remove_hidden_col",
                serde_json::json!({ "column_id": column_id }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Returns Promise<string> — the column id.
    pub fn create_custom_column(&self, payload_json: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let mut data: serde_json::Value = serde_json::from_str(&payload_json)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            if data
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .is_empty()
            {
                data["id"] = serde_json::Value::String(nanoid::nanoid!());
            }
            let id = data["id"].as_str().unwrap_or("").to_string();
            enqueue(inner, "create_custom_col", data).await;
            Ok(JsValue::from_str(&id))
        })
    }

    pub fn delete_custom_column(&self, id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(inner, "delete_custom_col", serde_json::json!({ "id": id })).await;
            Ok(JsValue::UNDEFINED)
        })
    }

    pub fn create_row_class(
        &self,
        table_id: String,
        id: String,
        name: String,
        color: String,
    ) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "create_row_class",
                serde_json::json!({
                    "table_id": table_id,
                    "id": id,
                    "name": name,
                    "color": color,
                }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    pub fn delete_row_class(&self, table_id: String, id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "delete_row_class",
                serde_json::json!({ "table_id": table_id, "id": id }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    pub fn set_many_to_many(
        &self,
        table_id: String,
        row_id: String,
        field_id: String,
        item_ids_json: String,
    ) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let item_ids: serde_json::Value = serde_json::from_str(&item_ids_json)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            enqueue(
                inner,
                "set_many_to_many",
                serde_json::json!({
                    "table_id": table_id,
                    "row_id": row_id,
                    "field_id": field_id,
                    "item_ids": item_ids,
                }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    // ── Read methods (returns Promise<string> — JSON) ─────────────────────────

    pub fn fetch_flags(&self) -> js_sys::Promise {
        let base_url = self.inner.borrow().base_url.clone();
        future_to_promise(async move {
            let mut client = grpc_client(&base_url);
            let resp = client
                .list_flags(tonic::Request::new(ListRequest {
                    table_id: String::new(),
                }))
                .await
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let json = serde_json::to_string(&resp.into_inner().flags)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(JsValue::from_str(&json))
        })
    }

    /// Tells the others on a node (a board) where this page's pointer and selection are: sent at once, never
    /// queued or stored (a lost one is replaced by the next). `presence_json`: session_id, table_id, row_id, name,
    /// color, x, y, selected_ids, gone.
    pub fn send_presence(&self, presence_json: String) -> js_sys::Promise {
        let base_url = self.inner.borrow().base_url.clone();
        future_to_promise(async move {
            let value: serde_json::Value = serde_json::from_str(&presence_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
            let text = |key: &str| value[key].as_str().unwrap_or_default().to_string();
            let presence = Presence {
                session_id: text("session_id"),
                table_id: text("table_id"),
                row_id: text("row_id"),
                name: text("name"),
                color: text("color"),
                x: value["x"].as_f64().unwrap_or_default(),
                y: value["y"].as_f64().unwrap_or_default(),
                selected_ids: value["selected_ids"]
                    .as_array()
                    .map(|ids| ids.iter().filter_map(|id| id.as_str().map(str::to_string)).collect())
                    .unwrap_or_default(),
                gone: value["gone"].as_bool().unwrap_or_default(),
                user_id: String::new(),
                elements_json: text("elements_json"),
            };
            grpc_client(&base_url)
                .send_presence(tonic::Request::new(presence))
                .await
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(JsValue::UNDEFINED)
        })
    }

    pub fn fetch_remarks(&self) -> js_sys::Promise {
        let base_url = self.inner.borrow().base_url.clone();
        future_to_promise(async move {
            let mut client = grpc_client(&base_url);
            let resp = client
                .list_remarks(tonic::Request::new(ListRequest {
                    table_id: String::new(),
                }))
                .await
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let json = serde_json::to_string(&resp.into_inner().remarks)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(JsValue::from_str(&json))
        })
    }

    pub fn fetch_hidden_rows(&self) -> js_sys::Promise {
        let base_url = self.inner.borrow().base_url.clone();
        future_to_promise(async move {
            let mut client = grpc_client(&base_url);
            let resp = client
                .list_hidden_rows(tonic::Request::new(ListRequest {
                    table_id: String::new(),
                }))
                .await
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let json = serde_json::to_string(&resp.into_inner().rows)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(JsValue::from_str(&json))
        })
    }

    pub fn fetch_hidden_columns(&self) -> js_sys::Promise {
        let base_url = self.inner.borrow().base_url.clone();
        future_to_promise(async move {
            let mut client = grpc_client(&base_url);
            let resp = client
                .list_hidden_columns(tonic::Request::new(ListRequest {
                    table_id: String::new(),
                }))
                .await
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let json = serde_json::to_string(&resp.into_inner().cols)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(JsValue::from_str(&json))
        })
    }

    pub fn fetch_custom_columns(&self, table_id: String) -> js_sys::Promise {
        let base_url = self.inner.borrow().base_url.clone();
        future_to_promise(async move {
            let mut client = grpc_client(&base_url);
            let resp = client
                .list_custom_columns(tonic::Request::new(ListRequest { table_id }))
                .await
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let json = serde_json::to_string(&resp.into_inner().cols)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(JsValue::from_str(&json))
        })
    }

    // ── REST helpers ──────────────────────────────────────────────────────────

    pub fn fetch_tables(&self) -> js_sys::Promise {
        let base = rest_base(&self.inner.borrow().base_url);
        future_to_promise(async move { http_get_text(&format!("{base}/tables")).await })
    }

    pub fn create_table(&self, payload_json: String) -> js_sys::Promise {
        let base = rest_base(&self.inner.borrow().base_url);
        future_to_promise(
            async move { http_post_json(&format!("{base}/tables"), &payload_json).await },
        )
    }

    pub fn patch_table(&self, id: String, patch_json: String) -> js_sys::Promise {
        let base = rest_base(&self.inner.borrow().base_url);
        future_to_promise(async move {
            http_patch_json(&format!("{base}/tables/{id}"), &patch_json).await
        })
    }

    pub fn delete_table(&self, id: String) -> js_sys::Promise {
        let base = rest_base(&self.inner.borrow().base_url);
        future_to_promise(async move { http_delete(&format!("{base}/tables/{id}")).await })
    }

    pub fn nuke_db(&self) -> js_sys::Promise {
        let base = rest_base(&self.inner.borrow().base_url);
        let kept = self.inner.borrow().kept.clone();
        future_to_promise(async move {
            let answer = http_delete(&format!("{base}/NUKE__DB")).await?;
            kept.clear().await.map_err(js_error)?;
            Ok(answer)
        })
    }

    /// Create a row (node). Queued like every mutation: stored in IndexedDB first, so it survives being
    /// offline and reloads, then sent (retried until the server answers). `values_json` = initial cells.
    /// `parent_id`: the node it is made under, in the same operation (so it is shared like its parent from the
    /// start), after `after_id` there, else before `before_id`, else first (last when `after_id` is given but gone).
    #[allow(clippy::too_many_arguments)]
    pub fn create_row(
        &self,
        table_id: String,
        row_id: String,
        values_json: String,
        parent_id: Option<String>,
        after_id: Option<String>,
        before_id: Option<String>,
    ) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let values = serde_json::from_str::<serde_json::Value>(&values_json).unwrap_or_default();
            let mut data = serde_json::json!({ "id": row_id, "table_id": table_id, "values": values });
            for (field, id) in [("parent_id", parent_id), ("after_id", after_id), ("before_id", before_id)] {
                if let Some(id) = id.filter(|id| !id.is_empty()) {
                    data[field] = id.into();
                }
            }
            enqueue(inner, "create_row", data).await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Delete (soft) a row; queued.
    pub fn delete_row(
        &self,
        table_id: String,
        row_id: String,
    ) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(inner, "delete_row", serde_json::json!({ "table_id": table_id, "row_id": row_id })).await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Put one item of an ordered relation list (e.g. a child) after `after_id` / before `before_id`; queued.
    pub fn place_relation_item(
        &self,
        table_id: String,
        row_id: String,
        field_id: String,
        item_id: String,
        after_id: String,
        before_id: String,
    ) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "place_relation_item",
                serde_json::json!({
                    "table_id": table_id, "row_id": row_id, "field_id": field_id,
                    "item_id": item_id, "after_id": after_id, "before_id": before_id,
                }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Move one item from one relation list to another (a node to another parent), atomically; queued.
    /// Of concurrent moves of the same item the later wins; a move into itself is refused.
    pub fn move_relation_item(
        &self,
        table_id: String,
        from_row_id: String,
        row_id: String,
        field_id: String,
        item_id: String,
        after_id: String,
        before_id: String,
    ) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "move_relation_item",
                serde_json::json!({
                    "table_id": table_id, "from_row_id": from_row_id, "row_id": row_id, "field_id": field_id,
                    "item_id": item_id, "after_id": after_id, "before_id": before_id,
                }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Remove one item from a relation list; queued.
    pub fn remove_relation_item(
        &self,
        table_id: String,
        row_id: String,
        field_id: String,
        item_id: String,
    ) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "remove_relation_item",
                serde_json::json!({ "table_id": table_id, "row_id": row_id, "field_id": field_id, "item_id": item_id }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Put a row in the manual order after `after_id` / before `before_id`; queued (repeated moves collapse).
    pub fn place_row(&self, table_id: String, row_id: String, after_id: String, before_id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "place_row",
                serde_json::json!({ "table_id": table_id, "row_id": row_id, "after_id": after_id, "before_id": before_id }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Undo a soft delete of a row; queued.
    pub fn restore_row(&self, table_id: String, row_id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(inner, "restore_row", serde_json::json!({ "table_id": table_id, "row_id": row_id })).await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// The row was opened (or worked in) at `when` (RFC 3339): its When Last Touched; queued, a later touch of the
    /// same row replacing one still waiting.
    pub fn touch_row(&self, table_id: String, row_id: String, when: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(inner, "touch_row", serde_json::json!({ "table_id": table_id, "row_id": row_id, "when": when })).await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Share a node (table_id "tables" + row_id = a whole table) with a principal at a level; an empty
    /// level stops sharing. `share_up_to`: an editor may share it further, up to that level (empty: not).
    /// Queued, so it works offline; the server refuses what `grant_refusal` says no to.
    pub fn set_node_grant(&self, table_id: String, row_id: String, principal: String, level: String, share_up_to: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "set_node_grant",
                serde_json::json!({ "table_id": table_id, "row_id": row_id, "principal": principal, "level": level, "share_up_to": share_up_to }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Write one matrix cell (row × instance); queued. A null value deletes it.
    pub fn set_matrix_cell(
        &self,
        table_id: String,
        row_id: String,
        col_id: String,
        instance_id: String,
        value_json: String,
    ) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let value = serde_json::from_str::<serde_json::Value>(&value_json).unwrap_or_default();
            enqueue(
                inner,
                "set_matrix_cell",
                serde_json::json!({ "table_id": table_id, "row_id": row_id, "col_id": col_id, "instance_id": instance_id, "value": value }),
            )
            .await;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Write one cell; queued (repeated edits of the same cell collapse to the latest value). `base_json`: the
    /// cell's value when the user started editing, so concurrent edits of a text merge instead of one losing.
    pub fn upsert_cell_value(
        &self,
        table_id: String,
        row_id: String,
        col_id: String,
        value_json: String,
        base_json: Option<String>,
    ) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let value = serde_json::from_str::<serde_json::Value>(&value_json).unwrap_or_default();
            let mut data = serde_json::json!({ "table_id": table_id, "row_id": row_id, "col_id": col_id, "value": value });
            if let Some(base) = base_json.and_then(|base| serde_json::from_str::<serde_json::Value>(&base).ok()) {
                data["base"] = base;
            }
            enqueue(inner, "patch_cell", data).await;
            Ok(JsValue::UNDEFINED)
        })
    }

    pub fn set_column_frozen(
        &self,
        table_id: String,
        column_id: String,
        is_frozen: bool,
    ) -> js_sys::Promise {
        let base = rest_base(&self.inner.borrow().base_url);
        future_to_promise(async move {
            let payload = serde_json::json!({ "is_frozen": is_frozen }).to_string();
            http_patch_json(
                &format!("{base}/tables/{table_id}/custom-columns/{column_id}"),
                &payload,
            )
            .await
        })
    }

    pub fn set_column_source_path(
        &self,
        table_id: String,
        column_id: String,
        path_json: String,
    ) -> js_sys::Promise {
        let base = rest_base(&self.inner.borrow().base_url);
        future_to_promise(async move {
            let path: serde_json::Value =
                serde_json::from_str(&path_json).unwrap_or(serde_json::Value::Null);
            let payload = serde_json::json!({ "source_path": path }).to_string();
            http_patch_json(
                &format!("{base}/tables/{table_id}/custom-columns/{column_id}"),
                &payload,
            )
            .await
        })
    }

    pub fn fetch_data_rows(&self, table_id: String, params_json: String) -> js_sys::Promise {
        let base_url = self.inner.borrow().base_url.clone();
        future_to_promise(async move {
            #[derive(Deserialize)]
            struct Params {
                page: Option<i32>,
                per_page: Option<i32>,
                sort: Option<String>,
                #[serde(flatten)]
                filters: std::collections::HashMap<String, String>,
            }
            let p: Params = serde_json::from_str(&params_json)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let req = ListReposRequest {
                page: p.page.unwrap_or(1),
                per_page: p.per_page.unwrap_or(50),
                sort: p.sort.unwrap_or_else(|| "when_created:desc".into()),
                filters: p.filters,
                table_id,
            };
            let mut client = grpc_client(&base_url);
            // Compatibility boundary: proto still calls these rows "repos".
            let resp = client
                .list_repos(tonic::Request::new(req))
                .await
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let json = serde_json::to_string(&resp.into_inner())
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(JsValue::from_str(&json))
        })
    }
}

// ── Tests ─────────────────────────────────────────────────────────────────────
//
// These test pure-Rust logic that does not require WASM or a live browser.
// Run with: `cargo test -p sync_core`

#[cfg(test)]
mod tests {
    use super::*;
    use proto::client_op::Payload as OpPayload;

    fn op(kind: &str, data: serde_json::Value) -> QueuedOp {
        QueuedOp {
            op_id: "test-op-id".into(),
            seq: 1,
            retries: 0,
            kind: kind.into(),
            data,
            enqueued_at: 0,
            last_error: None,
            hlc: String::new(),
            operation_id: String::new(),
            user_id: None,
            stage: Stage::Waiting,
            only_here: false,
        }
    }

    // ── describe_op ───────────────────────────────────────────────────────────

    #[test]
    fn describe_upsert_flag_with_color() {
        let d = describe_op(
            "upsert_flag",
            &serde_json::json!({ "key": "header:name", "color": "red" }),
        );
        assert_eq!(d, "Set red flag [header:name]");
    }

    #[test]
    fn describe_upsert_flag_no_color() {
        let d = describe_op(
            "upsert_flag",
            &serde_json::json!({ "key": "header:name", "color": "" }),
        );
        assert_eq!(d, "Set flag [header:name]");
    }

    #[test]
    fn describe_delete_flag() {
        let d = describe_op("delete_flag", &serde_json::json!({ "key": "header:name" }));
        assert_eq!(d, "Remove flag [header:name]");
    }

    #[test]
    fn describe_upsert_remark_truncates_body() {
        let long_body = "x".repeat(50);
        let d = describe_op(
            "upsert_remark",
            &serde_json::json!({ "kind": "note", "body": long_body }),
        );
        assert!(d.contains('…'), "long body must be truncated with ellipsis");
        assert!(d.starts_with("Save note: \""));
    }

    #[test]
    fn describe_upsert_remark_short_body() {
        let d = describe_op(
            "upsert_remark",
            &serde_json::json!({ "kind": "comment", "body": "Hello" }),
        );
        assert_eq!(d, "Save comment: \"Hello\"");
        assert!(!d.contains('…'));
    }

    #[test]
    fn describe_unknown_kind_echoes_kind() {
        let d = describe_op("some_future_op", &serde_json::json!({}));
        assert_eq!(d, "some_future_op");
    }

    // ── QueuedOp::record_id ───────────────────────────────────────────────────

    #[test]
    fn record_id_uses_data_id_when_present() {
        let q = op("upsert_flag", serde_json::json!({ "id": "explicit-id" }));
        assert_eq!(q.record_id(), "explicit-id");
    }

    #[test]
    fn record_id_falls_back_to_op_id_suffix_after_colon() {
        let mut q = op("upsert_flag", serde_json::json!({}));
        q.op_id = "upsert_flag:abc123".into();
        assert_eq!(q.record_id(), "abc123");
    }

    #[test]
    fn record_id_uses_full_op_id_when_no_colon() {
        let mut q = op("upsert_flag", serde_json::json!({}));
        q.op_id = "plainopid".into();
        assert_eq!(q.record_id(), "plainopid");
    }

    // ── QueuedOp::into_client_op ──────────────────────────────────────────────

    #[test]
    fn into_client_op_upsert_flag() {
        let q = op(
            "upsert_flag",
            serde_json::json!({ "id": "f1", "key": "k", "color": "blue" }),
        );
        let cop = q.into_client_op().unwrap();
        assert!(matches!(cop.payload, Some(OpPayload::UpsertFlag(_))));
    }

    #[test]
    fn into_client_op_delete_flag() {
        let q = op("delete_flag", serde_json::json!({ "key": "k" }));
        let cop = q.into_client_op().unwrap();
        assert!(matches!(cop.payload, Some(OpPayload::DeleteFlag(_))));
    }

    #[test]
    fn into_client_op_upsert_remark() {
        let q = op(
            "upsert_remark",
            serde_json::json!({
                "id": "r1", "body": "hello", "kind": "note", "targets": []
            }),
        );
        let cop = q.into_client_op().unwrap();
        assert!(matches!(cop.payload, Some(OpPayload::UpsertRemark(_))));
    }

    #[test]
    fn into_client_op_create_custom_col() {
        let q = op(
            "create_custom_col",
            serde_json::json!({
                "id": "c1", "title": "Stars", "expression": "",
                "position_after": "", "description": "", "table_id": "gh_repos",
                "types": ["rating"], "data_types": ["numeric"]
            }),
        );
        let cop = q.into_client_op().unwrap();
        let Some(OpPayload::CreateCustomCol(value)) = cop.payload else {
            panic!("expected CreateCustomCol payload");
        };
        assert_eq!(value.types, vec!["rating"]);
        assert_eq!(value.data_types, vec!["numeric"]);
    }

    #[test]
    fn into_client_op_set_many_to_many_preserves_generic_relationship() {
        let q = op(
            "set_many_to_many",
            serde_json::json!({
                "table_id": "table-a",
                "row_id": "row-1",
                "field_id": "classes",
                "item_ids": ["class-a", "class-b"]
            }),
        );
        let cop = q.into_client_op().unwrap();
        let Some(OpPayload::SetManyToMany(value)) = cop.payload else {
            panic!("expected SetManyToMany payload");
        };
        assert_eq!(value.table_id, "table-a");
        assert_eq!(value.row_id, "row-1");
        assert_eq!(value.field_id, "classes");
        assert_eq!(value.item_ids, vec!["class-a", "class-b"]);
    }

    #[test]
    fn many_to_many_dedup_key_is_table_scoped() {
        let row_a = serde_json::json!({
            "table_id": "table-a", "row_id": "same-row", "field_id": "classes"
        });
        let row_b = serde_json::json!({
            "table_id": "table-b", "row_id": "same-row", "field_id": "classes"
        });
        assert_eq!(dedup_val(&row_a, "fallback"), "table-a:same-row:classes");
        assert_ne!(dedup_val(&row_a, "fallback"), dedup_val(&row_b, "fallback"));
    }

    #[test]
    fn into_client_op_unknown_kind_returns_none() {
        let q = op("future_op_not_yet_known", serde_json::json!({}));
        assert!(q.into_client_op().is_none());
    }

    #[test]
    fn into_client_op_preserves_op_id_and_seq() {
        let mut q = op("delete_flag", serde_json::json!({ "key": "k" }));
        q.op_id = "my-op-42".into();
        q.seq = 99;
        let cop = q.into_client_op().unwrap();
        assert_eq!(cop.op_id, "my-op-42");
        assert_eq!(cop.seq, 99);
    }

    #[test]
    fn custom_col_missing_title_serializes_as_null() {
        let col = CustomCol {
            id: "stars_diff".into(),
            title: None,
            expression: String::new(),
            position_after: String::new(),
            description: String::new(),
            read_only: false,
            types: vec!["text".into()],
            is_frozen: false,
            position_before: String::new(),
            source_path: vec![],
            data_types: vec!["text".into()],
            parent_ids: vec![],
            is_group: true,
            ref_table_id: String::new(),
            ref_class_ids: vec![],
            tree_parent_id: String::new(),
            owner_ids: vec![],
            class_distance: 0,
            required: false,
        };
        let json = serde_json::to_value(&col).unwrap();
        assert_eq!(json["title"], serde_json::Value::Null);
        assert_ne!(json["title"], serde_json::Value::String(String::new()));
    }

    // ── Several tabs, one device store ────────────────────────────────────────

    #[test]
    fn an_answer_removes_its_own_copy_from_the_store_but_no_later_edit() {
        let mut inner = state::Inner::new(String::new());
        let first = edits(&mut inner, "one", 10, "a", "a b");
        assert!(is_no_later(&first, &first));
        // The tab that made it edited again and stored that under the same id: it stays to be sent.
        let second = edits(&mut inner, "two", 20, "a", "a b c");
        assert_eq!(first.op_id, second.op_id);
        assert!(!is_no_later(&second, &first));
        assert!(is_no_later(&first, &second), "sent before it was stored: what is there is the edit it replaced");
    }

    /// The changes that are in this tab only, by their op_ids.
    fn only_here(inner: &Inner) -> Vec<&str> {
        inner.queue.iter().filter(|op| op.only_here).map(|op| op.op_id.as_str()).collect()
    }

    #[test]
    fn a_change_the_device_cannot_store_is_known_to_be_in_this_tab_only_until_it_can() {
        let mut inner = Inner::new("http://localhost:3000".into());
        let named = |id: &str| QueuedOp { op_id: id.into(), ..op("patch_cell", serde_json::json!({})) };
        let (small, large) = (named("small"), named("large"));
        inner.queue = vec![named("before"), small.clone(), large.clone()];
        let full = LeftOut::from([("large".to_owned(), "the browser took the write back: JsValue(QuotaExceededError)".to_owned())]);

        assert!(note_left_out(&mut inner, &[&small, &large], &full), "that is news");
        assert_eq!(only_here(&inner), ["large"]);
        assert_eq!(inner.storage_fault.as_deref(), Some("the browser's storage is full"));
        assert!(!note_left_out(&mut inner, &[&large], &full), "tried again, the same: no news");

        assert!(note_left_out(&mut inner, &[&large], &LeftOut::new()));
        assert!(only_here(&inner).is_empty() && inner.storage_fault.is_none());
    }

    #[test]
    fn without_a_device_store_every_change_is_in_this_tab_only() {
        let mut inner = Inner::new("http://localhost:3000".into());
        let edit = |cell: &str, inner: &mut Inner| {
            queue_change(inner, "patch_cell", serde_json::json!({ "table_id": "t", "row_id": "r", "col_id": cell, "value": 1 }), cell.into(), 10).only_here
        };
        assert!(!edit("while_it_opens", &mut inner), "not known yet");
        note_unavailable(&mut inner, device_store::NO_ANSWER);
        assert_eq!(only_here(&inner).len(), 1, "now it is known");
        assert!(edit("later", &mut inner));
        assert_eq!(inner.storage_fault.as_deref(), Some("the browser's storage does not answer"));
        assert_eq!(plain_fault("InvalidStateError"), "the browser's storage does not work");
    }

    #[test]
    fn changes_of_several_tabs_go_out_in_the_order_they_were_made() {
        // Each tab counts its own seq: a tab open for long has high ones.
        let at = |ms: u64, counter: u32| hlc::format(ms, counter, "tab");
        let mut ops = vec![
            QueuedOp { op_id: "edit_of_new_node".into(), seq: 4, hlc: at(200, 0), ..op("patch_cell", serde_json::json!({})) },
            QueuedOp { op_id: "create_node".into(), seq: 900, hlc: at(100, 0), ..op("create_row", serde_json::json!({})) },
            QueuedOp { op_id: "same_time_second".into(), seq: 6, hlc: at(200, 1), ..op("patch_cell", serde_json::json!({})) },
        ];
        in_queue_order(&mut ops);
        let order: Vec<&str> = ops.iter().map(|op| op.op_id.as_str()).collect();
        assert_eq!(order, vec!["create_node", "edit_of_new_node", "same_time_second"]);
    }

    // ── Edits of one cell, one after another ───────────────────────────────────

    /// The user edits cell c again: `base` is what the editor started from.
    fn edits(inner: &mut state::Inner, operation_id: &str, now: u64, base: &str, value: &str) -> QueuedOp {
        let data = serde_json::json!({ "table_id": "t", "row_id": "r", "col_id": "c", "base": base, "value": value });
        queue_change(inner, "patch_cell", data, operation_id.to_string(), now)
    }

    /// What the queue will send, in order: (base, value).
    fn to_send(inner: &state::Inner) -> Vec<(&str, &str)> {
        inner.queue.iter().map(|op| (op.data["base"].as_str().unwrap(), op.data["value"].as_str().unwrap())).collect()
    }

    /// The queue as it is on the device, read back (by another tab, a rescan or after a restart).
    fn on_device(inner: &state::Inner) -> Vec<QueuedOp> {
        let records: std::collections::BTreeMap<String, String> =
            inner.queue.iter().map(|op| (op.op_id.clone(), serde_json::to_string(op).unwrap())).collect();
        records.values().map(|record| serde_json::from_str(record).unwrap()).collect()
    }

    /// What the next request takes.
    fn begin_request(inner: &mut state::Inner) -> Vec<QueuedOp> {
        match begin_sending(inner) {
            Next::Batch(batch) => batch.into_iter().map(|(op, _)| op).collect(),
            Next::Nothing | Next::Unknown(_) => vec![],
        }
    }

    fn begin_sending_first(inner: &mut state::Inner) -> Option<QueuedOp> {
        begin_request(inner).into_iter().next()
    }

    /// Sending the first change failed: it waits for the next attempt.
    fn sending_fails(inner: &mut state::Inner) {
        begin_sending_first(inner).expect("something to send");
        inner.sending.clear();
        inner.flushing = false;
    }

    #[test]
    fn edits_never_sent_collapse_into_one_that_starts_where_the_first_did() {
        let mut inner = state::Inner::new(String::new());
        let first = edits(&mut inner, "one", 10, "a", "a b");
        let second = edits(&mut inner, "two", 20, "a b", "a b c");
        assert_eq!(to_send(&inner), vec![("a", "a b c")]);
        assert_eq!(first.op_id, second.op_id, "the same record: a crash leaves one of them, never both or none");
        assert!(!is_same_op(&first, &second));
    }

    fn edit_of(inner: &mut state::Inner, cell: &str, value: &str) -> QueuedOp {
        let data = serde_json::json!({ "table_id": "t", "row_id": cell, "col_id": "name", "value": value });
        queue_change(inner, "patch_cell", data, operations::new_operation_id(), 10)
    }

    #[test]
    fn a_request_takes_as_many_changes_as_went_well_before_each_of_something_else() {
        let mut inner = state::Inner::new(String::new());
        for cell in ["a", "b", "c", "d"] {
            edit_of(&mut inner, cell, "1");
        }
        assert_eq!(begin_request(&mut inner).len(), 1, "nothing is known of the server yet");
        assert_eq!(inner.queue.iter().filter(|op| op.stage == Stage::SendingBegan).count(), 1, "the others were never sent: a later edit may take their place");

        inner.batch_size = 8;
        edit_of(&mut inner, "a", "2");
        edit_of(&mut inner, "e", "1");
        let request = begin_request(&mut inner);
        let targets: Vec<&str> = request.iter().map(|op| op.data["row_id"].as_str().unwrap()).collect();
        assert_eq!(targets, ["a", "b", "c", "d"], "not the second edit of a cell with the first, nor what follows it");
        assert!(request.iter().all(|op| inner.is_sending(op)));

        // One larger than a request may be goes alone.
        let mut inner = state::Inner::new(String::new());
        inner.batch_size = 8;
        for (cell, length) in [("a", 1), ("large", 600_000), ("b", 1)] {
            edit_of(&mut inner, cell, &"x".repeat(length));
        }
        let sizes: Vec<usize> = std::iter::from_fn(|| {
            let sent = begin_request(&mut inner);
            inner.queue.retain(|queued| !sent.iter().any(|op| is_same_op(queued, op)));
            (!sent.is_empty()).then_some(sent.len())
        })
        .collect();
        assert_eq!(sizes, [1, 1, 1]);
    }

    #[test]
    fn a_change_this_version_cannot_send_is_dealt_with_when_its_turn_comes() {
        let mut inner = state::Inner::new(String::new());
        inner.batch_size = 8;
        edit_of(&mut inner, "a", "1");
        queue_change(&mut inner, "of_a_later_version", serde_json::json!({ "id": "x" }), "later".into(), 20);
        assert_eq!(begin_request(&mut inner).len(), 1);
        inner.queue.remove(0);
        assert!(matches!(begin_sending(&mut inner), Next::Unknown(op) if op.operation_id == "later"));
    }

    #[test]
    fn edits_go_out_in_their_order_even_when_the_devices_clock_steps_back() {
        let mut inner = state::Inner::new(String::new());
        edits(&mut inner, "one", 5_000, "a", "a b");
        begin_sending_first(&mut inner);
        edits(&mut inner, "two", 1_000, "a", "a b c");
        let mut read_back = on_device(&inner);
        read_back.reverse();
        in_queue_order(&mut read_back);
        assert_eq!(read_back.iter().map(|op| op.operation_id.as_str()).collect::<Vec<_>>(), ["one", "two"]);
    }

    #[test]
    fn an_edit_whose_sending_began_stays_and_the_next_starts_from_it() {
        let mut inner = state::Inner::new(String::new());
        edits(&mut inner, "one", 10, "a", "a b");
        begin_sending_first(&mut inner);
        edits(&mut inner, "two", 20, "a", "a b c");
        assert_eq!(to_send(&inner), vec![("a", "a b"), ("a b", "a b c")]);
        // A third while the second waits takes its place.
        edits(&mut inner, "three", 30, "a", "a b c d");
        assert_eq!(to_send(&inner), vec![("a", "a b"), ("a b", "a b c d")]);
    }

    #[test]
    fn after_a_failed_sending_no_edit_is_lost_whatever_happens_before_the_next_attempt() {
        let mut inner = state::Inner::new(String::new());
        edits(&mut inner, "one", 10, "a", "a b");
        sending_fails(&mut inner);
        edits(&mut inner, "two", 20, "a", "a b c");

        // The look at the device store that every tab takes now and then.
        let stored = on_device(&inner);
        assert!(take_over(&mut inner, stored).is_nothing());
        assert_eq!(to_send(&inner), vec![("a", "a b"), ("a b", "a b c")]);

        // Another edit.
        edits(&mut inner, "three", 30, "a", "a b c d");
        assert_eq!(to_send(&inner), vec![("a", "a b"), ("a b", "a b c d")]);

        // The tab is closed and opened again: both are on the device.
        let mut opened_again = state::Inner::new(String::new());
        assert_eq!(take_over(&mut opened_again, on_device(&inner)).taken_over, 2);
        assert_eq!(to_send(&opened_again), vec![("a", "a b"), ("a b", "a b c d")]);
    }

    #[test]
    fn an_edit_follows_those_of_other_tabs_and_starts_from_what_the_user_saw() {
        let mut other_tab = state::Inner::new(String::new());
        edits(&mut other_tab, "other", 10, "a", "a b");
        let mut inner = state::Inner::new(String::new());
        take_over(&mut inner, on_device(&other_tab));
        // This tab did not show the other's edit yet.
        edits(&mut inner, "own", 20, "a", "x a");
        assert_eq!(to_send(&inner), vec![("a", "a b"), ("a", "x a")]);
    }

    /// The server refuses the first change of the queue.
    fn is_refused(inner: &mut state::Inner) -> QueuedOp {
        begin_sending_first(inner);
        let refused = inner.queue.remove(0);
        inner.sending.clear();
        replace_rejected(inner, RejectedOp { op: refused.clone(), reason: "no".into(), rejected_at: 0, on_device: true });
        go_on_without(inner, &refused);
        refused
    }

    #[test]
    fn an_edit_after_a_refused_one_includes_it() {
        // Waiting when the earlier one is refused.
        let mut inner = state::Inner::new(String::new());
        edits(&mut inner, "one", 10, "a", "a b");
        begin_sending_first(&mut inner);
        edits(&mut inner, "two", 20, "a b", "a b c");
        is_refused(&mut inner);
        assert_eq!(to_send(&inner), vec![("a", "a b c")], "the server has neither: the edit starts where the first did");
        // The same after a restart between the two edits' sending: both come from the device then.
        let mut restarted = state::Inner::new(String::new());
        edits(&mut restarted, "one", 10, "a", "a b");
        begin_sending_first(&mut restarted);
        edits(&mut restarted, "two", 20, "a b", "a b c");
        let stored = on_device(&restarted);
        let mut restarted = state::Inner::new(String::new());
        take_over(&mut restarted, stored);
        is_refused(&mut restarted);
        assert_eq!(to_send(&restarted), vec![("a", "a b c")]);
        // Made afterwards, from the refused text still on screen.
        inner.queue.clear();
        edits(&mut inner, "three", 30, "a b", "a b d");
        assert_eq!(to_send(&inner), vec![("a", "a b d")]);
        // Refused too: it stands for both.
        is_refused(&mut inner);
        assert_eq!(inner.rejected.len(), 1);
        assert_eq!(inner.rejected[0].op.data["base"], "a");
    }

    #[test]
    fn a_refused_change_sent_again_never_pushes_out_a_later_edit() {
        let mut inner = state::Inner::new(String::new());
        edits(&mut inner, "one", 10, "a", "a b");
        let refused = is_refused(&mut inner);
        let later = edits(&mut inner, "two", 20, "a", "a c");
        let again = queue_again(&mut inner, refused.clone(), "again".into(), 30);
        assert_eq!(to_send(&inner), vec![("a", "a b"), ("a", "a c")]);
        assert!(again.hlc < later.hlc, "made before the later edit, as its clock says");
        let mut read_back = on_device(&inner);
        in_queue_order(&mut read_back);
        assert_eq!(read_back[0].op_id, again.op_id, "in the same order after a restart");
        // Nothing later waits: it counts as made now.
        inner.queue.clear();
        assert!(queue_again(&mut inner, refused, "once more".into(), 40).hlc > later.hlc);
    }

    #[test]
    fn what_someone_made_goes_out_as_them_only() {
        let mut inner = state::Inner::new(String::new());
        inner.user_id = Some("ana".into());
        edits(&mut inner, "of ana", 10, "a", "a b");
        inner.user_id = None;
        assert_eq!((inner.own_queue().count(), inner.others_waiting()), (0, 1));
        assert!(begin_sending_first(&mut inner).is_none(), "signed out: it would go out as nobody's");

        inner.user_id = Some("ben".into());
        edits(&mut inner, "of ben", 20, "a", "x a");
        assert_eq!(inner.queue.len(), 2, "an edit of the same cell by someone else replaces nothing");
        assert_eq!(begin_sending_first(&mut inner).unwrap().operation_id, "of ben");
        inner.sending.clear();
        inner.queue.retain(|op| op.operation_id != "of ben");

        // Ana signs in again, after a restart.
        let stored = on_device(&inner);
        let mut inner = state::Inner::new(String::new());
        inner.user_id = Some("ana".into());
        take_over(&mut inner, stored);
        assert_eq!(begin_sending_first(&mut inner).unwrap().operation_id, "of ana");
    }

    #[test]
    fn what_was_made_signed_out_goes_out_as_whoever_signs_in() {
        let mut inner = state::Inner::new(String::new());
        edits(&mut inner, "signed out", 10, "a", "a b");
        inner.user_id = Some("ana".into());
        assert_eq!(inner.own_queue().count(), 1);
        assert_eq!(begin_sending_first(&mut inner).unwrap().operation_id, "signed out");
    }

    #[test]
    fn a_refused_change_stays_when_someone_else_is_refused_the_same() {
        let mut inner = state::Inner::new(String::new());
        inner.user_id = Some("ana".into());
        edits(&mut inner, "of ana", 10, "a", "a b");
        is_refused(&mut inner);
        inner.user_id = Some("ben".into());
        assert_eq!(inner.own_rejected().count(), 0, "not shown to someone else");
        edits(&mut inner, "of ben", 20, "a b", "a b c");
        assert_eq!(to_send(&inner), vec![("a b", "a b c")], "started from what the server has, not from Ana's");
        is_refused(&mut inner);
        assert_eq!(inner.rejected.len(), 2);
        assert_eq!(inner.others_waiting(), 1);
    }

    #[test]
    fn a_taken_over_change_follows_its_owner() {
        let mut owner = state::Inner::new(String::new());
        edits(&mut owner, "one", 10, "a", "a b");
        let mut helper = state::Inner::new(String::new());
        take_over(&mut helper, on_device(&owner));
        edits(&mut owner, "two", 20, "a", "a b c");

        // On its way from here: stays as sent.
        begin_sending_first(&mut helper);
        take_over(&mut helper, on_device(&owner));
        assert_eq!(to_send(&helper), vec![("a", "a b")]);
        // Not on its way: the owner's newer version, which has everything of the older.
        sending_fails(&mut helper);
        assert_eq!(take_over(&mut helper, on_device(&owner)).newer_versions, 1);
        assert_eq!(to_send(&helper), vec![("a", "a b c")]);
        // Gone from the device: its owner sent it.
        assert_eq!(take_over(&mut helper, vec![]).gone[0].operation_id, "two");
        assert!(helper.queue.is_empty());
    }

    #[test]
    fn a_change_refused_in_another_tab_shows_here_until_it_is_dealt_with() {
        let refused = |op_id: &str, on_device: bool| RejectedOp {
            op: QueuedOp { op_id: op_id.into(), ..op("patch_cell", serde_json::json!({})) },
            reason: "no".into(),
            rejected_at: 0,
            on_device,
        };
        let shown = |inner: &state::Inner| inner.rejected.iter().map(|refused| refused.op.op_id.clone()).collect::<Vec<_>>();
        let mut inner = state::Inner::new(String::new());
        // Refused here, but the device could not store it: it stays whatever the store holds.
        inner.rejected.push(refused("only_here", false));
        assert!(follow_rejected(&mut inner, vec![refused("elsewhere", false)]));
        assert_eq!(shown(&inner), ["only_here", "elsewhere"]);
        assert!(!follow_rejected(&mut inner, vec![refused("elsewhere", false)]), "nothing new");
        // Sent again or discarded in the other tab.
        assert!(follow_rejected(&mut inner, vec![]));
        assert_eq!(shown(&inner), ["only_here"]);
        // Being discarded here, read just before it left the store.
        inner.leaving_rejected.insert("leaving".into());
        assert!(!follow_rejected(&mut inner, vec![refused("leaving", false)]));
    }
}
