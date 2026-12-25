//! Divergence repair of rows that two stores hold differently.
//!
//! - A cell edited through the app has a clock (`cell_hlc`, hybrid logical clock). The store with the later
//!   clock is right about that cell; its value is written into the other store *with that clock*, so an even
//!   later edit made there meanwhile still wins. Two devices editing different cells, each edit reaching only
//!   one store, both survive.
//! - Cells with no clock on either side (imported values, relation lists, the manual-order key), or with equal
//!   clocks and different values, follow the row edited last (`when_last_modified`), as a partial row.
//! - A row deleted in one store and live in the other: the later of the deletion and the live copy's last
//!   change (a restore counts) wins: the other copy is deleted (a soft delete) or restored.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Instant;

use serde_json::Value;

use super::divergence_log::{item_label, item_pair_details};
use super::pg::TABLES_REGISTRY_ID;
use super::{DatabaseStore, RowSyncState};

/// Bookkeeping fields: not compared, not repaired cell by cell. Each store stamps its own times (when_last_touched
/// too: a node made or edited is touched at that store's now).
const META_FIELDS: &[&str] = &[
    "id", "table_id", "when_created", "when_last_modified", "when_last_touched", "who_created", "who_last_modified",
    "modify_count", "user_ids_can_read", "when_deleted", "cell_hlc",
];

/// Fields a partial repair row carries besides its cells (so the row-level rule and creation metadata apply).
const PARTIAL_ROW_FIELDS: &[&str] = &["id", "when_created", "who_created", "when_last_modified", "who_last_modified"];

/// Relation lists whose order means nothing (a node's classes): each store lists them in its own insert order.
const SET_FIELDS: &[&str] = &["classes"];

/// Whether two values of `field` say the same: equal, or for a set field, the same items in any order.
fn same_value(field: &str, a: &Value, b: &Value) -> bool {
    if a == b {
        return true;
    }
    match (SET_FIELDS.contains(&field), a.as_array(), b.as_array()) {
        (true, Some(a), Some(b)) => {
            let a: HashSet<String> = a.iter().map(Value::to_string).collect();
            let b: HashSet<String> = b.iter().map(Value::to_string).collect();
            a == b
        }
        _ => false,
    }
}

/// The fields (not bookkeeping) whose values differ between two rows. A missing field counts as null.
pub(super) fn differing_cells(a: &Value, b: &Value) -> Vec<String> {
    let (Some(a), Some(b)) = (a.as_object(), b.as_object()) else { return Vec::new() };
    let fields: HashSet<&String> = a.keys().chain(b.keys()).collect();
    let mut differing: Vec<String> = fields
        .into_iter()
        .filter(|field| !META_FIELDS.contains(&field.as_str()))
        .filter(|field| !same_value(field, a.get(*field).unwrap_or(&Value::Null), b.get(*field).unwrap_or(&Value::Null)))
        .cloned()
        .collect();
    differing.sort();
    differing
}

fn when_modified(row: &Value) -> Option<chrono::DateTime<chrono::Utc>> {
    row["when_last_modified"].as_str()?.parse().ok()
}

/// One cell write that brings a store up to the other: `value` as edited at `hlc`.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct CellRepair {
    pub row_id: String,
    pub column_id: String,
    pub value: Value,
    pub hlc: String,
}

/// What to write into each of two stores (a and b) so that a row reads the same in both.
#[derive(Debug, Default, PartialEq)]
pub(super) struct RowPlan {
    pub cells_into_a: Vec<CellRepair>,
    pub cells_into_b: Vec<CellRepair>,
    /// The cells without a usable clock, as a partial row for `reconcile_rows_batch` (the row edited last wins).
    pub row_into_a: Option<Value>,
    pub row_into_b: Option<Value>,
}

fn cell_repair(row_id: &str, column_id: &str, source: &Value, hlc: &str) -> CellRepair {
    CellRepair {
        row_id: row_id.to_owned(),
        column_id: column_id.to_owned(),
        value: source.get(column_id).cloned().unwrap_or(Value::Null),
        hlc: hlc.to_owned(),
    }
}

/// `source`'s values of `fields` (null where it has none: a value the other store has and it lacks is
/// overwritten), with the row's id and edit metadata.
fn partial_row(source: &Value, fields: &[String]) -> Value {
    let mut row = serde_json::Map::new();
    for field in PARTIAL_ROW_FIELDS {
        if let Some(value) = source.get(*field) {
            row.insert((*field).to_owned(), value.clone());
        }
    }
    for field in fields {
        row.insert(field.clone(), source.get(field).cloned().unwrap_or(Value::Null));
    }
    Value::Object(row)
}

/// How to bring row `a` (one store) and row `b` (the other) to the same cells, given each store's cell clocks.
pub(super) fn plan_row(a: &Value, b: &Value, clocks_a: &HashMap<String, String>, clocks_b: &HashMap<String, String>) -> RowPlan {
    let mut plan = RowPlan::default();
    let row_id = a["id"].as_str().unwrap_or_default();
    let mut unclocked = Vec::new();
    for column_id in differing_cells(a, b) {
        let (clock_a, clock_b) = (clocks_a.get(&column_id), clocks_b.get(&column_id));
        // No clock sorts before any clock; clocks compare bytewise (as the stores compare them).
        match (clock_a.cmp(&clock_b), clock_a, clock_b) {
            (Ordering::Greater, Some(clock), _) => plan.cells_into_b.push(cell_repair(row_id, &column_id, a, clock)),
            (Ordering::Less, _, Some(clock)) => plan.cells_into_a.push(cell_repair(row_id, &column_id, b, clock)),
            _ => unclocked.push(column_id),
        }
    }
    if unclocked.is_empty() {
        return plan;
    }
    match (when_modified(a), when_modified(b)) {
        (Some(time_a), Some(time_b)) if time_a > time_b => plan.row_into_b = Some(partial_row(a, &unclocked)),
        (Some(time_a), Some(time_b)) if time_b > time_a => plan.row_into_a = Some(partial_row(b, &unclocked)),
        _ => tracing::warn!(
            row_id,
            cells = ?unclocked,
            "DATA DIVERGENCE: row {} differs in cells without edit clocks and its edit times are equal or missing; not repaired:\n  one store: {a}\n  other store: {b}",
            item_label(a, row_id),
        ),
    }
    plan
}

/// `row` (from a page read) with its clocked cells as read together with their clocks: the page may predate a
/// write that landed since, and a stale value next to a fresh clock would look like that later edit.
fn with_fresh_cells(row: &Value, state: Option<&RowSyncState>) -> Value {
    let mut row = row.clone();
    if let (Some(fields), Some(state)) = (row.as_object_mut(), state) {
        for (column, value) in &state.cell_values {
            fields.insert(column.clone(), value.clone());
        }
    }
    row
}

/// A store, its name (for logs) and the rows of one page it returned, by id.
pub(super) struct Side<'a> {
    pub store: &'a Arc<dyn DatabaseStore>,
    pub name: &'a str,
    pub rows: &'a HashMap<String, Value>,
}

async fn sync_states(side: &Side<'_>, table_id: &str, row_ids: &[String]) -> HashMap<String, RowSyncState> {
    side.store.row_sync_states(table_id, row_ids).await.unwrap_or_else(|e| {
        // Without clocks, every differing cell follows the row edited last (as before clocks existed).
        tracing::warn!("REPAIR: reading cell clocks from store[{}] failed, repairing rows whole: {e}", side.name);
        HashMap::new()
    })
}

/// Writes the cells a store is behind on. A cell edited there meanwhile, later, stays (the write is refused).
async fn write_cells(into: &Side<'_>, table_id: &str, cells: &[CellRepair]) {
    for cell in cells {
        let written = into.store.patch_cell_at(table_id, &cell.row_id, &cell.column_id, cell.value.clone(), None, &cell.hlc).await;
        if let Err(e) = written {
            tracing::error!(row_id = cell.row_id, column_id = cell.column_id, "REPAIR: cell write into store[{}] failed: {e}", into.name);
        }
    }
}

async fn write_rows(into: &Side<'_>, table_id: &str, rows: &[Value]) {
    if rows.is_empty() {
        return;
    }
    if let Err(e) = into.store.reconcile_rows_batch(table_id, rows).await {
        tracing::error!("REPAIR: row reconcile into store[{}] failed: {e}", into.name);
    }
}

/// Which cells differ how often among `row_ids`, with one example of each, e.g. `note ×3 ("a" vs "b")`.
fn differing_fields_summary(a: &Side<'_>, b: &Side<'_>, row_ids: &[String]) -> String {
    let mut fields: std::collections::BTreeMap<String, (usize, String)> = std::collections::BTreeMap::new();
    for id in row_ids {
        for field in differing_cells(&a.rows[id], &b.rows[id]) {
            let example = || {
                let show = |row: &Value| row.get(&field).map(Value::to_string).unwrap_or_else(|| "missing".into()).chars().take(60).collect::<String>();
                format!("{} vs {}", show(&a.rows[id]), show(&b.rows[id]))
            };
            fields.entry(field.clone()).or_insert_with(|| (0, example())).0 += 1;
        }
    }
    fields.iter().map(|(field, (count, example))| format!("{field} ×{count} ({example})")).collect::<Vec<_>>().join(", ")
}

/// Brings the rows both pages hold but with different cells to the same cells in both stores. Returns their ids.
pub(super) async fn repair_common_rows(method: &str, table_id: &str, a: &Side<'_>, b: &Side<'_>) -> Vec<String> {
    let differing: Vec<String> = a
        .rows
        .iter()
        .filter(|(id, row)| b.rows.get(*id).is_some_and(|other| !differing_cells(row, other).is_empty()))
        .map(|(id, _)| id.clone())
        .collect();
    if differing.is_empty() {
        return differing;
    }
    if table_id == TABLES_REGISTRY_ID {
        repair_tables(method, a, b, &differing).await;
        return differing;
    }
    let started = Instant::now();
    let (states_a, states_b) = futures::join!(sync_states(a, table_id, &differing), sync_states(b, table_id, &differing));
    let no_clocks = HashMap::new();
    let clocks = |states: &HashMap<String, RowSyncState>, id: &String| -> HashMap<String, String> {
        states.get(id).map_or_else(|| no_clocks.clone(), |state| state.cell_clocks.clone())
    };
    let (mut cells_into_a, mut cells_into_b, mut rows_into_a, mut rows_into_b) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for id in &differing {
        let (row_a, row_b) = (with_fresh_cells(&a.rows[id], states_a.get(id)), with_fresh_cells(&b.rows[id], states_b.get(id)));
        let plan = plan_row(&row_a, &row_b, &clocks(&states_a, id), &clocks(&states_b, id));
        cells_into_a.extend(plan.cells_into_a);
        cells_into_b.extend(plan.cells_into_b);
        rows_into_a.extend(plan.row_into_a);
        rows_into_b.extend(plan.row_into_b);
    }
    tracing::warn!(
        "DATA DIVERGENCE [{method}]: {} row(s) differ between store[{}] and store[{}] (cells: {}); by edit clock {} cell(s) go into store[{}] and {} into store[{}]; by row edit time {} row(s) into store[{}] and {} into store[{}]:{}",
        differing.len(), a.name, b.name, differing_fields_summary(a, b, &differing),
        cells_into_a.len(), a.name, cells_into_b.len(), b.name,
        rows_into_a.len(), a.name, rows_into_b.len(), b.name,
        item_pair_details(a.name, b.name, &differing.iter().map(|id| (id.clone(), &a.rows[id], &b.rows[id])).collect::<Vec<_>>()),
    );
    write_cells(a, table_id, &cells_into_a).await;
    write_cells(b, table_id, &cells_into_b).await;
    write_rows(a, table_id, &rows_into_a).await;
    write_rows(b, table_id, &rows_into_b).await;
    tracing::info!("REPAIR [{method}]: {} differing row(s) repaired in {}ms", differing.len(), started.elapsed().as_millis());
    differing
}

/// Tables carry the edit times of their cells with them: each store takes over from the other's copy what is later there.
async fn repair_tables(method: &str, a: &Side<'_>, b: &Side<'_>, table_ids: &[String]) {
    tracing::warn!(
        "DATA DIVERGENCE [{method}]: {} table(s) differ between store[{}] and store[{}] ({}); each takes over what is later in the other:{}",
        table_ids.len(), a.name, b.name, differing_fields_summary(a, b, table_ids),
        item_pair_details(a.name, b.name, &table_ids.iter().map(|id| (id.clone(), &a.rows[id], &b.rows[id])).collect::<Vec<_>>()),
    );
    let copies_of = |side: &Side<'_>| table_ids.iter().map(|id| side.rows[id].clone()).collect::<Vec<Value>>();
    let (from_a, from_b) = (copies_of(a), copies_of(b));
    futures::join!(write_rows(a, TABLES_REGISTRY_ID, &from_b), write_rows(b, TABLES_REGISTRY_ID, &from_a));
}

/// What to do with a row one store holds deleted and the other live.
#[derive(Debug, PartialEq)]
pub(super) enum DeletedElsewhere {
    /// Deleted after the live copy last changed: delete it there too.
    Delete,
    /// The live copy changed after the deletion (restored, or edited): restore the deleted copy.
    Restore,
}

/// The later of the deletion and the live copy's last change wins; with either time unknown, the delete
/// (a soft delete: restorable from the recycle bin).
pub(super) fn deleted_elsewhere(live_row: &Value, when_deleted: Option<chrono::DateTime<chrono::Utc>>) -> DeletedElsewhere {
    match (when_modified(live_row), when_deleted) {
        (Some(modified), Some(deleted)) if modified > deleted => DeletedElsewhere::Restore,
        _ => DeletedElsewhere::Delete,
    }
}

/// Of `row_ids` (live in `live`'s store, not among `other`'s live rows): those `other` holds deleted are settled
/// (deleted in `live`'s store too, or restored in `other`'s: `deleted_elsewhere`). Returns the rest, the rows
/// `other` really lacks (to be copied over).
pub(super) async fn settle_deletes(method: &str, table_id: &str, live: &Side<'_>, other: &Side<'_>, row_ids: Vec<String>) -> Vec<String> {
    let states = match other.store.row_sync_states(table_id, &row_ids).await {
        Ok(states) => states,
        Err(e) => {
            tracing::warn!("REPAIR [{method}]: reading deleted rows from store[{}] failed, treating all as missing: {e}", other.name);
            return row_ids;
        }
    };
    let mut missing = Vec::new();
    for row_id in row_ids {
        let Some(when_deleted) = states.get(&row_id).and_then(|state| state.when_deleted) else {
            missing.push(row_id);
            continue;
        };
        let decision = deleted_elsewhere(&live.rows[&row_id], Some(when_deleted));
        tracing::warn!(
            row_id,
            "DATA DIVERGENCE [{method}]: row {} deleted in store[{}] (at {when_deleted}) but live in store[{}]: {decision:?}; live copy: {}",
            item_label(&live.rows[&row_id], &row_id), other.name, live.name, live.rows[&row_id],
        );
        let settled = match decision {
            DeletedElsewhere::Delete => live.store.delete_row(table_id, &row_id).await,
            DeletedElsewhere::Restore => other.store.restore_row(table_id, &row_id).await,
        };
        if let Err(e) = settled {
            tracing::error!(row_id, "REPAIR [{method}]: {decision:?} failed: {e}");
        }
    }
    missing
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn clocks(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(column, clock)| (column.to_string(), clock.to_string())).collect()
    }

    #[test]
    fn classes_in_another_order_are_the_same_but_children_are_not() {
        let a = json!({"id": "n1", "classes": ["x", "y"], "parent_child": ["c1", "c2"]});
        let b = json!({"id": "n1", "classes": ["y", "x"], "parent_child": ["c2", "c1"]});
        assert_eq!(differing_cells(&a, &b), vec!["parent_child".to_string()]);
        let fewer = json!({"id": "n1", "classes": ["y"], "parent_child": ["c1", "c2"]});
        assert_eq!(differing_cells(&a, &fewer), vec!["classes".to_string()]);
    }

    #[test]
    fn each_store_s_own_times_are_no_difference() {
        let a = json!({"id": "n1", "full_name": "Same", "when_last_modified": "2026-12-21T21:00:00.1Z", "when_last_touched": "2026-12-21T21:00:00.1Z"});
        let b = json!({"id": "n1", "full_name": "Same", "when_last_modified": "2026-12-21T21:00:00.2Z", "when_last_touched": "2026-12-21T21:00:00.3Z"});
        assert!(differing_cells(&a, &b).is_empty());
    }

    #[test]
    fn edits_of_different_cells_in_different_stores_both_survive() {
        let a = json!({"id": "n1", "full_name": "Renamed", "status": "old", "when_last_modified": "2026-12-05T10:00:00Z"});
        let b = json!({"id": "n1", "full_name": "Original", "status": "done", "when_last_modified": "2026-12-05T11:00:00Z"});
        let plan = plan_row(&a, &b, &clocks(&[("full_name", "0002")]), &clocks(&[("status", "0003")]));
        assert_eq!(plan.cells_into_b, vec![CellRepair { row_id: "n1".into(), column_id: "full_name".into(), value: json!("Renamed"), hlc: "0002".into() }]);
        assert_eq!(plan.cells_into_a, vec![CellRepair { row_id: "n1".into(), column_id: "status".into(), value: json!("done"), hlc: "0003".into() }]);
        assert_eq!((plan.row_into_a, plan.row_into_b), (None, None));
    }

    #[test]
    fn the_later_clock_wins_even_in_the_row_edited_earlier() {
        let a = json!({"id": "n1", "note": "later edit", "when_last_modified": "2026-12-05T09:00:00Z"});
        let b = json!({"id": "n1", "note": "earlier edit", "when_last_modified": "2026-12-05T12:00:00Z"});
        let plan = plan_row(&a, &b, &clocks(&[("note", "0009")]), &clocks(&[("note", "0004")]));
        assert_eq!(plan.cells_into_b.len(), 1);
        assert_eq!(plan.cells_into_b[0].value, json!("later edit"));
        assert!(plan.cells_into_a.is_empty() && plan.row_into_b.is_none());
    }

    #[test]
    fn cells_without_clocks_follow_the_row_edited_last_and_keep_the_name() {
        let a = json!({"id": "n1", "full_name": "Same", "imported": 1, "when_last_modified": "2026-12-05T09:00:00Z"});
        let b = json!({"id": "n1", "full_name": "Same", "imported": 2, "extra": "x", "when_last_modified": "2026-12-05T12:00:00Z"});
        let plan = plan_row(&a, &b, &HashMap::new(), &HashMap::new());
        let row = plan.row_into_a.expect("row into a");
        assert_eq!(row["imported"], json!(2));
        assert_eq!(row["extra"], json!("x"));
        // Only the differing cells: the partial row must not carry (and so reset) the others.
        assert!(row.get("full_name").is_none());
        assert_eq!(row["when_last_modified"], json!("2026-12-05T12:00:00Z"));
    }

    #[test]
    fn a_value_one_store_lacks_is_cleared_by_the_later_row() {
        let a = json!({"id": "n1", "tag": "x", "when_last_modified": "2026-12-05T09:00:00Z"});
        let b = json!({"id": "n1", "when_last_modified": "2026-12-05T12:00:00Z"});
        let plan = plan_row(&a, &b, &HashMap::new(), &HashMap::new());
        assert_eq!(plan.row_into_a.expect("row into a")["tag"], Value::Null);
    }

    #[test]
    fn missing_and_null_are_the_same_and_bookkeeping_is_not_compared() {
        let a = json!({"id": "n1", "tag": null, "when_last_modified": "2026-12-05T09:00:00Z", "when_deleted": null});
        let b = json!({"id": "n1", "when_last_modified": "2026-12-05T12:00:00Z", "modify_count": 4});
        assert!(differing_cells(&a, &b).is_empty());
    }

    #[test]
    fn a_delete_is_carried_over_unless_the_live_copy_changed_after_it() {
        let live = json!({"id": "n1", "when_last_modified": "2026-12-05T10:00:00Z"});
        let at = |time: &str| Some(time.parse().unwrap());
        assert_eq!(deleted_elsewhere(&live, at("2026-12-05T11:00:00Z")), DeletedElsewhere::Delete);
        assert_eq!(deleted_elsewhere(&live, at("2026-12-05T09:00:00Z")), DeletedElsewhere::Restore);
        assert_eq!(deleted_elsewhere(&json!({"id": "n1"}), at("2026-12-05T09:00:00Z")), DeletedElsewhere::Delete);
    }

    #[test]
    fn a_write_landing_after_the_page_read_is_not_undone() {
        // The page caught store b before a cell was cleared there; the clocks, read after, already show the clear.
        let page_a = json!({"id": "n1", "note": null, "when_last_modified": "2026-12-05T09:00:00Z"});
        let page_b = json!({"id": "n1", "note": "old", "when_last_modified": "2026-12-05T12:00:00Z"});
        let state = |value: Value| RowSyncState {
            when_deleted: None,
            cell_clocks: clocks(&[("note", "0005")]),
            cell_values: [("note".to_string(), value)].into(),
            ..Default::default()
        };
        let (a, b) = (with_fresh_cells(&page_a, Some(&state(Value::Null))), with_fresh_cells(&page_b, Some(&state(Value::Null))));
        assert_eq!(plan_row(&a, &b, &clocks(&[("note", "0005")]), &clocks(&[("note", "0005")])), RowPlan::default());
    }

    #[test]
    fn equal_clocks_with_different_values_follow_the_row_edited_last() {
        let a = json!({"id": "n1", "note": "merged one way", "when_last_modified": "2026-12-05T09:00:00Z"});
        let b = json!({"id": "n1", "note": "merged other way", "when_last_modified": "2026-12-05T12:00:00Z"});
        let plan = plan_row(&a, &b, &clocks(&[("note", "0005")]), &clocks(&[("note", "0005")]));
        assert!(plan.cells_into_a.is_empty() && plan.cells_into_b.is_empty());
        assert_eq!(plan.row_into_a.expect("row into a")["note"], json!("merged other way"));
    }
}
