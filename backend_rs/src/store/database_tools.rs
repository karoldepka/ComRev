//! Tools for the real databases, run by hand (each is an ignored test, so that it needs no program of its own):
//! looking at, and cleaning up, what test runs and older versions left in them.
//!
//!   cargo test <name> -- --ignored --nocapture
use super::test_databases::{global_test_init, host_of, pooled_real_db_urls, real_db_urls};
use super::DataStore;

/// Schemas looked at or dropped at once: few, so that the live server's reads do not wait for it.
const AT_ONCE: usize = 3;
/// A schema that takes longer to drop means a database that is busy with it.
const SLOW_DROP: std::time::Duration = std::time::Duration::from_secs(20);

/// A node in a test's schema that no test seems to have made: a real edit that a pooler led there once.
#[derive(sqlx::FromRow)]
struct StrayNode {
    id: String,
    full_name: Option<String>,
    who_created: Option<String>,
    when_created: chrono::DateTime<chrono::Utc>,
    /// The real tables have it too: nothing is lost with this one.
    in_public: bool,
}

impl StrayNode {
    fn described(&self) -> String {
        let (name, who) = (self.full_name.as_deref().unwrap_or("(no name)"), self.who_created.as_deref().unwrap_or("nobody signed in"));
        format!("{} {name:?} by {who}, {}", self.id, self.when_created)
    }
}

/// The nodes in `schema` with an id as the app makes them (21 random characters; tests name theirs in words), or
/// made by a person. None: the schema has no nodes table (the test ended while it was set up).
async fn stray_nodes(pool: &sqlx::PgPool, schema: &str) -> Result<Option<Vec<StrayNode>>, sqlx::Error> {
    let has_nodes: bool = sqlx::query_scalar("SELECT to_regclass(format('%I.nodes', $1::text)) IS NOT NULL").bind(schema).fetch_one(pool).await?;
    if !has_nodes {
        return Ok(None);
    }
    sqlx::query_as(&format!(
        "SELECT id, full_name, who_created, when_created, EXISTS (SELECT 1 FROM public.nodes real WHERE real.id = stray.id) AS in_public
           FROM \"{schema}\".nodes stray WHERE (length(id) = 21 AND id !~ '^[a-z]+(_[a-z]+)+$') OR who_created LIKE '%@%.%' ORDER BY when_created"
    ))
    .fetch_all(pool)
    .await
    .map(Some)
}

/// The `_test_<nanoseconds>…` schemas more than an hour old, oldest first: a test running now keeps its own.
async fn leftover_test_schemas(pool: &sqlx::PgPool) -> Vec<String> {
    let schemas: Vec<String> = sqlx::query_scalar(r"SELECT nspname::text FROM pg_namespace WHERE nspname LIKE '\_test\_%' ORDER BY nspname")
        .fetch_all(pool)
        .await
        .expect("lists schemas");
    let hour_ago = chrono::Utc::now() - chrono::Duration::hours(1);
    schemas.into_iter().filter(|schema| made_at(schema).is_some_and(|made| made < hour_ago)).collect()
}

/// When a test made its schema: the nanoseconds in the name.
fn made_at(schema: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    let nanoseconds = schema.strip_prefix("_test_")?.split('_').next()?.parse().ok()?;
    Some(chrono::DateTime::from_timestamp_nanos(nanoseconds))
}

/// Read-only: the `_test_` schemas that test runs left in each database — how many, how old, how much room they
/// take — and the nodes in them that no test seems to have made.
///   cargo test inspect_leftover_test_schemas -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn inspect_leftover_test_schemas() {
    use futures::StreamExt;
    global_test_init();
    for url in real_db_urls() {
        let (host, started) = (host_of(&url), std::time::Instant::now());
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(AT_ONCE as u32).connect(&url).await.expect("connects");
        let schemas = leftover_test_schemas(&pool).await;
        let (size, relations): (Option<String>, i64) = sqlx::query_as(
            "SELECT pg_size_pretty(SUM(pg_relation_size(pg_class.oid))), COUNT(*) FROM pg_class JOIN pg_namespace ON pg_namespace.oid = relnamespace
              WHERE nspname = ANY($1) AND relkind IN ('r', 'i')",
        )
        .bind(&schemas)
        .fetch_one(&pool)
        .await
        .expect("measures");
        let made: Vec<_> = schemas.iter().filter_map(|schema| made_at(schema)).collect();
        eprintln!("{host}: {} leftover test schemas, {relations} tables and indexes, {}", schemas.len(), size.unwrap_or_default());
        eprintln!("  made {:?} … {:?}", made.iter().min(), made.iter().max());
        let looked: Vec<_> = futures::stream::iter(&schemas)
            .map(|schema| {
                let pool = &pool;
                async move { (schema, stray_nodes(pool, schema).await) }
            })
            .buffer_unordered(AT_ONCE)
            .collect()
            .await;
        let (mut unfinished, mut only_here, mut also_real) = (0, 0, 0);
        for (schema, strays) in looked {
            match strays {
                Ok(None) => unfinished += 1,
                Ok(Some(strays)) => {
                    also_real += strays.iter().filter(|node| node.in_public).count();
                    let lost: Vec<_> = strays.iter().filter(|node| !node.in_public).collect();
                    only_here += lost.len();
                    if let Some(first) = lost.first() {
                        eprintln!("  {schema}: {} nodes no test seems to have made, not in the real tables, e.g. {}", lost.len(), first.described());
                    }
                }
                Err(error) => eprintln!("  {schema}: could not look: {error}"),
            }
        }
        eprintln!("  {unfinished} never finished being set up; nodes that may be real: {only_here} only there, {also_real} in the real tables too");
        eprintln!("  looked in {} ms", started.elapsed().as_millis());
    }
}

/// Whether the database takes changes: one that outgrew its plan is made read-only. Tried with a schema that is
/// rolled back at once.
async fn writable(pool: &sqlx::PgPool) -> String {
    let read_only: String = sqlx::query_scalar("SHOW default_transaction_read_only").fetch_one(pool).await.expect("reads a setting");
    let mut transaction = pool.begin().await.expect("begins");
    let tried = sqlx::query("CREATE SCHEMA _test_writable").execute(&mut *transaction).await;
    transaction.rollback().await.expect("rolls back");
    match tried {
        Ok(_) => format!("takes changes (default_transaction_read_only is {read_only})"),
        Err(error) => format!("REFUSES CHANGES (default_transaction_read_only is {read_only}): {error}"),
    }
}

/// What takes the room, tests' schemas aside: table, size with its indexes, and rows as last estimated.
async fn largest_tables(pool: &sqlx::PgPool) -> Vec<(String, String, i64)> {
    sqlx::query_as(
        r"SELECT nspname || '.' || relname, pg_size_pretty(pg_total_relation_size(pg_class.oid)), reltuples::bigint
            FROM pg_class JOIN pg_namespace ON pg_namespace.oid = relnamespace
           WHERE relkind = 'r' AND nspname NOT LIKE '\_test\_%' ORDER BY pg_total_relation_size(pg_class.oid) DESC LIMIT 12",
    )
    .fetch_all(pool)
    .await
    .expect("measures the tables")
}

/// Read-only: what each database is doing now — every open transaction or running statement, for how long, what
/// it waits for and who blocks it — and how much it holds (many schemas slow everything that reads the catalog).
///   cargo test show_database_activity -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn show_database_activity() {
    global_test_init();
    for url in real_db_urls() {
        let host = host_of(&url);
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await.expect("connects");
        let (tables, indexes, size): (i64, i64, String) = sqlx::query_as(
            "SELECT COUNT(*) FILTER (WHERE relkind = 'r'), COUNT(*) FILTER (WHERE relkind = 'i'), pg_size_pretty(pg_database_size(current_database())) FROM pg_class",
        )
        .fetch_one(&pool)
        .await
        .expect("counts relations");
        eprintln!("{host}: {tables} tables, {indexes} indexes, {size}");
        eprintln!("  {}", writable(&pool).await);
        for (table, size, rows) in largest_tables(&pool).await {
            eprintln!("  {table}: {size}, about {rows} rows");
        }
        let active: Vec<(i32, Option<String>, Option<String>, Option<f64>, Option<String>, Vec<i32>, Option<String>)> = sqlx::query_as(
            r"SELECT pid, usename || ' / ' || application_name, state, EXTRACT(EPOCH FROM now() - xact_start)::float8,
                     wait_event_type || ': ' || wait_event, pg_blocking_pids(pid), LEFT(regexp_replace(query, '\s+', ' ', 'g'), 110)
                FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND (xact_start IS NOT NULL OR state = 'active')
               ORDER BY xact_start",
        )
        .fetch_all(&pool)
        .await
        .expect("reads the activity");
        for (pid, who, state, seconds, wait, blocked_by, query) in active {
            let (who, state, wait, query) = (who.unwrap_or_default(), state.unwrap_or_default(), wait.unwrap_or_default(), query.unwrap_or_default());
            eprintln!("  {pid} {who} [{state}] {:.0} s, waits for {wait:?}, blocked by {blocked_by:?}: {query}", seconds.unwrap_or_default());
        }
        let connections: Vec<(Option<String>, Option<String>, i64)> = sqlx::query_as(
            "SELECT usename::text, state, COUNT(*) FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1, 2 ORDER BY 3 DESC",
        )
        .fetch_all(&pool)
        .await
        .expect("counts connections");
        eprintln!("  connections: {connections:?}");
    }
}

/// The custom columns of an old table whose values the nodes lack: `column rows/not empty`, most first.
async fn values_nodes_lack(pool: &sqlx::PgPool, table: &str) -> String {
    let columns: Vec<(String, i64, i64)> = sqlx::query_as(&format!(
        "SELECT value.key, COUNT(*), COUNT(*) FILTER (WHERE value.value NOT IN ('null'::jsonb, '\"\"'::jsonb, '[]'::jsonb, '{{}}'::jsonb))
           FROM public.\"{table}\" old JOIN public.nodes node ON node.id = old.id, jsonb_each(old.custom_vals) AS value
          WHERE NOT node.custom_vals ? value.key GROUP BY value.key ORDER BY 2 DESC"
    ))
    .fetch_all(pool)
    .await
    .expect("compares the values");
    columns.iter().map(|(column, rows, filled)| format!("{column} {rows}/{filled}")).collect::<Vec<_>>().join(", ")
}

/// Read-only: the tables as they were before their rows became nodes (`migrated_t_*`, kept until someone confirms
/// they can go) — size, rows, and what of them the nodes lack: whole rows (deleted ones are still nodes), and
/// values of custom columns that the node has no value for.
///   cargo test compare_migrated_tables -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn compare_migrated_tables() {
    global_test_init();
    for url in real_db_urls() {
        let host = host_of(&url);
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await.expect("connects");
        let tables: Vec<(String, String)> = sqlx::query_as(
            r"SELECT relname::text, pg_size_pretty(pg_total_relation_size(pg_class.oid)) FROM pg_class
               WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname LIKE 'migrated\_t\_%'
               ORDER BY pg_total_relation_size(pg_class.oid) DESC",
        )
        .fetch_all(&pool)
        .await
        .expect("lists the old tables");
        eprintln!("{host}: {} old tables", tables.len());
        for (table, size) in tables {
            let compared: Result<(i64, i64, i64, Option<chrono::DateTime<chrono::Utc>>), _> = sqlx::query_as(&format!(
                "SELECT COUNT(*), COUNT(*) FILTER (WHERE node.id IS NULL),
                        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_object_keys(old.custom_vals) AS key WHERE NOT node.custom_vals ? key)),
                        MAX(old.when_last_modified)
                   FROM public.\"{table}\" old LEFT JOIN public.nodes node ON node.id = old.id"
            ))
            .fetch_one(&pool)
            .await;
            match compared {
                Ok((rows, missing, lacking, newest)) => {
                    eprintln!("  {table}: {size}, {rows} rows, {missing} not among the nodes, {lacking} with a value the node lacks, last edited {newest:?}");
                    if lacking > 0 {
                        eprintln!("    by column (rows, of them not empty): {}", values_nodes_lack(&pool, &table).await);
                    }
                }
                Err(error) => eprintln!("  {table}: {size}, not compared: {error}"),
            }
        }
    }
}

/// Read-only: test data that reached a database's real (`public`) schema — e.g. through a transaction-mode
/// pooler that dropped the test's `search_path`. Lists the sync tests' tables and the nodes in them.
///   cargo test list_test_data_in_public_schema -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn list_test_data_in_public_schema() {
    global_test_init();
    for url in real_db_urls() {
        let host = host_of(&url);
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
    global_test_init();
    for url in pooled_real_db_urls().into_iter().filter(|url| url.contains("-pooler.")) {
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
    for url in real_db_urls() {
        let host = host_of(&url);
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
    global_test_init();
    const CONNECTIONS: usize = 80;
    for url in pooled_real_db_urls().into_iter().filter(|url| url.contains("-pooler.")) {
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
    global_test_init();
    let apply = std::env::var("APPLY").as_deref() == Ok("1");
    for url in real_db_urls() {
        let host = host_of(&url);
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

/// Drops the schemas `inspect_leftover_test_schemas` lists, except those with nodes that no test seems to have made
/// and that the real tables do not have. Stops when the live server's reads would suffer: a drop that takes long.
/// Also on a database that is read-only because its disk is nearly full (Supabase, at 95 %): it can only come out of
/// that by dropping something. One schema at a time, so each gives its room back before the next one writes anything.
///   cargo test drop_leftover_test_schemas -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn drop_leftover_test_schemas() {
    global_test_init();
    for url in real_db_urls() {
        let (host, started) = (host_of(&url), std::time::Instant::now());
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await.expect("connects");
        // This connection only: https://supabase.com/docs/guides/platform/database-size
        sqlx::query("SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE").execute(&pool).await.expect("may write");
        let schemas = leftover_test_schemas(&pool).await;
        eprintln!("{host}: {} test schemas older than an hour", schemas.len());
        let (mut dropped, mut kept) = (0, 0);
        for schema in &schemas {
            match stray_nodes(&pool, schema).await {
                Ok(strays) if strays.iter().flatten().all(|node| node.in_public) => {}
                Ok(_) => {
                    eprintln!("{host}: keeping {schema}: it has nodes that may be real");
                    kept += 1;
                    continue;
                }
                Err(error) => panic!("{host}: could not look into {schema}: {error}"),
            }
            let one = std::time::Instant::now();
            // One statement at a time, each on its own: the server's own statements get their turn in between.
            sqlx::query(&format!("DROP SCHEMA IF EXISTS \"{schema}\" CASCADE"))
                .execute(&pool)
                .await
                .unwrap_or_else(|error| panic!("{host}: could not drop {schema} (after {dropped}): {error}"));
            dropped += 1;
            assert!(one.elapsed() < SLOW_DROP, "{host}: {schema} took {} s: the database is too busy, stopped after {dropped}", one.elapsed().as_secs());
            if dropped % 50 == 0 {
                eprintln!("{host}: {dropped} dropped in {} s", started.elapsed().as_secs());
            }
        }
        eprintln!("{host}: {dropped} dropped, {kept} kept, in {} s", started.elapsed().as_secs());
    }
}

/// Removes copies of built-in fields (position, when_deleted, id…) stored as custom values by older imports and
/// repairs (live tables only); reads ignore them already. Dry run unless APPLY=1. Edit times stay as they are (not an edit).
///   APPLY=1 cargo test remove_built_in_custom_values -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn remove_built_in_custom_values() {
    global_test_init();
    let apply = std::env::var("APPLY").as_deref() == Ok("1");
    let built_in = super::pg::BUILT_IN_FIELDS_SQL;
    for url in pooled_real_db_urls() {
        let started = std::time::Instant::now();
        let host = host_of(&url);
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
    global_test_init();
    let setting = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"));
    let mut stores = Vec::new();
    for (index, url) in real_db_urls().into_iter().enumerate() {
        stores.push(super::open(&format!("manual_db{index}"), &url).await.expect("opens"));
    }
    let names = (0..stores.len()).map(|index| format!("db{index}")).collect();
    let store = super::MultiStore::new_named(stores, names, sync_model::service::Announcer::default());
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
    global_test_init();
    let table_id = std::env::var("CELL_TABLE").unwrap_or_else(|_| "mcon".into());
    let mut pools = Vec::new();
    for url in real_db_urls() {
        let host = host_of(&url);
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
    global_test_init();
    for url in pooled_real_db_urls() {
        let host = host_of(&url);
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
