//! The databases the server tests run on, and each test's own schema in them.
//!
//! By default they are the tests' own, in a Postgres on this computer (`databases.test.toml`). Start it once:
//!   docker compose -f test_database/docker-compose.yml up -d --wait      (in backend_rs/)
//! A full run makes and drops hundreds of schemas: on the databases that hold the real data, every read of it
//! would wait for that.
//!
//! `TEST_DATABASES=real cargo test …` runs on the server's databases instead (`databases.toml` and its secrets:
//! Supabase and Neon), for what shows only there: far away, behind poolers. A few tests at a time.
use super::{pg::PgStore, DataStore, DatabaseStore, MultiStore};
use anyhow::Context;
use sqlx::{postgres::PgConnectOptions, Connection};
use std::{ops::Deref, sync::Arc, time::Duration, time::Instant};
use sync_model::service::Announcer;
use tokio::sync::{Semaphore, SemaphorePermit};

// ── Which databases ───────────────────────────────────────────────────────────

const LOCAL_CONFIG: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/databases.test.toml");
const START_LOCAL: &str = "docker compose -f test_database/docker-compose.yml up -d --wait";
const SECRETS_FILE: &str = "databases.secrets.toml";

/// How long the Postgres on this computer may take to answer that it is there.
const LOCAL_ANSWER: Duration = Duration::from_secs(2);

/// What every test (and database tool) needs before it opens a connection. Any number of times, from any thread.
pub(super) fn global_test_init() {
    // Err: another test installed it already.
    let _ = rustls::crypto::ring::default_provider().install_default();
}

fn on_real_databases() -> bool {
    match std::env::var("TEST_DATABASES").as_deref() {
        Ok("real") => true,
        Ok("local") | Err(_) => false,
        Ok(other) => panic!("TEST_DATABASES is \"real\" or \"local\" (the default), not {other:?}"),
    }
}

fn test_db_urls() -> Vec<String> {
    if on_real_databases() { real_db_urls() } else { local_db_urls() }
}

fn local_db_urls() -> Vec<String> {
    static RUNNING: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    let urls = postgres_urls(LOCAL_CONFIG, None);
    // Asked once: otherwise each test would wait for its own connection to fail.
    assert!(
        *RUNNING.get_or_init(|| urls.iter().all(|url| answers(url))),
        "the tests' Postgres is not running on this computer. Start it (in backend_rs/): {START_LOCAL}"
    );
    urls
}

/// Whether something listens where `url` points.
fn answers(url: &str) -> bool {
    use std::net::{TcpStream, ToSocketAddrs};
    let options: PgConnectOptions = url.parse().expect("a Postgres url");
    let mut addresses = (options.get_host(), options.get_port()).to_socket_addrs().expect("the tests' host has an address");
    addresses.any(|address| TcpStream::connect_timeout(&address, LOCAL_ANSWER).is_ok())
}

/// The server's own databases. Tests isolate themselves with a session-level `SET search_path`, which a
/// transaction-mode pooler (Neon's `-pooler` endpoint) does not keep: each transaction may run on another server
/// connection, in another schema (tables "missing", rows written elsewhere). So: the direct endpoints.
pub(super) fn real_db_urls() -> Vec<String> {
    pooled_real_db_urls().into_iter().map(|url| url.replacen("-pooler.", ".", 1)).collect()
}

/// The server's own databases exactly as the server connects to them.
pub(super) fn pooled_real_db_urls() -> Vec<String> {
    postgres_urls("databases.toml", Some(&secrets_path()))
}

/// A git worktree (e.g. under `.claude/worktrees/`) has no credentials of its own (they are not committed):
/// it uses the main checkout's, found up the directory tree, instead of logging in with the placeholders.
fn secrets_path() -> String {
    if let Ok(path) = std::env::var("DATABASES_SECRETS_TOML") {
        return path;
    }
    let here = std::env::current_dir().expect("a current directory");
    let up_the_tree = here.ancestors().skip(1).map(|directory| directory.join("backend_rs").join(SECRETS_FILE));
    std::iter::once(here.join(SECRETS_FILE))
        .chain(up_the_tree)
        .find(|path| path.exists())
        .unwrap_or_else(|| panic!("no {SECRETS_FILE} here or in a checkout above {}", here.display()))
        .to_string_lossy()
        .into_owned()
}

fn postgres_urls(config: &str, secrets: Option<&str>) -> Vec<String> {
    let entries = crate::db_config::load_from(config, secrets).unwrap_or_else(|error| panic!("{config}: {error}"));
    let urls: Vec<String> = entries.into_iter().flatten().map(|(_, url)| url).filter(|url| url.starts_with("postgres")).collect();
    assert!(!urls.is_empty(), "{config} names no Postgres database");
    urls
}

/// The host of a database url, to name it by: no user, no password.
pub(super) fn host_of(url: &str) -> String {
    url.rsplit('@').next().unwrap_or_default().split(['/', '?']).next().unwrap_or_default().to_string()
}

// ── A test's own schema ───────────────────────────────────────────────────────

/// Connections that tests may hold to each real database at once. Supabase's session pooler takes 15 clients in
/// all, the live server's among them; beyond that, logins time out: the tests' and the live server's.
static REAL_CONNECTIONS: Semaphore = Semaphore::const_new(9);

/// Connections of a store under test; the scenarios of `make_multi_test_store` run concurrently in one schema.
const ONE_TEST: u32 = 1;
const MANY_SCENARIOS: u32 = 4;

/// Beside the store's: `direct_pool` and the one that drops the schema.
const CONNECTIONS_BESIDE: u32 = 2;

/// On the real databases, waits until the test may open its connections; holds them until it is dropped.
async fn permit_to_connect(store_connections: u32) -> Option<SemaphorePermit<'static>> {
    if !on_real_databases() {
        return None;
    }
    Some(REAL_CONNECTIONS.acquire_many(store_connections + CONNECTIONS_BESIDE).await.expect("never closed"))
}

/// Unique even when many tests start at the same clock tick. Starts with the time it was made, by which
/// `drop_leftover_test_schemas` knows an old one.
fn unique_test_schema() -> String {
    let nanoseconds = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    format!("_test_{nanoseconds}_{}", nanoid::nanoid!(6))
}

/// A store in a schema of its own, dropped with it: also when the test panicked.
pub(crate) struct TestStore {
    /// As the server has it.
    pub(crate) inner: Arc<dyn DataStore>,
    /// The database itself, without what several of them need around it.
    pub(super) database: Arc<dyn DatabaseStore>,
    pg_url: String,
    schema: String,
    /// Given back after the schema is dropped (fields are dropped after `Drop::drop`).
    _permit: Option<SemaphorePermit<'static>>,
}

impl Deref for TestStore {
    type Target = Arc<dyn DataStore>;
    fn deref(&self) -> &Self::Target {
        &self.inner
    }
}

impl Drop for TestStore {
    /// Waits until the schema is gone, on a thread with a runtime of its own: a task left to the test's runtime
    /// ends with the test, mostly before it ran, and the schema stays in the database for good.
    fn drop(&mut self) {
        let (url, schema) = (self.pg_url.clone(), self.schema.clone());
        match std::thread::spawn(move || drop_schema(&url, &schema)).join() {
            Ok(Ok(())) => {}
            Ok(Err(error)) => eprintln!("test schema {} stays behind: {error:#}", self.schema),
            Err(_) => eprintln!("test schema {} stays behind: dropping it panicked", self.schema),
        }
    }
}

fn drop_schema(url: &str, schema: &str) -> anyhow::Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    runtime.block_on(async {
        let mut connection = sqlx::PgConnection::connect(url).await.context("connecting")?;
        // The test's runtime stands still meanwhile: a transaction it gave up but did not yet roll back would
        // hold its locks for as long as this waits for them.
        sqlx::query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1 AND state LIKE 'idle in transaction%'")
            .bind(schema)
            .execute(&mut connection)
            .await?;
        sqlx::query("SET lock_timeout = '10s'").execute(&mut connection).await?;
        sqlx::query(&format!("DROP SCHEMA IF EXISTS \"{schema}\" CASCADE")).execute(&mut connection).await?;
        connection.close().await?;
        Ok(())
    })
}

impl TestStore {
    /// A single connection to this test's schema, for looking at its tables with SQL (e.g. the operations log).
    pub(super) async fn direct_pool(&self) -> sqlx::PgPool {
        PgStore::schema_pool(&self.schema, 1).connect(&self.pg_url).await.expect("connects to the test's schema")
    }
}

/// A store on one database, as the server has it (a multi-store around it, which logs the operations).
pub(crate) async fn make_test_store() -> TestStore {
    open_test_store("test", &test_db_urls()[0], ONE_TEST, permit_to_connect(ONE_TEST).await).await
}

/// Every database, each in its own schema, written in parallel like the server writes them. The schemas are
/// dropped with the returned guards.
pub(super) async fn make_multi_test_store() -> (Arc<MultiStore>, Vec<TestStore>) {
    make_telling_multi_test_store(Announcer::default()).await
}

/// It tells its problems through `announcer`.
pub(super) async fn make_telling_multi_test_store(announcer: Announcer) -> (Arc<MultiStore>, Vec<TestStore>) {
    let started = Instant::now();
    let mut permit = permit_to_connect(MANY_SCENARIOS).await;
    let names: Vec<String> = (0..test_db_urls().len()).map(|index| format!("db{index}")).collect();
    // In parallel: a real database is far away and ensure_schema is many round trips.
    let opening = test_db_urls().into_iter().zip(&names).map(|(url, name)| {
        // One permit covers a connection to each database.
        let permit = permit.take();
        async move { open_test_store(name, &url, MANY_SCENARIOS, permit).await }
    });
    let databases = futures::future::join_all(opening).await;
    eprintln!("multi test store: {} databases ready in {} ms", databases.len(), started.elapsed().as_millis());
    let stores = databases.iter().map(|database| database.database.clone()).collect();
    (Arc::new(MultiStore::new_named(stores, names, announcer)), databases)
}

/// Opens a store in a fresh schema. A database that cannot be opened or set up fails the test: returning
/// early would report it as passed without it having run.
async fn open_test_store(name: &str, url: &str, connections: u32, permit: Option<SemaphorePermit<'static>>) -> TestStore {
    global_test_init();
    let schema = unique_test_schema();
    let store = PgStore::connect_with_schema(name, url, &schema, connections)
        .await
        .unwrap_or_else(|error| panic!("could not open the test store {name} (schema {schema}): {error:#}"));
    let database: Arc<dyn DatabaseStore> = Arc::new(store);
    let inner = Arc::new(MultiStore::new(vec![Arc::clone(&database)]));
    // Made before ensure_schema: if that fails, what it did create is dropped too.
    let store = TestStore { inner, database, pg_url: url.to_string(), schema, _permit: permit };
    if let Err(error) = store.ensure_schema().await {
        panic!("ensure_schema failed (store {name}, schema {}): {error:#}", store.schema);
    }
    store
}
