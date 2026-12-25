//! Comparing the rows two databases have of a table, and repairing what differs: rows one lacks are copied into it (or,
//! held deleted there, deleted in the other), and rows both have are brought to the same cells (`row_repair`).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant};

use anyhow::Result;
use serde_json::Value;
use sync_model::access::{COLUMNS_SCOPE, TABLES_REGISTRY};

use super::reads::Report;
use super::Database;
use crate::store::access_changes::AccessChange;
use crate::store::row_repair::{self, Side};
use crate::store::DatabaseStore;
use crate::types::{PagedResponse, RowQuery};

/// Rows of a table as one database answered with them.
pub(super) struct Page {
    database: Database,
    rows: HashMap<String, Value>,
    /// How many there are on all pages.
    total: i64,
}

impl Page {
    pub(super) fn new(database: Database, page: &PagedResponse) -> Self {
        Self { database, rows: page.data.iter().map(|row| (id_of(row), row.clone())).collect(), total: page.total }
    }

    fn side(&self) -> Side<'_> {
        Side { store: &self.database.store, name: &self.database.name, rows: &self.rows }
    }
}

fn id_of(row: &Value) -> String {
    let id = ["id", "key"].iter().find_map(|field| row[*field].as_str());
    id.map_or_else(|| row.to_string(), str::to_string)
}

/// Settles what differs between two answers to one read of `table_id`. Returns what that changed of who may do what.
pub(super) async fn settle(table_id: &str, report: Report<'_>, first: &Page, other: &Page) -> AccessChange {
    let mut changed = Vec::new();
    if first.total != other.total {
        let (method, name, first_name) = (report.method, &other.database.name, &first.database.name);
        let message = format!("DATA DIVERGENCE [{method}]: store[{name}] total={} vs store[{first_name}] total={}", other.total, first.total);
        report.tell(&message, "", &message);
        if !report.settling {
            changed.extend(settle_whole_table(table_id, report, &first.database, &other.database).await);
        }
    }
    changed.extend(settle_rows(table_id, report, &first.side(), &other.side()).await);
    match table_id {
        _ if changed.is_empty() => AccessChange::Nothing,
        TABLES_REGISTRY | COLUMNS_SCOPE => AccessChange::Everything,
        _ => AccessChange::Nodes(changed),
    }
}

/// Returns the ids of the rows it wrote.
async fn settle_rows(table_id: &str, report: Report<'_>, first: &Side<'_>, other: &Side<'_>) -> Vec<String> {
    let mut written = settle_absent_rows(table_id, report, first, other).await;
    written.extend(settle_absent_rows(table_id, report, other, first).await);
    written.extend(row_repair::repair_common_rows(report.method, table_id, first, other).await);
    written
}

/// Rows that `from` has and `into` really lacks (they are not only on another page there).
async fn settle_absent_rows(table_id: &str, report: Report<'_>, from: &Side<'_>, into: &Side<'_>) -> Vec<String> {
    let absent: Vec<String> = from.rows.keys().filter(|id| !into.rows.contains_key(*id)).cloned().collect();
    let absent = really_absent(table_id, into, absent).await;
    if absent.is_empty() {
        return absent;
    }
    let method = report.method;
    let missing = row_repair::settle_deletes(method, table_id, from, into, absent.clone()).await;
    if missing.is_empty() {
        return absent;
    }
    let items: Vec<(String, Value)> = missing.iter().map(|id| (id.clone(), from.rows[id].clone())).collect();
    report.missing("row", from.name, into.name, &items);
    tracing::info!("REPAIR [{method}]: copying {} row(s) store[{}] → store[{}]", items.len(), from.name, into.name);
    let rows: Vec<Value> = items.into_iter().map(|(_, row)| row).collect();
    if let Err(e) = into.store.reconcile_rows_batch(table_id, &rows).await {
        tracing::error!("REPAIR [{method}]: copy into store[{}] failed: {e}", into.name);
    }
    absent
}

/// Rows per lookup by id (the most a page has).
const LOOKED_UP_AT_ONCE: usize = 200;

/// Of `ids`, which are not on the page a database answered with, those it has nowhere: databases can order a page
/// differently (collation, equal sort keys), which moves rows to other pages. If that can't be looked up, all of them: a
/// false report is better than a hidden divergence, and a repair writes nothing that is there already.
async fn really_absent(table_id: &str, side: &Side<'_>, ids: Vec<String>) -> Vec<String> {
    let mut found = HashSet::new();
    for some_ids in ids.chunks(LOOKED_UP_AT_ONCE) {
        let by_id = vec![("id".to_string(), some_ids.to_vec())];
        let query = RowQuery { page: 1, per_page: some_ids.len() as u32, value_filters: by_id, ..Default::default() };
        match side.store.list_data_rows(table_id, &query).await {
            Ok(page) => found.extend(page.data.iter().map(id_of)),
            Err(e) => {
                tracing::warn!("divergence check: id lookup in store[{}] failed, keeping all {} id(s): {e}", side.name, ids.len());
                return ids;
            }
        }
    }
    ids.into_iter().filter(|id| !found.contains(id)).collect()
}

// ── Whole tables ──────────────────────────────────────────────────────────────

/// How often a table may be compared whole (every row of it is read from both databases).
const COMPARED_WHOLE_EVERY: Duration = Duration::from_secs(300);
const ROWS_PER_PAGE: u32 = 200;
/// A table has no more pages than this (in case a database keeps answering with full pages).
const MOST_PAGES: u32 = 10_000;

/// When the last comparison of each whole table began.
static COMPARED_WHOLE: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);

/// Whether a table may be compared whole again now; if so, that counts as begun.
fn may_compare_whole(table_id: &str) -> bool {
    let mut begun = COMPARED_WHOLE.lock().unwrap_or_else(PoisonError::into_inner);
    let may = begun.get(table_id).is_none_or(|at| at.elapsed() >= COMPARED_WHOLE_EVERY);
    if may {
        begun.insert(table_id.to_string(), Instant::now());
    }
    may
}

/// The totals differ though no write was on its way: a row that one database lacks may be on a page nobody reads, so
/// every read would find the same difference again.
async fn settle_whole_table(table_id: &str, report: Report<'_>, first: &Database, other: &Database) -> Vec<String> {
    if !may_compare_whole(table_id) {
        return Vec::new();
    }
    let method = report.method;
    let started = Instant::now();
    let (first_rows, other_rows) = match tokio::try_join!(whole_table(&first.store, table_id), whole_table(&other.store, table_id)) {
        Ok(rows) => rows,
        Err(e) => {
            tracing::warn!("{method}: whole-table comparison of {table_id} skipped (could not read): {e}");
            return Vec::new();
        }
    };
    tracing::info!(
        "{method}: comparing all of {table_id}: store[{}] {} rows, store[{}] {} rows (read in {:?})",
        first.name, first_rows.len(), other.name, other_rows.len(), started.elapsed()
    );
    let first = Side { store: &first.store, name: &first.name, rows: &first_rows };
    let other = Side { store: &other.store, name: &other.name, rows: &other_rows };
    let written = settle_rows(table_id, report, &first, &other).await;
    tracing::info!("{method}: whole-table comparison of {table_id} done in {:?}", started.elapsed());
    written
}

/// Every live row of a table by its id, read page by page.
async fn whole_table(store: &Arc<dyn DatabaseStore>, table_id: &str) -> Result<HashMap<String, Value>> {
    let mut rows = HashMap::new();
    for page in 1..=MOST_PAGES {
        let query = RowQuery { page, per_page: ROWS_PER_PAGE, sort: Some("when_created:asc".to_string()), ..Default::default() };
        let answer = store.list_data_rows(table_id, &query).await?;
        let is_last = answer.data.len() < ROWS_PER_PAGE as usize;
        rows.extend(answer.data.into_iter().map(|row| (id_of(&row), row)));
        if is_last || rows.len() as i64 >= answer.total {
            break;
        }
    }
    Ok(rows)
}
