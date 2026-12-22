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
mod flush;
use flush::*;
mod enqueue;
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
                emit_error(&inner,
                    "This device cannot store changes (browser storage unavailable): changes are kept only until they reach the server; keep this tab open.",
                );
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

    pub fn set_on_error(&self, cb: js_sys::Function) {
        logger::debug("sync_core", "registered error callback");
        self.inner.borrow_mut().on_error = Some(cb);
    }

    /// Register the event callback without opening the server stream: this client's own events (acks of its
    /// ops) still reach it. For a browser tab whose server events come from the one tab holding the stream.
    pub fn listen(&self, on_event: js_sys::Function) {
        logger::info("sync_core", "listening for own events (server stream held by another tab)");
        self.inner.borrow_mut().on_event = Some(on_event);
    }

    /// Register an event callback; called with a JSON string for each ServerEvent.
    /// Returns a `() => void` unsubscribe function.
    pub fn subscribe(&self, on_event: js_sys::Function) -> js_sys::Function {
        logger::info("sync_core", "starting subscribe stream");
        self.inner.borrow_mut().on_event = Some(on_event);

        // Start the gRPC Subscribe stream in the background
        let inner = Rc::clone(&self.inner);
        wasm_bindgen_futures::spawn_local(async move {
            let mut connected_before = false;
            loop {
                let (base_url, client_id) = {
                    let g = inner.borrow();
                    (g.base_url.clone(), nanoid::nanoid!())
                };
                let mut client = grpc_client(&base_url);
                let req = tonic::Request::new(SubscribeRequest { client_id });
                match client.subscribe(req).await {
                    Ok(response) => {
                        logger::info("sync_core", "subscribe stream connected");
                        // Back after a break (offline, server restart): changes made elsewhere meanwhile were
                        // not streamed here, so the page reloads what it shows (its own pending changes stay on top).
                        if connected_before {
                            logger::info("sync_core", "subscribe stream reconnected: asking the page to catch up");
                            emit_event(&inner, RESYNC_EVENT_JSON);
                        }
                        connected_before = true;
                        let mut stream = response.into_inner();
                        loop {
                            match stream.message().await {
                                Ok(Some(event)) => {
                                    if let Ok(json) = serde_json::to_string(&event) {
                                        logger::debug(
                                            "sync_core",
                                            &format!("received server event: {json}"),
                                        );
                                        emit_event(&inner, &json);
                                    }
                                }
                                Ok(None) => {
                                    logger::info("sync_core", "subscribe stream ended");
                                    break;
                                }
                                Err(e) => {
                                    logger::warn(
                                        "sync_core",
                                        &format!("subscribe stream error: {e}"),
                                    );
                                    break;
                                }
                            }
                        }
                    }
                    Err(e) => {
                        logger::warn("sync_core", &format!("subscribe connection failed: {e}"));
                    }
                }
                // Reconnect after 2s
                TimeoutFuture::new(2_000).await;
                // Stop if on_event was cleared
                if inner.borrow().on_event.is_none() {
                    logger::info("sync_core", "subscribe stream stopped");
                    break;
                }
                // After reconnect, flush any ops that accumulated while offline
                do_flush(Rc::clone(&inner)).await;
            }
        });

        // Return a no-op unsubscribe closure (subscriber clears on_event itself if needed)
        js_sys::Function::new_no_args("return undefined")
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

    pub fn queue_length(&self) -> u32 {
        self.inner.borrow().queue.len() as u32
    }

    /// Kick off a flush without awaiting it — safe to call from JS event handlers.
    /// The signed-in user and their access token (None when signed out); later requests carry it. Does not flush
    /// (it may be called before init); the app triggers a flush when the token changes afterwards.
    pub fn set_signed_in(&self, user_id: Option<String>, token: Option<String>) {
        AUTH_TOKEN.with(|current| *current.borrow_mut() = token);
        self.inner.borrow_mut().user_id = user_id;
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

    pub fn trigger_flush(&self) {
        logger::debug("sync_core", "manual flush triggered");
        let inner = Rc::clone(&self.inner);
        wasm_bindgen_futures::spawn_local(async move {
            do_flush(inner).await;
        });
    }

    /// Returns a JSON string: `[{ "id": "…", "description": "…" }, …]`
    /// Returns a JSON string: the changes the server refused, `[{ "id", "description", "reason", "rejected_at", "kind", "data" }, …]`.
    pub fn get_rejected_summary(&self) -> String {
        let g = self.inner.borrow();
        let items: Vec<serde_json::Value> = g
            .rejected
            .iter()
            .map(|rejected| {
                serde_json::json!({
                    "id": rejected.op.op_id,
                    "description": describe_op(&rejected.op.kind, &rejected.op.data),
                    "reason": rejected.reason,
                    "rejected_at": rejected.rejected_at,
                    "kind": rejected.op.kind,
                    "data": rejected.op.data,
                })
            })
            .collect();
        serde_json::to_string(&items).unwrap_or_else(|e| {
            logger::error("sync_core", &format!("could not list refused changes: {e}"));
            "[]".to_string()
        })
    }

    /// Sends a refused change again (queued last, as a new change).
    pub fn retry_rejected(&self, op_id: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let Some(rejected) = take_rejected(&inner, &op_id).await else {
                return Err(JsValue::from_str(&format!("no refused change {op_id}")));
            };
            logger::info("sync_core", &format!("retrying refused op: op_id={op_id}"));
            enqueue(inner, &rejected.op.kind, rejected.op.data).await;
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

    pub fn get_queue_summary(&self) -> String {
        let g = self.inner.borrow();
        let items: Vec<serde_json::Value> = g
            .queue
            .iter()
            .enumerate()
            .map(|(index, op)| {
                // kind + data let the UI describe the change with names (rows, columns) it knows.
                serde_json::json!({
                    "sending": g.flushing && index == 0,
                    "id": op.op_id,
                    "description": describe_op(&op.kind, &op.data),
                    "enqueued_at": op.enqueued_at,
                    "hlc": op.hlc,
                    "kind": op.kind,
                    "data": op.data,
                    "retries": op.retries,
                    "last_error": op.last_error,
                })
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
        let entries = inner.queue.iter().map(|op| log_entry(op, inner.user_id.as_deref()));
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
            self.inner.borrow().queue.iter().filter_map(|op| query.use_in(&log_entry(op, reader.as_deref()))).collect();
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
    pub fn create_row(
        &self,
        table_id: String,
        row_id: String,
        values_json: String,
    ) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let values = serde_json::from_str::<serde_json::Value>(&values_json).unwrap_or_default();
            enqueue(inner, "create_row", serde_json::json!({ "id": row_id, "table_id": table_id, "values": values })).await;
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
    /// level stops sharing. Queued, so it works offline; the server refuses it without admin access.
    pub fn set_node_grant(&self, table_id: String, row_id: String, principal: String, level: String) -> js_sys::Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            enqueue(
                inner,
                "set_node_grant",
                serde_json::json!({ "table_id": table_id, "row_id": row_id, "principal": principal, "level": level }),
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

    #[test]
    fn of_two_versions_of_a_change_the_later_is_kept() {
        let version = |id: &str, enqueued_at: u64| QueuedOp { op_id: id.to_string(), enqueued_at, ..op("patch_cell", serde_json::json!({})) };
        let ids = |ops: &[QueuedOp]| ops.iter().map(|op| (op.op_id.clone(), op.enqueued_at)).collect::<Vec<_>>();
        let (in_memory, on_device) = newest_of_each(
            vec![version("edited_again", 20), version("other_tab_later", 5), version("only_here", 7)],
            vec![version("edited_again", 10), version("other_tab_later", 9), version("only_stored", 1)],
        );
        assert_eq!(ids(&in_memory), vec![("edited_again".to_string(), 20), ("only_here".to_string(), 7)]);
        assert_eq!(ids(&on_device), vec![("other_tab_later".to_string(), 9), ("only_stored".to_string(), 1)]);
    }
    // ── Several tabs, one device store ────────────────────────────────────────

    fn edit(operation_id: &str, seq: u64, enqueued_at: u64, base: &str, value: &str) -> QueuedOp {
        QueuedOp {
            op_id: "upsert_cell_value:t:r:c".into(),
            seq,
            enqueued_at,
            operation_id: operation_id.into(),
            ..op("upsert_cell_value", serde_json::json!({ "base": base, "value": value }))
        }
    }

    #[test]
    fn an_answer_removes_only_its_own_copy_from_the_store() {
        let sent = edit("first", 1, 10, "a", "b");
        assert!(is_stored_copy(&sent.clone(), &sent));
        // Another tab edited the same cell again and stored that under the same id: it stays to be sent.
        assert!(!is_stored_copy(&edit("later_in_other_tab", 3, 20, "a", "c"), &sent));
    }

    #[test]
    fn changes_of_several_tabs_go_out_in_the_order_they_were_made() {
        // Each tab counts its own seq: a tab open for long has high ones.
        let mut ops = vec![
            QueuedOp { op_id: "edit_of_new_node".into(), seq: 4, enqueued_at: 200, ..op("upsert_cell_value", serde_json::json!({})) },
            QueuedOp { op_id: "create_node".into(), seq: 900, enqueued_at: 100, ..op("create_row", serde_json::json!({})) },
            QueuedOp { op_id: "same_time_second".into(), seq: 6, enqueued_at: 200, ..op("upsert_cell_value", serde_json::json!({})) },
        ];
        in_queue_order(&mut ops);
        let order: Vec<&str> = ops.iter().map(|op| op.op_id.as_str()).collect();
        assert_eq!(order, vec!["create_node", "edit_of_new_node", "same_time_second"]);
    }

    #[test]
    fn an_edit_on_its_way_stays_queued_and_is_the_base_of_the_next() {
        let mut inner = state::Inner::new(String::new());
        inner.queue = vec![edit("on_its_way", 1, 10, "a", "a b")];
        inner.flushing = true;
        let mut next = serde_json::json!({ "base": "a", "value": "a b c" });
        keep_edit_base(&inner, "upsert_cell_value:t:r:c", &mut next);
        // The server has (or will have, sent again) "a b": the next edit started from it.
        assert_eq!(next["base"], "a b");
        assert_eq!(in_flight_op(&inner), Some(("upsert_cell_value:t:r:c".to_string(), 1)));

        // A third edit while the second waits: the base stays what the server will have before it.
        inner.queue.push(edit("waiting", 2, 20, "a b", "a b c"));
        let mut third = serde_json::json!({ "base": "a", "value": "a b c d" });
        keep_edit_base(&inner, "upsert_cell_value:t:r:c", &mut third);
        assert_eq!(third["base"], "a b");

        // Not sending: the waiting version's base is kept.
        inner.flushing = false;
        inner.queue = vec![edit("waiting", 2, 20, "x", "x y")];
        let mut again = serde_json::json!({ "base": "x y", "value": "x y z" });
        keep_edit_base(&inner, "upsert_cell_value:t:r:c", &mut again);
        assert_eq!(again["base"], "x");
    }
}
