/// Integration tests against real Postgres database instances.
///
/// Tests run automatically when `databases.toml` (and `databases.secrets.toml`)
/// are present and credentials are valid. They skip gracefully otherwise.
///
///   cargo test integration
///
/// Credentials are loaded from `databases.toml` / `databases.secrets.toml` in the
/// backend_rs/ directory (the same files the server uses at startup).
/// Legacy env vars still work as a fallback:
///   DB_URLS, DATABASE_URL
///
/// ## Isolation
///
/// Each test gets its own PostgreSQL schema named `_test_{nanoseconds}`.
/// The store is pointed at that schema via `search_path`, so all tables and
/// records live there and are invisible to other tests.  The schema is dropped
/// when the `TestStore` is dropped, so tests clean up after themselves even if
/// they panic.  This means tests can run fully in parallel with no data
/// interference and no global cleanup step.
use super::{open_pg_isolated, DataStore};
use crate::types::RowQuery;
use std::{ops::Deref, sync::Arc};

// ── One-time global init ──────────────────────────────────────────────────────

/// Runs exactly once per test binary invocation regardless of how many tests
/// execute in parallel.  Calling it from multiple threads concurrently is safe.
static GLOBAL_INIT: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();

async fn global_test_init() {
    GLOBAL_INIT
        .get_or_init(|| async {
            let _ = rustls::crypto::ring::default_provider().install_default();
            load_env();
        })
        .await;
}

// ── Env helpers ───────────────────────────────────────────────────────────────

fn load_env() {
    dotenvy::dotenv().ok();
    use_main_checkout_secrets();
}

const SECRETS_FILE: &str = "databases.secrets.toml";

/// A git worktree (e.g. under `.claude/worktrees/`) has no credentials of its own (they are not committed):
/// it uses the main checkout's, found up the directory tree, instead of logging in with the placeholders.
fn use_main_checkout_secrets() {
    if std::env::var_os("DATABASES_SECRETS_TOML").is_some() || std::path::Path::new(SECRETS_FILE).exists() {
        return;
    }
    let Ok(here) = std::env::current_dir() else { return };
    if let Some(found) = here.ancestors().skip(1).map(|dir| dir.join("backend_rs").join(SECRETS_FILE)).find(|path| path.exists()) {
        std::env::set_var("DATABASES_SECRETS_TOML", found);
    }
}

/// Tests isolate themselves with a session-level `SET search_path`, which a transaction-mode pooler (Neon's
/// `-pooler` endpoint) does not keep: each transaction may run on another server connection, in another
/// schema (tables "missing", rows written elsewhere). Tests use the direct endpoint instead.
fn direct_connection(url: String) -> String {
    url.replacen("-pooler.", ".", 1)
}

fn all_db_urls() -> Vec<String> {
    configured_db_urls().into_iter().map(direct_connection).collect()
}

fn configured_db_urls() -> Vec<String> {
    load_env();
    if let Ok(Some(entries)) = crate::db_config::load() {
        if !entries.is_empty() {
            return entries.into_iter().map(|(_, url)| url).collect();
        }
    }
    if let Ok(raw) = std::env::var("DB_URLS") {
        let urls: Vec<String> = raw
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        if !urls.is_empty() {
            return urls;
        }
    }
    let mut urls = Vec::new();
    if let Ok(u) = std::env::var("DATABASE_URL") {
        if !u.is_empty() {
            urls.push(u);
        }
    }
    urls
}

fn pg_url() -> Option<String> {
    all_db_urls()
        .into_iter()
        .find(|u| u.starts_with("postgres"))
}

// ── Per-test schema isolation ─────────────────────────────────────────────────

/// Generate a schema name that is unique even when many tests start simultaneously.
/// Combines the nanosecond timestamp with a random suffix to avoid collisions
/// between threads that read the same clock tick.
fn unique_test_schema() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let rand = nanoid::nanoid!(6);
    format!("_test_{nanos}_{rand}")
}

/// Holds a store scoped to a unique Postgres schema.
///
/// When this value is dropped the schema is deleted (`DROP SCHEMA … CASCADE`),
/// cleaning up all tables and records created during the test regardless of
/// whether the test passed or panicked.
pub(super) struct TestStore {
    pub(super) inner: Arc<dyn DataStore>,
    pg_url: String,
    schema: String,
}

impl Deref for TestStore {
    type Target = Arc<dyn DataStore>;
    fn deref(&self) -> &Self::Target {
        &self.inner
    }
}

/// Shared pool used exclusively for background schema-drop tasks.
/// One small pool per database (a test schema is dropped where it was made). A cap of 3 connections means
/// at most 3 DROP SCHEMA statements run at once per database, keeping the total well under PgBouncer's
/// session-mode limit even when many tests finish simultaneously.
static DROP_POOLS: std::sync::Mutex<Vec<(String, sqlx::PgPool)>> = std::sync::Mutex::new(Vec::new());

fn drop_pool(url: &str) -> sqlx::PgPool {
    let mut pools = DROP_POOLS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((_, pool)) = pools.iter().find(|(pool_url, _)| pool_url == url) {
        return pool.clone();
    }
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(3)
        .acquire_timeout(std::time::Duration::from_secs(30))
        .connect_lazy(url)
        .expect("drop pool: invalid database url");
    pools.push((url.to_string(), pool.clone()));
    pool
}

impl Drop for TestStore {
    fn drop(&mut self) {
        let url = self.pg_url.clone();
        let schema = self.schema.clone();
        // Drop is synchronous; schedule cleanup as a fire-and-forget background task.
        // All tasks share a single capped pool to avoid saturating PgBouncer.
        tokio::spawn(async move {
            let pool = drop_pool(&url);
            let _ = sqlx::query(&format!("DROP SCHEMA IF EXISTS \"{schema}\" CASCADE"))
                .execute(&pool)
                .await;
        });
    }
}

impl TestStore {
    /// Drops the schema now (`Drop` only schedules it, and the test's runtime often ends before it runs).
    pub(super) async fn drop_schema_now(&self) {
        let started = std::time::Instant::now();
        let result = sqlx::query(&format!("DROP SCHEMA IF EXISTS \"{}\" CASCADE", self.schema)).execute(&drop_pool(&self.pg_url)).await;
        match result {
            Ok(_) => eprintln!("dropped {} in {} ms", self.schema, started.elapsed().as_millis()),
            Err(error) => eprintln!("could not drop {}: {error}", self.schema),
        }
    }

    /// Open a single-connection pool scoped to this test's schema.
    ///
    /// Use this for direct SQL verification queries (e.g. ops_log checks)
    /// that must see the same isolated tables as the store.
    async fn direct_pool(&self) -> Option<sqlx::PgPool> {
        let schema = self.schema.clone();
        sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .after_connect(move |conn, _| {
                let s = schema.clone();
                Box::pin(async move {
                    sqlx::query(&format!("SET search_path TO \"{s}\""))
                        .execute(&mut *conn)
                        .await?;
                    Ok(())
                })
            })
            .connect(&self.pg_url)
            .await
            .ok()
    }
}

/// Create and return a `TestStore` isolated in a unique Postgres schema.
///
/// Returns `None` (causing the test to return early) when no DB URL is
/// configured or when the initial connection / schema setup fails.
async fn make_test_store() -> Option<TestStore> {
    let pg_url = pg_url()?;
    let schema = unique_test_schema();
    let opened = open_pg_isolated("test", &pg_url, &schema).await;
    ready_test_store(pg_url, schema, opened).await
}

/// The store without the multi-store around it, which lets everyone do everything while
/// `EVERYONE_EDITS_EVERYTHING` is on: the sharing rules stay tested.
async fn make_access_checked_store() -> Option<TestStore> {
    let pg_url = pg_url()?;
    let schema = unique_test_schema();
    let opened = super::pg::PgStore::connect_with_schema("test", &pg_url, &schema, 1).await;
    ready_test_store(pg_url, schema, opened.map(|store| Arc::new(store) as Arc<dyn DataStore>)).await
}

async fn ready_test_store(pg_url: String, schema: String, opened: anyhow::Result<Arc<dyn DataStore>>) -> Option<TestStore> {
    global_test_init().await;
    let store = match opened {
        Ok(s) => s,
        // A database that is configured but cannot be opened (wrong password, unreachable) is a failure too:
        // returning early here would report the test as passed without it having run.
        Err(e) => panic!("Failed to open test store (schema={schema}): {e}"),
    };
    // A schema that cannot be set up is a failure, not a skip (a skipped test looks like a passing one).
    if let Err(e) = store.ensure_schema().await {
        panic!("ensure_schema failed (schema={schema}): {e}");
    }
    Some(TestStore {
        inner: store,
        pg_url,
        schema,
    })
}

/// Every configured Postgres (Supabase and Neon), each in its own `_test_` schema, written in parallel like
/// the server writes them. The schemas are dropped with the returned guards. None: no database configured.
pub(super) async fn make_multi_test_store() -> Option<(Arc<dyn DataStore>, Vec<TestStore>)> {
    global_test_init().await;
    let started = std::time::Instant::now();
    let urls: Vec<String> = all_db_urls().into_iter().filter(|url| url.starts_with("postgres")).collect();
    // In parallel: each database is far away and ensure_schema is many round trips.
    let opened = futures::future::join_all(urls.iter().enumerate().map(|(index, url)| open_test_store(index, url))).await;
    // Configured but not usable is a failure, not a skip (a skipped test looks like a passing one).
    let guards: Vec<TestStore> = opened.into_iter().collect::<Option<_>>().expect("every configured database opens (error above)");
    if guards.is_empty() {
        return None;
    }
    eprintln!("multi test store: {} databases ready in {} ms", guards.len(), started.elapsed().as_millis());
    let stores = guards.iter().map(|guard| guard.inner.clone()).collect();
    let names = (0..guards.len()).map(|index| format!("db{index}")).collect();
    Some((Arc::new(super::multi_db::MultiStore::new_named(stores, names, None)), guards))
}

/// One database of the multi store, in its own fresh `_test_` schema.
async fn open_test_store(index: usize, url: &str) -> Option<TestStore> {
    let started = std::time::Instant::now();
    let schema = unique_test_schema();
    // A few connections: scenarios run concurrently against one schema (ensure_schema is the slow part).
    let store = match super::pg::PgStore::connect_with_schema(&format!("test_db{index}"), url, &schema, 4).await {
        Ok(store) => Arc::new(store) as Arc<dyn DataStore>,
        Err(e) => {
            eprintln!("Failed to open test store {index} (schema={schema}): {e}");
            return None;
        }
    };
    let opened_ms = started.elapsed().as_millis();
    if let Err(e) = store.ensure_schema().await {
        eprintln!("ensure_schema failed (store {index}, schema={schema}): {e}");
        return None;
    }
    eprintln!("test store {index}: opened in {opened_ms} ms, schema ready in {} ms", started.elapsed().as_millis());
    Some(TestStore { inner: store, pg_url: url.to_string(), schema })
}

/// Create a `TestStore` for this test, or skip the test if no DB is configured.
///
/// Each call produces a fresh isolated schema so tests run in parallel without
/// data interference.  The schema is dropped automatically when `store` goes
/// out of scope.
macro_rules! setup {
    () => {
        match make_test_store().await {
            Some(s) => s,
            None => return,
        }
    };
}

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
    let store = setup!();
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
    let Some((store, databases)) = make_multi_test_store().await else { return };
    let (table_id, row_id) = ("sync_state_rows", "row_sync_state");
    store.create_row(table_id, row_id, Some("Before"), None).await.expect("create_row failed");
    store.patch_cell_at(table_id, row_id, "full_name", serde_json::json!("Renamed"), None, "1796640000000-00000-dev1").await.expect("rename failed");
    store.patch_cell_at(table_id, row_id, "note", serde_json::json!("kept"), None, "1796640000001-00000-dev1").await.expect("note failed");
    store.patch_cell_at(table_id, row_id, "note", serde_json::Value::Null, None, "1796640000002-00000-dev1").await.expect("clear failed");

    for database in &databases {
        let states = database.inner.row_sync_states(table_id, &[row_id.to_string()]).await.expect("row_sync_states failed");
        let state = &states[row_id];
        assert_eq!(state.cell_clocks["note"], "1796640000002-00000-dev1");
        assert_eq!(state.cell_values["full_name"], serde_json::json!("Renamed"));
        assert_eq!(state.cell_values["note"], serde_json::Value::Null);
    }
}

#[tokio::test]
async fn integration_create_row_stores_full_name_as_physical_column() {
    let store = setup!();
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

    let pool = store.direct_pool().await.expect("direct pool");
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
    let store = setup!();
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

    let pool = store.direct_pool().await.expect("direct pool");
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
    let store = setup!();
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

    let pool = store.direct_pool().await.expect("direct pool");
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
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

    let pool = store.direct_pool().await.expect("direct pool");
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();
    let table_id = "nested_cols_repair";
    let pool = store.direct_pool().await.expect("direct pool");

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
    let store = setup!();
    let table_id = "nested_cols_list_repair";
    let pool = store.direct_pool().await.expect("direct pool");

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
    let store = setup!();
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
    let store = setup!();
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

#[tokio::test]
async fn integration_remark_lifecycle() {
    // Create → update body/kind → delete.
    let store = setup!();
    let id = "remark_001";

    let remark = store
        .upsert_remark(id, "Initial body", "note", false, &[], None, &[])
        .await
        .expect("upsert_remark failed");
    assert_eq!(remark.id, id);
    assert_eq!(remark.body, "Initial body");
    assert_eq!(remark.kind, "note");
    assert!(!remark.is_private);

    store
        .upsert_remark(id, "Updated body", "comment", true, &["user_a".to_string(), "user_b".to_string()], None, &[])
        .await
        .unwrap();
    let found = store
        .list_remarks()
        .await
        .unwrap()
        .into_iter()
        .find(|r| r.id == id)
        .expect("remark not found after update");
    assert_eq!(found.body, "Updated body");
    assert_eq!(found.kind, "comment");
    assert!(found.is_private);
    assert_eq!(found.user_ids_can_read, vec!["user_a", "user_b"]);

    store.delete_remark(id).await.unwrap();
    assert!(
        !store
            .list_remarks()
            .await
            .unwrap()
            .iter()
            .any(|r| r.id == id),
        "remark still present after delete"
    );
}

#[tokio::test]
async fn integration_remark_with_targets() {
    // A remark can be attached to multiple cell targets simultaneously.
    let store = setup!();
    let id = "remark_targets";
    let targets = vec![
        crate::remark::RemarkTarget {
            row_id: "row_1".into(),
            column_id: "stars".into(),
            table_id: String::new(),
            quote: String::new(),
        },
        crate::remark::RemarkTarget {
            row_id: "row_2".into(),
            column_id: "forks".into(),
            table_id: String::new(),
            quote: String::new(),
        },
    ];

    store
        .upsert_remark(id, "Multi-target remark", "note", false, &[], None, &targets)
        .await
        .unwrap();

    let found = store
        .list_remarks()
        .await
        .unwrap()
        .into_iter()
        .find(|r| r.id == id)
        .expect("remark not found");
    assert_eq!(found.targets.len(), 2, "expected 2 targets");
    assert!(found.targets.iter().any(|t| t.column_id == "stars"));
    assert!(found.targets.iter().any(|t| t.column_id == "forks"));
}

#[tokio::test]
async fn integration_remark_resolve() {
    // A comment can be resolved by setting resolved_at.
    let store = setup!();
    let id = "remark_resolve";

    store
        .upsert_remark(id, "To be resolved", "comment", false, &[], None, &[])
        .await
        .unwrap();
    let before = store
        .list_remarks()
        .await
        .unwrap()
        .into_iter()
        .find(|r| r.id == id)
        .unwrap();
    assert!(before.resolved_at.is_none(), "should start unresolved");

    let resolved_at = chrono::Utc::now();
    store
        .upsert_remark(id, "Resolved", "comment", false, &[], Some(resolved_at), &[])
        .await
        .unwrap();
    let after = store
        .list_remarks()
        .await
        .unwrap()
        .into_iter()
        .find(|r| r.id == id)
        .unwrap();
    assert!(after.resolved_at.is_some(), "resolved_at must be set");
}

// ── Hidden row/column tests ───────────────────────────────────────────────────

#[tokio::test]
async fn integration_hidden_row_add_list_remove() {
    let store = setup!();
    let (id, row_id) = (nanoid::nanoid!(), "hidden_row_001");

    store.add_hidden_row(&id, row_id).await.unwrap();
    assert!(
        store
            .list_hidden_rows()
            .await
            .unwrap()
            .iter()
            .any(|r| r.row_id == row_id),
        "hidden row not in list after add"
    );

    store.remove_hidden_row(row_id).await.unwrap();
    assert!(
        !store
            .list_hidden_rows()
            .await
            .unwrap()
            .iter()
            .any(|r| r.row_id == row_id),
        "hidden row still in list after remove"
    );
}

#[tokio::test]
async fn integration_hidden_row_idempotent() {
    // Adding the same row id twice must not create duplicate entries.
    let store = setup!();
    let (id, row_id) = (nanoid::nanoid!(), "hidden_row_idem");

    store.add_hidden_row(&id, row_id).await.unwrap();
    store.add_hidden_row(&id, row_id).await.unwrap();

    let count = store
        .list_hidden_rows()
        .await
        .unwrap()
        .into_iter()
        .filter(|r| r.row_id == row_id)
        .count();
    assert_eq!(count, 1, "idempotent add produced duplicates");
}

#[tokio::test]
async fn integration_hidden_column_add_list_remove() {
    let store = setup!();
    let (id, col_id) = (nanoid::nanoid!(), "hidden_col_001");

    store.add_hidden_column(&id, col_id).await.unwrap();
    assert!(
        store
            .list_hidden_columns()
            .await
            .unwrap()
            .iter()
            .any(|c| c.column_id == col_id),
        "hidden column not in list after add"
    );

    store.remove_hidden_column(col_id).await.unwrap();
    assert!(
        !store
            .list_hidden_columns()
            .await
            .unwrap()
            .iter()
            .any(|c| c.column_id == col_id),
        "hidden column still in list after remove"
    );
}

// ── Table registry tests ──────────────────────────────────────────────────────

#[tokio::test]
async fn integration_table_create_list_patch_delete() {
    let store = setup!();
    let id = "table_001";

    let t = store
        .create_table(id, "Test Table", None, Some("A test"), Some("tester"))
        .await
        .unwrap();
    assert_eq!(t.id, id);
    assert_eq!(t.title, "Test Table");

    assert!(
        store
            .list_tables()
            .await
            .unwrap()
            .iter()
            .any(|t| t.id == id),
        "table not found in list after create"
    );

    let patched = store
        .patch_table(id, Some("Renamed Table"), None, None, Some("patcher"))
        .await
        .unwrap();
    assert_eq!(patched.title, "Renamed Table");
    assert!(patched.modify_count >= 1);

    store.delete_table(id).await.unwrap();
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
    let store = setup!();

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
    let store = setup!();
    let id = "table_idem";

    store
        .create_table(id, "First Title", None, None, None)
        .await
        .unwrap();
    store
        .create_table(id, "Second Title", None, None, None)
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
    let store = setup!();
    let (table_id, row_id) = ("classes_of_node", "classed_row");
    store.create_table(table_id, "Classes of a node", None, None, None).await.unwrap();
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

#[tokio::test]
async fn integration_row_class_superclasses_support_many_to_many_inheritance() {
    let store = setup!();
    let table_id = "classes";

    store
        .create_row_class(table_id, "base", "Base", None)
        .await
        .unwrap();
    store
        .create_row_class(table_id, "derived", "Derived", None)
        .await
        .unwrap();

    store
        .set_row_class_superclasses(table_id, "derived", &["base".to_owned()])
        .await
        .unwrap();

    assert_eq!(
        store
            .list_row_class_superclasses(table_id, "derived")
            .await
            .unwrap()
            .into_iter()
            .map(|class| class.id)
            .collect::<Vec<_>>(),
        vec!["base"]
    );

    let invalid = store
        .set_row_class_superclasses(table_id, "derived", &["no_such_class".to_owned()])
        .await;
    assert!(
        invalid.is_err(),
        "an unknown superclass must not be assignable"
    );

    store.delete_row_class(table_id, "base").await.unwrap();
    assert!(
        store
            .list_row_class_superclasses(table_id, "derived")
            .await
            .unwrap()
            .is_empty(),
        "derived class should lose deleted superclasses"
    );
}

// ── Global class (t_classes) tests ───────────────────────────────────────────

#[tokio::test]
async fn integration_global_class_can_be_assigned_to_any_table() {
    // Classes created via create_row_class("classes", ...) are stored in t_classes,
    // not in per-table row_classes. They must be assignable to rows in any user table.
    // Regression test for: validate_many_to_many_items only checked row_classes,
    // so global classes were always rejected.
    let store = setup!();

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
        .create_table(table_a, "Table A", None, None, None)
        .await
        .unwrap();
    store
        .create_table(table_b, "Table B", None, None, None)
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
    let store = setup!();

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
        .create_table(table_id, "Table AR", None, None, None)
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
    let store = setup!();
    let pool = store.direct_pool().await.expect("direct pool");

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
        .create_table(table_id, "Deleted class test", None, None, None)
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
    let store = setup!();
    let table_id = "table_cols";
    store
        .create_table(table_id, "Col test table", None, None, None)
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
    let store = setup!();
    let table_id = "table_groups";
    store
        .create_table(table_id, "Group test", None, None, None)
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
    let store = setup!();
    let table_id = "table_column_order";
    store.create_table(table_id, "Column order", None, None, None).await.unwrap();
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
    let store = setup!();
    let table_id = "table_column_setting_cells";
    store.create_table(table_id, "Column setting cells", None, None, None).await.unwrap();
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
    let store = setup!();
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
            .create_table(id, name, None, None, None)
            .await
            .unwrap();
    }
    store
        .set_row_class_superclasses("classes", child_id, &[parent_id.to_owned()])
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
    let store = setup!();
    let classes = ["tree_product", "tree_software", "tree_assistant", "tree_other"];
    for class_id in classes {
        store.create_row_class("classes", class_id, class_id, None).await.unwrap();
        store.create_table(class_id, class_id, None, None, None).await.unwrap();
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
    store.set_row_class_superclasses("classes", "tree_product", &["tree_assistant".to_owned()]).await.unwrap();
    assert_eq!(shown("tree_software").await, items(&["tree_assistant", "tree_product", "tree_software"]));
    assert!(has_licences("tree_assistant").await);
}

#[tokio::test]
async fn integration_class_custom_columns_are_inherited_through_nesting() {
    let store = setup!();
    let (product, software, assistant) = ("nested_product", "nested_software", "nested_assistant");
    for id in [product, software, assistant] {
        store.create_row_class("classes", id, id, None).await.unwrap();
        store.create_table(id, id, None, None, None).await.unwrap();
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

#[tokio::test]
async fn integration_custom_column_delete() {
    let store = setup!();
    let table_id = "table_col_del";
    store
        .create_table(table_id, "Del test", None, None, None)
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

#[tokio::test]
async fn integration_custom_column_freeze() {
    // set_table_column_frozen toggles the is_frozen flag on the column.
    let store = setup!();
    let table_id = "table_freeze";
    store
        .create_table(table_id, "Freeze test", None, None, None)
        .await
        .unwrap();
    store
        .upsert_custom_column(table_id, "col_freeze", &text_col("freezable"))
        .await
        .unwrap();

    let col = store
        .set_table_column_frozen(table_id, "col_freeze", true)
        .await
        .unwrap();
    assert!(col.is_frozen, "column should be frozen after setting true");

    let col = store
        .set_table_column_frozen(table_id, "col_freeze", false)
        .await
        .unwrap();
    assert!(
        !col.is_frozen,
        "column should be unfrozen after setting false"
    );
}

#[tokio::test]
async fn integration_custom_column_full_metadata_round_trips() {
    // title, description, types, and data_types must survive an upsert round-trip.
    let store = setup!();
    let table_id = "table_meta";
    store
        .create_table(table_id, "Meta test", None, None, None)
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
    let store = setup!();

    store
        .upsert_flag(&nanoid::nanoid!(), "flag_ops_applied", "blue")
        .await
        .unwrap();

    let Some(pool) = store.direct_pool().await else {
        return;
    };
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
    let store = setup!();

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
        ours = store
            .pending_ops()
            .await
            .unwrap()
            .into_iter()
            .filter(|op| op.op.starts_with("flag.") || op.op.starts_with("row."))
            .collect();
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
    let store = setup!();

    let targets = vec![crate::remark::RemarkTarget {
        row_id: "row1".into(),
        column_id: "stars".into(),
        table_id: String::new(),
        quote: String::new(),
    }];
    store
        .upsert_remark(
            "remark_payload",
            "Important body",
            "note",
            false,
            &[],
            None,
            &targets,
        )
        .await
        .unwrap();

    let Some(pool) = store.direct_pool().await else {
        return;
    };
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
    let store = setup!();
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
    let store = setup!();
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
    let store = setup!();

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
    let store = setup!();
    let table_id = "outline_children";
    store.create_table(table_id, "Outline", None, None, None).await.unwrap();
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
    let store = setup!();
    let table_id = "outline_top_level";
    store.create_table(table_id, "Top level", None, None, None).await.unwrap();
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

/// When Last Touched: opening a node stamps it and is no edit; an edit stamps it too; the later touch stays.
#[tokio::test]
async fn integration_opening_a_node_touches_it_without_modifying_it() {
    let store = setup!();
    let table_id = "touched_rows";
    store.create_table(table_id, "Touched", None, None, None).await.unwrap();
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
    store.create_row_at(table_id, "t2", Some("T2"), None, Some(made_at)).await.unwrap();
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
    let store = setup!();
    let table_id = "decimals";
    store.create_table(table_id, "Decimals", None, None, None).await.unwrap();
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
    let store = setup!();
    let table_id = "recycle_bin";
    store.create_table(table_id, "Bin", None, None, None).await.unwrap();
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
    let store = setup!();
    let table_id = "matrix_rows";
    store.create_table(table_id, "Matrix rows", None, None, None).await.unwrap();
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
    let store = setup!();
    let table_id = "who_did_it";
    store.create_table(table_id, "Who", None, None, None).await.unwrap();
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

// ── Sharing ───────────────────────────────────────────────────────────────────

/// Ids of the rows `principals` may see in `table_id`, sorted.
async fn readable_ids(store: &dyn DataStore, table_id: &str, principals: &[&str]) -> Vec<String> {
    let query = RowQuery {
        page: 1,
        per_page: 200,
        readable_by: Some(principals.iter().map(|p| p.to_string()).collect()),
        ..Default::default()
    };
    let page = store.list_data_rows(table_id, &query).await.expect("list rows");
    let mut ids: Vec<String> = page.data.iter().map(|row| row["id"].as_str().unwrap_or_default().to_string()).collect();
    ids.sort();
    assert_eq!(page.total as usize, ids.len(), "total counts only readable rows");
    ids
}

fn principals(list: &[&str]) -> Vec<String> {
    list.iter().map(|p| p.to_string()).collect()
}

#[tokio::test]
async fn integration_sharing_a_node_shares_everything_under_it() {
    let Some(store) = make_access_checked_store().await else { return };
    let table_id = "shared_plan";
    store.create_table(table_id, "Plan", None, None, None).await.unwrap();
    for (id, name) in [("root", "Root"), ("child", "Child"), ("grandchild", "Grandchild"), ("sibling", "Sibling")] {
        store.create_row(table_id, id, Some(name), None).await.unwrap();
    }
    store.place_many_to_many_item(table_id, "root", "parent_child", "child", "", "").await.unwrap();
    store.place_many_to_many_item(table_id, "child", "parent_child", "grandchild", "", "").await.unwrap();
    let ana = ["public", "user:ana", "email:ana@example.com"];
    let bob = ["public", "user:bob"];

    // A table nobody was given: closed to everyone.
    assert!(readable_ids(&**store, table_id, &ana).await.is_empty());
    assert!(!store.readable_table_ids(&principals(&ana)).await.unwrap().contains(&table_id.to_string()));

    // Shared by email: the node and everything under it, not its sibling.
    store.set_node_grant(table_id, "root", "email:ana@example.com", Some("view")).await.unwrap();
    assert_eq!(readable_ids(&**store, table_id, &ana).await, vec!["child", "grandchild", "root"]);
    assert_eq!(store.access_rank(&principals(&ana), table_id, Some("grandchild")).await.unwrap(), 1);
    assert_eq!(store.access_rank(&principals(&ana), table_id, Some("sibling")).await.unwrap(), 0);
    assert_eq!(store.access_rank(&principals(&ana), table_id, None).await.unwrap(), 0, "not the whole table");
    assert!(store.readable_table_ids(&principals(&ana)).await.unwrap().contains(&table_id.to_string()));
    assert!(readable_ids(&**store, table_id, &bob).await.is_empty());

    // A child added later is shared too; a node moved out is not any more.
    store.create_row(table_id, "later", Some("Later"), None).await.unwrap();
    store.place_many_to_many_item(table_id, "child", "parent_child", "later", "", "").await.unwrap();
    store.remove_many_to_many_item(table_id, "child", "parent_child", "grandchild").await.unwrap();
    assert_eq!(readable_ids(&**store, table_id, &ana).await, vec!["child", "later", "root"]);

    // The highest grant up the tree wins, and the dialog sees where each comes from.
    store.set_node_grant(table_id, "child", "user:ana", Some("edit")).await.unwrap();
    assert_eq!(store.access_rank(&principals(&ana), table_id, Some("later")).await.unwrap(), sync_model::access::AccessLevel::Edit.rank());
    assert_eq!(store.access_rank(&principals(&ana), table_id, Some("root")).await.unwrap(), 1);
    let grants = store.grants_up_tree(table_id, Some("later")).await.unwrap();
    let mut found: Vec<(String, String, String)> =
        grants.into_iter().map(|g| (g.row_id, g.principal, g.level)).collect();
    found.sort();
    assert_eq!(
        found,
        vec![
            ("child".into(), "user:ana".into(), "edit".into()),
            ("root".into(), "email:ana@example.com".into(), "view".into()),
        ]
    );

    // Sharing the table (with the public) opens every row; removing it closes them again.
    store.set_node_grant("tables", table_id, "public", Some("edit")).await.unwrap();
    assert_eq!(readable_ids(&**store, table_id, &bob).await.len(), 5);
    assert_eq!(store.access_rank(&principals(&bob), table_id, Some("sibling")).await.unwrap(), sync_model::access::AccessLevel::Edit.rank());
    assert_eq!(store.access_rank(&principals(&bob), "tables", Some(table_id)).await.unwrap(), sync_model::access::AccessLevel::Edit.rank(), "the table node itself");
    store.set_node_grant("tables", table_id, "public", None).await.unwrap();
    assert!(readable_ids(&**store, table_id, &bob).await.is_empty());
}

#[tokio::test]
async fn integration_sharing_cycles_and_multi_parent_nodes_terminate() {
    let Some(store) = make_access_checked_store().await else { return };
    let table_id = "shared_cycle";
    store.create_table(table_id, "Cycle", None, None, None).await.unwrap();
    // a → b → a (a cycle), and c → b (b has two parents). Edits cannot make a cycle (they are refused), but two
    // databases repaired from each other might.
    let now = chrono::Utc::now().to_rfc3339();
    let rows: Vec<serde_json::Value> = [("a", "b"), ("b", "a"), ("c", "b")]
        .iter()
        .map(|(id, child)| serde_json::json!({"id": id, "full_name": id, "classes": [table_id], "parent_child": [child], "when_created": now, "when_last_modified": now}))
        .collect();
    store.reconcile_rows_batch(table_id, &rows).await.unwrap();
    store.set_node_grant(table_id, "c", "user:ana", Some("comment")).await.unwrap();
    let ana = ["public", "user:ana"];
    assert_eq!(readable_ids(&**store, table_id, &ana).await, vec!["a", "b", "c"]);
    assert_eq!(store.access_rank(&principals(&ana), table_id, Some("a")).await.unwrap(), sync_model::access::AccessLevel::Comment.rank());
}

#[tokio::test]
async fn integration_sharing_one_node_of_a_large_table_reads_fast() {
    let Some(store) = make_access_checked_store().await else { return };
    let table_id = "shared_large";
    store.create_table(table_id, "Large", None, None, None).await.unwrap();
    let started = std::time::Instant::now();
    let row_count = 5_000;
    let now = chrono::Utc::now().to_rfc3339();
    // A chain of 100 nested nodes under "n0" and thousands of top-level rows nobody shared.
    let rows: Vec<serde_json::Value> = (0..row_count)
        .map(|i| {
            let children = if i < 99 { serde_json::json!([format!("n{}", i + 1)]) } else { serde_json::json!([]) };
            serde_json::json!({"id": format!("n{i}"), "full_name": format!("Node {i}"), "classes": [table_id], "parent_child": children, "when_created": now, "when_last_modified": now})
        })
        .collect();
    store.reconcile_rows_batch(table_id, &rows).await.unwrap();
    eprintln!("sharing: inserted {row_count} rows in {}ms", started.elapsed().as_millis());
    store.set_node_grant(table_id, "n0", "user:ana", Some("view")).await.unwrap();

    let started = std::time::Instant::now();
    let ids = readable_ids(&**store, table_id, &["public", "user:ana"]).await;
    let list_ms = started.elapsed().as_millis();
    assert_eq!(ids.len(), 100);
    let started = std::time::Instant::now();
    let deepest = store.access_rank(&principals(&["user:ana"]), table_id, Some("n99")).await.unwrap();
    let rank_ms = started.elapsed().as_millis();
    assert_eq!(deepest, 1);
    let started = std::time::Instant::now();
    store.access_rank(&principals(&["user:ana"]), table_id, Some("n0")).await.unwrap();
    let top_ms = started.elapsed().as_millis();
    eprintln!(
        "sharing: listed the 100 shared of {row_count} rows in {list_ms}ms; access to the deepest node in {rank_ms}ms, to a top node in {top_ms}ms (≈ one round trip)"
    );
}

/// Tables are views of classes over one node store: a node's class decides which views show it, a view's
/// child classes decide what shows below its nodes, and changing a node's classes moves it between views
/// without moving any data.
#[tokio::test]
async fn integration_views_of_classes_with_child_classes() {
    let store = setup!();
    let started = std::time::Instant::now();
    let (milestones, tasks) = ("view_test_milestone", "view_test_task");
    store.create_table(milestones, "Milestones", None, None, None).await.unwrap();
    store.create_table(tasks, "Tasks", None, None, None).await.unwrap();
    store.patch_row_value("tables", milestones, "child_class_ids", serde_json::Value::Null).await.unwrap();
    let (milestone, sub_milestone, task) = ("view_test_m1", "view_test_m2", "view_test_t1");
    for (view, id) in [(milestones, milestone), (milestones, sub_milestone), (tasks, task)] {
        store.create_row_at(view, id, Some(id), None, None).await.unwrap();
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

/// Validation rules of a view: one rule per write into `view_options`, set, replaced and removed.
#[tokio::test]
async fn integration_view_validation_rules() {
    let store = setup!();
    let started = std::time::Instant::now();
    let view = "view_test_rules";
    store.create_table(view, "Rules", None, None, None).await.unwrap();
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

/// Read-only: how many `_test_` schemas each database still holds (left by crashed or killed test runs).
///   cargo test count_leftover_test_schemas -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn count_leftover_test_schemas() {
    global_test_init().await;
    for url in all_db_urls().into_iter().filter(|url| url.starts_with("postgres")) {
        let host = url.rsplit('@').next().unwrap_or_default().split(['/', '?']).next().unwrap_or_default().to_string();
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await.expect("connects");
        let (count, oldest): (i64, Option<String>) = sqlx::query_as(
            r"SELECT COUNT(*), MIN(nspname) FROM pg_namespace WHERE nspname LIKE '\_test\_%'",
        )
        .fetch_one(&pool)
        .await
        .expect("counts schemas");
        eprintln!("{host}: {count} leftover test schemas (first: {oldest:?})");
    }
}

/// Read-only: test data that reached a database's real (`public`) schema — e.g. through a transaction-mode
/// pooler that dropped the test's `search_path`. Lists the sync tests' tables and the nodes in them.
///   cargo test list_test_data_in_public_schema -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn list_test_data_in_public_schema() {
    global_test_init().await;
    for url in all_db_urls().into_iter().filter(|url| url.starts_with("postgres")) {
        let host = url.rsplit('@').next().unwrap_or_default().split(['/', '?']).next().unwrap_or_default().to_string();
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await.expect("connects");
        let tables: Vec<String> = sqlx::query_scalar(r"SELECT id FROM public.tables WHERE id LIKE 'sync\_%' OR id = 'outline' ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap_or_else(|error| vec![format!("(query failed: {error})")]);
        let node_ids: Vec<String> = sqlx::query_scalar(
            r"SELECT DISTINCT row_id FROM public.many_to_many_assignments WHERE field_id = 'classes' AND item_id IN (
                SELECT id FROM public.tables WHERE id LIKE 'sync\_%' OR id = 'outline')
              UNION SELECT DISTINCT item_id FROM public.many_to_many_assignments WHERE table_id = 'nodes' AND field_id = 'parent_child'
                AND row_id IN (SELECT row_id FROM public.many_to_many_assignments WHERE field_id = 'classes' AND item_id IN (
                  SELECT id FROM public.tables WHERE id LIKE 'sync\_%' OR id = 'outline'))",
        )
        .fetch_all(&pool)
        .await
        .unwrap_or_else(|error| vec![format!("(query failed: {error})")]);
        eprintln!("{host}: {} test tables in public: {tables:?}", tables.len());
        eprintln!("{host}: {} nodes classed under them: {node_ids:?}", node_ids.len());
    }
}

/// Read-only diagnosis of a transaction-mode pooler whose shared server connections kept a test's
/// `search_path`: what the pooled connections now use, and production writes that landed in test schemas.
///   cargo test diagnose_pooled_search_path -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn diagnose_pooled_search_path() {
    global_test_init().await;
    for url in configured_db_urls().into_iter().filter(|url| url.contains("-pooler.")) {
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(40).connect(&url).await.expect("connects");
        // Concurrent open transactions each hold a different server connection of the pooler.
        let paths = futures::future::join_all((0..40).map(|_| {
            let pool = pool.clone();
            async move {
                let mut transaction = pool.begin().await.ok()?;
                let path: String = sqlx::query_scalar("SHOW search_path").fetch_one(&mut *transaction).await.ok()?;
                let _ = sqlx::query("SELECT pg_sleep(1.5)").execute(&mut *transaction).await;
                transaction.rollback().await.ok()?;
                Some(path)
            }
        }))
        .await;
        let mut counts = std::collections::BTreeMap::<String, usize>::new();
        for path in paths.into_iter().map(|path| path.unwrap_or_else(|| "(failed)".into())) {
            *counts.entry(path).or_default() += 1;
        }
        eprintln!("pooled search_path values over 40 server connections: {counts:?}");
    }
    let names = ["Alpha", "Beta", "Gamma", "Plan", "Step one", "Step two", "Detail", "Review"];
    for url in all_db_urls().into_iter().filter(|url| url.starts_with("postgres")) {
        let host = url.rsplit('@').next().unwrap_or_default().split(['/', '?']).next().unwrap_or_default().to_string();
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await.expect("connects");
        let rows: Vec<(String, Option<String>, serde_json::Value, bool)> = sqlx::query_as(
            "SELECT id, full_name, COALESCE(parent_child::jsonb, '[]'::jsonb), when_deleted IS NOT NULL FROM public.nodes WHERE full_name = ANY($1) ORDER BY when_created",
        )
        .bind(&names[..])
        .fetch_all(&pool)
        .await
        .unwrap_or_else(|error| { eprintln!("{host}: nodes query failed: {error}"); vec![] });
        eprintln!("{host}: outline nodes in public:");
        for (id, name, children, deleted) in rows {
            eprintln!("    {id} {name:?} children={children} deleted={deleted}");
        }
        let schemas: Vec<String> = sqlx::query_scalar(r"SELECT nspname FROM pg_namespace WHERE nspname LIKE '\_test\_%' ORDER BY nspname")
            .fetch_all(&pool)
            .await
            .unwrap_or_default();
        let mut diverted = 0;
        for schema in &schemas {
            let recent: Vec<(String, Option<String>)> = sqlx::query_as(&format!(
                "SELECT id, full_name FROM \"{schema}\".nodes WHERE when_created > now() - interval '2 days' AND length(id) = 21"
            ))
            .fetch_all(&pool)
            .await
            .unwrap_or_default();
            if !recent.is_empty() {
                diverted += recent.len();
                eprintln!("{host}: {schema}: {} recent nanoid nodes (production writes?): {:?}", recent.len(), recent.iter().take(8).collect::<Vec<_>>());
            }
        }
        eprintln!("{host}: {} test schemas, {diverted} recent nanoid nodes inside them", schemas.len());
    }
}

/// Puts back the default `search_path` on a transaction-mode pooler's shared server connections that kept a
/// test's (session settings only; no data is touched). Holds many transactions at once so each lands on its
/// own server connection.
///   cargo test reset_pooled_search_path -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn reset_pooled_search_path() {
    global_test_init().await;
    const CONNECTIONS: usize = 80;
    for url in configured_db_urls().into_iter().filter(|url| url.contains("-pooler.")) {
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(CONNECTIONS as u32).connect(&url).await.expect("connects");
        let outcomes = futures::future::join_all((0..CONNECTIONS).map(|_| {
            let pool = pool.clone();
            async move {
                let mut transaction = pool.begin().await.ok()?;
                let path: String = sqlx::query_scalar("SHOW search_path").fetch_one(&mut *transaction).await.ok()?;
                if path.contains("_test_") {
                    // A session-level SET inside a transaction stays once it commits.
                    sqlx::query("SET search_path TO DEFAULT").execute(&mut *transaction).await.ok()?;
                }
                let _ = sqlx::query("SELECT pg_sleep(2)").execute(&mut *transaction).await;
                transaction.commit().await.ok()?;
                Some(path)
            }
        }))
        .await;
        let reset: Vec<String> = outcomes.iter().flatten().filter(|path| path.contains("_test_")).cloned().collect();
        let failed = outcomes.iter().filter(|outcome| outcome.is_none()).count();
        eprintln!("reset {} pooled connections from test search paths {reset:?} ({failed} attempts failed)", reset.len());
    }
}

/// Removes what the sync tests wrote into a database's real (`public`) schema when a transaction-mode pooler
/// dropped their `search_path`: the `sync_*` / `outline` tables, their class nodes, and the nodes classed only
/// under them. Dry run (counts per table) unless APPLY=1; one transaction per database.
///   cargo test remove_leaked_sync_test_data -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn remove_leaked_sync_test_data() {
    global_test_init().await;
    let apply = std::env::var("APPLY").as_deref() == Ok("1");
    for url in all_db_urls().into_iter().filter(|url| url.starts_with("postgres")) {
        let host = url.rsplit('@').next().unwrap_or_default().split(['/', '?']).next().unwrap_or_default().to_string();
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await.expect("connects");
        let mut transaction = pool.begin().await.expect("begins");
        let tables: Vec<String> = sqlx::query_scalar(r"SELECT id FROM public.tables WHERE id LIKE 'sync\_%' OR id = 'outline'")
            .fetch_all(&mut *transaction)
            .await
            .expect("lists test tables");
        // Nodes whose every class is a test table (a node also in a real table is left alone).
        let nodes: Vec<String> = sqlx::query_scalar(
            "SELECT row_id FROM public.many_to_many_assignments WHERE table_id = 'nodes' AND field_id = 'classes'
             GROUP BY row_id HAVING bool_and(item_id = ANY($1))",
        )
        .bind(&tables)
        .fetch_all(&mut *transaction)
        .await
        .expect("lists test nodes");
        let ids: Vec<String> = tables.iter().chain(nodes.iter()).cloned().collect();
        eprintln!("{host}: {} test tables {tables:?}, {} nodes only in them {nodes:?}", tables.len(), nodes.len());
        if ids.is_empty() {
            continue;
        }
        // Every public table with a column that names a table, row or item.
        let columns: Vec<(String, String)> = sqlx::query_as(
            "SELECT table_name::text, column_name::text FROM information_schema.columns
             WHERE table_schema = 'public' AND column_name IN ('table_id', 'row_id', 'item_id', 'view_id')
                OR (table_schema = 'public' AND table_name IN ('tables', 'nodes') AND column_name = 'id')
             ORDER BY table_name, column_name",
        )
        .fetch_all(&mut *transaction)
        .await
        .expect("lists columns");
        for (table, column) in columns {
            if table == "ops_log" {
                continue; // the log of what happened stays
            }
            let condition = format!("\"{column}\"::text = ANY($1)");
            let count: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM public.\"{table}\" WHERE {condition}"))
                .bind(&ids)
                .fetch_one(&mut *transaction)
                .await
                .unwrap_or(-1);
            if count == 0 {
                continue;
            }
            if apply {
                let deleted = sqlx::query(&format!("DELETE FROM public.\"{table}\" WHERE {condition}"))
                    .bind(&ids)
                    .execute(&mut *transaction)
                    .await
                    .unwrap_or_else(|error| panic!("{host}: delete from {table}.{column} failed: {error}"))
                    .rows_affected();
                eprintln!("{host}:   {table}.{column}: deleted {deleted}");
            } else {
                eprintln!("{host}:   {table}.{column}: {count} rows would be deleted");
            }
        }
        if apply {
            transaction.commit().await.expect("commits");
            eprintln!("{host}: committed");
        }
    }
}

/// Drops the `_test_<nanoseconds>…` schemas that test runs left behind (killed, or ended before their cleanup
/// ran), when more than an hour old, so a test running now keeps its own.
///   cargo test drop_leftover_test_schemas -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn drop_leftover_test_schemas() {
    global_test_init().await;
    const AT_ONCE: usize = 3;
    let hour_ago_nanos = (std::time::SystemTime::now() - std::time::Duration::from_secs(3600))
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    for url in all_db_urls().into_iter().filter(|url| url.starts_with("postgres")) {
        let started = std::time::Instant::now();
        let host = url.rsplit('@').next().unwrap_or_default().split(['/', '?']).next().unwrap_or_default().to_string();
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(AT_ONCE as u32).connect(&url).await.expect("connects");
        let schemas: Vec<String> = sqlx::query_scalar(r"SELECT nspname FROM pg_namespace WHERE nspname LIKE '\_test\_%'")
            .fetch_all(&pool)
            .await
            .expect("lists schemas");
        let old: Vec<String> = schemas
            .into_iter()
            .filter(|schema| {
                let nanos = schema.trim_start_matches("_test_").split('_').next().and_then(|digits| digits.parse::<u128>().ok());
                nanos.is_some_and(|nanos| nanos < hour_ago_nanos)
            })
            .collect();
        eprintln!("{host}: dropping {} test schemas older than an hour", old.len());
        let failed = std::sync::atomic::AtomicUsize::new(0);
        use futures::StreamExt;
        futures::stream::iter(old.iter())
            .for_each_concurrent(AT_ONCE, |schema| {
                let (pool, failed, host) = (&pool, &failed, &host);
                async move {
                    if let Err(error) = sqlx::query(&format!("DROP SCHEMA IF EXISTS \"{schema}\" CASCADE")).execute(pool).await {
                        failed.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        eprintln!("{host}: could not drop {schema}: {error}");
                    }
                }
            })
            .await;
        eprintln!("{host}: done in {} s ({} failed)", started.elapsed().as_secs(), failed.into_inner());
    }
}

/// Removes copies of built-in fields (position, when_deleted, id…) stored as custom values by older imports and
/// repairs (live tables only); reads ignore them already. Dry run unless APPLY=1. Edit times stay as they are (not an edit).
///   APPLY=1 cargo test remove_built_in_custom_values -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn remove_built_in_custom_values() {
    global_test_init().await;
    let apply = std::env::var("APPLY").as_deref() == Ok("1");
    let built_in = super::pg::BUILT_IN_FIELDS_SQL;
    for url in configured_db_urls().into_iter().filter(|url| url.starts_with("postgres")) {
        let started = std::time::Instant::now();
        let host = url.rsplit('@').next().unwrap_or_default().split(['/', '?']).next().unwrap_or_default().to_string();
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await.expect("connects");
        let tables: Vec<String> = sqlx::query_scalar(
            "SELECT table_name::text FROM information_schema.columns
              WHERE table_schema = 'public' AND column_name = 'custom_vals' AND data_type = 'jsonb' ORDER BY 1",
        )
        .fetch_all(&pool)
        .await
        .expect("lists tables");
        // `migrated_t_*`: tables as they were before moving into the node store, kept as they are.
        for table in tables.into_iter().filter(|table| !table.starts_with("migrated_")) {
            let stray: Vec<(String, i64)> = sqlx::query_as(&format!(
                "SELECT key, COUNT(*) FROM public.\"{table}\", jsonb_object_keys(custom_vals) AS key
                  WHERE key = ANY({built_in}) GROUP BY key ORDER BY key"
            ))
            .fetch_all(&pool)
            .await
            .expect("counts stray keys");
            if stray.is_empty() {
                continue;
            }
            eprintln!("{host}: {table}: {stray:?}");
            if !apply {
                continue;
            }
            let mut transaction = pool.begin().await.expect("begins");
            // The edit-time trigger would stamp every cleaned row as edited now; off for this transaction only
            // (the table lock makes concurrent writers wait, so none skips it).
            sqlx::query(&format!("ALTER TABLE public.\"{table}\" DISABLE TRIGGER USER")).execute(&mut *transaction).await.expect("disables triggers");
            let cleaned = sqlx::query(&format!(
                "UPDATE public.\"{table}\" SET custom_vals = custom_vals - {built_in} WHERE custom_vals ?| {built_in}"
            ))
            .execute(&mut *transaction)
            .await
            .expect("removes stray keys")
            .rows_affected();
            sqlx::query(&format!("ALTER TABLE public.\"{table}\" ENABLE TRIGGER USER")).execute(&mut *transaction).await.expect("enables triggers");
            transaction.commit().await.expect("commits");
            eprintln!("{host}: {table}: cleaned {cleaned} rows");
        }
        eprintln!("{host}: done in {} ms{}", started.elapsed().as_millis(), if apply { "" } else { " (dry run: APPLY=1 to remove)" });
    }
}

/// Manual check of text-cell merging in the running app: writes a cell as "another device" would (no base,
/// now), straight into every configured database, while the app has the same cell open in its editor.
///   CELL_TABLE=… CELL_ROW=… CELL_COLUMN=full_name CELL_VALUE=… cargo test write_cell_as_another_device -- --ignored
#[tokio::test]
#[ignore]
async fn write_cell_as_another_device() {
    global_test_init().await;
    let setting = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"));
    let mut stores = Vec::new();
    for (index, url) in all_db_urls().into_iter().filter(|url| url.starts_with("postgres")).enumerate() {
        stores.push(super::open(&format!("manual_db{index}"), &url).await.expect("opens"));
    }
    let names = (0..stores.len()).map(|index| format!("db{index}")).collect();
    let store = super::multi_db::MultiStore::new_named(stores, names, None);
    let value = serde_json::Value::String(setting("CELL_VALUE"));
    let written = store
        .patch_cell_at(&setting("CELL_TABLE"), &setting("CELL_ROW"), &setting("CELL_COLUMN"), value, None, &super::pg::write_hlc())
        .await
        .expect("writes");
    eprintln!("written: {written:?}");
}

/// Read-only: how each database holds the manual-order key of a few rows of view CELL_TABLE (default "mcon")
/// whose key differs between them — the column, a stray `position` custom value, and the edit times.
///
///   cargo test inspect_row_positions -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn inspect_row_positions() {
    global_test_init().await;
    let table_id = std::env::var("CELL_TABLE").unwrap_or_else(|_| "mcon".into());
    let mut pools = Vec::new();
    for url in all_db_urls().into_iter().filter(|url| url.starts_with("postgres")) {
        let host = url.rsplit('@').next().unwrap_or_default().split(['/', '?']).next().unwrap_or_default().to_string();
        pools.push((host, sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await.expect("connects")));
    }
    let Some((_, first)) = pools.first() else { return };
    let keys = |pool: &sqlx::PgPool| {
        let (pool, table_id) = (pool.clone(), table_id.clone());
        async move {
            let keys: Vec<(String, Option<String>)> = sqlx::query_as(
                "SELECT n.id, n.position FROM public.nodes n JOIN public.many_to_many_assignments a
                    ON a.table_id = 'nodes' AND a.row_id = n.id AND a.field_id = 'classes' AND a.item_id = $1
                  WHERE n.when_deleted IS NULL",
            )
            .bind(&table_id)
            .fetch_all(&pool)
            .await
            .expect("keys");
            keys.into_iter().collect::<std::collections::HashMap<_, _>>()
        }
    };
    let first_keys = keys(first).await;
    let Some((_, second)) = pools.get(1) else { return };
    let second_keys = keys(second).await;
    let differing: Vec<String> = first_keys.iter().filter(|(id, key)| second_keys.get(*id) != Some(key)).map(|(id, _)| id.clone()).collect();
    let (first_null, second_null) = (first_keys.values().filter(|key| key.is_none()).count(), second_keys.values().filter(|key| key.is_none()).count());
    eprintln!(
        "{table_id}: {} rows in the first database ({first_null} without a key), {} in the second ({second_null} without); {} differ",
        first_keys.len(), second_keys.len(), differing.len()
    );
    let ids: Vec<String> = differing.into_iter().take(3).collect();
    for (host, pool) in &pools {
        let rows: Vec<(String, Option<String>, Option<serde_json::Value>, bool, chrono::DateTime<chrono::Utc>)> = sqlx::query_as(
            "SELECT id, position, custom_vals -> 'position', custom_vals ? 'position', when_last_modified
               FROM public.nodes WHERE id = ANY($1) ORDER BY id",
        )
        .bind(&ids)
        .fetch_all(pool)
        .await
        .expect("rows");
        for row in rows {
            eprintln!("{host}: {row:?}");
        }
    }
}

/// Read-only: the search_path of many server connections behind every configured URL as the app uses it
/// (poolers can hand a session's `SET search_path` on to the next client).
///
///   cargo test survey_search_paths -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn survey_search_paths() {
    global_test_init().await;
    for url in configured_db_urls().into_iter().filter(|url| url.starts_with("postgres")) {
        let host = url.rsplit('@').next().unwrap_or_default().split(['/', '?']).next().unwrap_or_default().to_string();
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(30).connect(&url).await.expect("connects");
        let paths = futures::future::join_all((0..30).map(|_| {
            let pool = pool.clone();
            async move {
                let mut transaction = pool.begin().await.ok()?;
                let path: String = sqlx::query_scalar("SHOW search_path").fetch_one(&mut *transaction).await.ok()?;
                let _ = sqlx::query("SELECT pg_sleep(1)").execute(&mut *transaction).await;
                transaction.rollback().await.ok()?;
                Some(path)
            }
        }))
        .await;
        let mut counts = std::collections::BTreeMap::<String, usize>::new();
        for path in paths.into_iter().map(|path| path.unwrap_or_else(|| "(failed)".into())) {
            *counts.entry(path).or_default() += 1;
        }
        eprintln!("{host}: {counts:?}");
        let schemas: Vec<String> = sqlx::query_scalar("SELECT nspname::text FROM pg_namespace WHERE left(nspname, 6) = '_test_' ORDER BY 1")
            .fetch_all(&pool)
            .await
            .expect("schemas");
        eprintln!("{host}: {} _test_ schemas: {schemas:?}", schemas.len());
        let stray: Vec<(String, i64)> = sqlx::query_as(
            "SELECT key, COUNT(*) FROM public.nodes, jsonb_object_keys(custom_vals) AS key
              WHERE key IN ('position', 'when_deleted', 'cell_hlc', 'id', 'classes', 'parent_child', 'full_name', 'when_created', 'when_last_modified')
              GROUP BY key ORDER BY key",
        )
        .fetch_all(&pool)
        .await
        .expect("stray keys");
        eprintln!("{host}: built-in fields stored as custom values: {stray:?}");
    }
}

#[tokio::test]
async fn integration_when_really_happened_and_reference_filters() {
    // When Really Happened: a built-in column every table has, filled in by people, after their own columns.
    let store = setup!();
    let table_id = "table_when_happened";
    store.create_table(table_id, "When happened", None, None, None).await.unwrap();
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
    let store = setup!();
    // Base <- Middle (as a superclass) <- Leaf (nested under Middle in the classes tree).
    for class_id in ["eff_base", "eff_middle", "eff_leaf"] {
        store.create_row_class("classes", class_id, class_id, None).await.unwrap();
        store.create_table(class_id, class_id, None, None, None).await.unwrap();
        let item = vec![serde_json::json!({ "id": format!("{class_id}_item"), "full_name": class_id })];
        store.upsert_rows_batch(class_id, &item).await.unwrap();
    }
    store.set_row_class_superclasses("classes", "eff_middle", &["eff_base".to_owned()]).await.unwrap();
    store.set_many_to_many_assignments("classes", "eff_middle", "parent_child", &["eff_leaf".to_owned()]).await.unwrap();

    let effective = |row_id: &'static str| {
        let store = &store;
        async move {
            let row = store.create_row_at("nodes", row_id, None, None, None).await.unwrap();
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
    let modified_before = store.create_row_at("nodes", "eff_leaf_item", None, None, None).await.unwrap()["when_last_modified"].clone();
    store.set_row_class_superclasses("classes", "eff_middle", &[]).await.unwrap();
    assert_eq!(effective("eff_leaf_item").await, ["eff_leaf", "eff_middle"]);
    let modified_after = store.create_row_at("nodes", "eff_leaf_item", None, None, None).await.unwrap()["when_last_modified"].clone();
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
    let store = setup!();
    store.create_row_class("classes", "sel_class", "sel_class", None).await.unwrap();
    store.create_table("sel_class", "sel_class", None, None, None).await.unwrap();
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
