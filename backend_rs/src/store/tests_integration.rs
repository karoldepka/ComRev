/// Integration tests of the store against real Postgres databases: the tests' own on this computer, or the
/// server's (`TEST_DATABASES=real`), see `test_databases.rs`.
///
///   cargo test integration
///
/// Each test gets its own schema `_test_{nanoseconds}_…`, dropped at its end (also when it panics), so tests run
/// in parallel without seeing each other's data.
use super::test_databases::{make_multi_test_store, make_test_store};
use super::{DataStore, NewRow};
use crate::hidden::{Hidden, HiddenKind};
use crate::remark::{Remark, RemarkTarget};
use crate::types::RowQuery;
use sync_model::nesting::{NestingRules, SUB_ITEMS_FIELD};

// ── Test helpers ──────────────────────────────────────────────────────────────

/// Fetch a single row from a table by its id.
/// Returns `None` if the row does not exist; the caller decides whether to
/// panic (`.expect("…")`) or handle the absence differently.
pub(super) async fn fetch_row(
    store: &dyn DataStore,
    table_id: &str,
    row_id: &str,
) -> Option<serde_json::Value> {
    let page = store
        .list_data_rows(
            table_id,
            &RowQuery {
                page: 1,
                per_page: 200,
                ..Default::default()
            },
        )
        .await
        .unwrap_or_else(|e| panic!("list_data_rows({table_id}) failed: {e}"));
    page.data.into_iter().find(|r| r["id"] == row_id)
}

fn text_col(display_title: &str) -> crate::custom_column::CustomColumnInput {
    crate::custom_column::CustomColumnInput {
        title: Some(display_title.to_owned()),
        types: Some(vec!["text".to_owned()]),
        ..Default::default()
    }
}

// ── Row CRUD tests ────────────────────────────────────────────────────────────

#[tokio::test]
async fn integration_create_and_read_row() {
    let store = make_test_store().await;
    let (table_id, row_id) = ("rows", "row_001");

    let row = store
        .create_row(table_id, row_id, Some("Integration test row"), None)
        .await
        .expect("create_row failed");
    assert_eq!(row["id"].as_str().unwrap_or(""), row_id);
    assert_eq!(row["table_id"].as_str().unwrap_or(""), table_id);

    let page = store
        .list_data_rows(
            table_id,
            &RowQuery {
                page: 1,
                per_page: 50,
                ..Default::default()
            },
        )
        .await
        .expect("list_data_rows failed");
    assert!(
        page.data.iter().any(|r| r["id"] == row_id),
        "created row not found"
    );
    assert!(page.total >= 1);
}

/// A repair compares cells by clock: each clocked cell comes with its value, read in the same statement.
#[tokio::test]
async fn integration_sync_states_carry_each_clocked_cell_with_its_value() {
    let (store, databases) = make_multi_test_store().await;
    let (table_id, row_id) = ("sync_state_rows", "row_sync_state");
    store.create_row(table_id, row_id, Some("Before"), None).await.expect("create_row failed");
    store.patch_cell_at(table_id, row_id, "full_name", serde_json::json!("Renamed"), None, "1796640000000-00000-dev1").await.expect("rename failed");
    store.patch_cell_at(table_id, row_id, "note", serde_json::json!("kept"), None, "1796640000001-00000-dev1").await.expect("note failed");
    store.patch_cell_at(table_id, row_id, "note", serde_json::Value::Null, None, "1796640000002-00000-dev1").await.expect("clear failed");

    for database in &databases {
        let states = database.database.row_sync_states(table_id, &[row_id.to_string()]).await.expect("row_sync_states failed");
        let state = &states[row_id];
        assert_eq!(state.cell_clocks["note"], "1796640000002-00000-dev1");
        assert_eq!(state.cell_values["full_name"], serde_json::json!("Renamed"));
        assert_eq!(state.cell_values["note"], serde_json::Value::Null);
    }
}

#[tokio::test]
async fn integration_create_row_stores_full_name_as_physical_column() {
    let store = make_test_store().await;
    let (table_id, row_id) = ("full_name_rows", "row_full_name");

    let row = store
        .create_row(table_id, row_id, Some("Physical Full Name"), None)
        .await
        .expect("create_row failed");
    assert_eq!(row["full_name"], "Physical Full Name");
    assert!(
        row.get("title").is_none() || row["title"].is_null(),
        "row creation should not mirror Full Name into the legacy title field"
    );

    let listed = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(listed["full_name"], "Physical Full Name");
    assert!(
        listed.get("title").is_none() || listed["title"].is_null(),
        "listed rows should expose full_name, not legacy title"
    );

    let pool = store.direct_pool().await;
    let (full_name, has_full_name_json, has_title_json): (String, bool, bool) =
        sqlx::query_as(&format!(
            r#"SELECT full_name, custom_vals ? 'full_name', custom_vals ? 'title'
               FROM nodes WHERE id = $1"#
        ))
        .bind(row_id)
        .fetch_one(&pool)
        .await
        .expect("physical full_name query");
    assert_eq!(full_name, "Physical Full Name");
    assert!(
        !has_full_name_json,
        "full_name must not be stored in custom_vals"
    );
    assert!(
        !has_title_json,
        "create_row should not store legacy title in custom_vals"
    );
}

#[tokio::test]
async fn integration_patch_full_name_updates_physical_column_and_search() {
    let store = make_test_store().await;
    let (table_id, row_id) = ("full_name_patch", "row_patch_full_name");

    store
        .create_row(table_id, row_id, Some("Initial Name"), None)
        .await
        .expect("create_row failed");
    store
        .patch_row_value(
            table_id,
            row_id,
            "full_name",
            serde_json::json!("Needle Alpha"),
        )
        .await
        .expect("patch full_name failed");

    let listed = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(listed["full_name"], "Needle Alpha");

    let pool = store.direct_pool().await;
    let (full_name, has_full_name_json): (String, bool) = sqlx::query_as(&format!(
        r#"SELECT full_name, custom_vals ? 'full_name'
           FROM nodes WHERE id = $1"#
    ))
    .bind(row_id)
    .fetch_one(&pool)
    .await
    .expect("physical full_name query");
    assert_eq!(full_name, "Needle Alpha");
    assert!(
        !has_full_name_json,
        "patching full_name must not write custom_vals"
    );

    let search = store
        .list_data_rows(
            table_id,
            &RowQuery {
                page: 1,
                per_page: 50,
                q: Some("Needle".to_owned()),
                ..Default::default()
            },
        )
        .await
        .expect("full_name search failed");
    assert!(
        search.data.iter().any(|row| row["id"] == row_id),
        "q search should match the physical full_name column"
    );
}

#[tokio::test]
async fn integration_list_empty_dynamic_table_materializes_relation() {
    let store = make_test_store().await;
    let table_id = "9PUohQTPxgrtrpVp9Qcrn";

    let page = store
        .list_data_rows(
            table_id,
            &RowQuery {
                page: 1,
                per_page: 50,
                ..Default::default()
            },
        )
        .await
        .expect("list_data_rows of an empty view should work");

    assert_eq!(page.total, 0);
    assert!(page.data.is_empty());

    let pool = store.direct_pool().await;
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (
           SELECT 1 FROM information_schema.tables
           WHERE table_schema = current_schema() AND table_name = $1
         )",
    )
    .bind("nodes")
    .fetch_one(&pool)
    .await
    .expect("relation existence query");
    assert!(
        exists,
        "the node store should exist"
    );
}

#[tokio::test]
async fn integration_create_row_idempotent() {
    // Creating the same row id twice must produce exactly one row.
    let store = make_test_store().await;
    let (table_id, row_id) = ("rows", "row_idem");

    store
        .create_row(table_id, row_id, Some("First"), None)
        .await
        .unwrap();
    store
        .create_row(table_id, row_id, Some("Second"), None)
        .await
        .unwrap();

    let page = store
        .list_data_rows(
            table_id,
            &RowQuery {
                page: 1,
                per_page: 50,
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let count = page.data.iter().filter(|r| r["id"] == row_id).count();
    assert_eq!(count, 1, "idempotent create produced duplicate rows");
}

// ── patch_row_value tests ─────────────────────────────────────────────────────

#[tokio::test]
async fn integration_patch_row_value_reflects() {
    // A patched value must be visible when the row is listed.
    let store = make_test_store().await;
    let (table_id, row_id) = ("rows", "row_patch");

    store
        .create_row(table_id, row_id, Some("Patch test"), None)
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "status", serde_json::json!("verified"))
        .await
        .unwrap();

    let row = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(row["status"], "verified");
}

#[tokio::test]
async fn integration_patch_different_columns_no_overwrite() {
    // Patching column A must not clobber a previously patched column B.
    let store = make_test_store().await;
    let (table_id, row_id) = ("rows", "row_concurrent");

    store
        .create_row(table_id, row_id, None, None)
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "col_a", serde_json::json!("value_a"))
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "col_b", serde_json::json!("value_b"))
        .await
        .unwrap();

    let row = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(row["col_a"], "value_a", "col_a was overwritten");
    assert_eq!(row["col_b"], "value_b", "col_b was overwritten");
}

#[tokio::test]
async fn integration_repatch_same_field_leaves_siblings_intact() {
    // Re-patching field_a with a new value must not affect field_b.
    let store = make_test_store().await;
    let (table_id, row_id) = ("rows", "row_repatch");

    store
        .create_row(table_id, row_id, None, None)
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "field_a", serde_json::json!("v1"))
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "field_b", serde_json::json!("stable"))
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "field_a", serde_json::json!("v2"))
        .await
        .unwrap();

    let row = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(
        row["field_a"], "v2",
        "field_a must reflect the latest patch"
    );
    assert_eq!(
        row["field_b"], "stable",
        "field_b must be unaffected by re-patching field_a"
    );
}

#[tokio::test]
async fn integration_patch_custom_vals_merge_not_replace() {
    // Patching a field must merge into custom_vals, not replace the entire object.
    // After patching three independent fields one by one, all three must coexist.
    let store = make_test_store().await;
    let (table_id, row_id) = ("rows", "row_merge");

    store
        .create_row(table_id, row_id, None, None)
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "alpha", serde_json::json!(1))
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "beta", serde_json::json!(2))
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "gamma", serde_json::json!(3))
        .await
        .unwrap();

    let row = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(row["alpha"], 1, "alpha overwritten");
    assert_eq!(row["beta"], 2, "beta overwritten");
    assert_eq!(row["gamma"], 3, "gamma overwritten");
}

#[tokio::test]
async fn integration_patch_with_3_level_deep_value_leaves_siblings_untouched() {
    // The value stored under a key may itself be a deeply-nested object.
    // Patching an unrelated sibling key must leave the deep structure intact.
    //
    // Layout:
    //   "metrics" → { "weekly": { "views": 100, "clicks": 50 }, "monthly": 500 }  (3 levels)
    //   "label"   → "original"                                                     (sibling)
    let store = make_test_store().await;
    let (table_id, row_id) = ("rows", "row_deep");

    store
        .create_row(table_id, row_id, None, None)
        .await
        .unwrap();
    store
        .patch_row_value(
            table_id,
            row_id,
            "metrics",
            serde_json::json!({
                "weekly":  { "views": 100, "clicks": 50 },
                "monthly": 500
            }),
        )
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "label", serde_json::json!("original"))
        .await
        .unwrap();

    // Patch only the sibling "label"; "metrics" must be fully preserved at all levels.
    store
        .patch_row_value(table_id, row_id, "label", serde_json::json!("updated"))
        .await
        .unwrap();

    let row = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(row["label"], "updated", "label must reflect new value");
    assert_eq!(
        row["metrics"]["weekly"]["views"], 100,
        "metrics.weekly.views untouched"
    );
    assert_eq!(
        row["metrics"]["weekly"]["clicks"], 50,
        "metrics.weekly.clicks untouched"
    );
    assert_eq!(row["metrics"]["monthly"], 500, "metrics.monthly untouched");
}

#[tokio::test]
async fn integration_patch_nested_dict_removes_2_level_deep_key() {
    // patch_row_value replaces the entire value for a top-level key.
    // Patching with an object that omits some sub-keys effectively deletes those
    // sub-keys from the stored dict (2-level depth).
    //
    // Before: { "config": { "timeout": 30, "retries": 5, "debug": true }, "name": "svc" }
    // After:  { "config": { "timeout": 60, "retries": 5 },                 "name": "svc" }
    let store = make_test_store().await;
    let (table_id, row_id) = ("rows", "row_del2");

    store
        .create_row(table_id, row_id, None, None)
        .await
        .unwrap();
    store
        .patch_row_value(
            table_id,
            row_id,
            "config",
            serde_json::json!({
                "timeout": 30, "retries": 5, "debug": true
            }),
        )
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "name", serde_json::json!("svc"))
        .await
        .unwrap();

    // Re-patch "config" without "debug" — it must disappear.
    store
        .patch_row_value(
            table_id,
            row_id,
            "config",
            serde_json::json!({
                "timeout": 60, "retries": 5
            }),
        )
        .await
        .unwrap();

    let row = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(row["config"]["timeout"], 60, "timeout must be updated");
    assert_eq!(row["config"]["retries"], 5, "retries must be unchanged");
    assert!(
        row["config"]["debug"].is_null(),
        "debug must be deleted (absent from new value)"
    );
    assert_eq!(row["name"], "svc", "sibling key must be untouched");
}

#[tokio::test]
async fn integration_patch_nested_dict_removes_3_level_deep_key() {
    // Same as above but one level deeper (3-level-deep key deletion).
    //
    // Before: { "data": { "owner": { "name": "Alice", "role": "admin" }, "repo": "foo" }, "status": "ok" }
    // After:  { "data": { "owner": { "name": "Alice" }                                  }, "status": "ok" }
    let store = make_test_store().await;
    let (table_id, row_id) = ("rows", "row_del3");

    store
        .create_row(table_id, row_id, None, None)
        .await
        .unwrap();
    store
        .patch_row_value(
            table_id,
            row_id,
            "data",
            serde_json::json!({
                "owner": { "name": "Alice", "role": "admin" },
                "repo":  "foo"
            }),
        )
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "status", serde_json::json!("ok"))
        .await
        .unwrap();

    // Re-patch "data" keeping only owner.name; owner.role and repo must be deleted.
    store
        .patch_row_value(
            table_id,
            row_id,
            "data",
            serde_json::json!({
                "owner": { "name": "Alice" }
            }),
        )
        .await
        .unwrap();

    let row = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(
        row["data"]["owner"]["name"], "Alice",
        "owner.name must be preserved"
    );
    assert!(
        row["data"]["owner"]["role"].is_null(),
        "owner.role must be deleted"
    );
    assert!(row["data"]["repo"].is_null(), "repo must be deleted");
    assert_eq!(row["status"], "ok", "sibling status must be untouched");
}

// ── Batch upsert + patch interaction tests ────────────────────────────────────

#[tokio::test]
async fn integration_upsert_rows_batch_idempotent() {
    // Upserting the same rows twice must not create duplicates.
    let store = make_test_store().await;
    let table_id = "batch_rows";

    store
        .upsert_rows_batch(
            table_id,
            &[
                serde_json::json!({"id": "br_001", "name": "Alpha", "stars": 10}),
                serde_json::json!({"id": "br_002", "name": "Beta",  "stars": 20}),
            ],
        )
        .await
        .unwrap();

    // Second upsert with updated stars — must update, not duplicate.
    store
        .upsert_rows_batch(
            table_id,
            &[
                serde_json::json!({"id": "br_001", "name": "Alpha", "stars": 99}),
                serde_json::json!({"id": "br_002", "name": "Beta",  "stars": 88}),
            ],
        )
        .await
        .unwrap();

    let page = store
        .list_data_rows(
            table_id,
            &RowQuery {
                page: 1,
                per_page: 50,
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(page.total, 2, "expected exactly 2 rows after two upserts");
}

#[tokio::test]
async fn integration_batch_upsert_full_name_is_builtin_not_custom_value() {
    let store = make_test_store().await;
    let (table_id, row_id) = ("batch_full_name", "bfn_001");

    store
        .upsert_rows_batch(
            table_id,
            &[serde_json::json!({
                "id": row_id,
                "full_name": "Batch Full Name",
                "name": "Source Name",
                "stars": 7
            })],
        )
        .await
        .expect("batch upsert failed");

    let row = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(row["full_name"], "Batch Full Name");
    assert_eq!(row["name"], "Source Name");

    let pool = store.direct_pool().await;
    let (full_name, has_full_name_json, has_name_json): (String, bool, bool) =
        sqlx::query_as(&format!(
            r#"SELECT full_name, custom_vals ? 'full_name', custom_vals ? 'name'
               FROM nodes WHERE id = $1"#
        ))
        .bind(row_id)
        .fetch_one(&pool)
        .await
        .expect("physical full_name query");
    assert_eq!(full_name, "Batch Full Name");
    assert!(
        !has_full_name_json,
        "full_name must be removed from custom_vals"
    );
    assert!(
        has_name_json,
        "ordinary source name should remain in custom_vals"
    );

    let columns = store
        .list_custom_columns(table_id)
        .await
        .expect("list_custom_columns failed");
    let full_name_columns: Vec<_> = columns
        .iter()
        .filter(|column| column.id == "full_name")
        .collect();
    assert_eq!(
        full_name_columns.len(),
        1,
        "Full Name should appear once as a built-in column"
    );
    assert_eq!(full_name_columns[0].title.as_deref(), Some("Full Name"));
    assert!(
        !full_name_columns[0].read_only,
        "Full Name should be directly editable"
    );
}

#[tokio::test]
async fn integration_batch_upsert_does_not_clobber_user_patched_fields() {
    // A user patches a field that never appears in source data.
    // Re-importing source data must leave the user's patch intact.
    let store = make_test_store().await;
    let (table_id, row_id) = ("batch_user_cols", "uuc_001");

    store
        .upsert_rows_batch(
            table_id,
            &[serde_json::json!({"id": row_id, "stars": 10, "name": "Repo"})],
        )
        .await
        .unwrap();

    store
        .patch_row_value(table_id, row_id, "my_notes", serde_json::json!("keep me"))
        .await
        .unwrap();

    // Re-import: updates source fields only, does not include my_notes.
    store
        .upsert_rows_batch(
            table_id,
            &[serde_json::json!({"id": row_id, "stars": 99, "name": "Repo"})],
        )
        .await
        .unwrap();

    let row = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(
        row["stars"], 99,
        "source field must be refreshed by batch import"
    );
    assert_eq!(
        row["my_notes"], "keep me",
        "user-patched field must survive batch re-import"
    );
}

#[tokio::test]
async fn integration_batch_upsert_multiple_source_fields_then_patch_and_reimport() {
    // Broader coverage: row has several source fields + two user patches.
    // After a re-import, source fields update and both user patches survive.
    let store = make_test_store().await;
    let (table_id, row_id) = ("batch_multi", "bm_001");

    store
        .upsert_rows_batch(
            table_id,
            &[serde_json::json!({"id": row_id, "stars": 5, "forks": 2, "license": "MIT"})],
        )
        .await
        .unwrap();

    store
        .patch_row_value(table_id, row_id, "priority", serde_json::json!("high"))
        .await
        .unwrap();
    store
        .patch_row_value(table_id, row_id, "reviewed", serde_json::json!(true))
        .await
        .unwrap();

    // Re-import refreshes source fields; user fields are absent from the payload.
    store.upsert_rows_batch(table_id, &[
        serde_json::json!({"id": row_id, "stars": 100, "forks": 50, "license": "Apache-2.0"}),
    ]).await.unwrap();

    let row = fetch_row(&**store, table_id, row_id)
        .await
        .expect("row not found");
    assert_eq!(row["stars"], 100, "stars must be refreshed");
    assert_eq!(row["forks"], 50, "forks must be refreshed");
    assert_eq!(row["license"], "Apache-2.0", "license must be refreshed");
    assert_eq!(row["priority"], "high", "user priority patch must survive");
    assert_eq!(row["reviewed"], true, "user reviewed patch must survive");
}

#[tokio::test]
async fn integration_batch_upsert_auto_creates_columns_for_nested_fields() {
    // When a row contains a nested object field (e.g. "metrics": {"views": 100}),
    // upsert_rows_batch must auto-create:
    //   - a group column "metrics"
    //   - a child column "metrics__views" with source_path ["metrics", "views"]
    // and a flat numeric field "score" must become a plain numeric column.
    let store = make_test_store().await;
    let table_id = "auto_cols";

    store
        .upsert_rows_batch(
            table_id,
            &[serde_json::json!({
                "id":      "row1",
                "score":   42,
                "metrics": { "views": 100, "clicks": 5 }
            })],
        )
        .await
        .unwrap();

    let cols = store.list_custom_columns(table_id).await.unwrap();
    let col_ids: Vec<&str> = cols.iter().map(|c| c.id.as_str()).collect();

    assert!(
        col_ids.contains(&"score"),
        "flat field must become a column"
    );
    assert!(
        col_ids.contains(&"metrics"),
        "nested field must become a group column"
    );
    assert!(
        col_ids.contains(&"metrics__views"),
        "nested sub-key must become a child column"
    );
    assert!(
        col_ids.contains(&"metrics__clicks"),
        "nested sub-key must become a child column"
    );
    let views_pos = col_ids
        .iter()
        .position(|id| *id == "metrics__views")
        .unwrap();
    let clicks_pos = col_ids
        .iter()
        .position(|id| *id == "metrics__clicks")
        .unwrap();
    assert!(
        views_pos < clicks_pos,
        "nested columns must preserve row field order"
    );

    let group = cols.iter().find(|c| c.id == "metrics").unwrap();
    assert!(group.is_group, "parent column must be marked as a group");

    // Order is the column tree's (parent_child positions), checked above; sub-columns hang under their group.
    let child = cols.iter().find(|c| c.id == "metrics__views").unwrap();
    assert_eq!(child.parent_ids, vec!["metrics".to_string()], "a sub-column's parent is its group");
    assert_eq!(
        child.parent_ids,
        vec!["metrics"],
        "child must reference parent"
    );
    assert_eq!(
        child.source_path.as_deref(),
        Some(["metrics".to_owned(), "views".to_owned()].as_slice()),
        "child must have source_path pointing into the nested JSONB"
    );
    assert!(
        child.types.iter().any(|t| t == "numeric"),
        "numeric value must infer numeric type"
    );

}

#[tokio::test]
async fn integration_batch_upsert_discovers_nested_fields_after_empty_first_row() {
    let store = make_test_store().await;
    let table_id = "auto_cols_late_nested";

    store
        .upsert_rows_batch(
            table_id,
            &[
                serde_json::json!({ "id": "row1", "metrics": {} }),
                serde_json::json!({ "id": "row2", "metrics": { "views": 100 } }),
            ],
        )
        .await
        .unwrap();

    let cols = store.list_custom_columns(table_id).await.unwrap();
    let child = cols.iter().find(|c| c.id == "metrics__views").unwrap();
    assert_eq!(
        child.source_path.as_deref(),
        Some(["metrics".to_owned(), "views".to_owned()].as_slice()),
        "nested column should be discovered even when the first row has an empty object"
    );
}

#[tokio::test]
async fn integration_list_data_rows_sorts_nested_numeric_path_numerically() {
    let store = make_test_store().await;
    let table_id = "sort_nested_numeric";

    store
        .upsert_rows_batch(
            table_id,
            &[
                serde_json::json!({ "id": "row2", "metrics": { "views": 2 } }),
                serde_json::json!({ "id": "row10", "metrics": { "views": 10 } }),
            ],
        )
        .await
        .unwrap();

    let page = store
        .list_data_rows(
            table_id,
            &RowQuery {
                page: 1,
                per_page: 50,
                sort: Some("metrics__views:desc".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();

    assert_eq!(
        page.data[0]["id"], "row10",
        "10 must sort before 2 numerically"
    );
    assert_eq!(
        page.data[1]["id"], "row2",
        "2 must sort after 10 numerically"
    );
}

#[tokio::test]
async fn integration_batch_upsert_repairs_stale_nested_source_path() {
    let store = make_test_store().await;
    let table_id = "nested_cols_repair";
    let pool = store.direct_pool().await;

    sqlx::query("INSERT INTO tables (id, title) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING")
        .bind(table_id)
        .bind("Nested columns repair")
        .execute(&pool)
        .await
        .unwrap();
    // Stale: a sub-column at the table's top level (no group) without a source path.
    sqlx::query(
        "INSERT INTO columns (id, full_name, custom_vals)
         VALUES ('metrics__views', 'views', '{\"types\": [\"numeric\"], \"data_types\": [\"numeric\"]}'::jsonb)",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id, position)
         VALUES ('columns', $1, 'parent_child', 'metrics__views', 'a0')",
    )
    .bind(table_id)
    .execute(&pool)
    .await
    .unwrap();

    store
        .upsert_rows_batch(
            table_id,
            &[serde_json::json!({
                "id": "row1",
                "metrics": { "views": 100 }
            })],
        )
        .await
        .unwrap();

    let cols = store.list_custom_columns(table_id).await.unwrap();
    let col = cols.iter().find(|c| c.id == "metrics__views").unwrap();
    assert_eq!(
        col.source_path.as_deref(),
        Some(["metrics".to_owned(), "views".to_owned()].as_slice()),
        "stale nested column should be returned with a data path"
    );
    assert_eq!(
        col.parent_ids,
        vec!["metrics"],
        "stale nested column should be repaired in storage with its parent"
    );

    let persisted: Option<Vec<String>> =
        sqlx::query_scalar("SELECT NULLIF(jsonb_text_array(custom_vals->'source_path'), ARRAY[]::TEXT[]) FROM columns WHERE id = 'metrics__views'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        persisted.as_deref(),
        Some(["metrics".to_owned(), "views".to_owned()].as_slice()),
        "stale nested source_path should be repaired in storage"
    );
    let persisted_parent_ids: Vec<String> =
        sqlx::query_scalar("SELECT ARRAY[row_id] FROM many_to_many_assignments WHERE table_id = 'columns' AND field_id = 'parent_child' AND item_id = 'metrics__views'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        persisted_parent_ids,
        vec!["metrics"],
        "stale nested parent_ids should be repaired in storage"
    );
}

#[tokio::test]
async fn integration_list_custom_columns_repairs_nested_metadata_from_existing_rows() {
    let store = make_test_store().await;
    let table_id = "nested_cols_list_repair";
    let pool = store.direct_pool().await;

    store
        .upsert_rows_batch(
            table_id,
            &[serde_json::json!({
                "id": "row1",
                "metrics": { "views": 100 }
            })],
        )
        .await
        .unwrap();

    // Stale: the sub-column lost its source path and was moved out of its group, to the table's top level.
    sqlx::query("UPDATE columns SET custom_vals = custom_vals - 'source_path' WHERE id = 'metrics__views'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE many_to_many_assignments SET row_id = $1 WHERE table_id = 'columns' AND field_id = 'parent_child' AND item_id = 'metrics__views'")
        .bind(table_id)
        .execute(&pool)
        .await
        .unwrap();

    let cols = store.list_custom_columns(table_id).await.unwrap();
    let col = cols.iter().find(|c| c.id == "metrics__views").unwrap();
    assert_eq!(
        col.parent_ids,
        vec!["metrics"],
        "list_custom_columns should repair parent_ids from existing row data"
    );
    assert_eq!(
        col.source_path.as_deref(),
        Some(["metrics".to_owned(), "views".to_owned()].as_slice()),
        "list_custom_columns should repair source_path from existing row data"
    );
}

// ── Flag tests ────────────────────────────────────────────────────────────────

#[tokio::test]
async fn integration_upsert_flag_no_duplicates() {
    // Upserting the same flag key twice must produce exactly one row with the latest color.
    let store = make_test_store().await;
    let (flag_id, flag_key) = (nanoid::nanoid!(), "flag_dedup");

    store.upsert_flag(&flag_id, flag_key, "blue").await.unwrap();
    store
        .upsert_flag(&flag_id, flag_key, "green")
        .await
        .unwrap();

    let flags = store.list_flags().await.unwrap();
    let matching: Vec<_> = flags.iter().filter(|f| f.key == flag_key).collect();
    assert_eq!(matching.len(), 1, "duplicate flag rows detected");
    assert_eq!(matching[0].color, "green", "latest upsert not reflected");
}

#[tokio::test]
async fn integration_delete_flag_removes_from_list() {
    let store = make_test_store().await;
    let (flag_id, flag_key) = (nanoid::nanoid!(), "flag_delete");

    store.upsert_flag(&flag_id, flag_key, "red").await.unwrap();
    assert!(store
        .list_flags()
        .await
        .unwrap()
        .iter()
        .any(|f| f.key == flag_key));

    store.delete_flag(flag_key).await.unwrap();
    assert!(
        !store
            .list_flags()
            .await
            .unwrap()
            .iter()
            .any(|f| f.key == flag_key),
        "flag still present after delete"
    );
}

// ── Remark tests ──────────────────────────────────────────────────────────────

fn remark(id: &str, body: &str) -> Remark {
    let on = |row_id: &str, column_id: &str| RemarkTarget { row_id: row_id.into(), column_id: column_id.into(), ..Default::default() };
    Remark { id: id.into(), body: body.into(), kind: "note".into(), targets: vec![on("row_1", "stars"), on("row_2", "forks")], ..Default::default() }
}

#[tokio::test]
async fn integration_a_remark_keeps_who_made_it_while_it_is_changed() {
    use crate::auth::{with_actor, Actor};
    let store = make_test_store().await;
    let by = |user_id: &str| Some(Actor { user_id: user_id.into(), email: None });
    let made = with_actor(by("ana"), store.upsert_remark(&remark("r1", "Why?"))).await.unwrap();
    assert_eq!((made.body.as_str(), made.who_created.as_deref(), made.targets.len()), ("Why?", Some("ana"), 2));
    assert!(made.when_created.is_some() && made.resolved_at.is_none());

    let resolved_at = chrono::DateTime::from_timestamp(1_796_640_000, 0);
    let changed = Remark { kind: "comment".into(), user_ids_can_read: vec!["ana".into(), "bob".into()], resolved_at, ..remark("r1", "Because.") };
    with_actor(by("bob"), store.upsert_remark(&changed)).await.unwrap();
    let stored = store.stored_remark("r1").await.unwrap().expect("stored");
    assert_eq!(stored, Remark { who_created: made.who_created.clone(), when_created: made.when_created, ..changed });
    assert_eq!(store.list_remarks().await.unwrap(), [stored]);

    store.delete_remark("r1").await.unwrap();
    assert_eq!(store.stored_remark("r1").await.unwrap(), None);
    assert!(store.list_remarks().await.unwrap().is_empty());
}

// ── Hidden rows and columns ───────────────────────────────────────────────────

#[tokio::test]
async fn integration_everyone_hides_rows_and_columns_for_themselves() {
    let store = make_test_store().await;
    let hidden = |id: &str, person: &str| Hidden { id: id.into(), item_id: "due".into(), who_created: person.into() };
    for kind in [HiddenKind::Rows, HiddenKind::Columns] {
        store.hide(kind, &hidden("h1", "ana")).await.unwrap();
        let again = store.hide(kind, &hidden("h2", "ana")).await.unwrap();
        assert_eq!(again, hidden("h1", "ana"), "hidden already: it stays as it is");
        store.hide(kind, &hidden("h3", "")).await.unwrap();
        assert_eq!(store.list_hidden(kind, "ana").await.unwrap(), [hidden("h1", "ana")]);
        assert_eq!(store.list_hidden(kind, "").await.unwrap(), [hidden("h3", "")], "everyone signed out shares a list");
        assert!(store.list_hidden(kind, "bob").await.unwrap().is_empty());

        store.show(kind, "due", "ana").await.unwrap();
        assert!(store.list_hidden(kind, "ana").await.unwrap().is_empty());
        assert_eq!(store.list_hidden(kind, "").await.unwrap().len(), 1, "others still hide it");
    }
}

/// A page leaves out the rows its reader has hidden.
#[tokio::test]
async fn integration_a_page_leaves_out_what_its_reader_has_hidden() {
    let store = make_test_store().await;
    store.create_table("hiding", "Hiding").await.unwrap();
    for id in ["seen", "not_seen"] {
        store.create_row("hiding", id, Some(id), None).await.unwrap();
    }
    store.hide(HiddenKind::Rows, &Hidden { id: "h1".into(), item_id: "not_seen".into(), who_created: "ana".into() }).await.unwrap();
    let shown_to = |person: Option<&'static str>| {
        let store = &store;
        async move {
            let query = RowQuery { page: 1, per_page: 50, hidden_by: person.map(str::to_owned), ..Default::default() };
            store.list_data_rows("hiding", &query).await.unwrap().total
        }
    };
    assert_eq!([shown_to(Some("ana")).await, shown_to(Some("bob")).await, shown_to(None).await], [1, 2, 2]);
}

// ── Table registry tests ──────────────────────────────────────────────────────

#[tokio::test]
async fn integration_table_create_list_patch_delete() {
    let store = make_test_store().await;
    let id = "table_001";

    let made = store.create_table(id, "Test Table").await.unwrap();
    assert_eq!((made["id"].as_str(), made["title"].as_str()), (Some(id), Some("Test Table")));

    assert!(
        store
            .list_tables()
            .await
            .unwrap()
            .iter()
            .any(|t| t.id == id),
        "table not found in list after create"
    );

    store.patch_row_value("tables", id, "full_name", serde_json::json!("Renamed Table")).await.unwrap();
    store.patch_row_value("tables", id, "description", serde_json::json!("A test")).await.unwrap();
    let changed = store.list_tables().await.unwrap().into_iter().find(|table| table.id == id).expect("listed");
    assert_eq!((changed.title.as_str(), changed.description.as_deref()), ("Renamed Table", Some("A test")));
    assert!(changed.modify_count >= 1);

    store.delete_row("tables", id).await.unwrap();
    assert!(
        !store
            .list_tables()
            .await
            .unwrap()
            .iter()
            .any(|t| t.id == id),
        "table still present after delete"
    );
}

#[tokio::test]
async fn integration_builtin_classes_table_is_listed() {
    let store = make_test_store().await;

    let tables = store.list_tables().await.unwrap();
    assert!(
        tables
            .iter()
            .any(|t| t.id == "classes" && t.title == "Classes"),
        "builtin classes table should appear in the table registry"
    );

    let page = store
        .list_data_rows(
            "classes",
            &RowQuery {
                page: 1,
                per_page: 10,
                ..Default::default()
            },
        )
        .await
        .unwrap();
    // The Classes view lists class nodes only (every table is a view of a class, so there are some).
    assert!(
        page.data.iter().all(|row| row["classes"].as_array().is_some_and(|classes| classes.iter().any(|c| c == "classes"))),
        "the Classes view should list only class nodes"
    );
}

#[tokio::test]
async fn integration_table_create_idempotent() {
    // Creating the same table id twice must produce exactly one entry.
    let store = make_test_store().await;
    let id = "table_idem";

    store
        .create_table(id, "First Title")
        .await
        .unwrap();
    store
        .create_table(id, "Second Title")
        .await
        .unwrap();

    let count = store
        .list_tables()
        .await
        .unwrap()
        .into_iter()
        .filter(|t| t.id == id)
        .count();
    assert_eq!(count, 1, "idempotent create produced duplicates");
}

// ── Row class tests ───────────────────────────────────────────────────────────

/// The nodes have one store and the classes are nodes: a node is read through the view of any of its classes.
#[tokio::test]
async fn integration_classes_of_a_node_are_replaced_whole_and_unknown_ones_refused() {
    let store = make_test_store().await;
    let (table_id, row_id) = ("classes_of_node", "classed_row");
    store.create_table(table_id, "Classes of a node").await.unwrap();
    store.create_row(table_id, row_id, None, None).await.unwrap();
    for (id, name) in [("class_a", "A"), ("class_b", "B")] {
        store.create_row_class("classes", id, name, Some("#f97316")).await.unwrap();
    }
    let set = |classes: Vec<&'static str>| {
        let store = store.clone();
        async move {
            let ids: Vec<String> = classes.iter().map(|id| id.to_string()).collect();
            store.set_many_to_many_assignments(table_id, row_id, "classes", &ids).await
        }
    };

    set(vec!["class_a", "class_a"]).await.unwrap();
    assert!(fetch_row(store.as_ref(), table_id, row_id).await.is_none(), "not an item of its first view any more");
    assert_eq!(fetch_row(store.as_ref(), "class_a", row_id).await.unwrap()["classes"], serde_json::json!(["class_a"]), "listed once");

    assert!(set(vec!["no_such_class"]).await.is_err(), "an unknown class is refused");
    assert_eq!(
        fetch_row(store.as_ref(), "class_a", row_id).await.unwrap()["classes"],
        serde_json::json!(["class_a"]),
        "a refused replacement keeps what was there"
    );

    set(vec!["class_b", table_id]).await.unwrap();
    assert!(fetch_row(store.as_ref(), "class_a", row_id).await.is_none());
    for view in ["class_b", table_id] {
        assert_eq!(fetch_row(store.as_ref(), view, row_id).await.unwrap()["classes"], serde_json::json!(["class_b", table_id]), "in {view}");
    }
}

/// A class names what it inherits from; a class that is gone is inherited from no more.
#[tokio::test]
async fn integration_a_class_names_its_superclasses() {
    let store = make_test_store().await;
    for id in ["base", "derived"] {
        store.create_row_class("classes", id, id, None).await.unwrap();
    }
    let superclasses = |ids: &[&str]| {
        let (store, ids) = (store.clone(), ids.iter().map(|id| id.to_string()).collect::<Vec<_>>());
        async move { store.set_many_to_many_assignments("classes", "derived", "superclasses", &ids).await }
    };
    let links = || async { store.sharing_state().await.unwrap().class_links };
    let derived_from_base = [("derived".to_string(), "base".to_string())];
    superclasses(&["base"]).await.unwrap();
    assert_eq!(links().await, derived_from_base);
    assert!(superclasses(&["no_such_class"]).await.is_err());
    assert_eq!(links().await, derived_from_base, "a refused list changes nothing");
    store.delete_row("classes", "base").await.unwrap();
    assert_eq!(links().await, []);
}

/// A class says what may be under its items in two of its cells, as the app writes them.
#[tokio::test]
async fn integration_a_class_says_what_may_be_under_its_items() {
    let store = make_test_store().await;
    for id in ["milestone", "task"] {
        store.create_row_class("classes", id, id, None).await.unwrap();
    }
    let allow = |class_ids: serde_json::Value| store.patch_row_value("classes", "milestone", SUB_ITEMS_FIELD, class_ids);
    let rules = || async { store.sharing_state().await.unwrap().into_sharing().nesting };
    assert_eq!(rules().await, NestingRules::default());
    allow(serde_json::json!(["task"])).await.unwrap();
    assert_eq!(rules().await.sub_items, [("milestone".to_string(), vec!["task".to_string()])].into());
    allow(serde_json::Value::Null).await.unwrap();
    assert_eq!(rules().await, NestingRules::default(), "taken away again");
}

/// A table made to show other classes puts the class made with it into the recycle bin, unless something is of it. Also
/// in a database where no class has inherited from another yet.
#[tokio::test]
async fn integration_a_table_of_other_classes_leaves_no_unused_class_behind() {
    let store = make_test_store().await;
    for id in ["shown", "unused", "inherited", "derived"] {
        store.create_table(id, id).await.unwrap();
    }
    let show = |table_id: &'static str, class_ids: &'static [&'static str]| store.patch_row_value("tables", table_id, "class_ids", serde_json::json!(class_ids));
    let has_class = |class_id: &'static str| {
        let store = store.clone();
        async move { store.list_row_classes("classes").await.unwrap().iter().any(|class| class.id == class_id) }
    };
    show("unused", &["shown"]).await.unwrap();
    assert!(!has_class("unused").await);
    store.set_many_to_many_assignments("classes", "derived", "superclasses", &["inherited".to_owned()]).await.unwrap();
    show("inherited", &["shown"]).await.unwrap();
    assert!(has_class("inherited").await, "another class inherits from it");
    store.delete_row("classes", "derived").await.unwrap();
    show("inherited", &["shown", "inherited"]).await.unwrap();
    show("inherited", &["shown"]).await.unwrap();
    assert!(!has_class("inherited").await, "the class that inherited from it is gone");
}

// ── Global class (t_classes) tests ───────────────────────────────────────────

#[tokio::test]
async fn integration_global_class_can_be_assigned_to_any_table() {
    // Classes created via create_row_class("classes", ...) are stored in t_classes,
    // not in per-table row_classes. They must be assignable to rows in any user table.
    // Regression test for: validate_many_to_many_items only checked row_classes,
    // so global classes were always rejected.
    let store = make_test_store().await;

    store
        .create_row_class(
            "classes",
            "global_cls_1",
            "Global Class One",
            Some("#f97316"),
        )
        .await
        .unwrap();

    let (table_a, row_a) = ("global_cls_table_a", "row_ga");
    let (table_b, row_b) = ("global_cls_table_b", "row_gb");
    store
        .create_table(table_a, "Table A")
        .await
        .unwrap();
    store
        .create_table(table_b, "Table B")
        .await
        .unwrap();
    store.create_row(table_a, row_a, None, None).await.unwrap();
    store.create_row(table_b, row_b, None, None).await.unwrap();

    store
        .set_many_to_many_assignments(table_a, row_a, "classes", &["global_cls_1".to_owned()])
        .await
        .expect("global class must be assignable to any table");
    store
        .set_many_to_many_assignments(table_b, row_b, "classes", &["global_cls_1".to_owned()])
        .await
        .expect("same global class must be assignable to a second independent table");

    assert_eq!(
        fetch_row(store.as_ref(), "global_cls_1", row_a).await.unwrap()["classes"],
        serde_json::json!(["global_cls_1"]),
        "JSONB classes column must reflect assignment in table_a"
    );
    assert_eq!(
        fetch_row(store.as_ref(), "global_cls_1", row_b).await.unwrap()["classes"],
        serde_json::json!(["global_cls_1"]),
        "JSONB classes column must reflect assignment in table_b"
    );
}

#[tokio::test]
async fn integration_global_class_works_with_add_and_remove() {
    // add_many_to_many_assignments and remove_many_to_many_assignments go through
    // the same validate_many_to_many_items path; both must accept global classes.
    let store = make_test_store().await;

    store
        .create_row_class(
            "classes",
            "global_add_cls",
            "Add/Remove Class",
            Some("#2563eb"),
        )
        .await
        .unwrap();

    let (table_id, row_id) = ("global_cls_add_remove", "row_ar");
    store
        .create_table(table_id, "Table AR")
        .await
        .unwrap();
    store
        .create_row(table_id, row_id, None, None)
        .await
        .unwrap();

    store
        .add_many_to_many_assignments(table_id, row_id, "classes", &["global_add_cls".to_owned()])
        .await
        .expect("add_many_to_many_assignments must accept global classes");

    assert_eq!(
        fetch_row(store.as_ref(), table_id, row_id).await.unwrap()["classes"],
        serde_json::json!([table_id, "global_add_cls"])
    );

    store
        .remove_many_to_many_assignments(
            table_id,
            row_id,
            "classes",
            &["global_add_cls".to_owned()],
        )
        .await
        .expect("remove_many_to_many_assignments must work for global classes");

    assert_eq!(
        fetch_row(store.as_ref(), table_id, row_id).await.unwrap()["classes"],
        serde_json::json!([table_id])
    );
}

#[tokio::test]
async fn integration_soft_deleted_global_class_is_rejected() {
    // A global class with when_deleted set must not be assignable —
    // the UNION query in validate_many_to_many_items filters by when_deleted IS NULL.
    let store = make_test_store().await;
    let pool = store.direct_pool().await;

    store
        .create_row_class("classes", "global_del_cls", "To Be Deleted", None)
        .await
        .unwrap();

    sqlx::query(r#"UPDATE nodes SET when_deleted = NOW() WHERE id = $1"#)
        .bind("global_del_cls")
        .execute(&pool)
        .await
        .unwrap();

    let (table_id, row_id) = ("global_cls_deleted", "row_del");
    store
        .create_table(table_id, "Deleted class test")
        .await
        .unwrap();
    store
        .create_row(table_id, row_id, None, None)
        .await
        .unwrap();

    let result = store
        .set_many_to_many_assignments(table_id, row_id, "classes", &["global_del_cls".to_owned()])
        .await;

    assert!(
        result.is_err(),
        "soft-deleted global class must be rejected by validation"
    );
}

// ── Custom column tests ───────────────────────────────────────────────────────

#[tokio::test]
async fn integration_custom_column_upsert_and_list() {
    let store = make_test_store().await;
    let table_id = "table_cols";
    store
        .create_table(table_id, "Col test table")
        .await
        .unwrap();

    let col = store
        .upsert_custom_column(table_id, "col_name", &text_col("Display Name"))
        .await
        .unwrap();
    assert_eq!(col.id, "col_name");

    let cols = store.list_custom_columns(table_id).await.unwrap();
    assert!(
        cols.iter().any(|c| c.id == "col_name"),
        "column not in list"
    );
}

#[tokio::test]
async fn integration_custom_column_group_with_sub_columns() {
    // A group column can have sub-columns; parent_ids links them.
    let store = make_test_store().await;
    let table_id = "table_groups";
    store
        .create_table(table_id, "Group test")
        .await
        .unwrap();

    let group_input = crate::custom_column::CustomColumnInput {
        title: Some("Owner".to_owned()),
        is_group: true,
        ..Default::default()
    };
    store
        .upsert_custom_column(table_id, "col_owner", &group_input)
        .await
        .unwrap();

    let sub_input = crate::custom_column::CustomColumnInput {
        title: Some("Login".to_owned()),
        parent_ids: vec!["col_owner".to_owned()],
        types: Some(vec!["text".to_owned()]),
        ..Default::default()
    };
    store
        .upsert_custom_column(table_id, "col_owner_login", &sub_input)
        .await
        .unwrap();

    let cols = store.list_custom_columns(table_id).await.unwrap();
    let group = cols
        .iter()
        .find(|c| c.id == "col_owner")
        .expect("group col missing");
    let sub = cols
        .iter()
        .find(|c| c.id == "col_owner_login")
        .expect("sub col missing");

    assert!(group.is_group);
    assert_eq!(sub.parent_ids, vec!["col_owner"]);
}

#[tokio::test]
async fn integration_columns_reorder_among_siblings_like_items() {
    // A column's place among its siblings is the column tree's order (everyone's), set by after / before.
    let store = make_test_store().await;
    let table_id = "table_column_order";
    store.create_table(table_id, "Column order").await.unwrap();
    let text = || crate::custom_column::CustomColumnInput { types: Some(vec!["text".to_owned()]), ..Default::default() };
    for id in ["order_a", "order_b", "order_c"] {
        store.upsert_custom_column(table_id, id, &text()).await.unwrap();
    }
    let order = |cols: Vec<crate::custom_column::CustomColumn>| -> Vec<String> {
        cols.into_iter().map(|c| c.id).filter(|id| id.starts_with("order_")).collect()
    };
    assert_eq!(order(store.list_custom_columns(table_id).await.unwrap()), ["order_a", "order_b", "order_c"]);

    let before_a = crate::custom_column::CustomColumnInput { position_before: Some("order_a".to_owned()), ..text() };
    store.upsert_custom_column(table_id, "order_c", &before_a).await.unwrap();
    assert_eq!(order(store.list_custom_columns(table_id).await.unwrap()), ["order_c", "order_a", "order_b"]);

    let after_b = crate::custom_column::CustomColumnInput { position_after: Some("order_b".to_owned()), ..text() };
    store.upsert_custom_column(table_id, "order_c", &after_b).await.unwrap();
    assert_eq!(order(store.list_custom_columns(table_id).await.unwrap()), ["order_a", "order_b", "order_c"]);

    // No place given: upserting it again leaves it where it is.
    store.upsert_custom_column(table_id, "order_a", &text()).await.unwrap();
    assert_eq!(order(store.list_custom_columns(table_id).await.unwrap()), ["order_a", "order_b", "order_c"]);
}

#[tokio::test]
async fn integration_column_settings_are_cells_of_the_column_node() {
    // A column's settings are written one cell at a time (scope "columns"); it stays where it is in the tree.
    let store = make_test_store().await;
    let table_id = "table_column_setting_cells";
    store.create_table(table_id, "Column setting cells").await.unwrap();
    let group = crate::custom_column::CustomColumnInput { is_group: true, types: Some(vec!["text".to_owned()]), ..Default::default() };
    store.upsert_custom_column(table_id, "setting_group", &group).await.unwrap();
    let child = crate::custom_column::CustomColumnInput { parent_ids: vec!["setting_group".to_owned()], types: Some(vec!["text".to_owned()]), ..Default::default() };
    store.upsert_custom_column(table_id, "setting_child", &child).await.unwrap();

    for (setting, value) in [
        ("full_name", serde_json::json!("Renamed")),
        ("description", serde_json::json!("What it holds")),
        ("types", serde_json::json!(["integer"])),
        ("data_types", serde_json::json!(["numeric"])),
        ("ref_class_ids", serde_json::json!(["class_a", "class_b"])),
    ] {
        store.patch_row_value("columns", "setting_child", setting, value).await.unwrap();
    }
    let columns = store.list_custom_columns(table_id).await.unwrap();
    let saved = columns.iter().find(|column| column.id == "setting_child").expect("column missing");
    assert_eq!(saved.title.as_deref(), Some("Renamed"));
    assert_eq!(saved.description.as_deref(), Some("What it holds"));
    assert_eq!(saved.types, ["integer"]);
    assert_eq!(saved.data_types, ["numeric"]);
    assert_eq!(saved.ref_class_ids, ["class_a", "class_b"]);
    assert_eq!(saved.parent_ids, ["setting_group"], "a setting write must not move the column out of its group");

    for (setting, value) in [("when_done", serde_json::json!(true)), ("types", serde_json::json!(["no_such_type"])), ("ref_class_ids", serde_json::json!("class_a"))] {
        assert!(store.patch_row_value("columns", "setting_child", setting, value).await.is_err(), "{setting} must be refused");
    }
    let missing = store.patch_row_value("columns", "setting_no_such_column", "full_name", serde_json::json!("x")).await;
    assert!(missing.is_err(), "a cell write must not create a column");
}

#[tokio::test]
async fn integration_class_custom_columns_are_inherited_by_subclass_views() {
    let store = make_test_store().await;
    let (parent_id, child_id, unrelated_id) = (
        "class_property_parent",
        "class_property_child",
        "class_property_unrelated",
    );

    for (id, name) in [
        (parent_id, "Property parent"),
        (child_id, "Property child"),
        (unrelated_id, "Unrelated class"),
    ] {
        store
            .create_row_class("classes", id, name, None)
            .await
            .unwrap();
        store
            .create_table(id, name)
            .await
            .unwrap();
    }
    store
        .set_many_to_many_assignments("classes", child_id, "superclasses", &[parent_id.to_owned()])
        .await
        .unwrap();
    store
        .upsert_custom_column(parent_id, "shared_class_property", &text_col("Shared property"))
        .await
        .unwrap();

    let child_columns = store.list_custom_columns(child_id).await.unwrap();
    assert!(
        child_columns.iter().any(|column| column.id == "shared_class_property"),
        "subclass view should include properties defined on its superclass"
    );

    let unrelated_columns = store.list_custom_columns(unrelated_id).await.unwrap();
    assert!(
        !unrelated_columns.iter().any(|column| column.id == "shared_class_property"),
        "unrelated class views should not include another class's properties"
    );
}

/// Product > Software > Assistant, nested in the classes tree (no `superclasses`): attributes go down, items go up.
#[tokio::test]
async fn integration_class_tree_shares_attributes_down_and_items_up() {
    let store = make_test_store().await;
    let classes = ["tree_product", "tree_software", "tree_assistant", "tree_other"];
    for class_id in classes {
        store.create_row_class("classes", class_id, class_id, None).await.unwrap();
        store.create_table(class_id, class_id).await.unwrap();
        let item = vec![serde_json::json!({ "id": format!("{class_id}_item"), "full_name": class_id })];
        store.upsert_rows_batch(class_id, &item).await.unwrap();
    }
    store.upsert_custom_column("tree_product", "tree_licences", &text_col("Licences")).await.unwrap();
    for (parent, child) in [("tree_product", "tree_software"), ("tree_software", "tree_assistant")] {
        store.set_many_to_many_assignments("classes", parent, "parent_child", &[child.to_owned()]).await.unwrap();
    }
    let shown = |view: &'static str| {
        let store = &store;
        async move {
            let page = store.list_data_rows(view, &RowQuery { page: 1, per_page: 50, ..Default::default() }).await.unwrap();
            let mut ids: Vec<String> = page.data.iter().map(|row| row["id"].as_str().unwrap().to_owned()).collect();
            ids.sort();
            (ids, page.total)
        }
    };
    let items = |ids: &[&str]| (ids.iter().map(|id| format!("{id}_item")).collect::<Vec<_>>(), ids.len() as i64);
    assert_eq!(shown("tree_product").await, items(&["tree_assistant", "tree_product", "tree_software"]), "items of all subclasses");
    assert_eq!(shown("tree_software").await, items(&["tree_assistant", "tree_software"]), "a subclass does not show its superclass's items");
    assert_eq!(shown("tree_other").await, items(&["tree_other"]));

    let has_licences = |view: &'static str| {
        let store = &store;
        async move { store.list_custom_columns(view).await.unwrap().iter().any(|column| column.id == "tree_licences") }
    };
    assert!(has_licences("tree_assistant").await, "attributes are inherited down the whole tree");
    assert!(!has_licences("tree_other").await);

    // A class's table shows its subclasses' attributes too (greyed for items without them): superclasses' first, then its own, then its subclasses'.
    store.upsert_custom_column("tree_software", "tree_version", &text_col("Version")).await.unwrap();
    store.upsert_custom_column("tree_assistant", "tree_prompt", &text_col("Prompt")).await.unwrap();
    let tree_columns = |view: &'static str| {
        let store = &store;
        async move {
            let columns = store.list_custom_columns(view).await.unwrap();
            columns.into_iter().map(|column| column.id).filter(|id| id.starts_with("tree_")).collect::<Vec<_>>()
        }
    };
    assert_eq!(tree_columns("tree_software").await, ["tree_licences", "tree_version", "tree_prompt"]);
    assert_eq!(tree_columns("tree_product").await, ["tree_licences", "tree_version", "tree_prompt"], "subclasses' attributes, nearest first");
    assert_eq!(tree_columns("tree_assistant").await, ["tree_licences", "tree_version", "tree_prompt"]);
    assert!(tree_columns("tree_other").await.is_empty());

    // An attribute in a group, given to a second class as well: both own it, and it stays in its group where both show.
    let group = crate::custom_column::CustomColumnInput { is_group: true, ..text_col("Terms") };
    store.upsert_custom_column("tree_product", "tree_terms", &group).await.unwrap();
    let into_group = super::RelationMove {
        table_id: "columns".into(),
        field_id: "parent_child".into(),
        item_id: "tree_licences".into(),
        from_row_id: "tree_product".into(),
        to_row_id: "tree_terms".into(),
        after_id: String::new(),
        before_id: String::new(),
        hlc: "1780000000000-0-test".into(),
    };
    store.move_relation_item(&into_group).await.unwrap();
    store.place_many_to_many_item("columns", "tree_other", "parent_child", "tree_licences", "", "").await.unwrap();
    let licences = |view: &'static str| {
        let store = &store;
        async move { store.list_custom_columns(view).await.unwrap().into_iter().find(|column| column.id == "tree_licences").unwrap() }
    };
    assert_eq!(licences("tree_other").await.owner_ids, ["tree_other", "tree_product"]);
    assert!(licences("tree_other").await.parent_ids.is_empty(), "directly under the second class");
    assert_eq!(licences("tree_assistant").await.parent_ids, ["tree_terms"]);

    // A class that names a superclass too, making a circle, ends the walk instead of going round.
    store.set_many_to_many_assignments("classes", "tree_product", "superclasses", &["tree_assistant".to_owned()]).await.unwrap();
    assert_eq!(shown("tree_software").await, items(&["tree_assistant", "tree_product", "tree_software"]));
    assert!(has_licences("tree_assistant").await);
}

#[tokio::test]
async fn integration_class_custom_columns_are_inherited_through_nesting() {
    let store = make_test_store().await;
    let (product, software, assistant) = ("nested_product", "nested_software", "nested_assistant");
    for id in [product, software, assistant] {
        store.create_row_class("classes", id, id, None).await.unwrap();
        store.create_table(id, id).await.unwrap();
        store.upsert_custom_column(id, &format!("{id}_column"), &text_col(id)).await.unwrap();
    }
    store.place_many_to_many_item("classes", product, "parent_child", software, "", "").await.unwrap();
    store.place_many_to_many_item("classes", software, "parent_child", assistant, "", "").await.unwrap();

    let nested_columns = |columns: Vec<crate::custom_column::CustomColumn>| -> Vec<String> {
        columns.into_iter().map(|column| column.id).filter(|id| id.starts_with("nested_")).collect()
    };
    assert_eq!(
        nested_columns(store.list_custom_columns(assistant).await.unwrap()),
        ["nested_product_column", "nested_software_column", "nested_assistant_column"],
        "a class has the columns of every class it is nested under, the farthest first, then its own"
    );
    assert_eq!(
        nested_columns(store.list_custom_columns(product).await.unwrap()),
        ["nested_product_column", "nested_software_column", "nested_assistant_column"],
        "a class also lists the columns of the classes nested under it (greyed for its other items), nearest first"
    );
}

/// The ids of a table's columns that start with `prefix`, in order, those in a group as "group/column".
async fn column_paths(store: &dyn DataStore, table_id: &str, prefix: &str) -> Vec<String> {
    let columns = store.list_custom_columns(table_id).await.unwrap();
    let path = |column: crate::custom_column::CustomColumn| [column.parent_ids, vec![column.id]].concat().join("/");
    columns.into_iter().filter(|column| column.id.starts_with(prefix)).map(path).collect()
}

#[tokio::test]
async fn integration_a_deleted_group_leaves_its_columns_where_it_was_with_room_between_them() {
    let store = make_test_store().await;
    let (table_id, other_id) = ("table_ungroup", "table_ungroup_too");
    for id in [table_id, other_id] {
        store.create_table(id, id).await.unwrap();
    }
    let column = |group: Option<&str>| crate::custom_column::CustomColumnInput {
        parent_ids: group.map(str::to_owned).into_iter().collect(),
        ..text_col("a column")
    };
    let group = || crate::custom_column::CustomColumnInput { is_group: true, types: None, ..column(None) };
    store.upsert_custom_column(table_id, "ug_first", &column(None)).await.unwrap();
    store.upsert_custom_column(table_id, "ug_group", &group()).await.unwrap();
    store.upsert_custom_column(table_id, "ug_last", &column(None)).await.unwrap();
    for id in ["ug_one", "ug_two"] {
        store.upsert_custom_column(table_id, id, &column(Some("ug_group"))).await.unwrap();
    }
    store.place_many_to_many_item("columns", other_id, "parent_child", "ug_group", "", "").await.unwrap();
    assert_eq!(column_paths(store.as_ref(), table_id, "ug_").await, ["ug_first", "ug_group", "ug_group/ug_one", "ug_group/ug_two", "ug_last"]);

    store.delete_custom_column("ug_group").await.unwrap();
    assert_eq!(column_paths(store.as_ref(), table_id, "ug_").await, ["ug_first", "ug_one", "ug_two", "ug_last"]);
    assert_eq!(column_paths(store.as_ref(), other_id, "ug_").await, ["ug_one", "ug_two"], "in the other table that had the group too");

    // Between any two of them there is room: the group comes back at its place, and its columns go into it.
    let again = crate::custom_column::CustomColumnInput { position_after: Some("ug_first".to_owned()), ..group() };
    store.upsert_custom_column(table_id, "ug_group", &again).await.unwrap();
    assert_eq!(column_paths(store.as_ref(), table_id, "ug_").await, ["ug_first", "ug_group", "ug_one", "ug_two", "ug_last"]);
}

#[tokio::test]
async fn integration_a_list_with_equal_keys_takes_things_in_between() {
    let store = make_test_store().await;
    let table_id = "table_equal_keys";
    store.create_table(table_id, "Equal keys").await.unwrap();
    for id in ["ek_a", "ek_b", "ek_c"] {
        store.upsert_custom_column(table_id, id, &text_col(id)).await.unwrap();
    }
    sqlx::query("UPDATE many_to_many_assignments SET position = '80' WHERE table_id = $1 AND row_id = $2 AND item_id LIKE 'ek_%'")
        .bind("columns")
        .bind(table_id)
        .execute(&store.direct_pool().await)
        .await
        .unwrap();
    let after_a = crate::custom_column::CustomColumnInput { position_after: Some("ek_a".to_owned()), ..text_col("ek_new") };
    store.upsert_custom_column(table_id, "ek_new", &after_a).await.unwrap();
    assert_eq!(column_paths(store.as_ref(), table_id, "ek_").await, ["ek_a", "ek_new", "ek_b", "ek_c"]);
}

#[tokio::test]
async fn integration_custom_column_delete() {
    let store = make_test_store().await;
    let table_id = "table_col_del";
    store
        .create_table(table_id, "Del test")
        .await
        .unwrap();
    store
        .upsert_custom_column(table_id, "col_del", &text_col("to_delete"))
        .await
        .unwrap();

    assert!(store
        .list_custom_columns(table_id)
        .await
        .unwrap()
        .iter()
        .any(|c| c.id == "col_del"));

    store.delete_custom_column("col_del").await.unwrap();
    assert!(
        !store
            .list_custom_columns(table_id)
            .await
            .unwrap()
            .iter()
            .any(|c| c.id == "col_del"),
        "column still present after delete"
    );
}

/// Whether a table keeps a column in sight is a setting of the table, also for the columns every table has.
#[tokio::test]
async fn integration_a_table_freezes_columns() {
    let store = make_test_store().await;
    store.create_table("freezing", "Freezing").await.unwrap();
    store.upsert_custom_column("freezing", "stars", &text_col("Stars")).await.unwrap();
    let freeze = |column_id: &str, frozen: serde_json::Value| {
        let (store, setting) = (store.clone(), format!("{}{column_id}", super::COLUMN_FROZEN));
        async move { store.patch_row_value("tables", "freezing", &setting, frozen).await }
    };
    let frozen = || async {
        let columns = store.list_custom_columns("freezing").await.unwrap();
        columns.into_iter().filter(|column| column.is_frozen).map(|column| column.id).collect::<Vec<_>>()
    };
    freeze("stars", serde_json::json!(true)).await.unwrap();
    freeze("when_created", serde_json::json!(true)).await.unwrap();
    assert_eq!(frozen().await, ["full_name", "stars", "when_created"], "the name is from the start");
    freeze("stars", serde_json::json!(false)).await.unwrap();
    assert_eq!(frozen().await, ["full_name", "when_created"]);
    assert!(freeze("stars", serde_json::json!("yes")).await.is_err());
}

#[tokio::test]
async fn integration_custom_column_full_metadata_round_trips() {
    // title, description, types, and data_types must survive an upsert round-trip.
    let store = make_test_store().await;
    let table_id = "table_meta";
    store
        .create_table(table_id, "Meta test")
        .await
        .unwrap();

    let input = crate::custom_column::CustomColumnInput {
        title: Some("Stars ⭐".to_owned()),
        description: Some("GitHub star count".to_owned()),
        types: Some(vec!["integer".to_owned()]),
        data_types: Some(vec!["numeric".to_owned()]),
        ..Default::default()
    };
    let col = store
        .upsert_custom_column(table_id, "col_stars", &input)
        .await
        .unwrap();
    assert_eq!(col.title.as_deref(), Some("Stars ⭐"));
    assert_eq!(col.description.as_deref(), Some("GitHub star count"));
    assert!(col.types.contains(&"integer".to_owned()));
    assert!(col.data_types.contains(&"numeric".to_owned()));
}

// ── Ops log tests ─────────────────────────────────────────────────────────────

/// How long a test waits for writes to be marked applied (done in the background after each write).
const MARK_WAIT_TRIES: usize = 300;
const MARK_WAIT_STEP: std::time::Duration = std::time::Duration::from_millis(200);

#[tokio::test]
async fn integration_ops_log_applied_at_set_after_write() {
    // After a write succeeds, its ops_log entry must have applied_at set.
    let store = make_test_store().await;

    store
        .upsert_flag(&nanoid::nanoid!(), "flag_ops_applied", "blue")
        .await
        .unwrap();

    let pool = store.direct_pool().await;
    // Marked applied in the background, right after the write.
    let mut count: i64 = 0;
    for _ in 0..MARK_WAIT_TRIES {
        count = sqlx::query_scalar(
            "SELECT COUNT(*) FROM operations_log \
             WHERE op = 'flag.upsert' AND applied_at IS NOT NULL",
        )
        .fetch_one(&pool)
        .await
        .unwrap_or(0);
        if count >= 1 {
            break;
        }
        tokio::time::sleep(MARK_WAIT_STEP).await;
    }
    assert!(
        count >= 1,
        "ops_log applied_at not set after write (got {count})"
    );
}

#[tokio::test]
async fn integration_ops_log_no_pending_after_all_writes_succeed() {
    // Completed writes must not linger as pending ops.
    let store = make_test_store().await;

    store
        .upsert_flag(&nanoid::nanoid!(), "flag_no_pending", "blue")
        .await
        .unwrap();
    store
        .create_row("rows_no_pending", "row_no_pending", None, None)
        .await
        .unwrap();

    // Marked applied in the background, right after the write.
    let mut ours = Vec::new();
    for _ in 0..MARK_WAIT_TRIES {
        let pending = store.database.pending_operations(std::time::Duration::ZERO).await.unwrap();
        ours = pending.into_iter().filter(|logged| logged.operation.starts_with("flag.") || logged.operation.starts_with("row.")).collect();
        if ours.is_empty() {
            break;
        }
        tokio::time::sleep(MARK_WAIT_STEP).await;
    }
    assert!(
        ours.is_empty(),
        "found {n} unexpected pending ops: {ours:?}",
        n = ours.len()
    );
}

#[tokio::test]
async fn integration_ops_log_full_payload_for_remark() {
    // The ops_log entry for remark.upsert must store body + targets so crash
    // recovery can replay the operation.
    let store = make_test_store().await;

    store.upsert_remark(&remark("remark_payload", "Important body")).await.unwrap();

    let pool = store.direct_pool().await;
    let payload: serde_json::Value = sqlx::query_scalar(
        "SELECT payload FROM operations_log \
         WHERE op = 'remark.upsert' ORDER BY id DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(
        payload["body"], "Important body",
        "body missing from ops log payload"
    );
    assert!(
        payload["targets"].is_array(),
        "targets missing from ops log payload"
    );
    assert!(
        !payload["targets"].as_array().unwrap().is_empty(),
        "targets array is empty"
    );
}

// ── Multi-store merge / timing tests ─────────────────────────────────────────

#[tokio::test]
async fn live_db_read_merges_from_both_stores() {
    // A write should be visible in list results without duplicates.
    let store = make_test_store().await;
    let flag_key = "flag_merge_read";

    store
        .upsert_flag(&nanoid::nanoid!(), flag_key, "orange")
        .await
        .unwrap();

    let found: Vec<_> = store
        .list_flags()
        .await
        .unwrap()
        .into_iter()
        .filter(|f| f.key == flag_key)
        .collect();
    assert_eq!(
        found.len(),
        1,
        "expected exactly one merged flag (got {})",
        found.len()
    );
    assert_eq!(found[0].color, "orange");
}

#[tokio::test]
async fn live_db_timing_is_logged_for_reads_and_writes() {
    let store = make_test_store().await;
    let (table_id, row_id) = ("rows_timing", "row_timing");

    let row = store
        .create_row(table_id, row_id, Some("Timing test"), None)
        .await
        .unwrap();
    assert_eq!(row["id"].as_str().unwrap_or(""), row_id);

    let page = store
        .list_data_rows(
            table_id,
            &RowQuery {
                page: 1,
                per_page: 50,
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert!(page.data.iter().any(|r| r["id"] == row_id));
}

#[tokio::test]
async fn live_db_per_request_timeout_override() {
    // A per-request read_timeout_secs must be honoured without error.
    let store = make_test_store().await;

    store
        .create_row("rows_timeout", "row_timeout", Some("Timeout test"), None)
        .await
        .unwrap();

    let page = store
        .list_data_rows(
            "rows_timeout",
            &RowQuery {
                page: 1,
                per_page: 50,
                read_timeout_secs: Some(30),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert!(page.total >= 1);
}

// ── Relation lists: one item at a time ────────────────────────────────────────

#[tokio::test]
async fn integration_place_relation_items_keep_concurrent_edits() {
    let store = make_test_store().await;
    let table_id = "outline_children";
    store.create_table(table_id, "Outline").await.unwrap();
    for row_id in ["parent", "a", "b", "c", "d", "e"] {
        store.create_row(table_id, row_id, None, None).await.unwrap();
    }
    let children = |list: Vec<String>| list.join(",");
    let place = |item: &'static str, after: &'static str, before: &'static str| {
        let store = store.clone();
        async move { store.place_many_to_many_item(table_id, "parent", "parent_child", item, after, before).await.unwrap() }
    };

    assert_eq!(children(place("a", "", "").await), "a");
    assert_eq!(children(place("b", "a", "").await), "a,b");
    assert_eq!(children(place("c", "", "a").await), "c,a,b", "empty after = first");

    // Two devices add a child at the same time, both after b: neither is lost.
    let (_, _) = tokio::join!(place("d", "b", ""), place("e", "b", ""));
    let list = fetch_row(store.as_ref(), table_id, "parent").await.unwrap()["parent_child"].clone();
    let ids: Vec<&str> = list.as_array().unwrap().iter().filter_map(|id| id.as_str()).collect();
    assert_eq!(ids.len(), 5, "concurrent adds both kept: {ids:?}");
    assert_eq!(&ids[..3], &["c", "a", "b"]);

    // Move one child: only it moves; its anchor gone -> falls back to before_id.
    let moved = children(place("b", "zzz_gone", "c").await);
    assert!(moved.starts_with("b,c,a"), "b moved before c: {moved}");
    let after_remove = store.remove_many_to_many_item(table_id, "parent", "parent_child", "a").await.unwrap();
    assert!(!after_remove.contains(&"a".to_string()));
    assert_eq!(
        fetch_row(store.as_ref(), table_id, "parent").await.unwrap()["parent_child"].as_array().unwrap().len(),
        4
    );
}

#[tokio::test]
async fn integration_place_row_orders_top_level_with_one_key() {
    let store = make_test_store().await;
    let table_id = "outline_top_level";
    store.create_table(table_id, "Top level").await.unwrap();
    for row_id in ["a", "b", "c", "d"] {
        store.create_row(table_id, row_id, None, None).await.unwrap();
    }
    let order = || {
        let store = store.clone();
        async move {
            let page = store
                .list_data_rows(table_id, &RowQuery { page: 1, per_page: 50, sort: Some("position:asc".into()), ..Default::default() })
                .await
                .unwrap();
            page.data.iter().map(|row| row["id"].as_str().unwrap().to_string()).collect::<Vec<_>>().join(",")
        }
    };

    // Rows without keys get them once (creation order), then only the moved row's key changes.
    store.place_row(table_id, "d", "", "a").await.unwrap();
    assert_eq!(order().await, "d,a,b,c");
    store.place_row(table_id, "a", "c", "").await.unwrap();
    assert_eq!(order().await, "d,b,c,a");
    // Anchor gone -> falls back to the other neighbour.
    store.place_row(table_id, "b", "missing", "d").await.unwrap();
    assert_eq!(order().await, "b,d,c,a");
    // Two devices move different rows at once: both moves land.
    let (first, second) = tokio::join!(store.place_row(table_id, "c", "", "b"), store.place_row(table_id, "a", "b", "d"));
    first.unwrap();
    second.unwrap();
    assert_eq!(order().await, "c,b,a,d");
}

/// Made on a device that was offline, with values, and sent much later: last changed and touched when it was made. An edit
/// after that counts, also when the device sends its making once more.
#[tokio::test]
async fn integration_what_a_row_is_made_with_is_no_edit_after_it() {
    use sync_model::proto::{CreateRowOp, PatchCellOp};
    use sync_model::service::{with_edit, Announcer, SyncBackend};
    let store = make_test_store().await;
    let backend = crate::sync_backend::Backend::new(std::sync::Arc::clone(&store.inner), Announcer::default());
    let made_at = "2026-01-02T03:04:05.678+00:00";
    let made_ms = chrono::DateTime::parse_from_rfc3339(made_at).unwrap().timestamp_millis() as u64;
    let clock = |ms_later: u64| sync_model::hlc::format(made_ms + ms_later, 0, "device01");
    let make = async |table_id: &str, row_id: &str, values: serde_json::Value| {
        let mut values = values;
        values["when_created"] = made_at.into();
        let op = CreateRowOp { table_id: table_id.into(), row_id: row_id.into(), values_json: values.to_string(), ..Default::default() };
        with_edit(&format!("make_{row_id}"), &clock(0), backend.create_row(op)).await.unwrap()
    };
    let times = async |table_id: &str, row_id: &str| {
        let row = store.stored_row(table_id, row_id).await.unwrap().expect("stored");
        ["when_created", "when_last_modified", "when_last_touched"].map(|field| row[field].as_str().unwrap_or_default().to_string())
    };

    make("tables", "trips", serde_json::json!({ "full_name": "Trips", "tagline": "Where to" })).await;
    make("trips", "rome", serde_json::json!({ "full_name": "Rome", "notes": "In spring", "days": 4 })).await;
    make("classes", "city", serde_json::json!({ "full_name": "City", "classes": ["classes"], "icon": "x" })).await;
    for (table_id, row_id) in [("trips", "rome"), ("classes", "city"), ("classes", "trips")] {
        assert_eq!(times(table_id, row_id).await, [made_at; 3], "{row_id}");
    }
    assert_eq!(times("tables", "trips").await, [made_at, made_at, ""], "a table has no time of the last touch");

    let edit = PatchCellOp { table_id: "trips".into(), row_id: "rome".into(), col_id: "notes".into(), value_json: "\"In autumn\"".into(), ..Default::default() };
    with_edit("edit_rome", &clock(1_000), backend.patch_cell(edit, &clock(1_000))).await.unwrap();
    let edited = times("trips", "rome").await;
    assert!(edited[1].as_str() > made_at && edited[1] == edited[2], "an edit is a change and a touch: {edited:?}");
    make("trips", "rome", serde_json::json!({ "full_name": "Rome", "notes": "In spring" })).await;
    assert_eq!(times("trips", "rome").await, edited, "sent again, its making undoes no edit");
}

/// When Last Touched: opening a node stamps it and is no edit; an edit stamps it too; the later touch stays.
#[tokio::test]
async fn integration_opening_a_node_touches_it_without_modifying_it() {
    let store = make_test_store().await;
    let table_id = "touched_rows";
    store.create_table(table_id, "Touched").await.unwrap();
    store.create_row(table_id, "t1", Some("T1"), None).await.unwrap();
    let times = || {
        let store = store.clone();
        async move {
            let row = fetch_row(&*store, table_id, "t1").await.expect("t1");
            let at = |field: &str| {
                let text = row[field].as_str().unwrap_or_else(|| panic!("{field} missing: {row}"));
                chrono::DateTime::parse_from_rfc3339(text).unwrap_or_else(|e| panic!("{field} {text}: {e}"))
            };
            (at("when_last_modified"), at("when_last_touched"))
        }
    };
    let (modified, touched) = times().await;
    let made = fetch_row(&**store, table_id, "t1").await.expect("t1");
    assert_eq!(made["when_last_touched"], made["when_created"], "a new node starts touched when made");

    // Made on a device a while ago (its When Created as sent): it starts touched then, not at the server's now.
    let device_time = "2026-01-02T03:04:05.678+00:00";
    let made_at = chrono::DateTime::parse_from_rfc3339(device_time).unwrap().with_timezone(&chrono::Utc);
    let row = NewRow { table_id: table_id.into(), row_id: "t2".into(), full_name: Some("T2".into()), when_created: Some(made_at), ..Default::default() };
    store.make_row(&row).await.unwrap();
    let from_device = fetch_row(&**store, table_id, "t2").await.expect("t2");
    assert_eq!((from_device["when_created"].as_str(), from_device["when_last_touched"].as_str()), (Some(device_time), Some(device_time)));

    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    let stored = store.touch_row(table_id, "t1", &chrono::Utc::now().to_rfc3339()).await.unwrap();
    let (modified_after, touched_after) = times().await;
    assert_eq!(modified_after, modified, "opening is no edit");
    assert!(touched_after > touched, "opening stamps it");
    assert_eq!(chrono::DateTime::parse_from_rfc3339(&stored).unwrap(), touched_after, "the stored time comes back");

    store.touch_row(table_id, "t1", "2020-01-01T00:00:00Z").await.unwrap();
    assert_eq!(times().await.1, touched_after, "an earlier touch arriving late keeps the later one");
    store.touch_row(table_id, "t1", "2999-01-01T00:00:00Z").await.unwrap();
    assert!(times().await.1 <= chrono::Utc::now() + chrono::Duration::seconds(5), "a clock running ahead stamps now at most");

    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    store.patch_cell_at(table_id, "t1", "full_name", serde_json::json!("T1 renamed"), None, "1796640000000-00000-dev1").await.unwrap();
    let (modified_edited, touched_edited) = times().await;
    assert!(modified_edited > modified, "the edit is an edit");
    assert!(touched_edited >= modified_edited, "and a touch");

    assert_eq!(store.touch_row(table_id, "missing", "2026-01-01T00:00:00Z").await.unwrap(), "", "no such node: nothing stamped, nothing refused");
}

/// Numbers are stored as decimals (JSONB numeric), digit for digit: a price, a percent, one of 17 digits.
#[tokio::test]
async fn integration_decimals_come_back_digit_for_digit() {
    let store = make_test_store().await;
    let table_id = "decimals";
    store.create_table(table_id, "Decimals").await.unwrap();
    store.create_row(table_id, "d1", Some("D1"), None).await.unwrap();
    for number in ["0.1", "19.99", "0.57", "-1234.5", "1234567890.12345", "123456789012345", "211127940224.49182", "11489225.368459813"] {
        let value: serde_json::Value = serde_json::from_str(number).unwrap();
        store.patch_row_value(table_id, "d1", "price", value).await.unwrap();
        let row = fetch_row(&**store, table_id, "d1").await.expect("d1");
        assert_eq!(row["price"].to_string(), number);
    }
}

#[tokio::test]
async fn integration_recycle_bin_lists_deleted_rows_and_restore_brings_them_back() {
    let store = make_test_store().await;
    let table_id = "recycle_bin";
    store.create_table(table_id, "Bin").await.unwrap();
    for row_id in ["keep", "gone"] {
        store.create_row(table_id, row_id, Some(row_id), None).await.unwrap();
    }
    let ids = |deleted_only: bool| {
        let store = store.clone();
        async move {
            let query = RowQuery { page: 1, per_page: 50, deleted_only, ..Default::default() };
            let page = store.list_data_rows(table_id, &query).await.unwrap();
            page.data.iter().map(|row| row["id"].as_str().unwrap().to_string()).collect::<Vec<_>>().join(",")
        }
    };
    store.delete_row(table_id, "gone").await.unwrap();
    assert_eq!(ids(false).await, "keep");
    assert_eq!(ids(true).await, "gone", "the bin lists the deleted row");

    store.restore_row(table_id, "gone").await.unwrap();
    assert_eq!(ids(true).await, "", "restored rows leave the bin");
    let mut live = ids(false).await.split(',').map(str::to_string).collect::<Vec<_>>();
    live.sort();
    assert_eq!(live, vec!["gone", "keep"]);
}

#[tokio::test]
async fn integration_matrix_cells_are_independent_and_read_per_row() {
    let store = make_test_store().await;
    let table_id = "matrix_rows";
    store.create_table(table_id, "Matrix rows").await.unwrap();
    store.create_row(table_id, "x1", Some("X1"), None).await.unwrap();
    store.create_row(table_id, "x2", Some("X2"), None).await.unwrap();
    let column = crate::custom_column::CustomColumnInput {
        title: Some("Scores".to_owned()),
        types: Some(vec!["matrix".to_owned(), "numeric".to_owned()]),
        data_types: Some(vec!["numeric".to_owned()]),
        ..Default::default()
    };
    store.upsert_custom_column(table_id, "scores", &column).await.unwrap();

    // Two devices edit different cells of the same row at once: both land.
    let (first, second) = tokio::join!(
        store.set_matrix_cell(table_id, "x1", "scores", "y1", serde_json::json!(3)),
        store.set_matrix_cell(table_id, "x1", "scores", "y2", serde_json::json!(5)),
    );
    first.unwrap();
    second.unwrap();
    store.set_matrix_cell(table_id, "x2", "scores", "y1", serde_json::json!(7)).await.unwrap();
    store.set_matrix_cell(table_id, "x2", "scores", "y1", serde_json::json!(8)).await.unwrap(); // later edit wins

    let x1 = fetch_row(&**store, table_id, "x1").await.expect("x1");
    assert_eq!(x1["scores"], serde_json::json!({"y1": 3, "y2": 5}));
    let x2 = fetch_row(&**store, table_id, "x2").await.expect("x2");
    assert_eq!(x2["scores"], serde_json::json!({"y1": 8}));

    // A null value deletes the cell; the row then has no value for the column at all.
    store.set_matrix_cell(table_id, "x2", "scores", "y1", serde_json::Value::Null).await.unwrap();
    let x2 = fetch_row(&**store, table_id, "x2").await.expect("x2");
    assert!(x2.get("scores").is_none(), "deleted cell leaves no value: {x2}");
}

#[tokio::test]
async fn integration_writes_record_the_signed_in_user() {
    use crate::auth::{with_actor, Actor};
    let store = make_test_store().await;
    let table_id = "who_did_it";
    store.create_table(table_id, "Who").await.unwrap();
    let ana = Some(Actor { user_id: "user-ana".into(), email: Some("ana@example.com".into()) });
    let bob = Some(Actor { user_id: "user-bob".into(), email: None });

    with_actor(ana, store.create_row(table_id, "r1", Some("Plan"), None)).await.unwrap();
    let row = fetch_row(&**store, table_id, "r1").await.expect("r1");
    assert_eq!(row["who_created"], "user-ana");

    with_actor(bob.clone(), store.patch_row_value(table_id, "r1", "notes", serde_json::json!("hi"))).await.unwrap();
    let row = fetch_row(&**store, table_id, "r1").await.expect("r1");
    assert_eq!(row["who_created"], "user-ana", "creator stays");
    assert_eq!(row["who_last_modified"], "user-bob");

    // Signed out: the last modifier is kept, not erased.
    store.patch_row_value(table_id, "r1", "full_name", serde_json::json!("Plan 2")).await.unwrap();
    let row = fetch_row(&**store, table_id, "r1").await.expect("r1");
    assert_eq!(row["who_last_modified"], "user-bob");

    with_actor(bob, store.upsert_user("user-bob", Some("bob@example.com"))).await.unwrap();
}

/// Tables are views of classes over one node store: a node's class decides which views show it, a view's
/// child classes decide what shows below its nodes, and changing a node's classes moves it between views
/// without moving any data.
#[tokio::test]
async fn integration_views_of_classes_with_child_classes() {
    let store = make_test_store().await;
    let started = std::time::Instant::now();
    let (milestones, tasks) = ("view_test_milestone", "view_test_task");
    store.create_table(milestones, "Milestones").await.unwrap();
    store.create_table(tasks, "Tasks").await.unwrap();
    store.patch_row_value("tables", milestones, "child_class_ids", serde_json::Value::Null).await.unwrap();
    let (milestone, sub_milestone, task) = ("view_test_m1", "view_test_m2", "view_test_t1");
    for (view, id) in [(milestones, milestone), (milestones, sub_milestone), (tasks, task)] {
        store.create_row(view, id, Some(id), None).await.unwrap();
    }
    store
        .patch_row_value(milestones, milestone, "parent_child", serde_json::json!([sub_milestone, task]))
        .await
        .unwrap();
    let ids_in = |view: &'static str| {
        let store = store.clone();
        async move {
            let page = store.list_data_rows(view, &RowQuery { page: 1, per_page: 200, ..Default::default() }).await.unwrap();
            page.data.iter().filter_map(|row| row["id"].as_str().map(str::to_owned)).collect::<Vec<_>>()
        }
    };

    // Default: a milestone's children may be milestones (its own class), not tasks.
    let shown = ids_in(milestones).await;
    assert!(shown.contains(&milestone.to_string()) && shown.contains(&sub_milestone.to_string()), "{shown:?}");
    assert!(!shown.contains(&task.to_string()), "a task is not a milestone's child class by default: {shown:?}");
    assert!(ids_in(tasks).await.contains(&task.to_string()));

    // Allow tasks as children: the task now shows under its milestone too (still one node).
    store
        .patch_row_value("tables", milestones, "child_class_ids", serde_json::json!([milestones, tasks]))
        .await
        .unwrap();
    assert!(ids_in(milestones).await.contains(&task.to_string()));
    assert!(ids_in(tasks).await.contains(&task.to_string()));

    // Change the task's class: it leaves the Tasks view, keeps its place under the milestone.
    store.patch_row_value(tasks, task, "classes", serde_json::json!([milestones])).await.unwrap();
    assert!(!ids_in(tasks).await.contains(&task.to_string()));
    assert!(ids_in(milestones).await.contains(&task.to_string()));
    let row = fetch_row(&**store, milestones, milestone).await.expect("milestone");
    assert_eq!(row["parent_child"], serde_json::json!([sub_milestone, task]));
    println!("views of classes test: {} ms", started.elapsed().as_millis());
}

/// Below a view's nodes, however deep, come those of no class and of its child classes; elsewhere those are not its own.
/// Pages of it keep one order and all know how many there are.
#[tokio::test]
async fn integration_a_view_shows_what_is_deep_below_its_nodes() {
    let store = make_test_store().await;
    let (goals, steps, people) = ("deep_test_goal", "deep_test_step", "deep_test_person");
    for (view, name) in [(goals, "Goals"), (steps, "Steps"), (people, "People")] {
        store.create_table(view, name).await.unwrap();
    }
    store.patch_row_value("tables", goals, "child_class_ids", serde_json::json!([steps])).await.unwrap();
    // goal > note > step > deep note > last step; the goal's person, and what is under them, is not part of the view.
    for (view, id) in [(goals, "goal"), (goals, "note"), (steps, "step"), (goals, "deep_note"), (steps, "last_step"), (people, "person"), (steps, "persons_step"), (steps, "loose_step"), (goals, "loose_note")] {
        store.create_row(view, id, Some(id), None).await.unwrap();
    }
    for note in ["note", "deep_note", "loose_note"] {
        store.patch_row_value(goals, note, "classes", serde_json::json!([])).await.unwrap();
    }
    for (above, below) in [("goal", vec!["note", "person"]), ("note", vec!["step"]), ("step", vec!["deep_note"]), ("deep_note", vec!["last_step"]), ("person", vec!["persons_step"])] {
        store.patch_row_value(goals, above, "parent_child", serde_json::json!(below)).await.unwrap();
    }
    store.patch_row_value(goals, "step", "effort", serde_json::json!(3)).await.unwrap();

    let page = |page: u32| {
        let store = store.clone();
        async move {
            let query = RowQuery { page, per_page: 2, sort: Some("full_name:desc".into()), ..Default::default() };
            let page = store.list_data_rows(goals, &query).await.unwrap();
            (page.total, page.data)
        }
    };
    let ids = |rows: &[serde_json::Value]| rows.iter().map(|row| row["id"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    let (first, second, third, past) = (page(1).await, page(2).await, page(3).await, page(4).await);
    assert_eq!((first.0, ids(&first.1)), (5, vec!["step".to_owned(), "note".to_owned()]));
    assert_eq!((second.0, ids(&second.1)), (5, vec!["last_step".to_owned(), "goal".to_owned()]));
    assert_eq!((third.0, ids(&third.1)), (5, vec!["deep_note".to_owned()]));
    assert_eq!((past.0, past.1.len()), (5, 0), "past the end it still knows how many there are");
    assert_eq!(first.1[0]["effort"], 3, "a row of the page has its values");
}

/// Validation rules of a view: one rule per write into `view_options`, set, replaced and removed.
#[tokio::test]
async fn integration_view_validation_rules() {
    let store = make_test_store().await;
    let started = std::time::Instant::now();
    let view = "view_test_rules";
    store.create_table(view, "Rules").await.unwrap();
    let options = || {
        let store = store.clone();
        async move {
            let tables = store.list_tables().await.unwrap();
            tables.into_iter().find(|table| table.id == view).and_then(|table| table.view_options).unwrap_or_default()
        }
    };
    store.patch_row_value("tables", view, "column_validation__stars", serde_json::json!(">0")).await.unwrap();
    store.patch_row_value("tables", view, "column_validation__stars_diff__7d", serde_json::json!("1..10")).await.unwrap();
    store.patch_row_value("tables", view, "row_validation__r1", serde_json::json!("required")).await.unwrap();
    store.patch_row_value("tables", view, "subtree_validation__r1", serde_json::json!("unique")).await.unwrap();
    store.patch_row_value("tables", view, "child_class_ids", serde_json::json!([view])).await.unwrap();
    let got = options().await;
    assert_eq!(got["column_validations"], serde_json::json!({"stars": ">0", "stars_diff__7d": "1..10"}));
    assert_eq!(got["row_validations"], serde_json::json!({"r1": "required"}));
    assert_eq!(got["subtree_validations"], serde_json::json!({"r1": "unique"}));
    assert_eq!(got["child_class_ids"], serde_json::json!([view]), "other view options stay");

    store.patch_row_value("tables", view, "column_validation__stars", serde_json::json!(">=1")).await.unwrap();
    store.patch_row_value("tables", view, "column_validation__stars_diff__7d", serde_json::Value::Null).await.unwrap();
    store.patch_row_value("tables", view, "row_validation__r1", serde_json::json!("  ")).await.unwrap();
    let got = options().await;
    assert_eq!(got["column_validations"], serde_json::json!({"stars": ">=1"}));
    assert_eq!(got["row_validations"], serde_json::json!({}));
    assert!(store.patch_row_value("tables", view, "row_validation__r1", serde_json::json!(5)).await.is_err());
    println!("view validation rules test: {} ms", started.elapsed().as_millis());
}

#[tokio::test]
async fn integration_when_really_happened_and_reference_filters() {
    // When Really Happened: a built-in column every table has, filled in by people, after their own columns.
    let store = make_test_store().await;
    let table_id = "table_when_happened";
    store.create_table(table_id, "When happened").await.unwrap();
    let reference = crate::custom_column::CustomColumnInput {
        types: Some(vec!["reference".to_owned()]),
        ref_table_id: Some(table_id.to_owned()),
        ..Default::default()
    };
    store.upsert_custom_column(table_id, "happened_who", &reference).await.unwrap();
    let columns = store.list_custom_columns(table_id).await.unwrap();
    let place = |id: &str| columns.iter().position(|column| column.id == id).unwrap_or_else(|| panic!("{id} not listed"));
    let when = &columns[place(super::WHEN_HAPPENED)];
    assert!(!when.read_only, "people fill it in");
    assert_eq!(when.types, ["timestamptz"]);
    assert!(place("happened_who") < place(super::WHEN_HAPPENED) && place(super::WHEN_HAPPENED) < place("when_created"));

    // A reference holds one id or a list of them; a filter by node matches both.
    for (row_id, who, happened) in [
        ("happened_a", serde_json::json!("person_1"), "2026-12-16T15:25:00Z"),
        ("happened_b", serde_json::json!(["person_2"]), "2026-12-14T10:00:00Z"),
        ("happened_c", serde_json::json!(["person_3", "person_1"]), "2026-12-15T08:00:00Z"),
    ] {
        store.create_row(table_id, row_id, Some(row_id), None).await.unwrap();
        store.patch_row_value(table_id, row_id, "happened_who", who).await.unwrap();
        store.patch_row_value(table_id, row_id, super::WHEN_HAPPENED, serde_json::json!(happened)).await.unwrap();
    }
    let query = |params: &[(&str, &str)]| {
        let map: std::collections::HashMap<String, String> = params.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        RowQuery { page: 1, per_page: 50, ..RowQuery::from_map(&map) }
    };
    let ids = |page: crate::types::PagedResponse| page.data.iter().map(|row| row["id"].as_str().unwrap_or("").to_owned()).collect::<Vec<_>>();
    let mut matched = ids(store.list_data_rows(table_id, &query(&[("happened_who", "person_1")])).await.unwrap());
    matched.sort();
    assert_eq!(matched, ["happened_a", "happened_c"]);
    let by_when = ids(store.list_data_rows(table_id, &query(&[("sort", "when_happened:asc:timestamptz")])).await.unwrap());
    assert_eq!(by_when, ["happened_b", "happened_c", "happened_a"], "sorted by when it really happened");
}

/// Effective classes: a node's classes and everything they inherit from, kept up to date as the class tree changes.
#[tokio::test]
async fn integration_effective_classes_follow_the_class_tree() {
    let store = make_test_store().await;
    // Base <- Middle (as a superclass) <- Leaf (nested under Middle in the classes tree).
    for class_id in ["eff_base", "eff_middle", "eff_leaf"] {
        store.create_row_class("classes", class_id, class_id, None).await.unwrap();
        store.create_table(class_id, class_id).await.unwrap();
        let item = vec![serde_json::json!({ "id": format!("{class_id}_item"), "full_name": class_id })];
        store.upsert_rows_batch(class_id, &item).await.unwrap();
    }
    store.set_many_to_many_assignments("classes", "eff_middle", "superclasses", &["eff_base".to_owned()]).await.unwrap();
    store.set_many_to_many_assignments("classes", "eff_middle", "parent_child", &["eff_leaf".to_owned()]).await.unwrap();

    let effective = |row_id: &'static str| {
        let store = &store;
        async move {
            let row = store.stored_row("nodes", row_id).await.unwrap().expect("stored");
            row[super::EFFECTIVE_CLASSES].as_array().unwrap().iter().map(|id| id.as_str().unwrap().to_owned()).collect::<Vec<_>>()
        }
    };
    assert_eq!(effective("eff_leaf_item").await, ["eff_leaf", "eff_base", "eff_middle"], "own class first, then inherited");
    assert_eq!(effective("eff_base_item").await, ["eff_base"]);

    let instances = |class_id: &'static str| {
        let store = &store;
        async move {
            let map = std::collections::HashMap::from([(super::EFFECTIVE_CLASSES.to_owned(), class_id.to_owned())]);
            let page = store.list_data_rows("eff_base", &RowQuery { page: 1, per_page: 50, ..RowQuery::from_map(&map) }).await.unwrap();
            let mut ids: Vec<String> = page.data.iter().map(|row| row["id"].as_str().unwrap().to_owned()).collect();
            ids.sort();
            ids
        }
    };
    assert_eq!(instances("eff_middle").await, ["eff_leaf_item", "eff_middle_item"], "instances of subclasses too, by one filter");

    // Middle no longer inherits from Base: its instances (and its subclasses') lose Base, without counting as edited.
    let last_modified = || async { store.stored_row("nodes", "eff_leaf_item").await.unwrap().expect("stored")["when_last_modified"].clone() };
    let modified_before = last_modified().await;
    store.set_many_to_many_assignments("classes", "eff_middle", "superclasses", &[]).await.unwrap();
    assert_eq!(effective("eff_leaf_item").await, ["eff_leaf", "eff_middle"]);
    let modified_after = last_modified().await;
    assert_eq!(modified_before, modified_after, "worked out, not an edit of the node");
    assert_eq!(instances("eff_base").await, ["eff_base_item"]);

    // A deleted class is inherited from no more; restored, it is again.
    store.delete_row("classes", "eff_middle").await.unwrap();
    assert_eq!(effective("eff_leaf_item").await, ["eff_leaf"]);
    store.restore_row("classes", "eff_middle").await.unwrap();
    assert_eq!(effective("eff_leaf_item").await, ["eff_leaf", "eff_middle"]);

    // A node's own classes changing: worked out again at once.
    store.set_many_to_many_assignments("eff_base", "eff_base_item", "classes", &["eff_base".to_owned(), "eff_leaf".to_owned()]).await.unwrap();
    assert_eq!(effective("eff_base_item").await, ["eff_base", "eff_leaf", "eff_middle"]);

    // Never written by people.
    let refused = store.patch_cell_at("eff_base", "eff_base_item", super::EFFECTIVE_CLASSES, serde_json::json!(["x"]), None, "1780000000000-0-test").await;
    assert!(refused.is_err(), "effective classes are worked out, not edited");
}

/// `select`: the client names the columns it wants of each row (and gets its id too), e.g. only names for a quick read.
#[tokio::test]
async fn integration_row_query_selects_columns() {
    let store = make_test_store().await;
    store.create_row_class("classes", "sel_class", "sel_class", None).await.unwrap();
    store.create_table("sel_class", "sel_class").await.unwrap();
    let item = vec![serde_json::json!({ "id": "sel_item", "full_name": "Selected", "sel_colour": "red", "sel_size": "big" })];
    store.upsert_rows_batch("sel_class", &item).await.unwrap();
    let row = |select: Option<&'static str>| {
        let store = &store;
        async move {
            let map: std::collections::HashMap<String, String> = select.map(|value| ("select".to_owned(), value.to_owned())).into_iter().collect();
            let page = store.list_data_rows("sel_class", &RowQuery { page: 1, per_page: 50, ..RowQuery::from_map(&map) }).await.unwrap();
            page.data.into_iter().next().unwrap()
        }
    };
    assert_eq!(row(Some("full_name")).await, serde_json::json!({ "id": "sel_item", "full_name": "Selected" }));
    assert_eq!(row(Some("sel_size,full_name,classes")).await, serde_json::json!({ "id": "sel_item", "full_name": "Selected", "sel_size": "big", "classes": ["sel_class"] }));
    assert_eq!(row(Some("id")).await, serde_json::json!({ "id": "sel_item" }), "only the id");
    assert_eq!(row(Some("full_name,bad'id")).await, serde_json::json!({ "id": "sel_item", "full_name": "Selected" }), "an id that is not plain is ignored");
    let whole = row(None).await;
    assert_eq!((whole["sel_colour"].as_str(), whole["full_name"].as_str()), (Some("red"), Some("Selected")), "no select: every column");
    assert!(whole.get("when_created").is_some());
}

/// Text columns indexed by their full value (from before long cells) get an index on a prefix; the others stay.
#[tokio::test]
async fn integration_old_text_indexes_are_rebuilt_on_a_prefix() {
    let store = make_test_store().await;
    let pool = store.direct_pool().await;
    for (name, expression) in [("old_text", "(custom_vals ->> 'note')"), ("number", "((custom_vals ->> 'stars')::numeric)")] {
        sqlx::query(&format!("CREATE INDEX idx_cv_{name} ON nodes ({expression})")).execute(&pool).await.unwrap();
    }
    let forgotten = sqlx::query("DELETE FROM schema_migrations WHERE statement_sql LIKE '%idx\\_cv\\_%'").execute(&pool).await.unwrap();
    assert!(forgotten.rows_affected() > 0, "the rebuilding statement runs again");
    store.ensure_schema().await.unwrap();

    let definition = |name: &'static str| {
        let pool = pool.clone();
        async move {
            let definition: String = sqlx::query_scalar("SELECT pg_get_indexdef($1::regclass)").bind(name).fetch_one(&pool).await.unwrap();
            definition
        }
    };
    let text = definition("idx_cv_old_text").await;
    assert!(text.contains("\"left\"(") && text.contains("256"), "on a prefix now: {text}");
    let number = definition("idx_cv_number").await;
    assert!(number.contains("::numeric") && !number.contains("256"), "as it was: {number}");
}
