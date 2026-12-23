/// Multi-store: all stores have equal standing.
///
/// **Writes** fan out to every store in parallel. The result from the first
/// store that succeeds is returned; if all stores fail the last error propagates.
/// Per-store failures are always logged and pushed via `write_errors`.
///
/// **Reads** fan out to every store in parallel, bounded by `FAN_READ_TIMEOUT_SECS`
/// (env var, default 60 s). The response is returned as soon as the FIRST store
/// succeeds. Store failures are immediately broadcast as `StoreErrorEvent` over the
/// gRPC Subscribe stream. Remaining stores are checked for divergence in a background
/// task; any discrepancies are also broadcast as `StoreErrorEvent`.
///
/// **Timing** Every per-store operation emits one INFO log line: result + elapsed ms.
use anyhow::Result;
use async_trait::async_trait;
use futures::{
    future::{join_all, BoxFuture},
    stream::FuturesUnordered,
    StreamExt,
};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use super::divergence_log::{item_details, item_label};
use super::row_repair::{self, Side};
use super::DataStore;
use sync_model::access::{AccessLevel, EVERYONE_EDITS_EVERYTHING};
use crate::types::{PagedResponse, RowQuery};

pub struct MultiStore {
    stores: Vec<Arc<dyn DataStore>>,
    names: Vec<String>,
    event_tx: Option<crate::sync_service::EventTx>,
    write_clock: Arc<WriteClock>,
}

/// How long after a write a consistency check still counts as overlapping it (the stores may still be catching
/// up, e.g. a write from another backend process this one does not see).
const WRITE_SETTLE: Duration = Duration::from_secs(10);

/// Writes to the stores, so a consistency check is not mistaken for a divergence while a write is on its way.
/// A write lands in the stores one after another (Neon is often seconds behind Supabase); a read in between
/// sees it in one store only, which is not lost data.
#[derive(Default)]
struct WriteClock {
    in_flight: AtomicUsize,
    started: AtomicU64,
    last_finished_ms: AtomicU64,
}

/// The write clock when a read began.
#[derive(Clone, Copy)]
struct ReadMark {
    started: u64,
    busy: bool,
    at_ms: u64,
}

/// One write to the stores in progress; done when dropped.
struct WriteInProgress(Arc<WriteClock>);

impl Drop for WriteInProgress {
    fn drop(&mut self) {
        self.0.last_finished_ms.store(now_ms(), Ordering::SeqCst);
        self.0.in_flight.fetch_sub(1, Ordering::SeqCst);
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

impl WriteClock {
    fn begin(self: &Arc<Self>) -> WriteInProgress {
        self.in_flight.fetch_add(1, Ordering::SeqCst);
        self.started.fetch_add(1, Ordering::SeqCst);
        WriteInProgress(self.clone())
    }

    fn mark(&self) -> ReadMark {
        ReadMark { started: self.started.load(Ordering::SeqCst), busy: self.in_flight.load(Ordering::SeqCst) > 0, at_ms: now_ms() }
    }

    /// A write was on its way during the read (or ended just before it): differences are not divergences yet.
    fn overlapped(&self, mark: ReadMark) -> bool {
        let settle_ms = WRITE_SETTLE.as_millis() as u64;
        mark.busy
            || self.in_flight.load(Ordering::SeqCst) > 0
            || self.started.load(Ordering::SeqCst) != mark.started
            || self.last_finished_ms.load(Ordering::SeqCst) + settle_ms > mark.at_ms
    }
}

/// Where a consistency check's findings go: users (store-error events) and the server log as an error; or,
/// while a write is on its way (`settling`), the server log only, as info: the stores may simply not have
/// caught up yet. Repairs run either way (they are idempotent copies).
#[derive(Clone, Copy)]
struct DivergenceReport<'a> {
    tx: &'a Option<crate::sync_service::EventTx>,
    settling: bool,
}

impl DivergenceReport<'_> {
    fn send(&self, method: &str, headline: &str, details: &str, user_message: &str) {
        if self.settling {
            tracing::info!("{headline} while a write was on its way (stores catching up; not reported to users):{details}");
        } else {
            tracing::error!("{headline}:{details}");
            send_store_error(self.tx, method, user_message);
        }
    }
}

impl MultiStore {
    /// A small read answered by the first store that can (in configured order); errors only if all fail.
    async fn first_answer<T, F, Fut>(&self, method: &str, read: F) -> Result<T>
    where
        F: Fn(Arc<dyn DataStore>) -> Fut,
        Fut: std::future::Future<Output = Result<T>>,
    {
        let mut last_error = None;
        for (store_idx, store) in self.stores.iter().enumerate() {
            match read(store.clone()).await {
                Ok(value) => return Ok(value),
                Err(e) => {
                    let name = self.names.get(store_idx).cloned().unwrap_or_else(|| store_idx.to_string());
                    tracing::warn!("store[{name}] {method} failed, trying the next store: {e}");
                    last_error = Some(e);
                }
            }
        }
        Err(last_error.unwrap_or_else(|| anyhow::anyhow!("{method}: no stores configured")))
    }

    /// Tests: stores named by their position.
    #[cfg(test)]
    pub fn new(
        stores: Vec<Arc<dyn DataStore>>,
        event_tx: Option<crate::sync_service::EventTx>,
    ) -> Self {
        assert!(!stores.is_empty(), "MultiStore requires at least one store");
        let names = (0..stores.len()).map(|i| i.to_string()).collect();
        Self { stores, names, event_tx, write_clock: Arc::default() }
    }

    pub fn new_named(
        stores: Vec<Arc<dyn DataStore>>,
        names: Vec<String>,
        event_tx: Option<crate::sync_service::EventTx>,
    ) -> Self {
        assert!(!stores.is_empty(), "MultiStore requires at least one store");
        assert_eq!(stores.len(), names.len(), "stores and names must have the same length");
        Self { stores, names, event_tx, write_clock: Arc::default() }
    }
}

// ── Config ────────────────────────────────────────────────────────────────────

const DEFAULT_FAN_READ_TIMEOUT_SECS: u64 = 60;

/// Resolve the effective fan-read timeout.
/// Priority: per-request override → `FAN_READ_TIMEOUT_SECS` env var → 60 s default.
fn fan_read_timeout(override_secs: Option<u64>) -> Duration {
    let secs = override_secs
        .or_else(|| {
            std::env::var("FAN_READ_TIMEOUT_SECS")
                .ok()
                .and_then(|s| s.parse::<u64>().ok())
        })
        .unwrap_or(DEFAULT_FAN_READ_TIMEOUT_SECS);
    Duration::from_secs(secs)
}

// ── MergeKey — deduplication key for list results ─────────────────────────────

/// Copies one item into a store that is missing it (divergence repair).
type Repairer = Arc<dyn Fn(Arc<dyn DataStore>) -> BoxFuture<'static, Result<()>> + Send + Sync>;

trait MergeKey {
    fn merge_key(&self) -> String;
    /// How to copy this item into a store that lacks it; None = report divergence only.
    /// `scope` is the list's owner (e.g. the table id of a column list), "" when global.
    fn repairer(&self, _scope: &str) -> Option<Repairer> {
        None
    }
}

impl MergeKey for crate::flag::CellFlag {
    fn merge_key(&self) -> String {
        self.key.clone()
    }
}
impl MergeKey for crate::remark::Remark {
    fn merge_key(&self) -> String {
        self.id.clone()
    }
    fn repairer(&self, _scope: &str) -> Option<Repairer> {
        let remark = self.clone();
        Some(Arc::new(move |store: Arc<dyn DataStore>| {
            let remark = remark.clone();
            Box::pin(async move {
                store
                    .upsert_remark(
                        &remark.id,
                        &remark.body,
                        &remark.kind,
                        remark.is_private,
                        &remark.user_ids_can_read,
                        remark.resolved_at,
                        &remark.targets,
                    )
                    .await
                    .map(|_| ())
            }) as BoxFuture<'static, Result<()>>
        }))
    }
}
impl MergeKey for crate::hidden_row::HiddenRow {
    fn merge_key(&self) -> String {
        self.row_id.clone()
    }
}
impl MergeKey for crate::hidden_column::HiddenColumn {
    fn merge_key(&self) -> String {
        self.column_id.clone()
    }
    fn repairer(&self, _scope: &str) -> Option<Repairer> {
        let (id, column_id) = (self.id.clone(), self.column_id.clone());
        Some(Arc::new(move |store: Arc<dyn DataStore>| {
            let (id, column_id) = (id.clone(), column_id.clone());
            Box::pin(async move { store.add_hidden_column(&id, &column_id).await.map(|_| ()) })
                as BoxFuture<'static, Result<()>>
        }))
    }
}
impl MergeKey for crate::custom_column::CustomColumn {
    fn merge_key(&self) -> String {
        self.id.clone()
    }
    fn repairer(&self, table_id: &str) -> Option<Repairer> {
        if table_id.is_empty() {
            return None;
        }
        let (table_id, column_id) = (table_id.to_string(), self.id.clone());
        let input = crate::custom_column::CustomColumnInput {
            title: self.title.clone(),
            description: self.description.clone(),
            expression: self.expression.clone(),
            position_before: self.position_before.clone(),
            position_after: self.position_after.clone(),
            read_only: self.read_only,
            is_group: self.is_group,
            parent_ids: self.parent_ids.clone(),
            source_path: self.source_path.clone(),
            types: Some(self.types.clone()),
            data_types: Some(self.data_types.clone()),
            ref_table_id: self.ref_table_id.clone(),
            ref_class_ids: self.ref_class_ids.clone(),
        };
        Some(Arc::new(move |store: Arc<dyn DataStore>| {
            let (table_id, column_id, input) = (table_id.clone(), column_id.clone(), input.clone());
            Box::pin(async move { store.upsert_custom_column(&table_id, &column_id, &input).await.map(|_| ()) })
                as BoxFuture<'static, Result<()>>
        }))
    }
}
impl MergeKey for crate::table::Table {
    fn merge_key(&self) -> String {
        self.id.clone()
    }
}
impl MergeKey for crate::row_class::RowClass {
    fn merge_key(&self) -> String {
        self.id.clone()
    }
}

// ── Write helpers ─────────────────────────────────────────────────────────────

impl MultiStore {
    /// A write's result from every store, in their order: a successful one, or the last error when all failed.
    /// A store that refused what another one took is reported, to the request and to every device: the change has
    /// no second copy until a read finds the difference and repairs it.
    fn fan_write<T>(&self, results: Vec<Result<T>>, method: &str) -> Result<T> {
        let mut last_error = anyhow::anyhow!("{method}: no stores configured");
        let mut success: Option<T> = None;
        let mut refusals: Vec<String> = Vec::new();
        for (store_idx, result) in results.into_iter().enumerate() {
            match result {
                Ok(value) => success = Some(value),
                Err(error) => {
                    let name = self.names.get(store_idx).cloned().unwrap_or_else(|| store_idx.to_string());
                    refusals.push(format!("{method}: store[{name}] refused: {error}"));
                    last_error = error;
                }
            }
        }
        let Some(value) = success else { return Err(last_error) };
        for refusal in refusals {
            send_store_error(&self.event_tx, method, &refusal);
            crate::write_errors::push(refusal);
        }
        Ok(value)
    }
}

/// Fan a write to every store in parallel.
/// Before each write: inserts a pending ops log entry (applied_at = NULL).
/// After a successful write: marks the entry applied (applied_at = now()).
/// The same nanoid `op_id` is used across all stores for cross-DB correlation.
macro_rules! fan_out {
    ($self:ident, $op:literal, $payload:expr, $method:ident ( $($arg:expr),* ) ) => {{
        let op_id = sync_model::service::next_edit_log_id().unwrap_or_else(|| nanoid::nanoid!());
        let payload = $payload;
        // Crash-recovery replay already owns a logged op; don't log the replayed write again.
        let log_op = !crate::ops_log::is_replaying();
        let _write = $self.write_clock.begin();
        let results = join_all(
            $self.stores.iter().enumerate().map(|(store_idx, s)| {
                let op_id = op_id.clone();
                let payload = payload.clone();
                let store_name = $self.names.get(store_idx).cloned().unwrap_or_else(|| store_idx.to_string());
                async move {
                    let t0 = Instant::now();
                    // The log entry and the write go side by side: after a crash either the log replays the write,
                    // or (neither stored, the op not acknowledged) the device sends the op again.
                    let result = if log_op {
                        futures::future::join(s.begin_ops_log(&op_id, $op, payload, None), s.$method($($arg),*)).await.1
                    } else {
                        s.$method($($arg),*).await
                    };
                    let ms = t0.elapsed().as_millis();
                    match &result {
                        Ok(_) => {
                            tracing::info!("store[{store_name}] {} write OK in {ms}ms", stringify!($method));
                            if log_op {
                                // Noted as applied after the answer: until then a replay would write it once more,
                                // as it would after a crash right after the write.
                                let store = Arc::clone(s);
                                let op_id = op_id.clone();
                                tokio::spawn(async move { store.mark_op_applied(&op_id).await });
                            }
                        }
                        Err(e) => tracing::warn!("store[{store_name}] {} write FAILED in {ms}ms: {e}", stringify!($method)),
                    }
                    result
                }
            })
        ).await;
        $self.fan_write(results, stringify!($method))
    }};
}

// ── Read helpers ──────────────────────────────────────────────────────────────

fn paged_item_id(v: &serde_json::Value) -> String {
    v.get("id")
        .and_then(|id| id.as_str())
        .map(str::to_owned)
        .or_else(|| v.get("key").and_then(|k| k.as_str()).map(str::to_owned))
        .unwrap_or_else(|| serde_json::to_string(v).unwrap_or_default())
}

/// Each object of a list read by its merge key, with all its properties (for divergence reports).
fn objects_by_key<T: MergeKey + serde::Serialize>(items: &[T]) -> HashMap<String, serde_json::Value> {
    items
        .iter()
        .map(|item| (item.merge_key(), serde_json::to_value(item).unwrap_or_else(|e| serde_json::json!({ "unserializable": e.to_string() }))))
        .collect()
}

// ── Read fan-out helpers ──────────────────────────────────────────────────────

fn send_store_error(tx: &Option<crate::sync_service::EventTx>, method: &str, msg: &str) {
    if let Some(tx) = tx {
        let _ = tx.send(crate::sync_service::store_error_event(method, msg));
    }
}

/// A store that could not answer a background consistency check (e.g. its pool was busy with a burst of
/// requests). Logged only: the user's read was already answered by another store, so nothing they see is
/// wrong or lost. What does reach users: divergences the check finds, and writes a store refused.
fn background_check_failed(method: &str, store_name: &str, error: &anyhow::Error) {
    tracing::warn!("{method}: store[{store_name}] background check skipped (could not read): {error}");
}

/// Objects named in the user-facing divergence message; the server log keeps the full list.
const USER_MESSAGE_SAMPLE_IDS: usize = 3;

/// Logs a divergence (objects one store has and another lacks) with each object's full name and all its
/// properties, and tells users only the count and a few names. `items` are (key, object) pairs.
fn report_missing(
    report: DivergenceReport<'_>,
    method: &str,
    noun: &str,
    present_in: &str,
    missing_from: &str,
    items: &[(String, serde_json::Value)],
) {
    let headline = format!(
        "DATA DIVERGENCE [{method}]: {} {noun}(s) in store[{present_in}] but missing from store[{missing_from}]",
        items.len()
    );
    let sample: Vec<String> = items.iter().take(USER_MESSAGE_SAMPLE_IDS).map(|(key, item)| item_label(item, key)).collect();
    let more = items.len().saturating_sub(sample.len());
    let rest = if more > 0 { format!(" and {more} more (see server log)") } else { String::new() };
    report.send(method, &headline, &item_details(items), &format!("{headline}, e.g. {}{rest}", sample.join(", ")));
}

/// (key, object) pairs of `keys`, the objects looked up in `objects` (null where absent).
fn keyed_objects<'a>(keys: impl IntoIterator<Item = &'a String>, objects: &HashMap<String, serde_json::Value>) -> Vec<(String, serde_json::Value)> {
    keys.into_iter()
        .map(|key| (key.clone(), objects.get(key).cloned().unwrap_or(serde_json::Value::Null)))
        .collect()
}

/// The first store result that succeeds (in store order); every failure is logged.
async fn first_success<T>(method: &str, futs: Vec<(usize, BoxFuture<'static, Result<T>>)>) -> Result<T> {
    let mut last_error = None;
    for (index, fut) in futs {
        match fut.await {
            Ok(value) => return Ok(value),
            Err(e) => {
                tracing::warn!("{method}: store #{index} failed: {e}");
                last_error = Some(e);
            }
        }
    }
    Err(last_error.unwrap_or_else(|| anyhow::anyhow!("{method}: no stores")))
}

/// Rows per id lookup when confirming a divergence (the stores' page-size cap).
const CONFIRM_LOOKUP_CHUNK: usize = 200;

type PagedRepair = Option<(Vec<Arc<dyn DataStore>>, Vec<String>, String)>;

/// Of `ids` (absent from the page a store returned), the ones that store really lacks. Stores can order a page
/// differently (collation, equal sort keys), which moves rows to other pages without them being missing.
/// If the lookup fails, every id is kept: a false report beats a hidden divergence, and repair is idempotent.
async fn confirm_missing(repair: &PagedRepair, lacking_idx: usize, ids: Vec<&String>) -> Vec<String> {
    let ids: Vec<String> = ids.into_iter().cloned().collect();
    let Some((stores, _, table_id)) = repair else { return ids };
    let Some(store) = stores.get(lacking_idx) else { return ids };
    let mut found = HashSet::new();
    for chunk in ids.chunks(CONFIRM_LOOKUP_CHUNK) {
        let query = RowQuery {
            page: 1,
            per_page: chunk.len() as u32,
            value_filters: vec![("id".to_string(), chunk.to_vec())],
            ..Default::default()
        };
        match store.list_data_rows(table_id, &query).await {
            Ok(page) => found.extend(page.data.iter().map(paged_item_id)),
            Err(e) => {
                tracing::warn!("divergence check: id lookup in store #{lacking_idx} failed, keeping all {} id(s): {e}", ids.len());
                return ids;
            }
        }
    }
    ids.into_iter().filter(|id| !found.contains(id)).collect()
}

/// Copies items that `sink_name` lacks from `source_name` into it, logging each failure.
async fn repair_missing(
    method: &str,
    source_name: &str,
    sink_name: &str,
    sink: Option<&Arc<dyn DataStore>>,
    repairers: impl Iterator<Item = Repairer>,
) {
    let Some(sink) = sink else { return };
    let repairers: Vec<Repairer> = repairers.collect();
    if repairers.is_empty() {
        return;
    }
    tracing::info!("REPAIR [{method}]: copying {} item(s) store[{source_name}] → store[{sink_name}]", repairers.len());
    for repairer in repairers {
        if let Err(e) = repairer(sink.clone()).await {
            tracing::error!("REPAIR [{method}]: copy into store[{sink_name}] failed: {e}");
        }
    }
}

/// One store's answer to a paged read: the store's index, its name and the page's rows by id.
struct PageRows<'a> {
    index: usize,
    name: &'a str,
    rows: &'a HashMap<String, serde_json::Value>,
}

/// How often a table's totals mismatch may start a whole-table comparison (it reads every row of both stores).
const WHOLE_TABLE_RECONCILE_INTERVAL: Duration = Duration::from_secs(300);
const WHOLE_TABLE_PAGE: u32 = 200;
/// A whole table holds at most this many pages (guards against a store that keeps answering full pages).
const WHOLE_TABLE_MAX_PAGES: u32 = 10_000;

/// When each table's whole-table comparison last started (by table id).
static WHOLE_TABLE_RECONCILED: std::sync::LazyLock<std::sync::Mutex<HashMap<String, Instant>>> =
    std::sync::LazyLock::new(Default::default);

/// Whether `table_id` may be compared whole now (and if so, marks it started).
fn whole_table_reconcile_due(table_id: &str) -> bool {
    let mut started = WHOLE_TABLE_RECONCILED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let due = started.get(table_id).map_or(true, |at| at.elapsed() >= WHOLE_TABLE_RECONCILE_INTERVAL);
    if due {
        started.insert(table_id.to_string(), Instant::now());
    }
    due
}

/// Every live row of `table_id` in `store`, by id (oldest first, page by page).
async fn whole_table_rows(store: &Arc<dyn DataStore>, table_id: &str) -> Result<HashMap<String, serde_json::Value>> {
    let mut rows = HashMap::new();
    for page in 1..=WHOLE_TABLE_MAX_PAGES {
        let query = RowQuery { page, per_page: WHOLE_TABLE_PAGE, sort: Some("when_created:asc".to_string()), ..Default::default() };
        let response = store.list_data_rows(table_id, &query).await?;
        let count = response.data.len();
        rows.extend(response.data.into_iter().map(|row| (paged_item_id(&row), row)));
        if count < WHOLE_TABLE_PAGE as usize || rows.len() as i64 >= response.total {
            break;
        }
    }
    Ok(rows)
}

/// Totals differ though no write was on its way: a row one store lacks may lie outside the page that was read
/// (so the page repair never sees it, and every read reports the mismatch again). Compares and repairs the
/// whole table, as a page (at most once per WHOLE_TABLE_RECONCILE_INTERVAL per table).
async fn reconcile_whole_table(method: &str, report: DivergenceReport<'_>, repair: &PagedRepair, first_idx: usize, other_idx: usize) {
    let Some((stores, names, table_id)) = repair else { return };
    let (Some(first_store), Some(other_store)) = (stores.get(first_idx), stores.get(other_idx)) else { return };
    if !whole_table_reconcile_due(table_id) {
        return;
    }
    let started = Instant::now();
    let (first_rows, other_rows) = match tokio::join!(whole_table_rows(first_store, table_id), whole_table_rows(other_store, table_id)) {
        (Ok(first_rows), Ok(other_rows)) => (first_rows, other_rows),
        (Err(e), _) | (_, Err(e)) => {
            tracing::warn!("{method}: whole-table comparison of {table_id} skipped (could not read): {e}");
            return;
        }
    };
    let first_name = names.get(first_idx).map_or("?", String::as_str);
    let other_name = names.get(other_idx).map_or("?", String::as_str);
    tracing::info!(
        "{method}: comparing all of {table_id}: store[{first_name}] {} rows, store[{other_name}] {} rows (read in {:?})",
        first_rows.len(),
        other_rows.len(),
        started.elapsed()
    );
    let first = PageRows { index: first_idx, name: first_name, rows: &first_rows };
    let other = PageRows { index: other_idx, name: other_name, rows: &other_rows };
    repair_page(method, report, repair, &first, &other).await;
    tracing::info!("{method}: whole-table comparison of {table_id} done in {:?}", started.elapsed());
}

/// Compares two stores' answers to one paged read and repairs both: rows one lacks are copied into it (or,
/// held deleted there, deleted in the other), rows both have are brought to the same cells (`row_repair`).
async fn repair_page(
    method: &str,
    report: DivergenceReport<'_>,
    repair: &PagedRepair,
    first: &PageRows<'_>,
    other: &PageRows<'_>,
) {
    repair_absent_rows(method, report, repair, first, other).await;
    repair_absent_rows(method, report, repair, other, first).await;
    let Some((stores, _, table_id)) = repair else { return };
    let (Some(first_store), Some(other_store)) = (stores.get(first.index), stores.get(other.index)) else { return };
    let first = Side { store: first_store, name: first.name, rows: first.rows };
    let other = Side { store: other_store, name: other.name, rows: other.rows };
    row_repair::repair_common_rows(method, table_id, &first, &other).await;
}

/// Rows `from`'s page has and `into`'s store really lacks (not only paged elsewhere there): copied into it,
/// or, where `into`'s store holds them deleted, deleted in `from`'s store too.
async fn repair_absent_rows(
    method: &str,
    report: DivergenceReport<'_>,
    repair: &PagedRepair,
    from: &PageRows<'_>,
    into: &PageRows<'_>,
) {
    let absent: Vec<&String> = from.rows.keys().filter(|id| !into.rows.contains_key(*id)).collect();
    if absent.is_empty() {
        return;
    }
    let absent = confirm_missing(repair, into.index, absent).await;
    if absent.is_empty() {
        return;
    }
    let Some((stores, _, table_id)) = repair else {
        report_missing(report, method, "row", from.name, into.name, &keyed_objects(&absent, from.rows));
        return;
    };
    let (Some(source), Some(sink)) = (stores.get(from.index), stores.get(into.index)) else { return };
    let live = Side { store: source, name: from.name, rows: from.rows };
    let lacking = Side { store: sink, name: into.name, rows: into.rows };
    let missing = row_repair::settle_deletes(method, table_id, &live, &lacking, absent).await;
    if missing.is_empty() {
        return;
    }
    report_missing(report, method, "row", from.name, into.name, &keyed_objects(&missing, from.rows));
    let rows: Vec<serde_json::Value> = missing.iter().filter_map(|id| from.rows.get(id).cloned()).collect();
    tracing::info!("REPAIR [{method}]: copying {} row(s) store[{}] → store[{}]", rows.len(), from.name, into.name);
    if let Err(e) = sink.reconcile_rows_batch(table_id, &rows).await {
        tracing::error!("REPAIR [{method}]: copy into store[{}] failed: {e}", into.name);
    }
}

impl MultiStore {
    /// Fan a list read: return on first-success, broadcast store errors immediately,
    /// check divergence against remaining stores in a background task.
    async fn fan_first_list<T>(
        &self,
        method: &'static str,
        futs: Vec<(usize, BoxFuture<'static, Result<Vec<T>>>)>,
    ) -> Result<Vec<T>>
    where
        T: MergeKey + serde::Serialize + Send + 'static,
    {
        self.fan_first_list_in(method, "", futs).await
    }

    /// `fan_first_list` for a list owned by `scope` (e.g. a table's columns), passed to repairers.
    async fn fan_first_list_in<T>(
        &self,
        method: &'static str,
        scope: &str,
        futs: Vec<(usize, BoxFuture<'static, Result<Vec<T>>>)>,
    ) -> Result<Vec<T>>
    where
        T: MergeKey + serde::Serialize + Send + 'static,
    {
        let names = self.names.clone();
        let timeout = fan_read_timeout(None);
        let read_mark = self.write_clock.mark();
        let mut unordered: FuturesUnordered<_> = futs
            .into_iter()
            .map(|(i, fut)| {
                let name = names.get(i).cloned().unwrap_or_else(|| i.to_string());
                async move {
                    let t0 = Instant::now();
                    let result = tokio::time::timeout(timeout, fut)
                        .await
                        .unwrap_or_else(|_| {
                            Err(anyhow::anyhow!("timed out after {}s", timeout.as_secs()))
                        });
                    let ms = t0.elapsed().as_millis();
                    match &result {
                        Ok(_) => tracing::info!("store[{name}] {method} read OK in {ms}ms"),
                        Err(e) => tracing::warn!("store[{name}] {method} read FAILED in {ms}ms: {e}"),
                    }
                    (i, name, result)
                }
            })
            .collect();

        let mut first: Option<(usize, String, Vec<T>)> = None;
        while let Some((i, name, result)) = unordered.next().await {
            match result {
                Ok(items) => {
                    first = Some((i, name, items));
                    break;
                }
                Err(e) => {
                    let msg = format!("{method}: store[{name}] failed: {e}");
                    send_store_error(&self.event_tx, method, &msg);
                }
            }
        }

        let Some((first_idx, first_name, first_data)) = first else {
            return Err(anyhow::anyhow!("ALL STORES FAILED to read {method}"));
        };

        if unordered.is_empty() {
            return Ok(first_data);
        }

        let event_tx = self.event_tx.clone();
        let stores = self.stores.clone();
        let first_keys: HashSet<String> = first_data.iter().map(MergeKey::merge_key).collect();
        let first_objects = objects_by_key(&first_data);
        let scope_owned = scope.to_string();
        let first_repairers: HashMap<String, Repairer> = first_data
            .iter()
            .filter_map(|item| item.repairer(scope).map(|repairer| (item.merge_key(), repairer)))
            .collect();
        let write_clock = self.write_clock.clone();
        tokio::spawn(async move {
            while let Some((other_idx, name, result)) = unordered.next().await {
                match result {
                    Ok(items) => {
                        let report = DivergenceReport { tx: &event_tx, settling: write_clock.overlapped(read_mark) };
                        let keys: HashSet<String> = items.iter().map(MergeKey::merge_key).collect();
                        let objects = objects_by_key(&items);
                        let only_in_first: Vec<&String> = first_keys.difference(&keys).collect();
                        let only_in_other: Vec<&String> = keys.difference(&first_keys).collect();
                        if !only_in_first.is_empty() {
                            report_missing(report, method, "object", &first_name, &name, &keyed_objects(only_in_first.iter().copied(), &first_objects));
                            let repairers = only_in_first.iter().filter_map(|key| first_repairers.get(*key).cloned());
                            repair_missing(method, &first_name, &name, stores.get(other_idx), repairers).await;
                        }
                        if !only_in_other.is_empty() {
                            report_missing(report, method, "object", &name, &first_name, &keyed_objects(only_in_other.iter().copied(), &objects));
                            let missing: HashSet<&String> = only_in_other.iter().copied().collect();
                            let repairers: Vec<Repairer> = items
                                .iter()
                                .filter(|item| missing.contains(&item.merge_key()))
                                .filter_map(|item| item.repairer(&scope_owned))
                                .collect();
                            repair_missing(method, &name, &first_name, stores.get(first_idx), repairers.into_iter()).await;
                        }
                    }
                    Err(e) => background_check_failed(method, &name, &e),
                }
            }
        });
        Ok(first_data)
    }

    /// Fan a paged read: return on first-success, broadcast store errors immediately,
    /// check divergence in a background task.
    /// When `repair` is Some((stores, names_map, table_id)) rows that exist in one store
    /// but are absent from another are automatically transplanted via `upsert_rows_batch`.
    async fn fan_first_paged(
        &self,
        method: &'static str,
        timeout: Duration,
        futs: Vec<(usize, BoxFuture<'static, Result<PagedResponse>>)>,
        repair: PagedRepair,
    ) -> Result<PagedResponse> {
        let names = self.names.clone();
        let read_mark = self.write_clock.mark();
        let mut unordered: FuturesUnordered<_> = futs
            .into_iter()
            .map(|(i, fut)| {
                let name = names.get(i).cloned().unwrap_or_else(|| i.to_string());
                async move {
                    let t0 = Instant::now();
                    let result = tokio::time::timeout(timeout, fut)
                        .await
                        .unwrap_or_else(|_| {
                            Err(anyhow::anyhow!("timed out after {}s", timeout.as_secs()))
                        });
                    let ms = t0.elapsed().as_millis();
                    match &result {
                        Ok(_) => tracing::info!("store[{name}] {method} read OK in {ms}ms"),
                        Err(e) => tracing::warn!("store[{name}] {method} read FAILED in {ms}ms: {e}"),
                    }
                    (i, name, result)
                }
            })
            .collect();

        let mut first: Option<(usize, String, PagedResponse)> = None;
        while let Some((i, name, result)) = unordered.next().await {
            match result {
                Ok(page) => {
                    first = Some((i, name, page));
                    break;
                }
                Err(e) => {
                    let msg = format!("{method}: store[{name}] failed: {e}");
                    send_store_error(&self.event_tx, method, &msg);
                }
            }
        }

        let Some((first_idx, first_name, first_data)) = first else {
            return Err(anyhow::anyhow!("ALL STORES FAILED to read {method}"));
        };

        if unordered.is_empty() {
            return Ok(first_data);
        }

        let event_tx = self.event_tx.clone();
        let first_total = first_data.total;
        let first_rows: HashMap<String, serde_json::Value> =
            first_data.data.iter().map(|r| (paged_item_id(r), r.clone())).collect();

        let write_clock = self.write_clock.clone();
        tokio::spawn(async move {
            while let Some((other_idx, name, result)) = unordered.next().await {
                match result {
                    Ok(page) => {
                        let report = DivergenceReport { tx: &event_tx, settling: write_clock.overlapped(read_mark) };
                        if page.total != first_total {
                            let msg = format!(
                                "DATA DIVERGENCE [{method}]: store[{name}] total={} vs store[{first_name}] total={first_total}",
                                page.total
                            );
                            report.send(method, &msg, "", &msg);
                            if !report.settling {
                                reconcile_whole_table(method, report, &repair, first_idx, other_idx).await;
                            }
                        }
                        let other_rows: HashMap<String, serde_json::Value> =
                            page.data.iter().map(|r| (paged_item_id(r), r.clone())).collect();
                        let first = PageRows { index: first_idx, name: &first_name, rows: &first_rows };
                        let other = PageRows { index: other_idx, name: &name, rows: &other_rows };
                        repair_page(method, report, &repair, &first, &other).await;
                    }
                    Err(e) => background_check_failed(method, &name, &e),
                }
            }
        });

        Ok(first_data)
    }
}

// ── MultiStore DataStore impl ─────────────────────────────────────────────────

#[async_trait]
impl DataStore for MultiStore {
    async fn ensure_schema(&self) -> Result<()> {
        let results = join_all(self.stores.iter().enumerate().map(|(i, s)| {
            let name = self.names.get(i).cloned().unwrap_or_else(|| i.to_string());
            async move {
                let t0 = Instant::now();
                let result = s.ensure_schema().await;
                let ms = t0.elapsed().as_millis();
                match &result {
                    Ok(_) => tracing::info!("store[{name}] ensure_schema OK in {ms}ms"),
                    Err(e) => tracing::warn!("store[{name}] ensure_schema FAILED in {ms}ms: {e}"),
                }
                result
            }
        }))
        .await;
        self.fan_write(results, "ensure_schema")
    }

    async fn set_column_source_path(
        &self,
        column_id: &str,
        path: Option<&[String]>,
    ) -> Result<crate::custom_column::CustomColumn> {
        let path_owned: Option<Vec<String>> = path.map(|p| p.to_vec());
        fan_out!(
            self,
            "custom_column.set_source_path",
            serde_json::json!({"column_id": column_id, "source_path": path_owned}),
            set_column_source_path(column_id, path)
        )
    }

    async fn set_column_title(
        &self,
        column_id: &str,
        title: Option<&str>,
    ) -> Result<crate::custom_column::CustomColumn> {
        let title_owned: Option<String> = title.map(|t| t.to_string());
        fan_out!(
            self,
            "custom_column.set_title",
            serde_json::json!({"column_id": column_id, "title": title_owned}),
            set_column_title(column_id, title)
        )
    }

    async fn nuke_user_data(&self) -> Result<()> {
        let results = join_all(self.stores.iter().enumerate().map(|(i, s)| {
            let name = self.names.get(i).cloned().unwrap_or_else(|| i.to_string());
            async move {
                let result = s.nuke_user_data().await;
                if let Err(ref e) = result {
                    tracing::warn!("store[{name}] nuke_user_data FAILED: {e}");
                }
                result
            }
        }))
        .await;
        self.fan_write(results, "nuke_user_data")
    }

    async fn nuke_db(&self) -> Result<()> {
        let results = join_all(self.stores.iter().enumerate().map(|(i, s)| {
            let name = self.names.get(i).cloned().unwrap_or_else(|| i.to_string());
            async move {
                let result = s.nuke_db().await;
                if let Err(ref e) = result {
                    tracing::warn!("store[{name}] nuke_db FAILED: {e}");
                }
                result
            }
        }))
        .await;
        self.fan_write(results, "nuke_db")
    }

    // ── Flags ──────────────────────────────────────────────────────────────────

    async fn list_flags(&self) -> Result<Vec<crate::flag::CellFlag>> {
        let futs = self
            .stores
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let s = s.clone();
                let fut: BoxFuture<'static, Result<Vec<crate::flag::CellFlag>>> =
                    Box::pin(async move { s.list_flags().await });
                (i, fut)
            })
            .collect();
        self.fan_first_list("list_flags", futs).await
    }
    async fn upsert_flag(&self, id: &str, key: &str, color: &str) -> Result<crate::flag::CellFlag> {
        fan_out!(
            self,
            "flag.upsert",
            serde_json::json!({"id": id, "key": key, "color": color}),
            upsert_flag(id, key, color)
        )
    }
    async fn delete_flag(&self, key: &str) -> Result<()> {
        fan_out!(
            self,
            "flag.delete",
            serde_json::json!({"key": key}),
            delete_flag(key)
        )
    }

    // ── Remarks ────────────────────────────────────────────────────────────────

    async fn list_remarks(&self) -> Result<Vec<crate::remark::Remark>> {
        let futs = self
            .stores
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let s = s.clone();
                let fut: BoxFuture<'static, Result<Vec<crate::remark::Remark>>> =
                    Box::pin(async move { s.list_remarks().await });
                (i, fut)
            })
            .collect();
        self.fan_first_list("list_remarks", futs).await
    }
    async fn upsert_remark(
        &self,
        id: &str,
        body: &str,
        kind: &str,
        is_private: bool,
        user_ids_can_read: &[String],
        resolved_at: Option<chrono::DateTime<chrono::Utc>>,
        targets: &[crate::remark::RemarkTarget],
    ) -> Result<crate::remark::Remark> {
        fan_out!(
            self,
            "remark.upsert",
            serde_json::json!({
                "id": id, "body": body, "kind": kind, "is_private": is_private,
                "user_ids_can_read": user_ids_can_read,
                "resolved_at": resolved_at.map(|dt| dt.to_rfc3339()),
                "targets": targets.iter().map(|t| serde_json::json!({"row_id": t.row_id, "column_id": t.column_id})).collect::<Vec<_>>(),
            }),
            upsert_remark(id, body, kind, is_private, user_ids_can_read, resolved_at, targets)
        )
    }
    async fn delete_remark(&self, id: &str) -> Result<()> {
        fan_out!(
            self,
            "remark.delete",
            serde_json::json!({"id": id}),
            delete_remark(id)
        )
    }

    // ── Row classes ────────────────────────────────────────────────────────────

    async fn list_row_classes(&self, table_id: &str) -> Result<Vec<crate::row_class::RowClass>> {
        let table_id = table_id.to_owned();
        let futs = self
            .stores
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let s = s.clone();
                let table_id = table_id.clone();
                let fut: BoxFuture<'static, Result<Vec<crate::row_class::RowClass>>> =
                    Box::pin(async move { s.list_row_classes(&table_id).await });
                (i, fut)
            })
            .collect();
        self.fan_first_list("list_row_classes", futs).await
    }

    async fn create_row_class(
        &self,
        table_id: &str,
        id: &str,
        name: &str,
        color: Option<&str>,
    ) -> Result<crate::row_class::RowClass> {
        fan_out!(
            self,
            "row_class.create",
            serde_json::json!({"id": id, "table_id": table_id, "name": name, "color": color}),
            create_row_class(table_id, id, name, color)
        )
    }

    async fn delete_row_class(&self, table_id: &str, id: &str) -> Result<()> {
        fan_out!(
            self,
            "row_class.delete",
            serde_json::json!({"table_id": table_id, "id": id}),
            delete_row_class(table_id, id)
        )
    }

    async fn get_row_class_assignments(
        &self,
        table_id: &str,
        row_id: &str,
    ) -> Result<Vec<crate::row_class::RowClass>> {
        let table_id = table_id.to_owned();
        let row_id = row_id.to_owned();
        let futs = self
            .stores
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let s = s.clone();
                let table_id = table_id.clone();
                let row_id = row_id.clone();
                let fut: BoxFuture<'static, Result<Vec<crate::row_class::RowClass>>> =
                    Box::pin(async move { s.get_row_class_assignments(&table_id, &row_id).await });
                (i, fut)
            })
            .collect();
        self.fan_first_list("get_row_class_assignments", futs).await
    }

    async fn list_row_class_superclasses(
        &self,
        table_id: &str,
        class_id: &str,
    ) -> Result<Vec<crate::row_class::RowClass>> {
        let table_id = table_id.to_owned();
        let class_id = class_id.to_owned();
        let futs = self
            .stores
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let s = s.clone();
                let table_id = table_id.clone();
                let class_id = class_id.clone();
                let fut: BoxFuture<'static, Result<Vec<crate::row_class::RowClass>>> = Box::pin(
                    async move { s.list_row_class_superclasses(&table_id, &class_id).await },
                );
                (i, fut)
            })
            .collect();
        self.fan_first_list("list_row_class_superclasses", futs)
            .await
    }

    async fn set_row_class_superclasses(
        &self,
        table_id: &str,
        class_id: &str,
        superclass_ids: &[String],
    ) -> Result<()> {
        fan_out!(
            self,
            "row_class.superclasses.set",
            serde_json::json!({"table_id": table_id, "class_id": class_id, "superclass_ids": superclass_ids}),
            set_row_class_superclasses(table_id, class_id, superclass_ids)
        )
    }

    async fn add_many_to_many_assignments(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_ids: &[String],
    ) -> Result<()> {
        fan_out!(
            self,
            "many_to_many.add",
            serde_json::json!({"table_id": table_id, "row_id": row_id, "field_id": field_id, "item_ids": item_ids}),
            add_many_to_many_assignments(table_id, row_id, field_id, item_ids)
        )
    }

    async fn remove_many_to_many_assignments(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_ids: &[String],
    ) -> Result<()> {
        fan_out!(
            self,
            "many_to_many.remove",
            serde_json::json!({"table_id": table_id, "row_id": row_id, "field_id": field_id, "item_ids": item_ids}),
            remove_many_to_many_assignments(table_id, row_id, field_id, item_ids)
        )
    }

    async fn place_many_to_many_item(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_id: &str,
        after_id: &str,
        before_id: &str,
    ) -> Result<Vec<String>> {
        fan_out!(
            self,
            "many_to_many.place",
            serde_json::json!({"table_id": table_id, "row_id": row_id, "field_id": field_id, "item_id": item_id, "after_id": after_id, "before_id": before_id}),
            place_many_to_many_item(table_id, row_id, field_id, item_id, after_id, before_id)
        )
    }
    async fn remove_many_to_many_item(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_id: &str,
    ) -> Result<Vec<String>> {
        fan_out!(
            self,
            "many_to_many.remove_item",
            serde_json::json!({"table_id": table_id, "row_id": row_id, "field_id": field_id, "item_id": item_id}),
            remove_many_to_many_item(table_id, row_id, field_id, item_id)
        )
    }
    async fn set_many_to_many_assignments(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_ids: &[String],
    ) -> Result<()> {
        fan_out!(
            self,
            "many_to_many.set",
            serde_json::json!({"table_id": table_id, "row_id": row_id, "field_id": field_id, "item_ids": item_ids}),
            set_many_to_many_assignments(table_id, row_id, field_id, item_ids)
        )
    }

    // ── Hidden rows ────────────────────────────────────────────────────────────

    async fn list_hidden_rows(&self) -> Result<Vec<crate::hidden_row::HiddenRow>> {
        let futs = self
            .stores
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let s = s.clone();
                let fut: BoxFuture<'static, Result<Vec<crate::hidden_row::HiddenRow>>> =
                    Box::pin(async move { s.list_hidden_rows().await });
                (i, fut)
            })
            .collect();
        self.fan_first_list("list_hidden_rows", futs).await
    }
    async fn add_hidden_row(&self, id: &str, row_id: &str) -> Result<crate::hidden_row::HiddenRow> {
        fan_out!(
            self,
            "hidden_row.add",
            serde_json::json!({"id": id, "row_id": row_id}),
            add_hidden_row(id, row_id)
        )
    }
    async fn remove_hidden_row(&self, row_id: &str) -> Result<()> {
        fan_out!(
            self,
            "hidden_row.remove",
            serde_json::json!({"row_id": row_id}),
            remove_hidden_row(row_id)
        )
    }

    // ── Hidden columns ─────────────────────────────────────────────────────────

    async fn list_hidden_columns(&self) -> Result<Vec<crate::hidden_column::HiddenColumn>> {
        let futs = self
            .stores
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let s = s.clone();
                let fut: BoxFuture<'static, Result<Vec<crate::hidden_column::HiddenColumn>>> =
                    Box::pin(async move { s.list_hidden_columns().await });
                (i, fut)
            })
            .collect();
        self.fan_first_list("list_hidden_columns", futs).await
    }
    async fn add_hidden_column(
        &self,
        id: &str,
        column_id: &str,
    ) -> Result<crate::hidden_column::HiddenColumn> {
        fan_out!(
            self,
            "hidden_column.add",
            serde_json::json!({"id": id, "column_id": column_id}),
            add_hidden_column(id, column_id)
        )
    }
    async fn remove_hidden_column(&self, column_id: &str) -> Result<()> {
        fan_out!(
            self,
            "hidden_column.remove",
            serde_json::json!({"column_id": column_id}),
            remove_hidden_column(column_id)
        )
    }

    // ── Custom columns ─────────────────────────────────────────────────────────

    async fn list_custom_columns(
        &self,
        table_id: &str,
    ) -> Result<Vec<crate::custom_column::CustomColumn>> {
        let futs = self
            .stores
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let s = s.clone();
                let tid = table_id.to_string();
                let fut: BoxFuture<'static, Result<Vec<crate::custom_column::CustomColumn>>> =
                    Box::pin(async move { s.list_custom_columns(&tid).await });
                (i, fut)
            })
            .collect();
        self.fan_first_list_in("list_custom_columns", table_id, futs).await
    }
    async fn upsert_custom_column(
        &self,
        table_id: &str,
        id: &str,
        input: &crate::custom_column::CustomColumnInput,
    ) -> Result<crate::custom_column::CustomColumn> {
        fan_out!(
            self,
            "custom_column.upsert",
            serde_json::json!({
                "id": id, "table_id": table_id, "title": input.title,
                "description": input.description,
                "expression": input.expression,
                "position_before": input.position_before, "position_after": input.position_after,
                "is_group": input.is_group, "parent_ids": input.parent_ids,
                "source_path": input.source_path, "types": input.types, "data_types": input.data_types,
                "read_only": input.read_only, "ref_table_id": input.ref_table_id,
                "ref_class_ids": input.ref_class_ids,
            }),
            upsert_custom_column(table_id, id, input)
        )
    }
    async fn delete_custom_column(&self, id: &str) -> Result<()> {
        fan_out!(
            self,
            "custom_column.delete",
            serde_json::json!({"id": id}),
            delete_custom_column(id)
        )
    }
    async fn set_table_column_frozen(
        &self,
        table_id: &str,
        column_id: &str,
        is_frozen: bool,
    ) -> Result<crate::custom_column::CustomColumn> {
        fan_out!(
            self,
            "custom_column.freeze",
            serde_json::json!({"table_id": table_id, "column_id": column_id, "is_frozen": is_frozen}),
            set_table_column_frozen(table_id, column_id, is_frozen)
        )
    }

    // ── Tables registry ────────────────────────────────────────────────────────

    async fn list_tables(&self) -> Result<Vec<crate::table::Table>> {
        let futs = self
            .stores
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let s = s.clone();
                let fut: BoxFuture<'static, Result<Vec<crate::table::Table>>> =
                    Box::pin(async move { s.list_tables().await });
                (i, fut)
            })
            .collect();
        self.fan_first_list("list_tables", futs).await
    }
    async fn create_table(
        &self,
        id: &str,
        title: &str,
        tagline: Option<&str>,
        description: Option<&str>,
        who_created: Option<&str>,
    ) -> Result<crate::table::Table> {
        fan_out!(
            self,
            "table.create",
            serde_json::json!({"id": id, "title": title, "tagline": tagline, "description": description, "who_created": who_created}),
            create_table(id, title, tagline, description, who_created)
        )
    }
    async fn patch_table(
        &self,
        id: &str,
        title: Option<&str>,
        tagline: Option<&str>,
        description: Option<&str>,
        who_last_modified: Option<&str>,
    ) -> Result<crate::table::Table> {
        fan_out!(
            self,
            "table.patch",
            serde_json::json!({"id": id, "title": title, "tagline": tagline, "description": description, "who_last_modified": who_last_modified}),
            patch_table(id, title, tagline, description, who_last_modified)
        )
    }
    async fn delete_table(&self, id: &str) -> Result<()> {
        fan_out!(
            self,
            "table.delete",
            serde_json::json!({"id": id}),
            delete_table(id)
        )
    }

    // ── Rows ───────────────────────────────────────────────────────────────────

    async fn list_data_rows(&self, table_id: &str, params: &RowQuery) -> Result<PagedResponse> {
        // Everything is readable while EVERYONE_EDITS_EVERYTHING: no sharing filter on the rows or tables.
        let open_params;
        let params = if EVERYONE_EDITS_EVERYTHING && params.readable_by.is_some() {
            open_params = RowQuery { readable_by: None, ..params.clone() };
            &open_params
        } else {
            params
        };
        let timeout = fan_read_timeout(params.read_timeout_secs);
        let futs = self
            .stores
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let s = s.clone();
                let tid = table_id.to_string();
                let p = params.clone();
                (
                    i,
                    Box::pin(async move { s.list_data_rows(&tid, &p).await })
                        as BoxFuture<'static, _>,
                )
            })
            .collect();
        if params.deleted_only {
            // Recycle bin: the first store that answers. No divergence check: deletion times differ per store, and
            // a repair would copy "missing" deleted rows back as live ones.
            return first_success("list_data_rows(deleted)", futs).await;
        }
        let repair = Some((self.stores.clone(), self.names.clone(), table_id.to_string()));
        self.fan_first_paged("list_data_rows", timeout, futs, repair).await
    }
    async fn create_row_at(
        &self,
        table_id: &str,
        row_id: &str,
        title: Option<&str>,
        who_created: Option<&str>,
        when_created: Option<chrono::DateTime<chrono::Utc>>,
    ) -> Result<serde_json::Value> {
        // Every store records the same creation time (a crash replay too), even when the client sent none.
        let when_created = Some(when_created.unwrap_or_else(chrono::Utc::now));
        fan_out!(
            self,
            "row.create",
            serde_json::json!({"table_id": table_id, "row_id": row_id, "title": title, "who_created": who_created, "when_created": when_created}),
            create_row_at(table_id, row_id, title, who_created, when_created)
        )
    }
    async fn delete_row(&self, table_id: &str, row_id: &str) -> Result<()> {
        fan_out!(
            self,
            "row.delete",
            serde_json::json!({"table_id": table_id, "row_id": row_id}),
            delete_row(table_id, row_id)
        )
    }
    async fn place_row(&self, table_id: &str, row_id: &str, after_id: &str, before_id: &str) -> Result<String> {
        fan_out!(
            self,
            "row.place",
            serde_json::json!({"table_id": table_id, "row_id": row_id, "after_id": after_id, "before_id": before_id}),
            place_row(table_id, row_id, after_id, before_id)
        )
    }
    async fn set_matrix_cell(
        &self,
        table_id: &str,
        row_id: &str,
        column_id: &str,
        instance_id: &str,
        value: serde_json::Value,
    ) -> Result<()> {
        // Borrowed once: each store's write clones it (the macro runs one future per store).
        let value = &value;
        fan_out!(
            self,
            "matrix_cell.set",
            serde_json::json!({"table_id": table_id, "row_id": row_id, "col_id": column_id, "instance_id": instance_id, "value": value}),
            set_matrix_cell(table_id, row_id, column_id, instance_id, value.clone())
        )
    }
    async fn upsert_user(&self, id: &str, email: Option<&str>) -> Result<()> {
        fan_out!(self, "user.upsert", serde_json::json!({"id": id, "email": email}), upsert_user(id, email))
    }
    async fn edit_history(&self, query: &sync_model::history::HistoryQuery) -> Result<crate::store::HistoryPage> {
        self.first_answer("edit_history", |store| async move { store.edit_history(query).await }).await
    }

    async fn recently_used(&self, query: &sync_model::history::UsesQuery) -> Result<Vec<crate::store::RecentNode>> {
        self.first_answer("recently_used", |store| async move { store.recently_used(query).await }).await
    }

    async fn user_emails(&self, user_ids: &[String]) -> Result<HashMap<String, String>> {
        self.first_answer("user_emails", |store| async move { store.user_emails(user_ids).await }).await
    }
    async fn set_node_grant(&self, table_id: &str, row_id: &str, principal: &str, level: Option<&str>) -> Result<()> {
        fan_out!(
            self,
            "node_grant.set",
            serde_json::json!({"table_id": table_id, "row_id": row_id, "principal": principal, "level": level}),
            set_node_grant(table_id, row_id, principal, level)
        )
    }
    async fn grants_up_tree(&self, table_id: &str, row_id: Option<&str>) -> Result<Vec<crate::sharing::NodeGrant>> {
        self.first_answer("grants_up_tree", |store| async move { store.grants_up_tree(table_id, row_id).await }).await
    }
    async fn access_rank(&self, principals: &[String], table_id: &str, row_id: Option<&str>) -> Result<i32> {
        let rank = self.first_answer("access_rank", |store| async move { store.access_rank(principals, table_id, row_id).await }).await?;
        Ok(if EVERYONE_EDITS_EVERYTHING { rank.max(AccessLevel::Edit.rank()) } else { rank })
    }
    async fn readable_table_ids(&self, principals: &[String]) -> Result<Vec<String>> {
        if EVERYONE_EDITS_EVERYTHING {
            let mut ids: Vec<String> = self.list_tables().await?.into_iter().map(|table| table.id).collect();
            ids.push(sync_model::service::TABLES_REGISTRY.to_string());
            return Ok(ids);
        }
        self.first_answer("readable_table_ids", |store| async move { store.readable_table_ids(principals).await }).await
    }
    async fn restore_row(&self, table_id: &str, row_id: &str) -> Result<()> {
        fan_out!(
            self,
            "row.restore",
            serde_json::json!({"table_id": table_id, "row_id": row_id}),
            restore_row(table_id, row_id)
        )
    }

    async fn touch_row(&self, table_id: &str, row_id: &str, when: &str) -> Result<String> {
        fan_out!(
            self,
            "row.touch",
            serde_json::json!({"table_id": table_id, "row_id": row_id, "when": when}),
            touch_row(table_id, row_id, when)
        )
    }

    async fn patch_cell_at(
        &self,
        table_id: &str,
        row_id: &str,
        col_id: &str,
        value: serde_json::Value,
        base: Option<&serde_json::Value>,
        hlc: &str,
    ) -> Result<crate::store::CellWrite> {
        // Borrowed: each store's write takes its own copy.
        let value = &value;
        fan_out!(
            self,
            "row.patch",
            serde_json::json!({"table_id": table_id, "row_id": row_id, "col_id": col_id, "value": value, "base": base, "hlc": hlc}),
            patch_cell_at(table_id, row_id, col_id, value.clone(), base, hlc)
        )
    }

    async fn move_relation_item(&self, change: &crate::store::RelationMove) -> Result<crate::store::MoveOutcome> {
        fan_out!(self, "many_to_many.move", serde_json::to_value(change)?, move_relation_item(change))
    }

    async fn patch_row_value(
        &self,
        table_id: &str,
        row_id: &str,
        col_id: &str,
        value: serde_json::Value,
    ) -> Result<()> {
        // One clock for all databases (and in the log): each on its own would differ by milliseconds.
        self.patch_cell_at(table_id, row_id, col_id, value, None, &crate::store::pg::write_hlc()).await.map(|_| ())
    }

    async fn upsert_rows_batch(&self, table_id: &str, rows: &[serde_json::Value]) -> Result<usize> {
        fan_out!(
            self,
            "rows.batch_upsert",
            serde_json::json!({"table_id": table_id, "rows": rows}),
            upsert_rows_batch(table_id, rows)
        )
    }

    async fn reconcile_rows_batch(&self, table_id: &str, rows: &[serde_json::Value]) -> Result<usize> {
        fan_out!(
            self,
            "rows.batch_reconcile",
            serde_json::json!({"table_id": table_id, "rows": rows}),
            reconcile_rows_batch(table_id, rows)
        )
    }

    // ── Ops log ────────────────────────────────────────────────────────────────

    async fn begin_ops_log(
        &self,
        id: &str,
        op: &str,
        payload: serde_json::Value,
        tx_id: Option<&str>,
    ) {
        join_all(
            self.stores
                .iter()
                .map(|s| s.begin_ops_log(id, op, payload.clone(), tx_id)),
        )
        .await;
    }

    async fn mark_op_skipped(&self, id: &str, reason: &str) {
        join_all(self.stores.iter().map(|s| s.mark_op_skipped(id, reason))).await;
    }
    async fn mark_op_applied(&self, id: &str) {
        join_all(self.stores.iter().map(|s| s.mark_op_applied(id))).await;
    }

    /// Returns pending ops from the store with the fewest applied ops — the most conservative
    /// view of what has been durably persisted. This is the source of truth for crash recovery.
    async fn pending_ops(&self) -> Result<Vec<crate::store::PendingOp>> {
        let results = join_all(self.stores.iter().enumerate().map(|(i, s)| {
            let name = self.names.get(i).cloned().unwrap_or_else(|| i.to_string());
            async move {
            match s.pending_ops().await {
                Ok(ops) => {
                    tracing::info!("store[{name}] has {} pending op(s)", ops.len());
                    Some(ops)
                }
                Err(e) => {
                    tracing::warn!("store[{name}] pending_ops failed: {e}");
                    None
                }
            }
        }}))
        .await;

        // Use the result from the store that has the most pending ops (least applied = most conservative).
        let most_pending = results
            .into_iter()
            .flatten()
            .max_by_key(|ops| ops.len())
            .unwrap_or_default();

        Ok(most_pending)
    }

    /// Written to every store (not ops-logged: payloads are binary; uploads are idempotent per id
    /// and the client retries until one succeeds).
    async fn put_file(&self, file: &crate::file::StoredFile) -> Result<()> {
        let results = join_all(self.stores.iter().map(|s| s.put_file(file))).await;
        self.fan_write(results, "put_file")
    }

    /// First store that has the file wins.
    async fn get_file(&self, id: &str) -> Result<Option<crate::file::StoredFile>> {
        let mut last_err = None;
        for store in &self.stores {
            match store.get_file(id).await {
                Ok(Some(file)) => return Ok(Some(file)),
                Ok(None) => {}
                Err(e) => last_err = Some(e),
            }
        }
        last_err.map_or(Ok(None), Err)
    }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{PagedResponse, RowQuery};
    use std::sync::{Arc, Mutex};

    #[test]
    fn stores_differing_during_or_just_after_a_write_is_no_divergence() {
        let clock = Arc::new(WriteClock::default());
        assert!(!clock.overlapped(clock.mark()), "no write ever: a difference is a divergence");

        let before = clock.mark();
        let write = clock.begin();
        assert!(clock.overlapped(before), "a write began during the read");
        let during = clock.mark();
        drop(write);
        assert!(clock.overlapped(during), "the read began while a write was on its way");
        assert!(clock.overlapped(clock.mark()), "a write ended just before the read (stores may be settling)");

        let long_ago = ReadMark { at_ms: now_ms() + WRITE_SETTLE.as_millis() as u64, ..clock.mark() };
        assert!(!clock.overlapped(long_ago), "well after the last write: a difference is a divergence");
    }

    // ── Mock store ────────────────────────────────────────────────────────────

    struct MockStore {
        name: &'static str,
        calls: Arc<Mutex<Vec<String>>>,
        fail_all: bool,
        // configurable list responses
        flags: Vec<crate::flag::CellFlag>,
        remarks: Vec<crate::remark::Remark>,
    }

    impl MockStore {
        fn new(name: &'static str, fail_all: bool) -> Arc<Self> {
            Arc::new(Self {
                name,
                calls: Arc::new(Mutex::new(vec![])),
                fail_all,
                flags: vec![],
                remarks: vec![],
            })
        }
        fn with_flags(name: &'static str, flags: Vec<crate::flag::CellFlag>) -> Arc<Self> {
            Arc::new(Self {
                name,
                calls: Arc::new(Mutex::new(vec![])),
                fail_all: false,
                flags,
                remarks: vec![],
            })
        }
        fn with_remarks(name: &'static str, remarks: Vec<crate::remark::Remark>) -> Arc<Self> {
            Arc::new(Self {
                name,
                calls: Arc::new(Mutex::new(vec![])),
                fail_all: false,
                flags: vec![],
                remarks,
            })
        }
        fn record(&self, m: &str) {
            self.calls
                .lock()
                .unwrap()
                .push(format!("{}:{}", self.name, m));
        }
        fn was_called(&self, m: &str) -> bool {
            self.calls.lock().unwrap().iter().any(|c| c.contains(m))
        }
        fn fail(&self) -> Result<()> {
            if self.fail_all {
                anyhow::bail!("mock failure")
            } else {
                Ok(())
            }
        }
    }

    #[async_trait]
    impl DataStore for MockStore {
        async fn ensure_schema(&self) -> Result<()> {
            self.record("ensure_schema");
            self.fail()
        }

        async fn nuke_user_data(&self) -> Result<()> {
            self.record("nuke_user_data");
            self.fail()
        }

        async fn nuke_db(&self) -> Result<()> {
            self.record("nuke_db");
            self.fail()
        }

        async fn set_column_source_path(
            &self,
            _column_id: &str,
            _path: Option<&[String]>,
        ) -> Result<crate::custom_column::CustomColumn> {
            self.record("set_column_source_path");
            self.fail()?;
            unreachable!()
        }

        async fn set_column_title(
            &self,
            id: &str,
            title: Option<&str>,
        ) -> Result<crate::custom_column::CustomColumn> {
            self.record("set_column_title");
            self.fail()?;
            Ok(crate::custom_column::CustomColumn {
                id: id.into(),
                title: title.and_then(|value| {
                    let trimmed = value.trim();
                    (!trimmed.is_empty()).then(|| trimmed.to_string())
                }),
                description: None,
                expression: None,
                position_before: None,
                position_after: None,
                read_only: false,
                types: vec![],
                source_path: None,
                data_types: vec![],
                is_group: false,
                parent_ids: vec![],
                is_frozen: false,
                ref_table_id: None,
                ref_class_ids: vec![],
                tree_parent_id: None,
                owner_ids: vec![],
                class_distance: 0,
                required: false,
            })
        }

        async fn list_flags(&self) -> Result<Vec<crate::flag::CellFlag>> {
            self.record("list_flags");
            self.fail()?;
            Ok(self.flags.clone())
        }
        async fn upsert_flag(
            &self,
            id: &str,
            key: &str,
            color: &str,
        ) -> Result<crate::flag::CellFlag> {
            self.record("upsert_flag");
            self.fail()?;
            Ok(crate::flag::CellFlag {
                id: id.into(),
                key: key.into(),
                color: color.into(),
            })
        }
        async fn delete_flag(&self, _key: &str) -> Result<()> {
            self.record("delete_flag");
            self.fail()
        }

        async fn list_remarks(&self) -> Result<Vec<crate::remark::Remark>> {
            self.record("list_remarks");
            self.fail()?;
            Ok(self.remarks.clone())
        }
        async fn upsert_remark(
            &self,
            id: &str,
            body: &str,
            kind: &str,
            is_private: bool,
            user_ids_can_read: &[String],
            resolved_at: Option<chrono::DateTime<chrono::Utc>>,
            targets: &[crate::remark::RemarkTarget],
        ) -> Result<crate::remark::Remark> {
            self.record("upsert_remark");
            self.fail()?;
            Ok(crate::remark::Remark {
                id: id.into(),
                body: body.into(),
                kind: kind.into(),
                is_private,
                user_ids_can_read: user_ids_can_read.to_vec(),
                resolved_at,
                targets: targets.to_vec(),
            })
        }
        async fn delete_remark(&self, _id: &str) -> Result<()> {
            self.record("delete_remark");
            self.fail()
        }

        async fn list_hidden_rows(&self) -> Result<Vec<crate::hidden_row::HiddenRow>> {
            self.record("list_hidden_rows");
            self.fail()?;
            Ok(vec![])
        }
        async fn add_hidden_row(
            &self,
            id: &str,
            row_id: &str,
        ) -> Result<crate::hidden_row::HiddenRow> {
            self.record("add_hidden_row");
            self.fail()?;
            Ok(crate::hidden_row::HiddenRow {
                id: id.into(),
                row_id: row_id.into(),
            })
        }
        async fn remove_hidden_row(&self, _row_id: &str) -> Result<()> {
            self.record("remove_hidden_row");
            self.fail()
        }

        async fn list_hidden_columns(&self) -> Result<Vec<crate::hidden_column::HiddenColumn>> {
            self.record("list_hidden_columns");
            self.fail()?;
            Ok(vec![])
        }
        async fn add_hidden_column(
            &self,
            id: &str,
            column_id: &str,
        ) -> Result<crate::hidden_column::HiddenColumn> {
            self.record("add_hidden_column");
            self.fail()?;
            Ok(crate::hidden_column::HiddenColumn {
                id: id.into(),
                column_id: column_id.into(),
            })
        }
        async fn remove_hidden_column(&self, _column_id: &str) -> Result<()> {
            self.record("remove_hidden_column");
            self.fail()
        }

        async fn list_row_classes(
            &self,
            _table_id: &str,
        ) -> Result<Vec<crate::row_class::RowClass>> {
            self.record("list_row_classes");
            self.fail()?;
            Ok(vec![])
        }
        async fn create_row_class(
            &self,
            table_id: &str,
            id: &str,
            name: &str,
            color: Option<&str>,
        ) -> Result<crate::row_class::RowClass> {
            self.record("create_row_class");
            self.fail()?;
            Ok(crate::row_class::RowClass {
                id: id.into(),
                table_id: table_id.into(),
                name: name.into(),
                color: color.map(str::to_owned),
            })
        }
        async fn delete_row_class(&self, _table_id: &str, _id: &str) -> Result<()> {
            self.record("delete_row_class");
            self.fail()
        }
        async fn get_row_class_assignments(
            &self,
            _table_id: &str,
            _row_id: &str,
        ) -> Result<Vec<crate::row_class::RowClass>> {
            self.record("get_row_class_assignments");
            self.fail()?;
            Ok(vec![])
        }
        async fn list_row_class_superclasses(
            &self,
            _table_id: &str,
            _class_id: &str,
        ) -> Result<Vec<crate::row_class::RowClass>> {
            self.record("list_row_class_superclasses");
            self.fail()?;
            Ok(vec![])
        }
        async fn set_row_class_superclasses(
            &self,
            _table_id: &str,
            _class_id: &str,
            _superclass_ids: &[String],
        ) -> Result<()> {
            self.record("set_row_class_superclasses");
            self.fail()
        }
        async fn add_many_to_many_assignments(
            &self,
            _table_id: &str,
            _row_id: &str,
            _field_id: &str,
            _item_ids: &[String],
        ) -> Result<()> {
            self.record("add_many_to_many_assignments");
            self.fail()
        }
        async fn remove_many_to_many_assignments(
            &self,
            _table_id: &str,
            _row_id: &str,
            _field_id: &str,
            _item_ids: &[String],
        ) -> Result<()> {
            self.record("remove_many_to_many_assignments");
            self.fail()
        }
        async fn place_many_to_many_item(
            &self,
            _table_id: &str,
            _row_id: &str,
            _field_id: &str,
            item_id: &str,
            _after_id: &str,
            _before_id: &str,
        ) -> Result<Vec<String>> {
            self.record("place_many_to_many_item");
            self.fail()?;
            Ok(vec![item_id.to_string()])
        }
        async fn remove_many_to_many_item(
            &self,
            _table_id: &str,
            _row_id: &str,
            _field_id: &str,
            _item_id: &str,
        ) -> Result<Vec<String>> {
            self.record("remove_many_to_many_item");
            self.fail()?;
            Ok(vec![])
        }
        async fn set_many_to_many_assignments(
            &self,
            _table_id: &str,
            _row_id: &str,
            _field_id: &str,
            _item_ids: &[String],
        ) -> Result<()> {
            self.record("set_many_to_many_assignments");
            self.fail()
        }

        async fn list_custom_columns(
            &self,
            _table_id: &str,
        ) -> Result<Vec<crate::custom_column::CustomColumn>> {
            self.record("list_custom_columns");
            self.fail()?;
            Ok(vec![])
        }
        async fn upsert_custom_column(
            &self,
            _table_id: &str,
            id: &str,
            input: &crate::custom_column::CustomColumnInput,
        ) -> Result<crate::custom_column::CustomColumn> {
            self.record("upsert_custom_column");
            self.fail()?;
            Ok(crate::custom_column::CustomColumn {
                id: id.into(),
                title: input.title.as_deref().and_then(|value| {
                    let trimmed = value.trim();
                    (!trimmed.is_empty()).then(|| trimmed.to_string())
                }),
                description: input.description.clone(),
                expression: input.expression.clone(),
                position_before: input.position_before.clone(),
                position_after: input.position_after.clone(),
                read_only: false,
                types: input.effective_types(),
                source_path: input.source_path.clone(),
                data_types: input.effective_data_types(),
                is_group: input.is_group,
                parent_ids: input.parent_ids.clone(),
                is_frozen: false,
                ref_table_id: None,
                ref_class_ids: vec![],
                tree_parent_id: None,
                owner_ids: vec![],
                class_distance: 0,
                required: false,
            })
        }
        async fn delete_custom_column(&self, _id: &str) -> Result<()> {
            self.record("delete_custom_column");
            self.fail()
        }
        async fn set_table_column_frozen(
            &self,
            _table_id: &str,
            id: &str,
            is_frozen: bool,
        ) -> Result<crate::custom_column::CustomColumn> {
            self.record("set_table_column_frozen");
            self.fail()?;
            Ok(crate::custom_column::CustomColumn {
                id: id.into(),
                title: None,
                description: None,
                expression: None,
                position_before: None,
                position_after: None,
                read_only: false,
                types: vec![],
                source_path: None,
                data_types: vec![],
                is_group: false,
                parent_ids: vec![],
                is_frozen,
                ref_table_id: None,
                ref_class_ids: vec![],
                tree_parent_id: None,
                owner_ids: vec![],
                class_distance: 0,
                required: false,
            })
        }

        async fn list_tables(&self) -> Result<Vec<crate::table::Table>> {
            self.record("list_tables");
            self.fail()?;
            Ok(vec![])
        }
        async fn create_table(
            &self,
            id: &str,
            title: &str,
            tagline: Option<&str>,
            description: Option<&str>,
            who_created: Option<&str>,
        ) -> Result<crate::table::Table> {
            self.record("create_table");
            self.fail()?;
            let now = chrono::Utc::now();
            Ok(crate::table::Table {
                id: id.into(),
                title: title.into(),
                tagline: tagline.map(Into::into),
                description: description.map(Into::into),
                who_created: who_created.map(Into::into),
                when_created: now,
                who_last_modified: None,
                when_last_modified: now,
                modify_count: 0,
                class_ids: Some(vec![id.to_string()]),
                view_options: None,
            })
        }
        async fn patch_table(
            &self,
            id: &str,
            title: Option<&str>,
            tagline: Option<&str>,
            description: Option<&str>,
            who_last_modified: Option<&str>,
        ) -> Result<crate::table::Table> {
            self.record("patch_table");
            self.fail()?;
            let now = chrono::Utc::now();
            Ok(crate::table::Table {
                id: id.into(),
                title: title.unwrap_or("").into(),
                tagline: tagline.map(Into::into),
                description: description.map(Into::into),
                who_created: None,
                when_created: now,
                who_last_modified: who_last_modified.map(Into::into),
                when_last_modified: now,
                modify_count: 1,
                class_ids: None,
                view_options: None,
            })
        }
        async fn delete_table(&self, _id: &str) -> Result<()> {
            self.record("delete_table");
            self.fail()
        }

        async fn list_data_rows(
            &self,
            _table_id: &str,
            _params: &RowQuery,
        ) -> Result<PagedResponse> {
            self.record("list_data_rows");
            self.fail()?;
            Ok(PagedResponse {
                data: vec![],
                total: 0,
                page: 1,
                per_page: 50,
                errors: vec![],
            })
        }
        async fn create_row_at(
            &self,
            table_id: &str,
            row_id: &str,
            _title: Option<&str>,
            _who_created: Option<&str>,
            _when_created: Option<chrono::DateTime<chrono::Utc>>,
        ) -> Result<serde_json::Value> {
            self.record("create_row");
            self.fail()?;
            Ok(serde_json::json!({
                "id": row_id,
                "table_id": table_id,
                "who_created": null,
                "custom_vals": {},
                "modify_count": 0,
            }))
        }
        async fn delete_row(&self, _table_id: &str, _row_id: &str) -> Result<()> {
            self.record("delete_row");
            self.fail()
        }
        async fn restore_row(&self, _table_id: &str, _row_id: &str) -> Result<()> {
            self.record("restore_row");
            self.fail()
        }
        async fn touch_row(&self, _table_id: &str, _row_id: &str, when: &str) -> Result<String> {
            self.record("touch_row");
            self.fail()?;
            Ok(when.to_string())
        }
        async fn place_row(&self, _table_id: &str, _row_id: &str, _after_id: &str, _before_id: &str) -> Result<String> {
            self.record("place_row");
            self.fail()?;
            Ok("80".to_string())
        }
        async fn upsert_user(&self, _id: &str, _email: Option<&str>) -> Result<()> {
            self.record("upsert_user");
            self.fail()
        }
        async fn user_emails(&self, _user_ids: &[String]) -> Result<HashMap<String, String>> {
            self.record("user_emails");
            self.fail()?;
            Ok(HashMap::new())
        }
        async fn set_node_grant(&self, _table_id: &str, _row_id: &str, _principal: &str, _level: Option<&str>) -> Result<()> {
            self.record("set_node_grant");
            self.fail()
        }
        async fn grants_up_tree(&self, _table_id: &str, _row_id: Option<&str>) -> Result<Vec<crate::sharing::NodeGrant>> {
            self.record("grants_up_tree");
            self.fail()?;
            Ok(vec![])
        }
        async fn access_rank(&self, _principals: &[String], _table_id: &str, _row_id: Option<&str>) -> Result<i32> {
            self.record("access_rank");
            self.fail()?;
            Ok(3)
        }
        async fn readable_table_ids(&self, _principals: &[String]) -> Result<Vec<String>> {
            self.record("readable_table_ids");
            self.fail()?;
            Ok(vec![])
        }
        async fn set_matrix_cell(
            &self,
            _table_id: &str,
            _row_id: &str,
            _column_id: &str,
            _instance_id: &str,
            _value: serde_json::Value,
        ) -> Result<()> {
            self.record("set_matrix_cell");
            self.fail()
        }
        async fn patch_row_value(
            &self,
            _table_id: &str,
            _row_id: &str,
            _col_id: &str,
            _value: serde_json::Value,
        ) -> Result<()> {
            self.record("patch_row_value");
            self.fail()
        }
        async fn upsert_rows_batch(
            &self,
            _table_id: &str,
            rows: &[serde_json::Value],
        ) -> Result<usize> {
            self.record("upsert_rows_batch");
            self.fail()?;
            Ok(rows.len())
        }
        async fn reconcile_rows_batch(
            &self,
            _table_id: &str,
            rows: &[serde_json::Value],
        ) -> Result<usize> {
            self.record("reconcile_rows_batch");
            self.fail()?;
            Ok(rows.len())
        }
        async fn begin_ops_log(
            &self,
            _id: &str,
            _op: &str,
            _payload: serde_json::Value,
            _tx_id: Option<&str>,
        ) {
            self.record("begin_ops_log");
        }
        async fn mark_op_skipped(&self, _id: &str, _reason: &str) {
            self.record("mark_op_skipped");
        }
        async fn mark_op_applied(&self, _id: &str) {
            self.record("mark_op_applied");
        }
        async fn pending_ops(&self) -> Result<Vec<crate::store::PendingOp>> {
            Ok(vec![])
        }
    }

    fn flag(key: &str) -> crate::flag::CellFlag {
        crate::flag::CellFlag {
            id: key.into(),
            key: key.into(),
            color: "blue".into(),
        }
    }

    // ── Write fan-out ─────────────────────────────────────────────────────────

    #[tokio::test]
    async fn list_remarks_copies_a_remark_missing_from_one_store_into_it() {
        let remark = crate::remark::Remark {
            id: "remark_1".into(),
            body: "hello".into(),
            kind: "note".into(),
            is_private: false,
            user_ids_can_read: vec![],
            resolved_at: None,
            targets: vec![],
        };
        let has_it = MockStore::with_remarks("store-a", vec![remark]);
        let lacks_it = MockStore::new("store-b", false);
        let store = MultiStore::new(vec![has_it.clone(), lacks_it.clone()], None);
        store.list_remarks().await.unwrap();
        // The repair runs in a background task after the first store answers.
        for _ in 0..100 {
            if lacks_it.was_called("upsert_remark") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(lacks_it.was_called("upsert_remark"), "the store lacking the remark must receive it");
        assert!(!has_it.was_called("upsert_remark"), "the store that has it must not be written");
    }

    #[tokio::test]
    async fn writes_fan_out_to_all_stores() {
        let p = MockStore::new("store-a", false);
        let s = MockStore::new("store-b", false);
        let store = MultiStore::new(vec![p.clone(), s.clone()], None);
        store
            .create_row("_tests_table", "row-001", Some("Hello"), None)
            .await
            .unwrap();
        assert!(p.was_called("create_row"), "store-a must receive the write");
        assert!(s.was_called("create_row"), "store-b must receive the write");
    }

    #[tokio::test]
    async fn writes_fan_out_to_three_stores() {
        let s0 = MockStore::new("store-0", false);
        let s1 = MockStore::new("store-1", false);
        let s2 = MockStore::new("store-2", false);
        let store = MultiStore::new(vec![s0.clone(), s1.clone(), s2.clone()], None);
        store
            .upsert_flag("f1", "header:name", "blue")
            .await
            .unwrap();
        assert!(s0.was_called("upsert_flag"));
        assert!(s1.was_called("upsert_flag"));
        assert!(s2.was_called("upsert_flag"));
    }

    #[tokio::test]
    async fn one_write_failure_does_not_propagate() {
        let p = MockStore::new("store-a", false);
        let s = MockStore::new("store-b", true);
        let store = MultiStore::new(vec![p.clone(), s.clone()], None);
        store
            .upsert_flag("f1", "header:name", "blue")
            .await
            .unwrap();
        assert!(p.was_called("upsert_flag"));
    }

    #[tokio::test]
    async fn all_write_failures_propagate() {
        let a = MockStore::new("store-a", true);
        let b = MockStore::new("store-b", true);
        let store = MultiStore::new(vec![a.clone(), b.clone()], None);
        assert!(store
            .upsert_flag("f1", "header:name", "blue")
            .await
            .is_err());
    }

    #[tokio::test]
    async fn one_write_failure_succeeds_via_other_store() {
        let a = MockStore::new("store-a", true);
        let b = MockStore::new("store-b", false);
        let store = MultiStore::new(vec![a.clone(), b.clone()], None);
        assert!(store.upsert_flag("f1", "header:name", "blue").await.is_ok());
    }

    // ── Read merge ────────────────────────────────────────────────────────────

    #[tokio::test]
    async fn reads_query_all_stores_for_divergence_detection() {
        let p = MockStore::new("store-a", false);
        let s = MockStore::new("store-b", false);
        let store = MultiStore::new(vec![p.clone(), s.clone()], None);
        store.list_flags().await.unwrap();
        // FuturesUnordered polls all synchronous futures on the first .next() call,
        // so both stores are called even before we return the first result.
        tokio::task::yield_now().await; // let background divergence task run
        assert!(p.was_called("list_flags"), "store-a must be queried");
        assert!(
            s.was_called("list_flags"),
            "store-b must be queried for divergence detection"
        );
    }

    #[tokio::test]
    async fn reads_return_first_store_result() {
        // First store (store-a) wins; store-b's diverging data is checked in background.
        let p = MockStore::with_flags("store-a", vec![flag("A")]);
        let s = MockStore::with_flags("store-b", vec![flag("B")]);
        let store = MultiStore::new(vec![p.clone(), s.clone()], None);
        let flags = store.list_flags().await.unwrap();
        assert_eq!(flags.len(), 1, "only first store's result is returned");
        assert_eq!(flags[0].key, "A", "store-a (first) wins");
    }

    #[tokio::test]
    async fn reads_first_store_data_returned_on_key_collision() {
        let p = MockStore::with_flags(
            "store-a",
            vec![crate::flag::CellFlag {
                id: "p".into(),
                key: "X".into(),
                color: "color-a".into(),
            }],
        );
        let s = MockStore::with_flags(
            "store-b",
            vec![crate::flag::CellFlag {
                id: "s".into(),
                key: "X".into(),
                color: "color-b".into(),
            }],
        );
        let store = MultiStore::new(vec![p.clone(), s.clone()], None);
        let flags = store.list_flags().await.unwrap();
        assert_eq!(flags.len(), 1);
        assert_eq!(flags[0].color, "color-a", "first store (store-a) wins");
    }

    /// A change that only one store took is a success for the device, and everyone hears which store refused it.
    #[tokio::test]
    async fn a_write_one_store_refuses_is_told_to_every_device() {
        let (events, mut heard) = tokio::sync::broadcast::channel(8);
        let stores: Vec<Arc<dyn DataStore>> = vec![MockStore::new("takes", false), MockStore::new("refuses", true)];
        let store = MultiStore::new_named(stores, vec!["takes".into(), "refuses".into()], Some(events.clone()));
        store.ensure_schema().await.expect("one store took it");
        let Some(sync_model::proto::server_event::Payload::StoreError(told)) = heard.try_recv().expect("an event").payload else {
            panic!("a store error")
        };
        assert_eq!(told.method, "ensure_schema");
        assert!(told.message.starts_with("ensure_schema: store[refuses] refused: "), "{}", told.message);
        assert!(heard.try_recv().is_err(), "told once");

        let none = MultiStore::new_named(vec![MockStore::new("refuses", true) as Arc<dyn DataStore>], vec!["refuses".into()], Some(events));
        assert!(none.ensure_schema().await.is_err(), "no store took it: the device is told by the answer");
        assert!(heard.try_recv().is_err());
    }

    #[tokio::test]
    async fn read_falls_back_when_one_store_fails() {
        let p = MockStore::new("store-a", true);
        let s = MockStore::with_flags("store-b", vec![flag("A")]);
        let store = MultiStore::new(vec![p.clone(), s.clone()], None);
        let flags = store.list_flags().await.unwrap();
        assert!(
            !flags.is_empty(),
            "store-b result returned when store-a fails"
        );
        assert!(s.was_called("list_flags"));
    }

    #[tokio::test]
    async fn all_stores_failing_returns_error() {
        let p = MockStore::new("store-a", true);
        let s = MockStore::new("store-b", true);
        let store = MultiStore::new(vec![p.clone(), s.clone()], None);
        assert!(store.list_flags().await.is_err());
    }

    // ── Specific method tests ─────────────────────────────────────────────────

    #[tokio::test]
    async fn patch_row_value_fans_out() {
        let p = MockStore::new("store-a", false);
        let s = MockStore::new("store-b", false);
        let store = MultiStore::new(vec![p.clone(), s.clone()], None);
        store
            .patch_row_value(
                "_tests_table",
                "row-001",
                "status",
                serde_json::json!("active"),
            )
            .await
            .unwrap();
        assert!(p.was_called("patch_row_value"));
        assert!(s.was_called("patch_row_value"));
    }

    #[tokio::test]
    async fn replayed_patch_row_value_is_not_logged_again() {
        // A failing replay that logged a fresh op would add one pending op per restart.
        let s0 = MockStore::new("store-0", false);
        let store = MultiStore::new(vec![s0.clone()], None);
        crate::ops_log::as_replay(store.patch_row_value("_test_", "row-1", "stars", serde_json::json!(1)))
            .await
            .unwrap();
        assert!(s0.was_called("patch_row_value"));
        assert!(!s0.was_called("begin_ops_log"), "replay must not log a new op");
        assert!(!s0.was_called("mark_op_applied"), "replay marks the original op, not a new one");
    }

    /// Lets the ops noted as applied after the answer (in the background) be noted.
    async fn ops_marked() {
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test]
    async fn ops_log_begin_and_mark_fan_out_to_all_stores() {
        // A write (create_row) should trigger begin_ops_log before and mark_op_applied after on every store.
        let s0 = MockStore::new("store-0", false);
        let s1 = MockStore::new("store-1", false);
        let s2 = MockStore::new("store-2", false);
        let store = MultiStore::new(vec![s0.clone(), s1.clone(), s2.clone()], None);
        store
            .create_row("_test_", "row-ops", None, None)
            .await
            .unwrap();
        ops_marked().await;
        assert!(
            s0.was_called("begin_ops_log"),
            "store-0 must receive begin_ops_log"
        );
        assert!(
            s1.was_called("begin_ops_log"),
            "store-1 must receive begin_ops_log"
        );
        assert!(
            s2.was_called("begin_ops_log"),
            "store-2 must receive begin_ops_log"
        );
        assert!(
            s0.was_called("mark_op_applied"),
            "store-0 must receive mark_op_applied"
        );
        assert!(
            s1.was_called("mark_op_applied"),
            "store-1 must receive mark_op_applied"
        );
        assert!(
            s2.was_called("mark_op_applied"),
            "store-2 must receive mark_op_applied"
        );
    }

    #[tokio::test]
    async fn ops_log_mark_not_called_when_write_fails() {
        let s0 = MockStore::new("store-a", true); // fails
        let s1 = MockStore::new("store-b", false);
        let store = MultiStore::new(vec![s0.clone(), s1.clone()], None);
        store
            .create_row("_test_", "row-fail", None, None)
            .await
            .ok();
        ops_marked().await;
        assert!(
            s0.was_called("begin_ops_log"),
            "begin must be called even for failing store"
        );
        assert!(
            !s0.was_called("mark_op_applied"),
            "mark must NOT be called when write fails"
        );
        assert!(
            s1.was_called("mark_op_applied"),
            "mark must be called for succeeding store"
        );
    }

    #[tokio::test]
    async fn ensure_schema_fans_out() {
        let p = MockStore::new("store-a", false);
        let s = MockStore::new("store-b", false);
        let store = MultiStore::new(vec![p.clone(), s.clone()], None);
        store.ensure_schema().await.unwrap();
        assert!(p.was_called("ensure_schema"));
        assert!(s.was_called("ensure_schema"));
    }
}
