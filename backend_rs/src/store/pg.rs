use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

use anyhow::Result;
use async_trait::async_trait;
use fractional_index::FractionalIndex;
use sqlx::{postgres::PgPoolOptions, PgPool, Postgres, QueryBuilder, Row};

use super::DataStore;
use super::{EFFECTIVE_CLASSES, WHEN_HAPPENED};
use crate::store::{CellWrite, MoveOutcome, RelationMove};

/// Concurrent edits: later edit of a cell wins, atomic moves of nodes (see merge.rs).
mod history;
mod merge;
pub use merge::write_hlc;
use crate::{
    custom_column::CustomColumn,
    flag::CellFlag,
    hidden_column::HiddenColumn,
    hidden_row::HiddenRow,
    remark::{Remark, RemarkRow, RemarkTarget},
    table::Table,
    types::{PagedResponse, RowQuery},
};

pub struct PgStore {
    pub(super) pool: PgPool,
    db_id: String,
    /// Column IDs known to exist per table. Avoids hitting the DB on every batch
    /// when auto-detected columns were already created in a previous upload.
    known_cols:
        std::sync::RwLock<std::collections::HashMap<String, std::collections::HashSet<String>>>,
    /// Nested column IDs whose source_path/parent metadata was written from
    /// observed row data in this process.
    known_nested_defs:
        std::sync::RwLock<std::collections::HashMap<String, std::collections::HashSet<String>>>,
    /// Tables whose existing row JSON has already been scanned for missing
    /// nested column definitions in this process.
    nested_row_repairs: std::sync::RwLock<HashSet<String>>,
    /// Table IDs for which ensure_user_table has already run in this process.
    /// Avoids re-running ~10 DDL statements (all IF NOT EXISTS) on every write.
    ensured_tables: std::sync::RwLock<HashSet<String>>,
    /// "table_id\x00field_id" keys for which ensure_many_to_many_field has run.
    ensured_m2m_fields: std::sync::RwLock<HashSet<String>>,
}

/// Infer display type from a JSON value.
fn infer_col_types(v: &serde_json::Value) -> Vec<String> {
    match v {
        serde_json::Value::Number(_) => vec!["numeric".into()],
        serde_json::Value::Bool(_) => vec!["boolean".into()],
        serde_json::Value::Array(_) => vec!["array".into()],
        _ => vec!["text".into()],
    }
}

fn non_blank_text(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

/// Id of the signed-in user the current request runs for (None when signed out).
fn actor_id() -> Option<String> {
    crate::auth::current_actor().map(|actor| actor.user_id)
}

/// Every node lives in this one physical table, whatever tables (views) show it: a node's classes can change
/// at any time — a field edit, never a move between tables.
const NODES_SCOPE: &str = "nodes";
/// How often a test tries to connect before it fails.
#[cfg(test)]
const SCHEMA_CONNECT_TRIES: u32 = 3;

/// Class of the class nodes (the Classes view shows them).
const CLASSES_CLASS: &str = "classes";

/// Where a table's rows are stored: the registry for the tables meta-table, the one node store otherwise.
/// Node ids are global, so row-level data (relations, grants) is keyed by this scope, not by the view.
fn node_scope(table_id: &str) -> &str {
    match table_id {
        TABLES_REGISTRY_ID => TABLES_REGISTRY_ID,
        COLUMNS_SCOPE => COLUMNS_SCOPE,
        _ => NODES_SCOPE,
    }
}

/// Node scope of the columns (docs/columns-as-nodes.md): a node table of its own (`columns`); the column tree is
/// its `parent_child` relation, whose top-level parents are the classes / views the columns belong to.
const COLUMNS_SCOPE: &str = "columns";

/// The physical table of a view's rows: always the node store (views filter it by class).
fn user_table_ident(_table_id: &str) -> String {
    format!("\"{NODES_SCOPE}\"")
}

/// A table from before the node store (`t_<id>`); only the one-time migration reads it.
fn legacy_table_ident(table_id: &str) -> String {
    format!("\"t_{}\"", table_id.replace('"', ""))
}

/// Adds `class_id` to the nodes `$1` (text[]) — both the relation rows and the `classes` column — without
/// touching anything else on them. `$2` is the class id.
const ADD_CLASS_RELATION_SQL: &str = "INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id, when_created)
     SELECT 'nodes', node_id, 'classes', $2, NOW() FROM unnest($1::text[]) AS node_id
     ON CONFLICT DO NOTHING";
const ADD_CLASS_COLUMN_SQL: &str = "UPDATE nodes SET classes = COALESCE(classes, '[]'::jsonb) || jsonb_build_array($2::text)
     WHERE id = ANY($1) AND NOT COALESCE(classes, '[]'::jsonb) ? $2";

/// Id of the meta-table whose rows are the user-visible tables (backed by `tables`, not `t_tables`).
const TABLES_REGISTRY_ID: &str = "tables";

/// Built-in row column holding the manual order key (fractional index; NULL = not yet ordered).
const ROW_POSITION_COL: &str = "position";

/// Cells of a view's registry row that set one entry of a map in `view_options` (one entry per write): a validation
/// rule (`column_validation__<column id>`, `row_validation__<row id>`, `subtree_validation__<row id>` = the row and
/// everything under it), a summary over the view's rows (`summary__<summary id>`, its formula; `summary_title__<summary id>`, its title),
/// a pivot table (`pivot__<pivot id>`), a column's colour rules (`column_color__<column id>`, JSON; structable/services/viewColors.ts)
/// or a column's number format (`column_format__<column id>`, JSON; structable/services/viewFormats.ts).
const VIEW_RULE_PREFIXES: [(&str, &str); 8] = [
    ("column_validation__", "column_validations"),
    ("row_validation__", "row_validations"),
    ("subtree_validation__", "subtree_validations"),
    ("summary__", "summaries"),
    ("summary_title__", "summary_titles"),
    ("pivot__", "pivots"),
    ("column_color__", "column_colors"),
    ("column_format__", "column_formats"),
];

/// `(view_options key, column or row id)` when `col_id` sets a validation rule of a view.
fn view_rule_key(col_id: &str) -> Option<(&'static str, &str)> {
    VIEW_RULE_PREFIXES.iter().find_map(|(prefix, key)| {
        col_id.strip_prefix(prefix).filter(|target_id| !target_id.is_empty()).map(|target_id| (*key, target_id))
    })
}

/// Fields a row has as columns (or computes), never as custom values: a write leaves them out of `custom_vals`,
/// and a read lets no custom value stand in for them (copies stored by older imports and repairs masked the
/// real value, e.g. a stale `position` hid a row's place in the manual order).
pub(super) const BUILT_IN_FIELDS_SQL: &str = concat!(
    "ARRAY['id', 'table_id', 'full_name', 'classes', 'parent_child', 'position', ",
    "'who_created', 'when_created', 'who_last_modified', 'when_last_modified', 'when_last_touched', 'modify_count', ",
    "'user_ids_can_read', 'when_deleted', 'cell_hlc', 'effective_classes']::text[]"
);

/// A page row's built-in fields as JSON: (field, SQL over a `nodes` row).
const PAGE_ROW_BUILT_IN_FIELDS: &[(&str, &str)] = &[
    ("full_name", "full_name"),
    ("when_created", "when_created"),
    ("who_created", "who_created"),
    ("when_last_modified", "when_last_modified"),
    ("when_last_touched", "when_last_touched"),
    ("who_last_modified", "who_last_modified"),
    ("user_ids_can_read", "user_ids_can_read"),
    ("classes", "COALESCE(classes, '[]'::jsonb)"),
    ("effective_classes", "effective_classes"),
    ("position", "position"),
    ("parent_child", "COALESCE(parent_child, '[]'::jsonb)"),
    ("when_deleted", "when_deleted"),
];

/// SQL: a `nodes` row as a page row's JSON: every field, or (`select`) its id and only the columns named.
/// `select` holds plain column ids only (`RowQuery::select`), so they are safe to write into the SQL.
fn page_row_json_sql(select: Option<&[String]>) -> String {
    let built_in = |wanted: &dyn Fn(&str) -> bool| {
        PAGE_ROW_BUILT_IN_FIELDS.iter().filter(|(field, _)| wanted(field)).map(|(field, sql)| format!(", '{field}', {sql}")).collect::<String>()
    };
    let Some(columns) = select else {
        return format!("(jsonb_build_object('id', id{}) || (custom_vals - {BUILT_IN_FIELDS_SQL}))", built_in(&|_| true));
    };
    let custom = selected_custom_columns_sql(columns);
    format!(
        "(jsonb_build_object('id', id{}) || COALESCE((SELECT jsonb_object_agg(key, value) FROM jsonb_each(custom_vals) WHERE key IN ({custom})), '{{}}'::jsonb))",
        built_in(&|field| columns.iter().any(|column| column == field)),
    )
}

/// SQL: the matrix cells a page row brings along: all, or (`select`) only those of the columns named.
fn selected_matrix_filter_sql(select: Option<&[String]>) -> String {
    select.map(|columns| format!(" AND column_id IN ({})", selected_custom_columns_sql(columns))).unwrap_or_default()
}

/// SQL: the non-built-in column ids of a `select` as a list of string literals (`NULL` when none: matches nothing).
fn selected_custom_columns_sql(columns: &[String]) -> String {
    let custom: Vec<String> = columns
        .iter()
        .filter(|column| column.as_str() != "id" && !PAGE_ROW_BUILT_IN_FIELDS.iter().any(|(field, _)| field == column))
        .filter(|column| column.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
        .map(|column| format!("'{column}'"))
        .collect();
    if custom.is_empty() { "NULL".to_owned() } else { custom.join(", ") }
}

/// Row fields stored as many-to-many relations; a cell write replaces the whole id list.
const RELATION_FIELDS: [&str; 2] = ["classes", "parent_child"];

/// A node's class lists, each its own indexed column: its own classes, and those with the inherited ones.
const CLASS_LIST_COLUMNS: [&str; 2] = ["classes", EFFECTIVE_CLASSES];

/// Physical table holding the rows of `table_id` (the registry for the meta-table).
fn row_table_ident(table_id: &str) -> String {
    match table_id {
        TABLES_REGISTRY_ID => TABLES_REGISTRY_ID.to_string(),
        COLUMNS_SCOPE => COLUMNS_SCOPE.to_string(),
        _ => user_table_ident(table_id),
    }
}

/// SELECT list producing a `CustomColumn` from the `columns` node table aliased as `c`: its settings are its
/// custom_vals. `parent`: SQL for its parent in the column tree (a group column, or the class / view it belongs
/// to); `frozen`: SQL for whether the view freezes it.
fn column_projection(c: &str, parent: &str, frozen: &str) -> String {
    format!(
        "{c}.id::text, NULLIF(BTRIM({c}.full_name), '') AS title,
         {c}.custom_vals->>'description' AS description, {c}.custom_vals->>'expression' AS expression,
         NULL::text AS position_before, NULL::text AS position_after,
         COALESCE(({c}.custom_vals->>'read_only')::boolean, false) AS read_only,
         COALESCE(NULLIF(jsonb_text_array({c}.custom_vals->'types'), ARRAY[]::TEXT[]), ARRAY['text']) AS types,
         NULLIF(jsonb_text_array({c}.custom_vals->'source_path'), ARRAY[]::TEXT[]) AS source_path,
         jsonb_text_array({c}.custom_vals->'data_types') AS data_types,
         (COALESCE(({c}.custom_vals->>'is_group')::boolean, false) OR jsonb_array_length({c}.parent_child) > 0) AS is_group,
         CASE WHEN EXISTS (SELECT 1 FROM columns pc WHERE pc.id = ({parent})) THEN ARRAY[({parent})] ELSE ARRAY[]::TEXT[] END AS parent_ids,
         ({frozen}) AS is_frozen,
         NULLIF({c}.custom_vals->>'ref_table_id', '') AS ref_table_id,
         jsonb_text_array({c}.custom_vals->'ref_class_ids') AS ref_class_ids,
         ({parent}) AS tree_parent_id,
         column_owners({c}.id) AS owner_ids,
         COALESCE(({c}.custom_vals->>'required')::boolean, false) AS required"
    )
}

/// SQL: the parent of column `c` in the column tree (one of them, when it was given to several classes).
fn column_parent_sql(c: &str) -> String {
    format!("(SELECT m.row_id FROM many_to_many_assignments m WHERE m.table_id = 'columns' AND m.field_id = 'parent_child' AND m.item_id = {c}.id LIMIT 1)")
}

/// SQL: whether view `view` (a bind like `$1`) freezes column `c`.
fn column_frozen_sql(c: &str, view: &str) -> String {
    format!("COALESCE((SELECT (t.view_options->'frozen_column_ids') ? {c}.id FROM tables t WHERE t.id = {view}), false)")
}

/// The column tree of view `$1`: the view's own columns, its classes' and their superclasses' (`class_depth` up the
/// lineage), and its classes' subclasses' (negative `class_depth` down the tree; their cells show greyed for items
/// without them), each with its sub-columns down `parent_child`, in position order (`sort_path`). A column reached
/// twice (inherited along two paths, or given to two classes) counts once: nearest first, inside its group rather
/// than beside it. A class inherits as `class_links()` says. Ends with CTE `view_columns`.
const VIEW_COLUMNS_CTE: &str = "WITH RECURSIVE class_lineage(class_id, depth, path) AS (
   SELECT roots.class_id, 0, ARRAY[roots.class_id]
   FROM (
     SELECT DISTINCT class_id
     FROM (
       SELECT view_class.class_id
       FROM tables t
       CROSS JOIN LATERAL unnest(COALESCE(t.class_ids, ARRAY[t.id])) AS view_class(class_id)
       WHERE t.id = $1
       UNION
       SELECT child_class.class_id
       FROM tables t
       CROSS JOIN LATERAL jsonb_array_elements_text(t.view_options->'child_class_ids') AS child_class(class_id)
       WHERE t.id = $1
         AND jsonb_typeof(t.view_options->'child_class_ids') = 'array'
     ) view_classes
   ) roots
   UNION ALL
   SELECT link.superclass_id, lineage.depth + 1, lineage.path || link.superclass_id
   FROM class_lineage lineage
   JOIN class_links() link ON link.subclass_id = lineage.class_id
   WHERE NOT link.superclass_id = ANY(lineage.path)
 ),
 class_descendants(class_id, depth, path) AS (
   SELECT class_id, 0, path FROM class_lineage WHERE depth = 0
   UNION ALL
   SELECT link.subclass_id, descendant.depth - 1, descendant.path || link.subclass_id
   FROM class_descendants descendant
   JOIN class_links() link ON link.superclass_id = descendant.class_id
   WHERE NOT link.subclass_id = ANY(descendant.path)
 ),
 column_roots(root_id, scope_priority, class_depth) AS (
   SELECT $1::text, 0, 0
   UNION ALL
   SELECT class_id, 1, depth FROM class_lineage
   UNION ALL
   SELECT class_id, 2, depth FROM class_descendants WHERE depth < 0
 ),
 column_tree(column_id, parent_id, scope_priority, class_depth, sort_path, depth) AS (
   SELECT m.item_id, m.row_id, r.scope_priority, r.class_depth, ARRAY[COALESCE(m.position, '') COLLATE \"C\"], 0
   FROM column_roots r
   JOIN many_to_many_assignments m ON m.table_id = 'columns' AND m.field_id = 'parent_child' AND m.row_id = r.root_id
   UNION ALL
   SELECT m.item_id, m.row_id, t.scope_priority, t.class_depth, t.sort_path || (COALESCE(m.position, '') COLLATE \"C\"), t.depth + 1
   FROM column_tree t
   JOIN many_to_many_assignments m ON m.table_id = 'columns' AND m.field_id = 'parent_child' AND m.row_id = t.column_id
   WHERE t.depth < 32
 ),
 view_columns AS (
   SELECT DISTINCT ON (column_id) column_id, parent_id, scope_priority, class_depth, sort_path
   FROM column_tree
   ORDER BY column_id, scope_priority, class_depth, cardinality(sort_path) DESC, parent_id
 )";

/// Column types a column may list (`rating_max_N`: a rating of N stars, 1..20).
fn validate_column_types(types: &[String], data_types: &[String]) -> Result<()> {
    const KNOWN: &[&str] = &[
        "text", "integer", "bigint", "numeric", "boolean", "url", "array", "jsonb", "timestamptz", "rating",
        "reference", "file", "matrix", "triangular", "tristate",
    ];
    const DATA: &[&str] = &["numeric", "text", "categorical", "boolean"];
    let rating_max = |t: &str| t.strip_prefix("rating_max_").and_then(|n| n.parse::<u8>().ok()).is_some_and(|n| (1..=20).contains(&n));
    if types.is_empty() {
        return Err(super::MissingReference("a column needs at least one type".to_string()).into());
    }
    if let Some(bad) = types.iter().find(|t| !KNOWN.contains(&t.as_str()) && !rating_max(t)) {
        return Err(super::MissingReference(format!("unknown column type '{bad}'")).into());
    }
    if let Some(bad) = data_types.iter().find(|t| !DATA.contains(&t.as_str())) {
        return Err(super::MissingReference(format!("unknown column data type '{bad}'")).into());
    }
    Ok(())
}

/// A column's settings that are written as its cells (docs/columns-as-nodes.md, phase 3): `full_name` is its
/// name, the others are kept in its `custom_vals`. Its place in the tree is moved, never written as a cell.
const COLUMN_SETTING_CELLS: [&str; 9] = ["full_name", "description", "expression", "types", "data_types", "source_path", "is_group", "ref_class_ids", "required"];

/// Strings of a list cell value, or a refusal naming the setting.
fn column_setting_texts(col_id: &str, value: &serde_json::Value) -> Result<Vec<String>> {
    value
        .as_array()
        .and_then(|items| items.iter().map(|item| item.as_str().map(str::to_owned)).collect::<Option<Vec<_>>>())
        .ok_or_else(|| crate::store::Refusal(format!("column setting {col_id} must be a list of texts")).into())
}

/// Row JSON for a `tables` registry entry, shaped like a regular row.
const TABLES_ROW_JSON: &str = "jsonb_build_object(
   'id', id,
   'full_name', title,
   'title', title,
   'description', description,
   'who_created', who_created,
   'when_created', when_created,
   'who_last_modified', who_last_modified,
   'when_last_modified', when_last_modified,
   'modify_count', modify_count,
   'user_ids_can_read', user_ids_can_read,
   'parent_child', parent_child,
   'class_ids', COALESCE(class_ids, ARRAY[id]),
   'child_class_ids', view_options->'child_class_ids',
   'when_deleted', when_deleted
 )";

#[derive(Default)]
struct AutoCreateColumnsStats {
    rows_scanned: usize,
    specs_found: usize,
    missing_columns: usize,
    created_columns: usize,
    discovery_ms: u128,
    cache_filter_ms: u128,
    upsert_ms: u128,
    total_ms: u128,
}

impl AutoCreateColumnsStats {
    fn add(&mut self, other: AutoCreateColumnsStats) {
        self.rows_scanned += other.rows_scanned;
        self.specs_found += other.specs_found;
        self.missing_columns += other.missing_columns;
        self.created_columns += other.created_columns;
        self.discovery_ms += other.discovery_ms;
        self.cache_filter_ms += other.cache_filter_ms;
        self.upsert_ms += other.upsert_ms;
        self.total_ms += other.total_ms;
    }
}

fn schema_statement_hash(stmt: &str) -> String {
    let mut hash = 0xcbf29ce484222325u64;
    for byte in stmt.replace("\r\n", "\n").trim().as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn schema_statement_id(stmt: &str) -> String {
    let mut id = String::new();
    let mut last_was_separator = false;

    for ch in stmt.trim().chars().flat_map(|ch| ch.to_lowercase()) {
        let is_word = ch.is_ascii_alphanumeric();
        if is_word {
            id.push(ch);
            last_was_separator = false;
        } else if !last_was_separator && !id.is_empty() {
            id.push('_');
            last_was_separator = true;
        }
        if id.len() >= 160 {
            break;
        }
    }

    while id.ends_with('_') {
        id.pop();
    }
    id
}

impl PgStore {
    /// The classes view `view_id` shows. A view made for a new class that now shows other classes leaves that
    /// class out: while nothing is of that class yet (no item, no subclass), it is deleted (to the recycle bin), so
    /// creating a table of existing classes leaves no empty class behind.
    async fn set_view_classes(&self, view_id: &str, class_ids: &[String]) -> Result<()> {
        let mut transaction = self.pool.begin().await?;
        sqlx::query(
            "UPDATE tables SET class_ids = $2, when_last_modified = NOW(), modify_count = modify_count + 1 WHERE id = $1",
        )
        .bind(view_id)
        .bind(class_ids)
        .execute(&mut *transaction)
        .await?;
        if !class_ids.iter().any(|class_id| class_id == view_id) {
            sqlx::query(
                "UPDATE nodes SET when_deleted = NOW()
                  WHERE id = $1 AND when_deleted IS NULL AND classes ? $2 AND jsonb_array_length(parent_child) = 0
                    AND NOT EXISTS (SELECT 1 FROM nodes other
                                     WHERE other.when_deleted IS NULL AND other.id <> $1
                                       AND (other.classes ? $1 OR other.superclasses ? $1))",
            )
            .bind(view_id)
            .bind(CLASSES_CLASS)
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// Sets (or, given null / an empty text, removes) the validation rule of one column or row of a view.
    async fn set_view_rule(&self, view_id: &str, key: &str, target_id: &str, value: &serde_json::Value) -> Result<()> {
        let rule = match value {
            serde_json::Value::Null => None,
            serde_json::Value::String(text) if text.trim().is_empty() => None,
            serde_json::Value::String(text) => Some(text.clone()),
            _ => anyhow::bail!("a validation rule or a summary must be a text (or null to remove it)"),
        };
        sqlx::query(
            "UPDATE tables SET view_options = CASE WHEN $4::text IS NULL
                    THEN view_options #- ARRAY[$2, $3]
                    ELSE jsonb_set(view_options || jsonb_build_object($2, COALESCE(view_options->$2, '{}'::jsonb)),
                                   ARRAY[$2, $3], to_jsonb($4::text)) END,
                  when_last_modified = NOW(), modify_count = modify_count + 1
              WHERE id = $1",
        )
        .bind(view_id)
        .bind(key)
        .bind(target_id)
        .bind(rule)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Upserts registry rows (shaped like TABLES_ROW_JSON) into `tables`, keeping the incoming
    /// `when_last_modified`; an existing entry changes only when the incoming one is strictly newer.
    async fn reconcile_tables_registry(&self, rows: &[serde_json::Value]) -> Result<usize> {
        let count: i64 = sqlx::query_scalar(
            "WITH incoming AS (
               SELECT DISTINCT ON (r->>'id')
                 r->>'id' AS id,
                 COALESCE(NULLIF(r->>'full_name', ''), NULLIF(r->>'title', ''), r->>'id') AS title,
                 r->>'description' AS description,
                 r->>'tagline' AS tagline,
                 r->>'who_created' AS who_created,
                 COALESCE((r->>'when_created')::timestamptz, NOW()) AS when_created,
                 r->>'who_last_modified' AS who_last_modified,
                 (r->>'when_last_modified')::timestamptz AS when_last_modified,
                 COALESCE(ARRAY(SELECT jsonb_array_elements_text(r->'user_ids_can_read')), ARRAY[]::TEXT[]) AS user_ids_can_read,
                 COALESCE(r->'parent_child', '[]'::jsonb) AS parent_child,
                 (r->>'when_deleted')::timestamptz AS when_deleted
               FROM jsonb_array_elements($1::jsonb) AS r
               WHERE r->>'id' IS NOT NULL AND r->>'when_last_modified' IS NOT NULL
               ORDER BY r->>'id'
             ),
             upserted AS (
               INSERT INTO tables AS t (id, title, description, tagline, who_created, when_created,
                                        who_last_modified, when_last_modified, user_ids_can_read, parent_child, when_deleted)
               SELECT id, title, description, tagline, who_created, when_created,
                      who_last_modified, when_last_modified, user_ids_can_read, parent_child, when_deleted FROM incoming
               ON CONFLICT (id) DO UPDATE SET
                 title              = EXCLUDED.title,
                 description        = EXCLUDED.description,
                 tagline            = COALESCE(EXCLUDED.tagline, t.tagline),
                 who_last_modified  = EXCLUDED.who_last_modified,
                 when_last_modified = EXCLUDED.when_last_modified,
                 user_ids_can_read  = EXCLUDED.user_ids_can_read,
                 parent_child       = EXCLUDED.parent_child,
                 when_deleted       = EXCLUDED.when_deleted,
                 modify_count       = t.modify_count + 1
               WHERE EXCLUDED.when_last_modified > t.when_last_modified
               RETURNING 1
             ) SELECT COUNT(*) FROM upserted",
        )
        .bind(serde_json::Value::Array(rows.to_vec()))
        .fetch_one(&self.pool)
        .await?;
        tracing::info!(upserted = count, "reconcile_tables_registry");
        Ok(count as usize)
    }

    pub async fn connect(db_id: &str, url: &str) -> Result<Self> {
        let short = url.split('@').last().unwrap_or(url);
        let max_conn = crate::db_config::max_connections(db_id)
            .or_else(|| std::env::var("PG_MAX_CONNECTIONS").ok().and_then(|s| s.parse::<u32>().ok()))
            .unwrap_or(10);
        let acquire_secs = std::env::var("PG_ACQUIRE_TIMEOUT_SECS")
            .ok()
            .and_then(|s| s.parse::<u64>().ok())
            // A slow database (waking from suspend, far away) holds its connections for seconds: waiting
            // longer for one beats failing a burst of requests with "pool timed out".
            .unwrap_or(15);
        // Serverless Postgres (Neon) suspends idle compute and silently drops sockets; a pooled
        // connection that outlived that hangs until acquire_timeout ("pool timed out ...") forever.
        // Close idle connections before the ~5 min suspend and recycle all of them periodically.
        let options = PgPoolOptions::new()
            .max_connections(max_conn)
            .acquire_timeout(Duration::from_secs(acquire_secs))
            .idle_timeout(Some(Duration::from_secs(60)))
            .max_lifetime(Some(Duration::from_secs(15 * 60)))
            .test_before_acquire(true);
        // A database that does not answer at start (Neon waking up, a network blip) stays one of the stores and
        // connects on first use: dropping it would send every write of this run to the others only, and the
        // stores would diverge until a restart. Its failed writes are logged, and reads repair it from the others.
        let pool = match options.clone().connect(url).await {
            Ok(pool) => pool,
            Err(e) => {
                tracing::error!(db_id, url = short, error = %e, "PgStore: cannot connect now; kept, connecting on first use");
                options
                    .connect_lazy(url)
                    .map_err(|e| anyhow::anyhow!("PgStore({db_id}): bad address {short}: {e}"))?
            }
        };
        tracing::info!(
            db_id,
            url = short,
            max_conn,
            acquire_timeout_secs = acquire_secs,
            "PgStore: connected"
        );
        Ok(Self {
            pool,
            db_id: db_id.to_string(),
            known_cols: Default::default(),
            known_nested_defs: Default::default(),
            nested_row_repairs: Default::default(),
            ensured_tables: Default::default(),
            ensured_m2m_fields: Default::default(),
        })
    }

    /// A pool every connection of which works in `schema` (made when missing).
    #[cfg(test)]
    pub(super) fn schema_pool(schema: &str, max_connections: u32) -> PgPoolOptions {
        let schema = schema.to_string();
        PgPoolOptions::new()
            .max_connections(max_connections)
            .acquire_timeout(Duration::from_secs(30))
            .after_connect(move |conn, _meta| {
                let schema = schema.clone();
                Box::pin(async move {
                    sqlx::query(&format!("CREATE SCHEMA IF NOT EXISTS \"{schema}\"")).execute(&mut *conn).await?;
                    sqlx::query(&format!("SET search_path TO \"{schema}\"")).execute(&mut *conn).await?;
                    // By which the end of the test finds its connections (test_databases.rs).
                    sqlx::query(&format!("SET application_name TO \"{schema}\"")).execute(&mut *conn).await?;
                    Ok(())
                })
            })
    }

    /// Connect with a dedicated PostgreSQL schema.
    ///
    /// Every connection in the pool runs `CREATE SCHEMA IF NOT EXISTS` and
    /// `SET search_path` on first use, so all DDL and DML goes to `schema`
    /// instead of `public`. Useful for test isolation: each test gets its own
    /// schema and can run in parallel without touching shared tables.
    #[cfg(test)]
    pub async fn connect_with_schema(
        db_id: &str,
        url: &str,
        schema: &str,
        max_connections: u32,
    ) -> Result<Self> {
        let short = url.split('@').last().unwrap_or(url);
        let mut tried = 1;
        let pool = loop {
            match Self::schema_pool(schema, max_connections).connect(url).await {
                Ok(pool) => break pool,
                // Many tests start at once, and a far-away database then may not answer a login in time.
                Err(e) if tried < SCHEMA_CONNECT_TRIES => {
                    eprintln!("PgStore({db_id}, schema={schema}): try {tried} to connect to {short} failed, trying again: {e}");
                    tokio::time::sleep(Duration::from_secs(5 * u64::from(tried))).await;
                    tried += 1;
                }
                Err(e) => anyhow::bail!("PgStore({db_id}, schema={schema}): failed to connect to {short} {tried} times: {e}"),
            }
        };
        tracing::info!(db_id, url = short, schema, "PgStore: connected with schema");
        Ok(Self {
            pool,
            db_id: db_id.to_string(),
            known_cols: Default::default(),
            known_nested_defs: Default::default(),
            nested_row_repairs: Default::default(),
            ensured_tables: Default::default(),
            ensured_m2m_fields: Default::default(),
        })
    }

    /// Create a physical PG table for a user table if it doesn't yet exist.
    /// Also adds a GIN index on `custom_vals` for fast JSONB lookups.
    pub async fn ensure_user_table(&self, table_id: &str) -> Result<()> {
        // Every view's rows are nodes: one physical table (names below are built from "nodes").
        let _view_id = table_id;
        let table_id = NODES_SCOPE;
        if self.ensured_tables.read().unwrap().contains(table_id) {
            return Ok(());
        }
        let tname = user_table_ident(table_id);
        sqlx::query(&format!(
            r#"CREATE TABLE IF NOT EXISTS {tname} (
                id                TEXT        PRIMARY KEY,
                when_created      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                when_last_modified TIMESTAMPTZ,
                who_created       TEXT,
                who_last_modified TEXT,
                modify_count      INTEGER     NOT NULL DEFAULT 0,
                full_name         TEXT        NOT NULL DEFAULT '',
                custom_vals       JSONB       NOT NULL DEFAULT '{{}}',
                classes           JSONB       NOT NULL DEFAULT '[]',
                parent_child      JSONB       NOT NULL DEFAULT '[]',
                when_deleted      TIMESTAMPTZ
            )"#
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table({table_id}): {e}"))?;

        sqlx::query(&format!(
            "ALTER TABLE {tname} ADD COLUMN IF NOT EXISTS full_name TEXT NOT NULL DEFAULT ''"
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table full_name column({table_id}): {e}"))?;

        // A never-edited row was last modified when it was created (not "unknown").
        for sql in [
            format!("ALTER TABLE {tname} ALTER COLUMN when_last_modified SET DEFAULT NOW()"),
            format!("UPDATE {tname} SET when_last_modified = when_created WHERE when_last_modified IS NULL"),
        ] {
            sqlx::query(&sql)
                .execute(&self.pool)
                .await
                .map_err(|e| anyhow::anyhow!("ensure_user_table when_last_modified({table_id}): {e}"))?;
        }

        // Names kept in custom_vals by older code move to full_name. A node with no name stays unnamed (never its
        // id: this runs on every start, and a node just added, not named yet, was renamed to its id).
        sqlx::query(&format!(
            "UPDATE {tname}
             SET full_name = COALESCE(
               NULLIF(full_name, ''),
               NULLIF(custom_vals->>'full_name', ''),
               NULLIF(custom_vals->>'title', ''),
               NULLIF(custom_vals->>'name', ''),
               ''
             )
             WHERE full_name = ''"
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table full_name backfill({table_id}): {e}"))?;

        sqlx::query(&format!(
            "UPDATE {tname}
             SET custom_vals = custom_vals - 'full_name'
             WHERE custom_vals ? 'full_name'"
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table full_name cleanup({table_id}): {e}"))?;

        // Ensure classes column exists for tables created before this migration.
        sqlx::query(&format!(
            "ALTER TABLE {tname} ADD COLUMN IF NOT EXISTS classes JSONB NOT NULL DEFAULT '[]'::jsonb"
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table classes column({table_id}): {e}"))?;

        sqlx::query(&format!(
            "ALTER TABLE {tname} ADD COLUMN IF NOT EXISTS parent_child JSONB NOT NULL DEFAULT '[]'::jsonb"
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table parent_child column({table_id}): {e}"))?;

        // Manual row order: fractional-index keys, compared bytewise (COLLATE "C").
        for (what, sql) in [
            ("column", format!("ALTER TABLE {tname} ADD COLUMN IF NOT EXISTS {ROW_POSITION_COL} TEXT COLLATE \"C\"")),
            (
                "index",
                format!(
                    "CREATE INDEX IF NOT EXISTS \"idx_{}_{ROW_POSITION_COL}\" ON {tname} ({ROW_POSITION_COL}, when_created)",
                    table_id.replace('"', "")
                ),
            ),
        ] {
            sqlx::query(&sql)
                .execute(&self.pool)
                .await
                .map_err(|e| anyhow::anyhow!("ensure_user_table position {what}({table_id}): {e}"))?;
        }

        // When each cell was last edited ({column id: hybrid logical clock}): the later edit wins (merge.rs).
        sqlx::query(&format!(
            "ALTER TABLE {tname} ADD COLUMN IF NOT EXISTS cell_hlc JSONB NOT NULL DEFAULT '{{}}'::jsonb"
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table cell_hlc column({table_id}): {e}"))?;

        sqlx::query(&format!(
            "ALTER TABLE {tname} ADD COLUMN IF NOT EXISTS when_deleted TIMESTAMPTZ"
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table when_deleted column({table_id}): {e}"))?;

        sqlx::query(&format!(
            "CREATE INDEX IF NOT EXISTS \"idx_{}_when_deleted\" \
             ON {tname} (when_deleted) WHERE when_deleted IS NOT NULL",
            table_id.replace('"', "")
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table when_deleted index({table_id}): {e}"))?;

        // Every node has both timestamps: when_last_modified starts at creation and any change to the
        // row's data (cells, children, classes, order, deletion) stamps it (see set_row_when_last_modified).
        for (what, sql) in [
            ("backfill", format!("UPDATE {tname} SET when_last_modified = when_created WHERE when_last_modified IS NULL")),
            ("default", format!("ALTER TABLE {tname} ALTER COLUMN when_last_modified SET DEFAULT NOW()")),
            ("not null", format!("ALTER TABLE {tname} ALTER COLUMN when_last_modified SET NOT NULL")),
            (
                "trigger",
                format!(
                    "CREATE OR REPLACE TRIGGER \"trg_t_{}_when_last_modified\" BEFORE UPDATE ON {tname} \
                     FOR EACH ROW EXECUTE FUNCTION set_row_when_last_modified()",
                    table_id.replace('"', "")
                ),
            ),
        ] {
            sqlx::query(&sql)
                .execute(&self.pool)
                .await
                .map_err(|e| anyhow::anyhow!("ensure_user_table when_last_modified {what}({table_id}): {e}"))?;
        }

        // When the node was last touched: opened (touch_row) or edited (the trigger above), for "recently used".
        for (what, sql) in [
            ("column", format!("ALTER TABLE {tname} ADD COLUMN IF NOT EXISTS when_last_touched TIMESTAMPTZ")),
            ("backfill", format!("UPDATE {tname} SET when_last_touched = when_last_modified WHERE when_last_touched IS NULL")),
            // No default: a new node starts at its When Created (set_row_when_last_touched_at_start), not the server's now.
            ("no default", format!("ALTER TABLE {tname} ALTER COLUMN when_last_touched DROP DEFAULT")),
            ("not null", format!("ALTER TABLE {tname} ALTER COLUMN when_last_touched SET NOT NULL")),
            (
                "start trigger",
                format!(
                    "CREATE OR REPLACE TRIGGER \"trg_t_{}_when_last_touched_at_start\" BEFORE INSERT ON {tname} \
                     FOR EACH ROW EXECUTE FUNCTION set_row_when_last_touched_at_start()",
                    table_id.replace('"', "")
                ),
            ),
            (
                "index",
                format!(
                    "CREATE INDEX IF NOT EXISTS \"idx_t_{}_when_last_touched\" ON {tname} (when_last_touched)",
                    table_id.replace('"', "")
                ),
            ),
        ] {
            sqlx::query(&sql)
                .execute(&self.pool)
                .await
                .map_err(|e| anyhow::anyhow!("ensure_user_table when_last_touched {what}({table_id}): {e}"))?;
        }

        for (what, sql) in [
            (
                "column",
                format!("ALTER TABLE {tname} ADD COLUMN IF NOT EXISTS user_ids_can_read TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]"),
            ),
            (
                "index",
                format!(
                    "CREATE INDEX IF NOT EXISTS \"idx_t_{}_user_ids_can_read\" ON {tname} USING GIN (user_ids_can_read)",
                    table_id.replace('"', "")
                ),
            ),
        ] {
            sqlx::query(&sql)
                .execute(&self.pool)
                .await
                .map_err(|e| anyhow::anyhow!("ensure_user_table user_ids_can_read {what}({table_id}): {e}"))?;
        }

        sqlx::query(&format!(
            "CREATE INDEX IF NOT EXISTS \"idx_{table_id}_custom_vals\" \
             ON {tname} USING GIN (custom_vals)"
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table index({table_id}): {e}"))?;

        sqlx::query(&format!(
            "CREATE INDEX IF NOT EXISTS \"idx_{}_full_name_fts\"
             ON {tname} USING GIN (to_tsvector('simple', COALESCE(full_name, '')))",
            table_id.replace('"', "")
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table full_name fts index({table_id}): {e}"))?;

        sqlx::query(&format!(
            "CREATE INDEX IF NOT EXISTS \"idx_{}_full_name_lower\" ON {tname} (LOWER(full_name))",
            table_id.replace('"', "")
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table full_name lower index({table_id}): {e}"))?;

        // When Really Happened (a built-in column kept with the custom values): sorted by, so indexed.
        sqlx::query(&format!(
            "CREATE INDEX IF NOT EXISTS \"idx_{}_{WHEN_HAPPENED}\" ON {tname} ((custom_vals->>'{WHEN_HAPPENED}'))",
            table_id.replace('"', "")
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table {WHEN_HAPPENED} index({table_id}): {e}"))?;

        sqlx::query(&format!(
            "CREATE INDEX IF NOT EXISTS \"idx_{}_classes\" ON {tname} USING GIN (classes)",
            table_id.replace('"', "")
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table classes index({table_id}): {e}"))?;

        sqlx::query(&format!(
            "CREATE INDEX IF NOT EXISTS \"idx_{}_parent_child\" ON {tname} USING GIN (parent_child)",
            table_id.replace('"', "")
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_user_table parent_child index({table_id}): {e}"))?;

        self.ensured_tables.write().unwrap().insert(table_id.to_string());
        Ok(())
    }

    async fn ensure_many_to_many_field(&self, table_id: &str, field_id: &str) -> Result<()> {
        // Legacy per-table classes keep superclasses on row_classes; global classes (rows of
        // t_classes) get a regular relation column below.
        if field_id == "superclasses" && table_id != "classes" {
            return Ok(());
        }
        let table_id = node_scope(table_id);
        let cache_key = format!("{table_id}\x00{field_id}");
        if self.ensured_m2m_fields.read().unwrap().contains(&cache_key) {
            return Ok(());
        }
        validate_field_id(field_id)?;
        if table_id == TABLES_REGISTRY_ID || table_id == COLUMNS_SCOPE {
            // Their only relation is parent_child, created by ensure_schema.
            anyhow::ensure!(field_id == "parent_child", "{table_id} has no relation field '{field_id}'");
            return Ok(());
        }
        self.ensure_user_table(table_id).await?;
        let tname = user_table_ident(table_id);
        sqlx::query(&format!(
            "ALTER TABLE {tname} ADD COLUMN IF NOT EXISTS {field_id} JSONB NOT NULL DEFAULT '[]'::jsonb"
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("ensure_many_to_many_field column({table_id}.{field_id}): {e}"))?;
        sqlx::query(&format!(
            "CREATE INDEX IF NOT EXISTS \"idx_{}_{}\" ON {tname} USING GIN ({field_id})",
            table_id.replace('"', ""),
            field_id.replace('"', ""),
        ))
        .execute(&self.pool)
        .await
        .map_err(|e| {
            anyhow::anyhow!("ensure_many_to_many_field index({table_id}.{field_id}): {e}")
        })?;
        self.ensured_m2m_fields.write().unwrap().insert(cache_key);
        Ok(())
    }

    /// After the schema: the node store, then (in the background) the targets of older ops-log entries.
    async fn finish_schema(&self) -> Result<()> {
        self.ensure_node_store().await?;
        tokio::spawn(crate::ops_log::backfill_edit_targets(self.pool.clone()));
        Ok(())
    }

    /// The node table exists (with the functions that follow class inheritance) and every table from before
    /// it has been moved into it.
    async fn ensure_node_store(&self) -> Result<()> {
        self.ensure_user_table(NODES_SCOPE).await?;
        for sql in super::pg_schema::CLASS_INHERITANCE_SQL {
            sqlx::query(sql)
                .execute(&self.pool)
                .await
                .map_err(|e| anyhow::anyhow!("ensure_node_store: class inheritance functions: {e}"))?;
        }
        self.migrate_legacy_tables().await
    }

    /// Adds `class_id` to `node_ids` (one relation item each; nothing else on the nodes changes).
    async fn add_class_to_nodes(&self, node_ids: &[String], class_id: &str) -> Result<()> {
        if node_ids.is_empty() {
            return Ok(());
        }
        let mut transaction = self.pool.begin().await?;
        for sql in [ADD_CLASS_RELATION_SQL, ADD_CLASS_COLUMN_SQL] {
            sqlx::query(sql).bind(node_ids).bind(class_id).execute(&mut *transaction).await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// The class a new node in this view gets: the view's first class (a table is the default view of the class
    /// with its id until it says otherwise).
    async fn view_first_class(&self, view_id: &str) -> Result<String> {
        let first: Option<Option<String>> = sqlx::query_scalar("SELECT class_ids[1] FROM tables WHERE id = $1")
            .bind(view_id)
            .fetch_optional(&self.pool)
            .await?;
        Ok(first.flatten().unwrap_or_else(|| view_id.to_string()))
    }

    /// One-time move of every `t_<id>` table into the node store (each row gets class `<id>`, each table a class
    /// node `<id>` and becomes the default view of that class). Per table, in one transaction: copy, verify the
    /// count, rename the old table to `migrated_t_<id>` (kept until confirmed). A table whose ids collide with
    /// existing nodes is left as it is, loudly.
    async fn migrate_legacy_tables(&self) -> Result<()> {
        let db_id = &self.db_id;
        let mut legacy: Vec<String> = sqlx::query_scalar(
            r"SELECT substr(tablename, 3) FROM pg_tables
              WHERE schemaname = current_schema() AND tablename LIKE 't\_%' ORDER BY tablename",
        )
        .fetch_all(&self.pool)
        .await?;
        if legacy.is_empty() {
            return Ok(());
        }
        // Class nodes first: later tables find their class node already there.
        legacy.sort_by_key(|id| id != CLASSES_CLASS);
        let started = std::time::Instant::now();
        let mut migrated = 0usize;
        for table_id in &legacy {
            if table_id.starts_with("_test_") {
                tracing::debug!(db_id, table_id, "migration: skipping a test table");
                continue;
            }
            // The registry's rows live in `tables`; a `t_tables` only holds stray copies of them (their ids are
            // the tables' ids, i.e. the class nodes' ids), so it is never moved.
            if table_id == TABLES_REGISTRY_ID {
                tracing::debug!(db_id, "migration: skipping t_tables (stray copies of the tables registry)");
                continue;
            }
            let table_started = std::time::Instant::now();
            match self.migrate_legacy_table(table_id).await {
                Ok(rows) => {
                    migrated += 1;
                    tracing::info!(db_id, table_id, rows, ms = table_started.elapsed().as_millis(), "migration: table moved into the node store");
                }
                Err(e) => tracing::error!(db_id, table_id, "migration: table NOT moved (left as it was): {e:#}"),
            }
        }
        tracing::info!(db_id, migrated, total = legacy.len(), ms = started.elapsed().as_millis(), "migration: legacy tables done");
        Ok(())
    }

    async fn migrate_legacy_table(&self, table_id: &str) -> Result<i64> {
        let legacy = legacy_table_ident(table_id);
        let mut transaction = self.pool.begin().await?;
        let columns: Vec<(String, String)> = sqlx::query_as(
            "SELECT a.attname::text, format_type(a.atttypid, a.atttypmod)
             FROM pg_attribute a
             WHERE a.attrelid = to_regclass(quote_ident($1)) AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY a.attnum",
        )
        .bind(format!("t_{table_id}"))
        .fetch_all(&mut *transaction)
        .await?;
        anyhow::ensure!(!columns.is_empty(), "no columns found");
        let colliding: Vec<String> = sqlx::query_scalar(&format!(
            "SELECT l.id FROM {legacy} l JOIN nodes n ON n.id = l.id LIMIT 20"
        ))
        .fetch_all(&mut *transaction)
        .await?;
        anyhow::ensure!(colliding.is_empty(), "ids already used by other nodes: {colliding:?}");
        // Relation fields this table had (e.g. superclasses) become node columns too.
        for (name, column_type) in &columns {
            let ddl = if column_type == "jsonb" {
                format!("ALTER TABLE nodes ADD COLUMN IF NOT EXISTS \"{name}\" JSONB NOT NULL DEFAULT '[]'::jsonb")
            } else {
                format!("ALTER TABLE nodes ADD COLUMN IF NOT EXISTS \"{name}\" {column_type}")
            };
            sqlx::query(&ddl).execute(&mut *transaction).await?;
        }
        let has = |name: &str| columns.iter().any(|(column, _)| column == name);
        let mut targets: Vec<String> = Vec::new();
        let mut sources: Vec<String> = Vec::new();
        for (name, _) in &columns {
            targets.push(format!("\"{name}\""));
            sources.push(match name.as_str() {
                "when_last_modified" if has("when_created") => "COALESCE(when_last_modified, when_created, NOW())".to_string(),
                "when_last_modified" => "COALESCE(when_last_modified, NOW())".to_string(),
                // Every row of the table becomes an instance of the table's class (set here: no update, so
                // when_last_modified keeps its real value).
                "classes" => "CASE WHEN COALESCE(classes, '[]'::jsonb) ? $1 THEN COALESCE(classes, '[]'::jsonb) \
                              ELSE COALESCE(classes, '[]'::jsonb) || jsonb_build_array($1::text) END".to_string(),
                _ => format!("\"{name}\""),
            });
        }
        if !has("classes") {
            targets.push("classes".to_string());
            sources.push("jsonb_build_array($1::text)".to_string());
        }
        let source_count: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {legacy}"))
            .fetch_one(&mut *transaction)
            .await?;
        let copied = sqlx::query(&format!(
            "INSERT INTO nodes ({}) SELECT {} FROM {legacy}",
            targets.join(", "),
            sources.join(", ")
        ))
        .bind(table_id)
        .execute(&mut *transaction)
        .await?
        .rows_affected() as i64;
        anyhow::ensure!(copied == source_count, "copied {copied} of {source_count} rows");
        sqlx::query(&format!(
            "INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id, when_created)
             SELECT 'nodes', id, 'classes', $1, NOW() FROM {legacy}
             ON CONFLICT DO NOTHING"
        ))
        .bind(table_id)
        .execute(&mut *transaction)
        .await?;
        // The table's class node (the Classes table's own rows already are class nodes). A class is named in the
        // singular (the class of classes is "Class"; its table, the list, is "Classes").
        sqlx::query(
            "INSERT INTO nodes (id, full_name, classes)
             VALUES ($1, CASE WHEN $1::text = $2::text THEN 'Class' ELSE COALESCE((SELECT NULLIF(title, '') FROM tables WHERE id = $1), $1) END,
                     jsonb_build_array($2::text))
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(table_id)
        .bind(CLASSES_CLASS)
        .execute(&mut *transaction)
        .await?;
        sqlx::query(
            "INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id, when_created)
             VALUES ('nodes', $1, 'classes', $2, NOW()) ON CONFLICT DO NOTHING",
        )
        .bind(table_id)
        .bind(CLASSES_CLASS)
        .execute(&mut *transaction)
        .await?;
        sqlx::query("UPDATE tables SET class_ids = ARRAY[id] WHERE id = $1 AND class_ids IS NULL")
            .bind(table_id)
            .execute(&mut *transaction)
            .await?;
        sqlx::query(&format!(
            "ALTER TABLE {legacy} RENAME TO \"migrated_t_{}\"",
            table_id.replace('"', "")
        ))
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(copied)
    }

    async fn repair_nested_columns_from_existing_rows(&self, table_id: &str) -> Result<()> {
        {
            let checked = self.nested_row_repairs.read().unwrap();
            if checked.contains(table_id) {
                return Ok(());
            }
        }

        self.ensure_user_table(table_id).await?;
        let table_name = user_table_ident(table_id);
        let nested_fields: Vec<(String, String, String)> = sqlx::query_as(&format!(
            r#"
            SELECT DISTINCT parent.key, child.key, jsonb_typeof(child.value)
            FROM {table_name}
            CROSS JOIN LATERAL jsonb_each(custom_vals) AS parent(key, value)
            CROSS JOIN LATERAL jsonb_each(parent.value) AS child(key, value)
            WHERE jsonb_typeof(parent.value) = 'object'
              AND child.value <> 'null'::jsonb
              AND classes ? $1
            ORDER BY parent.key, child.key
            "#
        ))
        .bind(table_id)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| {
            anyhow::anyhow!("repair_nested_columns_from_existing_rows({table_id}): {e}")
        })?;

        let mut repaired = 0usize;
        let base = crate::custom_column::CustomColumnInput::default();
        for (parent, child, value_type) in nested_fields {
            let parent_input = crate::custom_column::CustomColumnInput {
                is_group: true,
                data_types: Some(vec!["text".into()]),
                ..base.clone()
            };
            self.upsert_custom_column(table_id, &parent, &parent_input)
                .await?;

            let types = match value_type.as_str() {
                "number" => vec!["numeric".into()],
                "boolean" => vec!["boolean".into()],
                "array" => vec!["array".into()],
                _ => vec!["text".into()],
            };
            let data_types = if types.iter().any(|t| t == "numeric") {
                vec!["numeric".into()]
            } else if types.iter().any(|t| t == "boolean") {
                vec!["boolean".into()]
            } else {
                vec!["text".into()]
            };
            let child_id = format!("{parent}__{child}");
            let child_input = crate::custom_column::CustomColumnInput {
                title: Some(child.clone()),
                parent_ids: vec![parent.clone()],
                source_path: Some(vec![parent.clone(), child]),
                types: Some(types),
                data_types: Some(data_types),
                ..base.clone()
            };
            self.upsert_custom_column(table_id, &child_id, &child_input)
                .await?;
            repaired += 1;
        }

        self.nested_row_repairs
            .write()
            .unwrap()
            .insert(table_id.to_string());
        tracing::info!(
            table_id,
            repaired,
            "repaired nested column definitions from existing rows"
        );
        Ok(())
    }

    /// Detect fields in a sample row and create missing custom columns for this table.
    ///
    /// Plain scalar fields become leaf columns. Fields whose value is a JSON object
    /// become a group column with one child column per sub-key; each child gets a
    /// `source_path` so the frontend navigates correctly into the nested JSONB
    /// (e.g. `stars_diff.7d`).
    ///
    /// An in-memory cache avoids redundant DB calls across batches in the same process.
    async fn auto_create_columns_from_row(
        &self,
        table_id: &str,
        sample: &serde_json::Value,
    ) -> Result<AutoCreateColumnsStats> {
        let total_started = std::time::Instant::now();
        let discovery_started = std::time::Instant::now();
        let mut stats = AutoCreateColumnsStats::default();
        const SKIP: &[&str] = &[
            "id",
            "github_id",
            "table_id",
            "full_name",
            "who_created",
            "when_created",
            "when_last_modified",
            "when_last_touched",
            "modify_count",
            "who_last_modified",
            "user_ids_can_read",
            WHEN_HAPPENED,
            // Relation fields (RELATION_FIELDS) are physical columns, not custom ones.
            "classes",
            "parent_child",
        ];

        let Some(obj) = sample.as_object() else {
            stats.total_ms = total_started.elapsed().as_millis();
            return Ok(stats);
        };
        stats.rows_scanned = 1;

        struct ColSpec {
            id: String,
            title: Option<String>,
            position_before: Option<String>,
            position_after: Option<String>,
            types: Vec<String>,
            is_group: bool,
            parent_ids: Vec<String>,
            source_path: Option<Vec<String>>,
        }
        let mut specs: Vec<ColSpec> = Vec::new();
        let mut root_indices: Vec<usize> = Vec::new();

        for (field, value) in obj {
            // `<column>__formula`, `__conflict` and `__value_note` belong to a cell of that column: no columns of their own.
            if SKIP.contains(&field.as_str()) || sync_model::conflict::belongs_to_a_cell(field) || value.is_null() {
                continue;
            }
            if let Some(sub_obj) = value.as_object() {
                if sub_obj.is_empty() {
                    continue;
                }
                specs.push(ColSpec {
                    id: field.clone(),
                    title: None,
                    position_before: None,
                    position_after: root_indices.last().map(|idx| specs[*idx].id.clone()),
                    types: vec![],
                    is_group: true,
                    parent_ids: vec![],
                    source_path: None,
                });
                root_indices.push(specs.len() - 1);
                let mut child_indices: Vec<usize> = Vec::new();
                for (sub_key, sub_val) in sub_obj {
                    if sub_val.is_null() {
                        continue;
                    }
                    let id = format!("{field}__{sub_key}");
                    specs.push(ColSpec {
                        id: id.clone(),
                        title: Some(sub_key.clone()),
                        position_before: None,
                        position_after: child_indices.last().map(|idx| specs[*idx].id.clone()),
                        types: infer_col_types(sub_val),
                        is_group: false,
                        parent_ids: vec![field.clone()],
                        source_path: Some(vec![field.clone(), sub_key.clone()]),
                    });
                    child_indices.push(specs.len() - 1);
                }
                for pair in child_indices.windows(2) {
                    let next_id = specs[pair[1]].id.clone();
                    specs[pair[0]].position_before = Some(next_id);
                }
            } else {
                specs.push(ColSpec {
                    id: field.clone(),
                    title: None,
                    position_before: None,
                    position_after: root_indices.last().map(|idx| specs[*idx].id.clone()),
                    types: infer_col_types(value),
                    is_group: false,
                    parent_ids: vec![],
                    source_path: None,
                });
                root_indices.push(specs.len() - 1);
            }
        }
        stats.specs_found = specs.len();
        stats.discovery_ms = discovery_started.elapsed().as_millis();

        for pair in root_indices.windows(2) {
            let next_id = specs[pair[1]].id.clone();
            specs[pair[0]].position_before = Some(next_id);
        }

        // Only create columns not already in the per-process cache.
        let cache_filter_started = std::time::Instant::now();
        let missing_ids: Vec<usize> = {
            let cache = self.known_cols.read().unwrap();
            let known = cache.get(table_id);
            let nested_cache = self.known_nested_defs.read().unwrap();
            let nested_known = nested_cache.get(table_id);
            specs
                .iter()
                .enumerate()
                .filter(|(_, s)| {
                    let exists = known.map_or(false, |k| k.contains(&s.id));
                    let nested_def_verified = nested_known.map_or(false, |k| k.contains(&s.id));
                    !exists || (s.source_path.is_some() && !nested_def_verified)
                })
                .map(|(i, _)| i)
                .collect()
        };
        // The cache only knows columns this process auto-created. Columns already attached to the
        // table (defined via the custom-columns API, or before a restart) keep their definition:
        // re-upserting them here would replace their types, reference table and position.
        let missing_ids: Vec<usize> = if missing_ids.is_empty() {
            missing_ids
        } else {
            let attached: Vec<String> = sqlx::query_scalar(&format!(
                "{VIEW_COLUMNS_CTE} SELECT column_id FROM view_columns",
            ))
            .bind(table_id)
            .fetch_all(&self.pool)
            .await?;
            let attached_set: std::collections::HashSet<&str> =
                attached.iter().map(String::as_str).collect();
            let still_missing = missing_ids
                .into_iter()
                .filter(|&i| specs[i].source_path.is_some() || !attached_set.contains(specs[i].id.as_str()))
                .collect();
            self.known_cols
                .write()
                .unwrap()
                .entry(table_id.to_string())
                .or_default()
                .extend(attached);
            still_missing
        };
        stats.missing_columns = missing_ids.len();
        stats.cache_filter_ms = cache_filter_started.elapsed().as_millis();
        if missing_ids.is_empty() {
            stats.total_ms = total_started.elapsed().as_millis();
            return Ok(stats);
        }

        let base = crate::custom_column::CustomColumnInput::default();
        let mut succeeded_ids: Vec<String> = Vec::new();
        let upsert_started = std::time::Instant::now();
        for &i in &missing_ids {
            let spec = &specs[i];
            let data_types = if spec.types.iter().any(|t| t == "numeric") {
                vec!["numeric".into()]
            } else if spec.types.iter().any(|t| t == "boolean") {
                vec!["boolean".into()]
            } else {
                vec!["text".into()]
            };
            let inp = crate::custom_column::CustomColumnInput {
                title: spec.title.clone(),
                position_before: spec.position_before.clone(),
                position_after: spec.position_after.clone(),
                types: if spec.types.is_empty() {
                    None
                } else {
                    Some(spec.types.clone())
                },
                data_types: Some(data_types),
                is_group: spec.is_group,
                parent_ids: spec.parent_ids.clone(),
                source_path: spec.source_path.clone(),
                ..base.clone()
            };
            match self.upsert_custom_column(table_id, &spec.id, &inp).await {
                Ok(_) => succeeded_ids.push(spec.id.clone()),
                Err(e) => {
                    tracing::warn!(table_id, col_id = %spec.id, "auto-create column failed: {e}")
                }
            }
        }
        stats.upsert_ms = upsert_started.elapsed().as_millis();
        stats.created_columns = succeeded_ids.len();

        if !succeeded_ids.is_empty() {
            let mut cache = self.known_cols.write().unwrap();
            let entry = cache.entry(table_id.to_string()).or_default();
            let mut nested_cache = self.known_nested_defs.write().unwrap();
            let nested_entry = nested_cache.entry(table_id.to_string()).or_default();
            for id in succeeded_ids {
                entry.insert(id.clone());
                if specs
                    .iter()
                    .any(|spec| spec.id == id && spec.source_path.is_some())
                {
                    nested_entry.insert(id);
                }
            }
        }
        stats.total_ms = total_started.elapsed().as_millis();
        Ok(stats)
    }
}

#[async_trait]
impl DataStore for PgStore {
    async fn ensure_schema(&self) -> Result<()> {
        let stmts = super::pg_schema::POSTGRES_SCHEMA;
        let db_id = &self.db_id;

        let bootstrap_stmt = stmts
            .first()
            .expect("POSTGRES_SCHEMA must contain at least one statement");
        sqlx::query(bootstrap_stmt)
            .execute(&self.pool)
            .await
            .map_err(|e| {
                anyhow::anyhow!("PgStore({db_id}): schema_migrations bootstrap failed: {e}")
            })?;

        let applied_rows: Vec<(String, String)> =
            sqlx::query_as("SELECT id, schema_hash FROM schema_migrations")
                .fetch_all(&self.pool)
                .await
                .map_err(|e| {
                    anyhow::anyhow!("PgStore({db_id}): schema_migrations read failed: {e}")
                })?;
        let applied: HashMap<String, String> = applied_rows.into_iter().collect();

        let pending: Vec<(usize, &str, String, String)> = stmts
            .iter()
            .enumerate()
            .filter_map(|(idx, stmt)| {
                let id = schema_statement_id(stmt);
                let hash = schema_statement_hash(stmt);
                if applied.get(&id) == Some(&hash) {
                    None
                } else {
                    Some((idx, *stmt, id, hash))
                }
            })
            .collect();

        if pending.is_empty() {
            tracing::debug!(
                db_id,
                applied = applied.len(),
                "PgStore: schema is current, skipping DDL"
            );
            return self.finish_schema().await;
        }

        tracing::info!(
            db_id,
            total = stmts.len(),
            pending = pending.len(),
            "PgStore: applying schema migrations"
        );
        let t0 = std::time::Instant::now();

        let mut tx = self.pool.begin().await?;
        for (idx, stmt, id, hash) in pending {
            sqlx::query(stmt).execute(&mut *tx).await.map_err(|e| {
                anyhow::anyhow!(
                    "PgStore({db_id}): schema migration {id} (statement {idx}) failed: {e}"
                )
            })?;
            sqlx::query(
                "INSERT INTO schema_migrations (id, schema_hash, statement_index, statement_sql)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (id) DO UPDATE
                 SET schema_hash = EXCLUDED.schema_hash,
                     statement_index = EXCLUDED.statement_index,
                     statement_sql = EXCLUDED.statement_sql,
                     applied_at = NOW()",
            )
            .bind(&id)
            .bind(&hash)
            .bind(idx as i32)
            .bind(stmt)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                anyhow::anyhow!("PgStore({db_id}): schema migration {id} record failed: {e}")
            })?;
        }
        tx.commit().await.map_err(|e| {
            anyhow::anyhow!("PgStore({db_id}): schema transaction commit failed: {e}")
        })?;

        tracing::info!(
            db_id,
            ms = t0.elapsed().as_millis(),
            "PgStore: schema applied"
        );
        self.finish_schema().await
    }

    async fn nuke_user_data(&self) -> Result<()> {
        let db_id = &self.db_id;
        tracing::warn!(
            db_id,
            "NUKE__DATA: truncating all user data (schema preserved)"
        );

        // Truncate all known application tables in one shot.
        // CASCADE handles FK-ordered dependencies automatically.
        sqlx::query(
            "TRUNCATE TABLE remarks, remark_targets, columns, cell_flags,
                          hidden_rows, hidden_columns, operations_log, tables,
                          row_classes, many_to_many_assignments,
                          schema_migrations CASCADE",
        )
        .execute(&self.pool)
        .await
        .map_err(|e| anyhow::anyhow!("NUKE__DATA({db_id}): TRUNCATE failed: {e}"))?;

        // Restore the builtin classes table entry after truncation.
        sqlx::query(
            "INSERT INTO tables (id, title, description)
             VALUES ('classes', 'Classes', 'Row class definitions and class metadata.')
             ON CONFLICT (id) DO NOTHING",
        )
        .execute(&self.pool)
        .await
        .map_err(|e| {
            anyhow::anyhow!("NUKE__DATA({db_id}): restore builtin classes table failed: {e}")
        })?;

        sqlx::query("DROP TABLE IF EXISTS nodes CASCADE")
            .execute(&self.pool)
            .await
            .map_err(|e| anyhow::anyhow!("NUKE__DATA({db_id}): DROP nodes failed: {e}"))?;

        // Drop user-created physical row tables (named t_<table_id>) entirely so
        // that indexes are also removed and recreated fresh on the next upload.
        let user_tables: Vec<String> = sqlx::query_scalar(
            "SELECT tablename FROM pg_tables \
             WHERE schemaname = 'public' AND LEFT(tablename, 2) = 't_'",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default();
        for tbl in &user_tables {
            let safe = tbl.replace('"', "");
            sqlx::query(&format!("DROP TABLE IF EXISTS \"{safe}\" CASCADE"))
                .execute(&self.pool)
                .await
                .map_err(|e| anyhow::anyhow!("NUKE__DATA({db_id}): DROP {safe} failed: {e}"))?;
        }

        // Clear the in-memory column cache so auto_create_columns_from_row
        // recreates all columns (including group columns) on the next upload.
        self.known_cols.write().unwrap().clear();
        self.known_nested_defs.write().unwrap().clear();
        self.nested_row_repairs.write().unwrap().clear();
        self.ensured_tables.write().unwrap().clear();
        self.ensured_m2m_fields.write().unwrap().clear();

        tracing::warn!(
            db_id,
            user_tables = user_tables.len(),
            "NUKE__DATA: complete"
        );
        Ok(())
    }

    async fn nuke_db(&self) -> Result<()> {
        let db_id = &self.db_id;
        tracing::warn!(db_id, "NUKE__DB: dropping Postgres public schema");
        sqlx::query("DROP SCHEMA public CASCADE")
            .execute(&self.pool)
            .await
            .map_err(|e| anyhow::anyhow!("NUKE__DB({db_id}): DROP SCHEMA failed: {e}"))?;
        sqlx::query("CREATE SCHEMA public")
            .execute(&self.pool)
            .await
            .map_err(|e| anyhow::anyhow!("NUKE__DB({db_id}): CREATE SCHEMA failed: {e}"))?;
        tracing::warn!(db_id, "NUKE__DB: schema dropped, re-applying");
        self.ensure_schema().await?;
        self.known_cols.write().unwrap().clear();
        self.known_nested_defs.write().unwrap().clear();
        self.nested_row_repairs.write().unwrap().clear();
        self.ensured_tables.write().unwrap().clear();
        self.ensured_m2m_fields.write().unwrap().clear();
        tracing::warn!(db_id, "NUKE__DB: complete");
        Ok(())
    }

    // ── Flags ─────────────────────────────────────────────────────────────────

    async fn list_flags(&self) -> Result<Vec<CellFlag>> {
        Ok(sqlx::query_as::<_, CellFlag>(
            "SELECT id::text, key, color FROM cell_flags ORDER BY key",
        )
        .fetch_all(&self.pool)
        .await?)
    }

    async fn upsert_flag(&self, id: &str, key: &str, color: &str) -> Result<CellFlag> {
        Ok(sqlx::query_as::<_, CellFlag>(
            "INSERT INTO cell_flags (id, key, color)
             VALUES ($1, $2, $3)
             ON CONFLICT (key) DO UPDATE
               SET color = EXCLUDED.color,
                   when_last_modified = NOW(),
                   modify_count = cell_flags.modify_count + 1
             RETURNING id::text, key, color",
        )
        .bind(id)
        .bind(key)
        .bind(color)
        .fetch_one(&self.pool)
        .await?)
    }

    async fn delete_flag(&self, key: &str) -> Result<()> {
        sqlx::query("DELETE FROM cell_flags WHERE key = $1")
            .bind(key)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    // ── Remarks ───────────────────────────────────────────────────────────────

    async fn list_remarks(&self) -> Result<Vec<Remark>> {
        let rows = sqlx::query_as::<_, RemarkRow>(
            "SELECT r.id, r.body, r.kind, r.is_private, r.user_ids_can_read, r.resolved_at,
                    COALESCE(
                      json_agg(
                        json_build_object('row_id', t.row_id, 'column_id', t.column_id, 'quote', t.quote)
                      ) FILTER (WHERE t.remark_id IS NOT NULL),
                      '[]'::json
                    ) AS targets_json
             FROM remarks r
             LEFT JOIN remark_targets t ON t.remark_id = r.id
             GROUP BY r.id
             ORDER BY r.when_created",
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(Remark::from).collect())
    }

    async fn upsert_remark(
        &self,
        id: &str,
        body: &str,
        kind: &str,
        is_private: bool,
        user_ids_can_read: &[String],
        resolved_at: Option<chrono::DateTime<chrono::Utc>>,
        targets: &[RemarkTarget],
    ) -> Result<Remark> {
        let mut tx = self.pool.begin().await?;

        sqlx::query(
            "INSERT INTO remarks (id, body, kind, is_private, user_ids_can_read, resolved_at)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (id) DO UPDATE
               SET body = EXCLUDED.body, kind = EXCLUDED.kind,
                   is_private = EXCLUDED.is_private, user_ids_can_read = EXCLUDED.user_ids_can_read,
                   resolved_at = EXCLUDED.resolved_at,
                   when_last_modified = NOW(),
                   modify_count = remarks.modify_count + 1",
        )
        .bind(id)
        .bind(body)
        .bind(kind)
        .bind(is_private)
        .bind(user_ids_can_read)
        .bind(resolved_at)
        .execute(&mut *tx)
        .await?;

        sqlx::query("DELETE FROM remark_targets WHERE remark_id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;

        for t in targets {
            sqlx::query(
                // ON CONFLICT: the same remark saved twice at once (a resend racing the original).
                "INSERT INTO remark_targets (remark_id, row_id, column_id, quote) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
            )
            .bind(id)
            .bind(&t.row_id)
            .bind(&t.column_id)
            .bind(&t.quote)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;

        Ok(Remark {
            id: id.to_string(),
            body: body.to_string(),
            kind: kind.to_string(),
            is_private,
            user_ids_can_read: user_ids_can_read.to_vec(),
            resolved_at,
            targets: targets.to_vec(),
        })
    }

    async fn delete_remark(&self, id: &str) -> Result<()> {
        sqlx::query("DELETE FROM remarks WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    // ── Hidden rows ───────────────────────────────────────────────────────────

    async fn list_hidden_rows(&self) -> Result<Vec<HiddenRow>> {
        Ok(sqlx::query_as::<_, HiddenRow>(
            "SELECT id::text, row_id FROM hidden_rows ORDER BY when_created",
        )
        .fetch_all(&self.pool)
        .await?)
    }

    async fn add_hidden_row(&self, id: &str, row_id: &str) -> Result<HiddenRow> {
        Ok(sqlx::query_as::<_, HiddenRow>(
            "INSERT INTO hidden_rows (id, row_id)
             VALUES ($1, $2)
             ON CONFLICT (row_id) DO UPDATE SET row_id = EXCLUDED.row_id
             RETURNING id::text, row_id",
        )
        .bind(id)
        .bind(row_id)
        .fetch_one(&self.pool)
        .await?)
    }

    async fn remove_hidden_row(&self, row_id: &str) -> Result<()> {
        sqlx::query("DELETE FROM hidden_rows WHERE row_id = $1")
            .bind(row_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    // ── Hidden columns ────────────────────────────────────────────────────────

    async fn list_hidden_columns(&self) -> Result<Vec<HiddenColumn>> {
        Ok(sqlx::query_as::<_, HiddenColumn>(
            "SELECT id::text, column_id FROM hidden_columns ORDER BY column_id",
        )
        .fetch_all(&self.pool)
        .await?)
    }

    async fn add_hidden_column(&self, id: &str, column_id: &str) -> Result<HiddenColumn> {
        Ok(sqlx::query_as::<_, HiddenColumn>(
            "INSERT INTO hidden_columns (id, column_id)
             VALUES ($1, $2)
             ON CONFLICT (column_id) DO UPDATE SET column_id = EXCLUDED.column_id
             RETURNING id::text, column_id",
        )
        .bind(id)
        .bind(column_id)
        .fetch_one(&self.pool)
        .await?)
    }

    async fn remove_hidden_column(&self, column_id: &str) -> Result<()> {
        sqlx::query("DELETE FROM hidden_columns WHERE column_id = $1")
            .bind(column_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    // ── Row classes ───────────────────────────────────────────────────────────

    async fn list_row_classes(&self, table_id: &str) -> Result<Vec<crate::row_class::RowClass>> {
        if table_id == "classes" {
            let t0 = std::time::Instant::now();
            self.ensure_user_table("classes").await?;
            let result = sqlx::query_as::<_, crate::row_class::RowClass>(
                r#"SELECT id, 'classes'::text AS table_id,
                          COALESCE(full_name, id) AS name,
                          custom_vals->>'color' AS color
                   FROM nodes
                   WHERE when_deleted IS NULL AND classes ? $1
                   ORDER BY full_name NULLS LAST"#,
            )
            .bind(CLASSES_CLASS)
            .fetch_all(&self.pool)
            .await?;
            tracing::debug!(
                elapsed_ms = t0.elapsed().as_millis(),
                rows = result.len(),
                "list_row_classes from class nodes"
            );
            return Ok(result);
        }
        Ok(sqlx::query_as::<_, crate::row_class::RowClass>(
            "SELECT id, table_id, name, color FROM row_classes WHERE table_id = $1 ORDER BY name",
        )
        .bind(table_id)
        .fetch_all(&self.pool)
        .await?)
    }

    async fn create_row_class(
        &self,
        table_id: &str,
        id: &str,
        name: &str,
        color: Option<&str>,
    ) -> Result<crate::row_class::RowClass> {
        let name = name.trim();
        anyhow::ensure!(!name.is_empty(), "row class name must not be blank");
        if table_id == "classes" {
            self.ensure_user_table("classes").await?;
            let color_json: serde_json::Value = match color.filter(|c| !c.is_empty()) {
                Some(c) => serde_json::json!({ "color": c }),
                None => serde_json::json!({}),
            };
            sqlx::query(
                r#"INSERT INTO nodes (id, full_name, custom_vals)
                   VALUES ($1, $2, $3)
                   ON CONFLICT (id) DO UPDATE
                   SET full_name = EXCLUDED.full_name,
                       custom_vals = COALESCE(nodes.custom_vals, '{}') || EXCLUDED.custom_vals,
                       when_last_modified = NOW()
                   WHERE nodes.when_deleted IS NULL"#,
            )
            .bind(id)
            .bind(name)
            .bind(&color_json)
            .execute(&self.pool)
            .await?;
            self.add_class_to_nodes(&[id.to_string()], CLASSES_CLASS).await?;
            return Ok(crate::row_class::RowClass {
                id: id.to_string(),
                table_id: "classes".to_string(),
                name: name.to_string(),
                color: color.filter(|c| !c.is_empty()).map(|c| c.to_string()),
            });
        }
        Ok(sqlx::query_as::<_, crate::row_class::RowClass>(
            "INSERT INTO row_classes (id, table_id, name, color)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (id) DO UPDATE
             SET name = EXCLUDED.name,
                 color = EXCLUDED.color,
                 who_last_modified = EXCLUDED.who_created,
                 when_last_modified = NOW(),
                 modify_count = row_classes.modify_count + 1
             WHERE row_classes.table_id = EXCLUDED.table_id
             RETURNING id, table_id, name, color",
        )
        .bind(id)
        .bind(table_id)
        .bind(name)
        .bind(color)
        .fetch_one(&self.pool)
        .await?)
    }

    async fn delete_row_class(&self, table_id: &str, id: &str) -> Result<()> {
        self.ensure_user_table(table_id).await?;
        let view_id = table_id;
        let table_id = node_scope(table_id);
        let mut transaction = self.pool.begin().await?;
        let affected_rows: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT row_id
             FROM many_to_many_assignments
             WHERE table_id = $1 AND field_id = 'classes' AND item_id = $2",
        )
        .bind(table_id)
        .bind(id)
        .fetch_all(&mut *transaction)
        .await?;

        let affected_subclasses: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT row_id
             FROM many_to_many_assignments
             WHERE table_id = $1 AND field_id = 'superclasses' AND item_id = $2",
        )
        .bind(table_id)
        .bind(id)
        .fetch_all(&mut *transaction)
        .await?;

        sqlx::query(
            "DELETE FROM many_to_many_assignments
             WHERE table_id = $1
               AND ((field_id = 'classes' AND item_id = $2)
                    OR (field_id = 'superclasses' AND (item_id = $2 OR row_id = $2)))",
        )
        .bind(table_id)
        .bind(id)
        .execute(&mut *transaction)
        .await?;

        sqlx::query("DELETE FROM row_classes WHERE table_id = $1 AND id = $2")
            .bind(view_id)
            .bind(id)
            .execute(&mut *transaction)
            .await?;

        for row_id in affected_rows {
            sync_many_to_many_jsonb(&mut transaction, table_id, &row_id, "classes").await?;
        }
        for subclass_id in affected_subclasses {
            sync_many_to_many_jsonb(&mut transaction, table_id, &subclass_id, "superclasses")
                .await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    async fn get_row_class_assignments(
        &self,
        table_id: &str,
        row_id: &str,
    ) -> Result<Vec<crate::row_class::RowClass>> {
        Ok(sqlx::query_as::<_, crate::row_class::RowClass>(
            "SELECT rc.id, rc.table_id, rc.name, rc.color
             FROM row_classes rc
             JOIN many_to_many_assignments mma ON mma.item_id = rc.id
             WHERE mma.row_id = $1 AND mma.table_id = $2 AND mma.field_id = 'classes'
               AND rc.table_id = $3
             ORDER BY mma.when_created, rc.id",
        )
        .bind(row_id)
        .bind(node_scope(table_id))
        .bind(table_id)
        .fetch_all(&self.pool)
        .await?)
    }

    async fn list_row_class_superclasses(
        &self,
        table_id: &str,
        class_id: &str,
    ) -> Result<Vec<crate::row_class::RowClass>> {
        // Global classes are class nodes (see list_row_classes); legacy ones live in row_classes.
        let sql = if table_id == "classes" {
            r#"SELECT c.id, 'classes'::text AS table_id, COALESCE(c.full_name, c.id) AS name,
                      c.custom_vals->>'color' AS color
               FROM nodes c
               JOIN many_to_many_assignments mma ON mma.item_id = c.id
               WHERE mma.row_id = $1 AND mma.table_id = $2 AND mma.field_id = 'superclasses'
                 AND c.when_deleted IS NULL AND $3::text IS NOT NULL
               ORDER BY mma.when_created, c.id"#
        } else {
            "SELECT rc.id, rc.table_id, rc.name, rc.color
             FROM row_classes rc
             JOIN many_to_many_assignments mma ON mma.item_id = rc.id
             WHERE mma.row_id = $1 AND mma.table_id = $2 AND mma.field_id = 'superclasses'
               AND rc.table_id = $3
             ORDER BY mma.when_created, rc.id"
        };
        Ok(sqlx::query_as::<_, crate::row_class::RowClass>(sql)
        .bind(class_id)
        .bind(node_scope(table_id))
        .bind(table_id)
        .fetch_all(&self.pool)
        .await?)
    }

    async fn set_row_class_superclasses(
        &self,
        table_id: &str,
        class_id: &str,
        superclass_ids: &[String],
    ) -> Result<()> {
        self.set_many_to_many_assignments(table_id, class_id, "superclasses", superclass_ids)
            .await
    }

    async fn add_many_to_many_assignments(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_ids: &[String],
    ) -> Result<()> {
        let relation_table_id = table_id;
        let table_id = node_scope(table_id);
        if item_ids.is_empty() {
            return Ok(());
        }
        validate_field_id(field_id)?;
        self.ensure_many_to_many_field(relation_table_id, field_id)
            .await?;
        let mut transaction = self.pool.begin().await?;
        let item_ids = unique_item_ids(item_ids);
        validate_many_to_many_items(&mut transaction, table_id, field_id, &item_ids).await?;
        for item_id in item_ids {
            sqlx::query(
                // clock_timestamp() (unlike NOW()) advances within the transaction, so items keep their list order.
                "INSERT INTO many_to_many_assignments (row_id, item_id, field_id, table_id, when_created)
                 VALUES ($1, $2, $3, $4, clock_timestamp()) ON CONFLICT DO NOTHING",
            )
            .bind(row_id)
            .bind(item_id)
            .bind(field_id)
            .bind(table_id)
            .execute(&mut *transaction)
            .await?;
        }
        sync_many_to_many_jsonb(&mut transaction, table_id, row_id, field_id).await?;
        transaction.commit().await?;
        Ok(())
    }

    async fn remove_many_to_many_assignments(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_ids: &[String],
    ) -> Result<()> {
        let relation_table_id = table_id;
        let table_id = node_scope(table_id);
        if item_ids.is_empty() {
            return Ok(());
        }
        validate_field_id(field_id)?;
        self.ensure_many_to_many_field(relation_table_id, field_id)
            .await?;
        let mut transaction = self.pool.begin().await?;
        for item_id in unique_item_ids(item_ids) {
            sqlx::query(
                "DELETE FROM many_to_many_assignments
                 WHERE table_id = $1 AND row_id = $2 AND item_id = $3 AND field_id = $4",
            )
            .bind(table_id)
            .bind(row_id)
            .bind(item_id)
            .bind(field_id)
            .execute(&mut *transaction)
            .await?;
        }
        sync_many_to_many_jsonb(&mut transaction, table_id, row_id, field_id).await?;
        transaction.commit().await?;
        Ok(())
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
        let relation_table_id = table_id;
        let table_id = node_scope(table_id);
        validate_field_id(field_id)?;
        self.ensure_many_to_many_field(relation_table_id, field_id)
            .await?;
        let mut transaction = self.pool.begin().await?;
        merge::lock_tree(&mut transaction, table_id, field_id).await?;
        lock_relation_list(&mut transaction, table_id, row_id, field_id).await?;
        validate_many_to_many_items(&mut transaction, table_id, field_id, &[item_id.to_string()]).await?;
        merge::check_tree_place(&mut transaction, table_id, field_id, row_id, item_id).await?;
        let position = merge::position_between(&mut transaction, table_id, row_id, field_id, item_id, after_id, before_id).await?;
        sqlx::query(
            "INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id, position, when_created)
             VALUES ($1, $2, $3, $4, $5, clock_timestamp())
             ON CONFLICT (table_id, row_id, field_id, item_id) DO UPDATE SET position = EXCLUDED.position",
        )
        .bind(table_id)
        .bind(row_id)
        .bind(field_id)
        .bind(item_id)
        .bind(&position)
        .execute(&mut *transaction)
        .await?;
        let list = sync_many_to_many_jsonb(&mut transaction, table_id, row_id, field_id).await?;
        transaction.commit().await?;
        Ok(list)
    }

    async fn remove_many_to_many_item(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_id: &str,
    ) -> Result<Vec<String>> {
        let relation_table_id = table_id;
        let table_id = node_scope(table_id);
        validate_field_id(field_id)?;
        self.ensure_many_to_many_field(relation_table_id, field_id)
            .await?;
        let mut transaction = self.pool.begin().await?;
        lock_relation_list(&mut transaction, table_id, row_id, field_id).await?;
        sqlx::query(
            "DELETE FROM many_to_many_assignments
             WHERE table_id = $1 AND row_id = $2 AND field_id = $3 AND item_id = $4",
        )
        .bind(table_id)
        .bind(row_id)
        .bind(field_id)
        .bind(item_id)
        .execute(&mut *transaction)
        .await?;
        let list = sync_many_to_many_jsonb(&mut transaction, table_id, row_id, field_id).await?;
        transaction.commit().await?;
        Ok(list)
    }

    async fn set_many_to_many_assignments(
        &self,
        table_id: &str,
        row_id: &str,
        field_id: &str,
        item_ids: &[String],
    ) -> Result<()> {
        let relation_table_id = table_id;
        let table_id = node_scope(table_id);
        validate_field_id(field_id)?;
        self.ensure_many_to_many_field(relation_table_id, field_id)
            .await?;
        let mut transaction = self.pool.begin().await?;
        let item_ids = unique_item_ids(item_ids);
        validate_many_to_many_items(&mut transaction, table_id, field_id, &item_ids).await?;
        sqlx::query(
            "DELETE FROM many_to_many_assignments
             WHERE table_id = $1 AND row_id = $2 AND field_id = $3",
        )
        .bind(table_id)
        .bind(row_id)
        .bind(field_id)
        .execute(&mut *transaction)
        .await?;

        for item_id in item_ids {
            sqlx::query(
                // clock_timestamp() (unlike NOW()) advances within the transaction, so items keep their list order.
                // ON CONFLICT: the same op sent again (a resend racing the original) inserts the same items.
                "INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id, when_created)
                 VALUES ($1, $2, $3, $4, clock_timestamp()) ON CONFLICT DO NOTHING",
            )
            .bind(table_id)
            .bind(row_id)
            .bind(field_id)
            .bind(item_id)
            .execute(&mut *transaction)
            .await?;
        }
        sync_many_to_many_jsonb(&mut transaction, table_id, row_id, field_id).await?;
        transaction.commit().await?;
        Ok(())
    }

    // ── Custom columns ────────────────────────────────────────────────────────

    async fn list_custom_columns(&self, table_id: &str) -> Result<Vec<CustomColumn>> {
        if table_id == "tables" {
            return Ok(super::table_view_columns());
        }
        self.repair_nested_columns_from_existing_rows(table_id)
            .await?;

        let mut columns = super::row_builtin_columns();
        columns.extend(sqlx::query_as::<_, CustomColumn>(&format!(
            "{VIEW_COLUMNS_CTE}
             SELECT {}
             FROM view_columns v
             JOIN columns c ON c.id = v.column_id AND c.when_deleted IS NULL
             ORDER BY v.class_depth DESC, v.scope_priority, v.sort_path COLLATE \"C\"",
            format!("{}, v.class_depth AS class_distance", column_projection("c", "v.parent_id", &column_frozen_sql("c", "$1"))),
        ))
        .bind(table_id)
        .fetch_all(&self.pool)
        .await?
        .into_iter()
        .filter(|column| column.id != "full_name"));
        // Audit fields last, after the user's own columns; one the user has moved is stored (with its place) and
        // already listed, so it is not added a second time.
        let listed: HashSet<String> = columns.iter().map(|column| column.id.clone()).collect();
        columns.extend(
            super::row_event_columns()
                .into_iter()
                .chain(super::derived_columns())
                .chain(super::row_audit_columns())
                .filter(|column| !listed.contains(&column.id)),
        );
        Ok(columns)
    }

    async fn upsert_custom_column(
        &self,
        table_id: &str,
        id: &str,
        input: &crate::custom_column::CustomColumnInput,
    ) -> Result<CustomColumn> {
        if id == "full_name" {
            return Err(anyhow::anyhow!(
                "full_name is a built-in physical column and cannot be created as a custom column"
            ));
        }
        if table_id != "tables" {
            self.ensure_user_table(table_id).await?;
            sqlx::query(
                "INSERT INTO tables (id, title)
                 VALUES ($1, $2)
                 ON CONFLICT (id) DO NOTHING",
            )
            .bind(table_id)
            .bind(table_id)
            .execute(&self.pool)
            .await
            .map_err(|e| anyhow::anyhow!("upsert_custom_column: ensure table {table_id}: {e}"))?;
        }

        let effective_source_path = input.source_path.clone().filter(|path| !path.is_empty());
        let title = input.title.as_deref().and_then(non_blank_text);
        let types = input.effective_types();
        let data_types = input.effective_data_types();
        let ref_table_id = input.ref_table_id.as_deref().and_then(non_blank_text);
        if let Some(ref_table_id) = ref_table_id {
            let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM tables WHERE id = $1)")
                .bind(ref_table_id)
                .fetch_one(&self.pool)
                .await?;
            if !exists {
                return Err(super::MissingReference(format!("reference column {id}: table '{ref_table_id}' does not exist")).into());
            }
        }
        validate_column_types(&types, &data_types)?;
        // Settings are the column node's values; a source path is only ever set here, never cleared.
        let mut settings = serde_json::json!({
            "description": input.description,
            "expression": input.expression,
            "read_only": input.read_only,
            "is_group": input.is_group,
            "types": types,
            "data_types": data_types,
            "ref_table_id": ref_table_id,
            "ref_class_ids": input.ref_class_ids,
        });
        if let Some(path) = &effective_source_path {
            settings["source_path"] = serde_json::json!(path);
        }
        sqlx::query(
            "INSERT INTO columns (id, full_name, custom_vals, who_created, who_last_modified)
             VALUES ($1, COALESCE($2, ''), $3, $4, $4)
             ON CONFLICT (id) DO UPDATE
               SET full_name = COALESCE($2, NULLIF(BTRIM(columns.full_name), ''), ''),
                   custom_vals = columns.custom_vals || EXCLUDED.custom_vals,
                   who_last_modified = COALESCE($4, columns.who_last_modified),
                   when_deleted = NULL,
                   modify_count = columns.modify_count + 1",
        )
        .bind(id)
        .bind(title)
        .bind(&settings)
        .bind(actor_id())
        .execute(&self.pool)
        .await?;
        self.place_column(table_id, id, input).await?;
        let col = self.column_in_view(table_id, id).await?;

        // Matrix values live in matrix_cells (indexed there); group columns have no cell values.
        if input.is_group || types.iter().any(|t| t == "matrix") {
            return Ok(col);
        }
        // Per-column index on the physical user table.
        // Uses source_path when available (nested/read-only data), otherwise the stable column id.
        let mut index_input = input.clone();
        index_input.source_path = effective_source_path;
        let jsonb_expr = build_index_expr(id, &index_input);
        let data_types = index_input.effective_data_types();
        let (cast, direction) = if data_types
            .iter()
            .any(|t| matches!(t.as_str(), "integer" | "bigint" | "numeric"))
        {
            ("::numeric", " DESC NULLS LAST")
        } else if data_types.iter().any(|t| t == "timestamptz") {
            ("::timestamptz", " DESC NULLS LAST")
        } else {
            ("", "")
        };
        let cast_expr = if cast.is_empty() {
            text_sort_key(&jsonb_expr)
        } else {
            format!("({jsonb_expr}){cast}")
        };
        let tname = user_table_ident(table_id);
        for suffix in ["", "_asc"] {
            if suffix == "_asc" && direction != " DESC NULLS LAST" {
                break;
            }
            let idx = format!("idx_cv_{NODES_SCOPE}_{id}{suffix}");
            let dir = if suffix.is_empty() {
                direction
            } else {
                " ASC NULLS LAST"
            };
            let sql =
                format!(r#"CREATE INDEX IF NOT EXISTS "{idx}" ON {tname} (({cast_expr}){dir})"#);
            if let Err(e) = sqlx::query(&sql).execute(&self.pool).await {
                tracing::warn!("could not create index \"{idx}\": {e}");
            }
        }

        Ok(col)
    }

    async fn delete_custom_column(&self, id: &str) -> Result<()> {
        let mut transaction = self.pool.begin().await?;
        merge::lock_tree(&mut transaction, COLUMNS_SCOPE, "parent_child").await?;
        // Its sub-columns go up to where it was: deleting a group never takes columns with it.
        let parent: Option<String> = sqlx::query_scalar(
            "SELECT row_id FROM many_to_many_assignments WHERE table_id = $1 AND field_id = 'parent_child' AND item_id = $2 LIMIT 1",
        )
        .bind(COLUMNS_SCOPE)
        .bind(id)
        .fetch_optional(&mut *transaction)
        .await?;
        if let Some(parent) = &parent {
            sqlx::query("UPDATE many_to_many_assignments SET row_id = $3 WHERE table_id = $1 AND field_id = 'parent_child' AND row_id = $2")
                .bind(COLUMNS_SCOPE)
                .bind(id)
                .bind(parent)
                .execute(&mut *transaction)
                .await?;
        }
        sqlx::query("DELETE FROM many_to_many_assignments WHERE table_id = $1 AND field_id = 'parent_child' AND (item_id = $2 OR row_id = $2)")
            .bind(COLUMNS_SCOPE)
            .bind(id)
            .execute(&mut *transaction)
            .await?;
        sqlx::query("DELETE FROM columns WHERE id = $1").bind(id).execute(&mut *transaction).await?;
        if let Some(parent) = &parent {
            sync_many_to_many_jsonb(&mut transaction, COLUMNS_SCOPE, parent, "parent_child").await?;
        }
        transaction.commit().await?;

        for idx in [format!("idx_cv_{NODES_SCOPE}_{id}"), format!("idx_cv_{NODES_SCOPE}_{id}_asc")] {
            let sql = format!(r#"DROP INDEX IF EXISTS "{idx}""#);
            if let Err(e) = sqlx::query(&sql).execute(&self.pool).await {
                tracing::warn!("could not drop index \"{idx}\": {e}");
            }
        }
        Ok(())
    }

    async fn set_table_column_frozen(
        &self,
        table_id: &str,
        column_id: &str,
        is_frozen: bool,
    ) -> Result<CustomColumn> {
        // Frozen is the view's choice (tables.view_options.frozen_column_ids), not the column's.
        sqlx::query(
            "UPDATE tables
             SET view_options = jsonb_set(
                   COALESCE(view_options, '{}'::jsonb),
                   '{frozen_column_ids}',
                   (SELECT COALESCE(jsonb_agg(frozen), '[]'::jsonb)
                      FROM jsonb_array_elements_text(COALESCE(view_options->'frozen_column_ids', '[]'::jsonb)) AS frozen
                     WHERE frozen <> $2)
                   || CASE WHEN $3 THEN jsonb_build_array($2::text) ELSE '[]'::jsonb END)
             WHERE id = $1",
        )
        .bind(table_id)
        .bind(column_id)
        .bind(is_frozen)
        .execute(&self.pool)
        .await?;
        // Built-in columns (When Created…) can be frozen too, though they have no saved column.
        self.column_or_builtin_in_view(table_id, column_id, is_frozen).await
    }

    async fn set_column_source_path(
        &self,
        column_id: &str,
        path: Option<&[String]>,
    ) -> Result<CustomColumn> {
        sqlx::query(
            "UPDATE columns SET custom_vals = custom_vals || jsonb_build_object('source_path', $2::jsonb),
               modify_count = modify_count + 1
             WHERE id = $1",
        )
        .bind(column_id)
        .bind(serde_json::json!(path))
        .execute(&self.pool)
        .await?;
        self.column_in_view("", column_id).await
    }

    async fn set_column_title(&self, column_id: &str, title: Option<&str>) -> Result<CustomColumn> {
        let title = title.and_then(non_blank_text);
        sqlx::query("UPDATE columns SET full_name = COALESCE($2, ''), modify_count = modify_count + 1 WHERE id = $1")
            .bind(column_id)
            .bind(title)
            .execute(&self.pool)
            .await?;
        self.column_in_view("", column_id).await
    }

    // ── Tables registry ───────────────────────────────────────────────────────

    async fn list_tables(&self) -> Result<Vec<Table>> {
        Ok(sqlx::query_as::<_, Table>(
            "SELECT id, title, tagline, description, who_created, when_created, who_last_modified, when_last_modified, modify_count, class_ids, view_options \
             FROM tables WHERE when_deleted IS NULL ORDER BY when_created",
        )
        .fetch_all(&self.pool)
        .await?)
    }

    async fn create_table(
        &self,
        id: &str,
        title: &str,
        tagline: Option<&str>,
        description: Option<&str>,
        who_created: Option<&str>,
    ) -> Result<Table> {
        const SEL: &str = "SELECT id, title, tagline, description, who_created, when_created, \
                           who_last_modified, when_last_modified, modify_count, class_ids, view_options \
                           FROM tables WHERE id = $1";
        let row = sqlx::query_as::<_, Table>(
            "INSERT INTO tables (id, title, tagline, description, who_created)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (id) DO NOTHING
             RETURNING id, title, tagline, description, who_created, when_created,
                       who_last_modified, when_last_modified, modify_count, class_ids, view_options",
        )
        .bind(id)
        .bind(title)
        .bind(tagline)
        .bind(description)
        .bind(who_created)
        .fetch_optional(&self.pool)
        .await?;
        // A new table is the default view of a new class with its id: the class node exists from the start.
        // Every step is idempotent and runs on every attempt: a create cut short after the insert (e.g. the request
        // was dropped) is completed by its retry or by the replay of the logged op, never left without its class.
        self.ensure_user_table(id).await?;
        sqlx::query("UPDATE tables SET class_ids = ARRAY[id] WHERE id = $1 AND class_ids IS NULL")
            .bind(id)
            .execute(&self.pool)
            .await?;
        sqlx::query("INSERT INTO nodes (id, full_name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING")
            .bind(id)
            .bind(if title.is_empty() { id } else { title })
            .execute(&self.pool)
            .await?;
        self.add_class_to_nodes(&[id.to_string()], CLASSES_CLASS).await?;
        match row {
            Some(t) => Ok(t),
            None => Ok(sqlx::query_as::<_, Table>(SEL)
                .bind(id)
                .fetch_one(&self.pool)
                .await?),
        }
    }

    async fn patch_table(
        &self,
        id: &str,
        title: Option<&str>,
        tagline: Option<&str>,
        description: Option<&str>,
        who_last_modified: Option<&str>,
    ) -> Result<Table> {
        Ok(sqlx::query_as::<_, Table>(
            "UPDATE tables
             SET title = COALESCE($2, title),
                 tagline = COALESCE($3, tagline),
                 description = COALESCE($4, description),
                 who_last_modified = $5,
                 when_last_modified = NOW(),
                 modify_count = modify_count + 1
             WHERE id = $1
             RETURNING id, title, tagline, description, who_created, when_created, who_last_modified, when_last_modified, modify_count, class_ids, view_options",
        )
        .bind(id).bind(title).bind(tagline).bind(description).bind(who_last_modified)
        .fetch_one(&self.pool)
        .await?)
    }

    async fn delete_table(&self, id: &str) -> Result<()> {
        // A table is a view: its nodes (and their class) stay; only the view goes.
        sqlx::query("DELETE FROM tables WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    // ── Rows / items ──────────────────────────────────────────────────────────

    async fn patch_row_value(
        &self,
        table_id: &str,
        row_id: &str,
        col_id: &str,
        value: serde_json::Value,
    ) -> Result<()> {
        self.patch_cell_at(table_id, row_id, col_id, value, None, &merge::write_hlc()).await.map(|_| ())
    }

    async fn move_relation_item(&self, change: &RelationMove) -> Result<MoveOutcome> {
        self.move_relation_item_in_tx(change).await
    }

    async fn patch_cell_at(
        &self,
        table_id: &str,
        row_id: &str,
        col_id: &str,
        value: serde_json::Value,
        base: Option<&serde_json::Value>,
        hlc: &str,
    ) -> Result<CellWrite> {
        // The `tables` registry table is patched directly.
        if table_id == "tables" {
            let sql = match col_id {
                "title" | "full_name" => {
                    "UPDATE tables SET title = $2::text,
                              when_last_modified = NOW(), modify_count = modify_count + 1
                            WHERE id = $1"
                }
                "description" => {
                    "UPDATE tables SET description = $2::text,
                                    when_last_modified = NOW(), modify_count = modify_count + 1
                                  WHERE id = $1"
                }
                // Which classes may be children of the view's nodes (null: its own classes). One field only.
                "child_class_ids" => {
                    let ids = match &value {
                        serde_json::Value::Null => serde_json::Value::Null,
                        serde_json::Value::Array(items) if items.iter().all(|item| item.is_string()) => value.clone(),
                        _ => anyhow::bail!("child_class_ids must be a list of class ids"),
                    };
                    sqlx::query(
                        "UPDATE tables SET view_options = CASE WHEN $2::jsonb = 'null'::jsonb
                                THEN view_options - 'child_class_ids'
                                ELSE jsonb_set(view_options, '{child_class_ids}', $2::jsonb) END,
                              when_last_modified = NOW(), modify_count = modify_count + 1
                          WHERE id = $1",
                    )
                    .bind(row_id)
                    .bind(ids)
                    .execute(&self.pool)
                    .await?;
                    return Ok(CellWrite::Written);
                }
                // Which classes the view's (top-level) nodes are: its rows, and what a new row gets (the first).
                "class_ids" => {
                    let class_ids: Vec<String> = match &value {
                        serde_json::Value::Array(items) if !items.is_empty() => items
                            .iter()
                            .map(|item| item.as_str().map(str::to_owned))
                            .collect::<Option<_>>()
                            .ok_or_else(|| crate::store::Refusal("class_ids must be a list of class ids".into()))?,
                        _ => return Err(crate::store::Refusal("a view shows at least one class".into()).into()),
                    };
                    self.set_view_classes(row_id, &class_ids).await?;
                    return Ok(CellWrite::Written);
                }
                _ => {
                    if let Some((key, target_id)) = view_rule_key(col_id) {
                        self.set_view_rule(row_id, key, target_id, &value).await?;
                    }
                    return Ok(CellWrite::Written);
                }
            };
            sqlx::query(sql)
                .bind(row_id)
                .bind(value.as_str().unwrap_or(""))
                .execute(&self.pool)
                .await?;
            return Ok(CellWrite::Written);
        }
        let table_id = node_scope(table_id);
        if col_id == EFFECTIVE_CLASSES {
            return Err(crate::store::Refusal(
                "Effective Classes are worked out from the classes: change the classes (or what they inherit from) instead".to_string(),
            )
            .into());
        }
        if RELATION_FIELDS.contains(&col_id) {
            let values = value.as_array().ok_or_else(|| {
                crate::store::Refusal(format!("{col_id} cell value must be a list of node ids"))
            })?;
            let item_ids = values
                .iter()
                .map(|item| {
                    item.as_str()
                        .map(str::to_owned)
                        .ok_or_else(|| anyhow::Error::from(crate::store::Refusal(format!("{col_id} cell values must be node ids"))))
                })
                .collect::<Result<Vec<_>>>()?;
            // Children are only added: a list sent whole must not drop children added meanwhile elsewhere
            // (removing goes one child at a time: remove_relation_item / move_relation_item).
            if col_id == "parent_child" {
                self.add_children(table_id, row_id, &item_ids).await?;
            } else {
                self.set_many_to_many_assignments(table_id, row_id, col_id, &item_ids).await?;
            }
            return Ok(CellWrite::Written);
        }
        if col_id == ROW_POSITION_COL {
            self.ensure_user_table(table_id).await?;
            let tname = user_table_ident(table_id);
            let result = sqlx::query(&format!(
                "UPDATE {tname}
                 SET {ROW_POSITION_COL} = $2, when_last_modified = NOW(), modify_count = modify_count + 1,
                     who_last_modified = COALESCE($3, who_last_modified)
                 WHERE id = $1 AND when_deleted IS NULL"
            ))
            .bind(row_id)
            .bind(value.as_str())
            .bind(actor_id())
            .execute(&self.pool)
            .await?;
            return ensure_row_written(result, table_id, row_id).map(|()| CellWrite::Written);
        }
        if table_id == COLUMNS_SCOPE {
            self.check_column_setting(row_id, col_id, &value).await?;
        }
        self.write_cell_at(table_id, row_id, col_id, value, base, hlc).await
    }

    async fn upsert_user(&self, id: &str, email: Option<&str>) -> Result<()> {
        sqlx::query(
            "INSERT INTO users (id, email) VALUES ($1, $2)
             ON CONFLICT (id) DO UPDATE SET email = COALESCE(EXCLUDED.email, users.email), when_last_seen = NOW()",
        )
        .bind(id)
        .bind(email)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn user_emails(&self, user_ids: &[String]) -> Result<HashMap<String, String>> {
        let rows: Vec<(String, String)> =
            sqlx::query_as("SELECT id, email FROM users WHERE id = ANY($1) AND email IS NOT NULL")
                .bind(user_ids)
                .fetch_all(&self.pool)
                .await?;
        Ok(rows.into_iter().collect())
    }

    async fn set_node_grant(&self, table_id: &str, row_id: &str, principal: &str, level: Option<&str>) -> Result<()> {
        let table_id = node_scope(table_id);
        let Some(level) = level else {
            sqlx::query("DELETE FROM node_grants WHERE table_id = $1 AND row_id = $2 AND principal = $3")
                .bind(table_id)
                .bind(row_id)
                .bind(principal)
                .execute(&self.pool)
                .await?;
            return Ok(());
        };
        sqlx::query(
            "INSERT INTO node_grants (table_id, row_id, principal, level, who_created, who_last_modified)
             VALUES ($1, $2, $3, $4, $5, $5)
             ON CONFLICT (table_id, row_id, principal) DO UPDATE
               SET level = EXCLUDED.level,
                   who_last_modified = EXCLUDED.who_last_modified,
                   when_last_modified = NOW(),
                   modify_count = node_grants.modify_count + 1",
        )
        .bind(table_id)
        .bind(row_id)
        .bind(principal)
        .bind(level)
        .bind(actor_id())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn grants_up_tree(&self, table_id: &str, row_id: Option<&str>) -> Result<Vec<crate::sharing::NodeGrant>> {
        if table_id != TABLES_REGISTRY_ID && row_id.is_some() {
            self.ensure_user_table(table_id).await?;
        }
        let mut qb = QueryBuilder::new("");
        push_node_ancestors_cte(&mut qb, table_id, row_id);
        qb.push(
            "SELECT g.table_id, g.row_id, g.principal, g.level, g.who_created, g.when_created, g.when_last_modified \
             FROM node_grants g JOIN up ON g.table_id = up.table_id AND g.row_id = up.row_id \
             ORDER BY access_rank(g.level) DESC, g.principal",
        );
        Ok(qb.build_query_as().fetch_all(&self.pool).await?)
    }

    async fn access_rank(&self, principals: &[String], table_id: &str, row_id: Option<&str>) -> Result<i32> {
        if table_id == COLUMNS_SCOPE {
            // A column is part of the class / view it belongs to (the top of its column tree): the same access.
            // Columns carry no grants of their own.
            let Some(owner) = (match row_id {
                Some(row_id) => self.column_tree_owner(row_id).await?,
                None => None,
            }) else {
                return Ok(0);
            };
            return Box::pin(self.access_rank(principals, &owner, None)).await;
        }
        if table_id != TABLES_REGISTRY_ID && row_id.is_some() {
            self.ensure_user_table(table_id).await?;
        }
        let mut qb = QueryBuilder::new("");
        push_node_ancestors_cte(&mut qb, table_id, row_id);
        qb.push(
            "SELECT COALESCE(MAX(access_rank(g.level)), 0) \
             FROM node_grants g JOIN up ON g.table_id = up.table_id AND g.row_id = up.row_id \
             WHERE g.principal = ANY(",
        )
        .push_bind(principals.to_vec())
        .push(")");
        Ok(qb.build_query_scalar().fetch_one(&self.pool).await?)
    }

    async fn readable_table_ids(&self, principals: &[String]) -> Result<Vec<String>> {
        self.ensure_user_table(NODES_SCOPE).await?;
        // A table is readable through a grant on it or a table above it, or on any node inside it (of its classes
        // or of their subclasses).
        Ok(sqlx::query_scalar(
            "WITH RECURSIVE up(table_id, ancestor_id) AS (
               SELECT id, id FROM tables
               UNION
               SELECT up.table_id, t.id FROM up JOIN tables t ON t.parent_child @> jsonb_build_array(up.ancestor_id)
             ),
             granted_classes(class_id) AS (
               SELECT class.id FROM node_grants g
               JOIN nodes n ON n.id = g.row_id
               CROSS JOIN LATERAL jsonb_array_elements_text(n.classes) AS class(id)
               WHERE g.table_id = 'nodes' AND g.principal = ANY($1) AND access_rank(g.level) >= 1
               UNION
               SELECT link.superclass_id FROM granted_classes JOIN class_links() link ON link.subclass_id = granted_classes.class_id
             )
             SELECT up.table_id FROM up JOIN node_grants g ON g.table_id = 'tables' AND g.row_id = up.ancestor_id
             WHERE g.principal = ANY($1) AND access_rank(g.level) >= 1
             UNION
             SELECT t.id FROM tables t
             WHERE COALESCE(t.class_ids, ARRAY[t.id]) && ARRAY(SELECT class_id FROM granted_classes)",
        )
        .bind(principals)
        .fetch_all(&self.pool)
        .await?)
    }

    async fn set_matrix_cell(
        &self,
        _table_id: &str,
        row_id: &str,
        column_id: &str,
        instance_id: &str,
        value: serde_json::Value,
    ) -> Result<()> {
        if value.is_null() {
            sqlx::query("DELETE FROM matrix_cells WHERE column_id = $1 AND row_id = $2 AND instance_id = $3")
                .bind(column_id)
                .bind(row_id)
                .bind(instance_id)
                .execute(&self.pool)
                .await?;
            return Ok(());
        }
        sqlx::query(
            "INSERT INTO matrix_cells (column_id, row_id, instance_id, value, who_created, who_last_modified)
             VALUES ($1, $2, $3, $4, $5, $5)
             ON CONFLICT (column_id, row_id, instance_id) DO UPDATE
               SET value = EXCLUDED.value,
                   when_last_modified = NOW(),
                   who_last_modified = EXCLUDED.who_last_modified,
                   modify_count = matrix_cells.modify_count + 1",
        )
        .bind(column_id)
        .bind(row_id)
        .bind(instance_id)
        .bind(value)
        .bind(actor_id())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn create_row_at(
        &self,
        table_id: &str,
        row_id: &str,
        title: Option<&str>,
        who_created: Option<&str>,
        when_created: Option<chrono::DateTime<chrono::Utc>>,
    ) -> Result<serde_json::Value> {
        if table_id == TABLES_REGISTRY_ID {
            // A row of the tables meta-table is a table: register it and create its physical table.
            self.create_table(row_id, title.unwrap_or(""), None, None, who_created).await?;
            return Ok(sqlx::query_scalar(&format!("SELECT {TABLES_ROW_JSON} FROM tables WHERE id = $1"))
                .bind(row_id)
                .fetch_one(&self.pool)
                .await?);
        }
        self.ensure_user_table(table_id).await?;
        let tname = user_table_ident(table_id);
        let full_name = title.unwrap_or("");
        let row_json_expr = format!(
            "jsonb_build_object(\
               'id', id, 'table_id', '{table_id}', \
               'full_name', full_name, \
               'who_created', who_created, \
               'when_created', when_created, \
               'when_last_modified', when_last_modified, \
               'when_last_touched', when_last_touched, \
               'modify_count', modify_count, \
               'user_ids_can_read', user_ids_can_read, \
               'classes', COALESCE(classes, '[]'::jsonb), \
               'effective_classes', effective_classes, \
               'position', position, \
               'parent_child', COALESCE(parent_child, '[]'::jsonb)) || (custom_vals - {BUILT_IN_FIELDS_SQL})"
        );
        // New in this view: it is an instance of the view's (first) class (values may set other classes). Made with
        // it, not given it by an update after: that would be an edit, its When Last Modified (and Touched) later than
        // its When Created.
        let class_id = self.view_first_class(table_id).await?;
        let inserted: Option<serde_json::Value> = sqlx::query_scalar(&format!(
            "INSERT INTO {tname} (id, full_name, who_created, when_created, when_last_modified, classes)
             VALUES ($1, $2, $3, LEAST(COALESCE($4, NOW()), NOW()), LEAST(COALESCE($4, NOW()), NOW()), jsonb_build_array($5::text))
             ON CONFLICT (id) DO NOTHING
             RETURNING ({row_json_expr})",
        ))
        .bind(row_id)
        .bind(full_name)
        .bind(who_created.map(str::to_owned).or_else(actor_id))
        .bind(when_created)
        .bind(&class_id)
        .fetch_optional(&self.pool)
        .await?;
        let row = match inserted {
            Some(v) => {
                sqlx::query(ADD_CLASS_RELATION_SQL).bind(&[row_id.to_string()][..]).bind(&class_id).execute(&self.pool).await?;
                v
            }
            None => {
                sqlx::query_scalar(&format!(
                    "SELECT ({row_json_expr}) FROM {tname} WHERE id = $1"
                ))
                .bind(row_id)
                .fetch_one(&self.pool)
                .await?
            }
        };
        Ok(row)
    }

    async fn delete_row(&self, table_id: &str, row_id: &str) -> Result<()> {
        // A row of the tables registry is a table (a view): it is marked deleted there; its class node and the
        // nodes of that class stay.
        if table_id == TABLES_REGISTRY_ID {
            sqlx::query("UPDATE tables SET when_deleted = NOW() WHERE id = $1 AND when_deleted IS NULL")
                .bind(row_id)
                .execute(&self.pool)
                .await?;
            return Ok(());
        }
        self.ensure_user_table(table_id).await?;
        let tname = user_table_ident(table_id);
        sqlx::query(&format!(
            "UPDATE {tname} SET when_deleted = NOW() WHERE id = $1 AND when_deleted IS NULL"
        ))
        .bind(row_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn place_row(&self, table_id: &str, row_id: &str, after_id: &str, before_id: &str) -> Result<String> {
        self.ensure_user_table(table_id).await?;
        let tname = user_table_ident(table_id);
        let mut transaction = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("row-order:{table_id}"))
            .execute(&mut *transaction)
            .await?;
        let mut rows: Vec<(String, Option<String>)> = {
            let mut qb = QueryBuilder::new(format!("SELECT id, {ROW_POSITION_COL} FROM {tname} WHERE when_deleted IS NULL"));
            push_view_filter(&mut qb, table_id);
            qb.push(format!(" ORDER BY {ROW_POSITION_COL} NULLS LAST, when_created, id COLLATE \"C\""));
            qb.build_query_as().fetch_all(&mut *transaction).await?
        };
        // One-time: rows without a valid key (never ordered, or keyed by an older scheme) get keys in their
        // current manual order, in one statement.
        if rows.iter().any(|(_, key)| key.as_deref().and_then(|k| FractionalIndex::from_string(k).ok()).is_none()) {
            let mut previous: Option<FractionalIndex> = None;
            for (_, key) in rows.iter_mut() {
                let next = FractionalIndex::new(previous.as_ref(), None).unwrap_or_default();
                *key = Some(next.to_string());
                previous = Some(next);
            }
            let ids: Vec<&str> = rows.iter().map(|(id, _)| id.as_str()).collect();
            let keys: Vec<&str> = rows.iter().map(|(_, key)| key.as_deref().unwrap_or_default()).collect();
            sqlx::query(&format!(
                "UPDATE {tname} AS t SET {ROW_POSITION_COL} = k.key
                 FROM unnest($1::text[], $2::text[]) AS k(id, key) WHERE t.id = k.id"
            ))
            .bind(&ids)
            .bind(&keys)
            .execute(&mut *transaction)
            .await?;
        }
        let others: Vec<&(String, Option<String>)> = rows.iter().filter(|(id, _)| id != row_id).collect();
        let index_of = |id: &str| (!id.is_empty()).then(|| others.iter().position(|(other, _)| other == id)).flatten();
        let slot = match (index_of(after_id), index_of(before_id)) {
            (Some(after), _) => after + 1,
            (None, Some(before)) => before,
            (None, None) if after_id.is_empty() => 0,
            (None, None) => others.len(),
        };
        let key_at = |index: usize| others.get(index).and_then(|(_, key)| key.as_deref()).and_then(|key| FractionalIndex::from_string(key).ok());
        let lower = slot.checked_sub(1).and_then(key_at);
        let upper = key_at(slot);
        let position = FractionalIndex::new(lower.as_ref(), upper.as_ref())
            .ok_or_else(|| anyhow::anyhow!("cannot order row {row_id} between its neighbours"))?
            .to_string();
        let result = sqlx::query(&format!(
            "UPDATE {tname} SET {ROW_POSITION_COL} = $2, modify_count = modify_count + 1
             WHERE id = $1 AND when_deleted IS NULL"
        ))
        .bind(row_id)
        .bind(&position)
        .execute(&mut *transaction)
        .await?;
        ensure_row_written(result, table_id, row_id)?;
        transaction.commit().await?;
        Ok(position)
    }

    async fn restore_row(&self, table_id: &str, row_id: &str) -> Result<()> {
        if table_id == TABLES_REGISTRY_ID {
            sqlx::query("UPDATE tables SET when_deleted = NULL WHERE id = $1 AND when_deleted IS NOT NULL")
                .bind(row_id)
                .execute(&self.pool)
                .await?;
            return Ok(());
        }
        self.ensure_user_table(table_id).await?;
        let tname = user_table_ident(table_id);
        sqlx::query(&format!(
            "UPDATE {tname} SET when_deleted = NULL, when_last_modified = NOW() WHERE id = $1 AND when_deleted IS NOT NULL"
        ))
        .bind(row_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn touch_row(&self, table_id: &str, row_id: &str, when: &str) -> Result<String> {
        self.ensure_user_table(table_id).await?;
        let tname = user_table_ident(table_id);
        // Never later than now (a device's clock may run ahead), never earlier than a touch stored already.
        let stored: Option<String> = sqlx::query_scalar(&format!(
            "UPDATE {tname} SET when_last_touched = GREATEST(when_last_touched, LEAST($2::timestamptz, NOW())) \
             WHERE id = $1 \
             RETURNING to_jsonb(when_last_touched) #>> '{{}}'"
        ))
        .bind(row_id)
        .bind(when)
        .fetch_optional(&self.pool)
        .await?;
        // A node gone for good (or never stored) was opened all the same: nothing to stamp, nothing to refuse.
        if stored.is_none() {
            tracing::info!(table_id, row_id, "touch_row: no such node, nothing stamped");
        }
        Ok(stored.unwrap_or_default())
    }

    async fn edit_history(&self, query: &sync_model::history::HistoryQuery) -> Result<crate::store::HistoryPage> {
        self.read_edit_history(query).await
    }

    async fn recently_used(&self, query: &sync_model::history::UsesQuery) -> Result<Vec<crate::store::RecentNode>> {
        self.read_recently_used(query).await
    }

    async fn row_sync_states(
        &self,
        table_id: &str,
        row_ids: &[String],
    ) -> Result<std::collections::HashMap<String, crate::store::RowSyncState>> {
        if row_ids.is_empty() || table_id == TABLES_REGISTRY_ID {
            return Ok(std::collections::HashMap::new());
        }
        self.ensure_user_table(table_id).await?;
        let tname = user_table_ident(table_id);
        type SyncRow = (String, Option<chrono::DateTime<chrono::Utc>>, serde_json::Value, serde_json::Value, Option<String>);
        let rows: Vec<SyncRow> = sqlx::query_as(&format!(
            "SELECT id, when_deleted, cell_hlc, custom_vals, full_name FROM {tname} WHERE id = ANY($1)"
        ))
        .bind(row_ids)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(id, when_deleted, clocks, custom_vals, full_name)| {
                let cell_clocks: std::collections::HashMap<String, String> = clocks
                    .as_object()
                    .map(|clocks| {
                        clocks.iter().filter_map(|(column, clock)| Some((column.clone(), clock.as_str()?.to_owned()))).collect()
                    })
                    .unwrap_or_default();
                let cell_values = cell_clocks
                    .keys()
                    .map(|column| {
                        let value = if column == "full_name" {
                            serde_json::Value::String(full_name.clone().unwrap_or_default())
                        } else {
                            custom_vals.get(column).cloned().unwrap_or(serde_json::Value::Null)
                        };
                        (column.clone(), value)
                    })
                    .collect();
                (id, crate::store::RowSyncState { when_deleted, cell_clocks, cell_values })
            })
            .collect())
    }

    async fn list_data_rows(&self, table_id: &str, params: &RowQuery) -> Result<PagedResponse> {
        let per_page = params.per_page.clamp(1, 200) as i64;
        let offset = (params.page.max(1) - 1) as i64 * per_page;

        if table_id == "tables" {
            // Sharing: only tables the reader can see something in (None = all).
            let readable: Option<Vec<String>> = match &params.readable_by {
                Some(principals) => Some(self.readable_table_ids(principals).await?),
                None => None,
            };
            // Live tables, or (recycle bin) the deleted ones, newest deletion first.
            let (visibility, order) = if params.deleted_only {
                ("when_deleted IS NOT NULL", "when_deleted DESC")
            } else {
                ("when_deleted IS NULL", "when_created")
            };
            let total: i64 = sqlx::query_scalar(&format!(
                "SELECT COUNT(*) FROM tables WHERE {visibility} AND ($1::text[] IS NULL OR id = ANY($1))"
            ))
                .bind(&readable)
                .fetch_one(&self.pool)
                .await?;
            let rows = sqlx::query(&format!(
                "SELECT {TABLES_ROW_JSON} FROM tables WHERE {visibility} AND ($3::text[] IS NULL OR id = ANY($3)) \
                 ORDER BY {order} LIMIT $1 OFFSET $2"
            ))
            .bind(per_page)
            .bind(offset)
            .bind(&readable)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|r| r.try_get::<serde_json::Value, _>(0))
            .collect::<Result<_, _>>()?;
            return Ok(PagedResponse {
                data: rows,
                total,
                page: params.page,
                per_page: params.per_page,
                errors: vec![],
            });
        }

        {
            // Reads may be the first operation a secondary store sees for a table
            // during multi-store background checks. Empty tables should read as
            // empty, not fail because their physical relation is not materialized.
            self.ensure_user_table(table_id).await?;
            let tname = user_table_ident(table_id);
            // Each query is a round trip to a possibly distant DB, so skip this one when unused.
            let col_type_rows = if params.needs_column_types() {
                sqlx::query_as::<_, (String, Vec<String>, Option<Vec<String>>)>(&format!(
                    "{VIEW_COLUMNS_CTE}
                     SELECT c.id,
                            COALESCE(NULLIF(jsonb_text_array(c.custom_vals->'types'), ARRAY[]::TEXT[]), ARRAY['text']),
                            NULLIF(jsonb_text_array(c.custom_vals->'source_path'), ARRAY[]::TEXT[])
                     FROM view_columns v JOIN columns c ON c.id = v.column_id",
                ))
                .bind(table_id)
                .fetch_all(&self.pool)
                .await?
            } else {
                Vec::new()
            };
            let mut col_types: std::collections::HashMap<String, Vec<String>> =
                std::collections::HashMap::new();
            col_types.insert("full_name".to_string(), vec!["text".to_string()]);
            col_types.insert("classes".to_string(), vec!["array".to_string()]);
            let mut col_paths: std::collections::HashMap<String, String> =
                std::collections::HashMap::new();
            for (id, types, source_path) in col_type_rows {
                col_types.insert(id.clone(), types.clone());
                if let Some(path) = source_path.filter(|path| !path.is_empty()) {
                    let path = path.join(".");
                    col_paths.insert(id, path.clone());
                    col_types.insert(path, types);
                }
            }

            let order = if params.deleted_only && params.sort.is_none() {
                "when_deleted DESC".to_string()
            } else {
                validated_sort_with_paths(params.sort.as_deref(), &col_types, &col_paths)
            };
            // Sharing: without access to the whole table, only the nodes shared with the reader (and below).
            let shared_only: Option<&[String]> = match params.readable_by.as_deref() {
                Some(principals) if self.access_rank(principals, table_id, None).await? < 1 => Some(principals),
                _ => None,
            };
            // Live rows, or (recycle bin) the deleted ones.
            let visibility = if params.deleted_only {
                "when_deleted IS NOT NULL"
            } else {
                "when_deleted IS NULL AND id NOT IN (SELECT row_id FROM hidden_rows)"
            };
            // The total rides along as a window count, saving a separate COUNT round trip.
            let page_rows = {
                let mut qb = QueryBuilder::new(format!(
                    // The page is selected first; each of its rows then gets its matrix cells
                    // ({column_id: {instance_id: value}}, via idx_matrix_cells_row), so the lookup runs
                    // for the page only. The outer select keeps the inner ORDER BY.
                    "SELECT total, row || COALESCE((\
                       SELECT jsonb_object_agg(cells.column_id, cells.values_by_instance) FROM (\
                         SELECT column_id, jsonb_object_agg(instance_id, value) AS values_by_instance \
                         FROM matrix_cells WHERE row_id = page.id{matrix_filter} GROUP BY column_id\
                       ) cells\
                     ), '{{}}'::jsonb) AS row FROM (\
                     SELECT COUNT(*) OVER () AS total, id, {row_json} AS row FROM {tname} WHERE ",
                    matrix_filter = selected_matrix_filter_sql(params.select.as_deref()),
                    row_json = page_row_json_sql(params.select.as_deref()),
                ));
                qb.push(visibility);
                push_view_filter(&mut qb, table_id);
                if let Some(principals) = shared_only {
                    push_shared_rows_filter(&mut qb, table_id, principals);
                }
                push_table_row_filters(&mut qb, params, &col_types);
                // Stable tiebreak: equal keys (e.g. not-yet-positioned rows) keep creation order across pages.
                // id compares bytewise so equal keys page identically in every store.
                qb.push(format!(" ORDER BY {order}, when_created ASC, id COLLATE \"C\""));
                qb.push(" LIMIT ").push_bind(per_page);
                qb.push(" OFFSET ").push_bind(offset);
                qb.push(") page");
                qb.build().fetch_all(&self.pool).await?
            };
            let total: i64 = match page_rows.first() {
                Some(first) => first.try_get("total")?,
                // A page past the end has no rows to carry the count.
                None if offset > 0 => {
                    let mut qb = QueryBuilder::new(format!("SELECT COUNT(*) FROM {tname} WHERE "));
                    qb.push(visibility);
                    push_view_filter(&mut qb, table_id);
                    if let Some(principals) = shared_only {
                        push_shared_rows_filter(&mut qb, table_id, principals);
                    }
                    push_table_row_filters(&mut qb, params, &col_types);
                    qb.build_query_scalar().fetch_one(&self.pool).await?
                }
                None => 0,
            };
            let data: Vec<serde_json::Value> =
                page_rows.iter().map(|r| r.try_get::<serde_json::Value, _>("row")).collect::<Result<_, _>>()?;
            return Ok(PagedResponse {
                data,
                total,
                page: params.page,
                per_page: params.per_page,
                errors: vec![],
            });
        }
    }

    async fn upsert_rows_batch(&self, table_id: &str, rows: &[serde_json::Value]) -> Result<usize> {
        if rows.is_empty() {
            return Ok(0);
        }
        self.ensure_user_table(table_id).await?;
        let tname = user_table_ident(table_id);

        // Auto-create custom columns before inserting the batch. The first batch
        // for a table may create many per-column indexes; doing that while the
        // physical table is still empty avoids building indexes over the just-
        // inserted rows.
        let column_create_started = std::time::Instant::now();
        let mut column_create_stats = AutoCreateColumnsStats::default();
        let mut column_create_errors = 0usize;
        for sample in rows {
            match self.auto_create_columns_from_row(table_id, sample).await {
                Ok(stats) => column_create_stats.add(stats),
                Err(e) => {
                    column_create_errors += 1;
                    tracing::warn!(table_id, "auto_create_columns_from_row failed: {e}");
                }
            }
        }
        tracing::info!(
            table_id,
            row_count = rows.len(),
            rows_scanned = column_create_stats.rows_scanned,
            specs_found = column_create_stats.specs_found,
            missing_columns = column_create_stats.missing_columns,
            created_columns = column_create_stats.created_columns,
            errors = column_create_errors,
            discovery_ms = column_create_stats.discovery_ms,
            cache_filter_ms = column_create_stats.cache_filter_ms,
            upsert_ms = column_create_stats.upsert_ms,
            row_scan_total_ms = column_create_stats.total_ms,
            wall_ms = column_create_started.elapsed().as_millis(),
            "auto-create columns from rows measured"
        );

        let row_upsert_started = std::time::Instant::now();
        let json_array = serde_json::Value::Array(rows.to_vec());
        let count: i64 = sqlx::query_scalar(&format!(
            "WITH incoming AS (
               SELECT DISTINCT ON (row_id)
                 COALESCE(r->>'id', r->>'github_id') AS row_id,
                 COALESCE(NULLIF(r->>'full_name', ''), NULLIF(r->>'title', ''), NULLIF(r->>'name', ''), COALESCE(r->>'id', r->>'github_id')) AS full_name,
                 r - {BUILT_IN_FIELDS_SQL} AS custom_vals
               FROM jsonb_array_elements($1::jsonb) AS r
               WHERE COALESCE(r->>'id', r->>'github_id') IS NOT NULL
               ORDER BY row_id
             ),
             upserted AS (
               INSERT INTO {tname} (id, full_name, custom_vals, when_created, when_last_modified)
               SELECT row_id, full_name, custom_vals, NOW(), NOW() FROM incoming
               ON CONFLICT (id) DO UPDATE SET
                 full_name          = COALESCE(NULLIF(EXCLUDED.full_name, ''), {tname}.full_name),
                 custom_vals        = {tname}.custom_vals || EXCLUDED.custom_vals,
                 when_last_modified = NOW(),
                 modify_count       = {tname}.modify_count + 1
               RETURNING 1
             ) SELECT COUNT(*) FROM upserted",
        ))
        .bind(json_array)
        .fetch_one(&self.pool)
        .await?;
        tracing::info!(
            table_id,
            row_count = rows.len(),
            upserted = count,
            wall_ms = row_upsert_started.elapsed().as_millis(),
            "upsert rows batch measured"
        );
        let ids: Vec<String> = rows
            .iter()
            .filter_map(|row| row.get("id").or_else(|| row.get("github_id")))
            .map(|id| id.as_str().map(str::to_owned).unwrap_or_else(|| id.to_string()))
            .collect();
        let class_id = self.view_first_class(table_id).await?;
        self.add_class_to_nodes(&ids, &class_id).await?;

        Ok(count as usize)
    }

    async fn reconcile_rows_batch(&self, table_id: &str, rows: &[serde_json::Value]) -> Result<usize> {
        if rows.is_empty() {
            return Ok(0);
        }
        if table_id == "tables" {
            // The tables registry is read from `tables`, not a `t_tables` row table (see list_data_rows).
            return self.reconcile_tables_registry(rows).await;
        }
        self.ensure_user_table(table_id).await?;
        let tname = user_table_ident(table_id);

        for row in rows {
            if let Err(e) = self.auto_create_columns_from_row(table_id, row).await {
                tracing::warn!(table_id, "reconcile auto_create_columns_from_row failed: {e}");
            }
        }

        let json_array = serde_json::Value::Array(rows.to_vec());
        // A repair copies the row as the other store has it: creation metadata, relation fields and the
        // manual-order key are real columns, not custom values. Cells are only overwritten by a strictly newer
        // when_last_modified (keeping that timestamp, not NOW()); fields the incoming row lacks are left alone.
        // when_created converges on the earliest value either store has, so stores page the same rows alike.
        let newer = "(i.when_last_modified IS NOT NULL AND (t.when_last_modified IS NULL OR i.when_last_modified > t.when_last_modified))";
        let took: Vec<String> = sqlx::query_scalar(&format!(
            "WITH incoming AS (
               SELECT DISTINCT ON (row_id)
                 COALESCE(r->>'id', r->>'github_id')        AS row_id,
                 -- None when the row does not carry a name (a partial repair row): the stored name stays.
                 COALESCE(NULLIF(r->>'full_name', ''), NULLIF(r->>'title', ''), NULLIF(r->>'name', '')) AS full_name,
                 (r->>'when_created')::timestamptz           AS when_created,
                 r->>'who_created'                           AS who_created,
                 (r->>'when_last_modified')::timestamptz     AS when_last_modified,
                 r->>'who_last_modified'                     AS who_last_modified,
                 CASE WHEN jsonb_typeof(r->'classes') = 'array' THEN r->'classes' END           AS classes,
                 CASE WHEN jsonb_typeof(r->'parent_child') = 'array' THEN r->'parent_child' END AS parent_child,
                 NULLIF(r->>'{ROW_POSITION_COL}', '')        AS position,
                 r ? '{ROW_POSITION_COL}'                    AS has_position,
                 -- Physical columns and relation fields are not custom values.
                 r - {BUILT_IN_FIELDS_SQL} AS custom_vals
               FROM jsonb_array_elements($1::jsonb) AS r
               WHERE COALESCE(r->>'id', r->>'github_id') IS NOT NULL
               ORDER BY row_id
             ),
             updated AS (
               UPDATE {tname} AS t SET
                 full_name          = CASE WHEN {newer} THEN COALESCE(NULLIF(i.full_name, ''), t.full_name) ELSE t.full_name END,
                 custom_vals        = CASE WHEN {newer} THEN t.custom_vals || i.custom_vals ELSE t.custom_vals END,
                 classes            = CASE WHEN {newer} THEN COALESCE(i.classes, t.classes) ELSE t.classes END,
                 parent_child       = CASE WHEN {newer} THEN COALESCE(i.parent_child, t.parent_child) ELSE t.parent_child END,
                 {ROW_POSITION_COL} = CASE WHEN {newer} AND i.has_position THEN i.position ELSE t.{ROW_POSITION_COL} END,
                 who_last_modified  = CASE WHEN {newer} THEN COALESCE(i.who_last_modified, t.who_last_modified) ELSE t.who_last_modified END,
                 when_last_modified = CASE WHEN {newer} THEN i.when_last_modified ELSE t.when_last_modified END,
                 modify_count       = t.modify_count + CASE WHEN {newer} THEN 1 ELSE 0 END,
                 when_created       = LEAST(t.when_created, COALESCE(i.when_created, t.when_created)),
                 who_created        = CASE WHEN i.when_created < t.when_created THEN COALESCE(i.who_created, t.who_created)
                                           ELSE COALESCE(t.who_created, i.who_created) END
               FROM incoming AS i
               WHERE t.id = i.row_id AND ({newer} OR i.when_created < t.when_created)
               RETURNING t.id
             ),
             inserted AS (
               INSERT INTO {tname} (id, full_name, custom_vals, classes, parent_child, {ROW_POSITION_COL},
                                    when_created, who_created, when_last_modified, who_last_modified)
               SELECT row_id, COALESCE(full_name, ''), custom_vals, COALESCE(classes, '[]'::jsonb), COALESCE(parent_child, '[]'::jsonb),
                      position, COALESCE(when_created, NOW()), who_created, when_last_modified, who_last_modified
               FROM incoming AS i
               WHERE NOT EXISTS (SELECT 1 FROM {tname} AS t WHERE t.id = i.row_id)
               ON CONFLICT (id) DO NOTHING
               RETURNING id
             )
             SELECT id FROM updated UNION ALL SELECT id FROM inserted",
        ))
        .bind(&json_array)
        .fetch_all(&self.pool)
        .await?;
        let count = took.len();
        let incoming_ids: Vec<String> = rows.iter().filter_map(|row| row["id"].as_str().map(str::to_owned)).collect();
        merge::reconcile_relation_assignments(&self.pool, table_id, &incoming_ids, rows).await?;
        tracing::info!(table_id, upserted = count, "reconcile_rows_batch");
        Ok(count)
    }

    // ── Ops log ───────────────────────────────────────────────────────────────
    async fn begin_ops_log(
        &self,
        id: &str,
        op: &str,
        payload: serde_json::Value,
        tx_id: Option<&str>,
    ) {
        crate::ops_log::begin(&self.pool, id, op, payload, tx_id).await;
    }

    async fn mark_op_applied(&self, id: &str) {
        crate::ops_log::mark_applied(&self.pool, id).await;
    }

    async fn mark_op_skipped(&self, id: &str, reason: &str) {
        crate::ops_log::mark_skipped(&self.pool, id, reason).await;
    }

    async fn pending_ops(&self) -> Result<Vec<crate::store::PendingOp>> {
        crate::ops_log::pending(&self.pool).await
    }

    async fn put_file(&self, file: &crate::file::StoredFile) -> Result<()> {
        sqlx::query(
            "INSERT INTO files (id, name, mime_type, size_bytes, content)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(&file.id)
        .bind(&file.name)
        .bind(&file.mime_type)
        .bind(file.content.len() as i64)
        .bind(&file.content)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn get_file(&self, id: &str) -> Result<Option<crate::file::StoredFile>> {
        let row: Option<(String, String, Vec<u8>)> = sqlx::query_as(
            "SELECT name, mime_type, content FROM files WHERE id = $1 AND when_deleted IS NULL",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.map(|(name, mime_type, content)| crate::file::StoredFile { id: id.to_string(), name, mime_type, content }))
    }
}

// ── Query helpers (PG-specific) ───────────────────────────────────────────────

fn col_has_type(
    col_types: &std::collections::HashMap<String, Vec<String>>,
    name: &str,
    target: &str,
) -> bool {
    col_types
        .get(name)
        .map_or(false, |types| types.iter().any(|t| t == target))
}

/// Shared AND-clause conditions used by both push_filters and push_table_row_filters.
fn push_filter_conditions<'q>(
    qb: &mut QueryBuilder<'q, Postgres>,
    p: &'q RowQuery,
    col_types: &std::collections::HashMap<String, Vec<String>>,
) {
    for (path, min, max) in &p.range_filters {
        if let Some(expr) = path_to_jsonb_expr(path) {
            if let Some(v) = min {
                qb.push(format!(" AND ({expr})::numeric >= ")).push_bind(*v);
            }
            if let Some(v) = max {
                qb.push(format!(" AND ({expr})::numeric <= ")).push_bind(*v);
            }
        }
    }
    for (path, after, before) in &p.date_filters {
        if let Some(expr) = path_to_jsonb_expr(path) {
            if let Some(v) = after {
                qb.push(format!(" AND ({expr})::timestamptz >= "))
                    .push_bind(*v);
            }
            if let Some(v) = before {
                qb.push(format!(" AND ({expr})::timestamptz <= "))
                    .push_bind(*v);
            }
        }
    }
    for (path, vals) in &p.value_filters {
        if vals.is_empty() {
            continue;
        }
        let col_name = path.split('.').next().unwrap_or(path.as_str());
        if CLASS_LIST_COLUMNS.contains(&path.as_str()) {
            // Always lists, kept in their own indexed columns: "instances of any of these" is one index lookup.
            qb.push(format!(" AND {path} ?| ")).push_bind(vals.clone());
        } else if col_has_type(col_types, col_name, "array") || col_has_type(col_types, col_name, "reference") {
            // A reference holds one node id or a list of them: either way, one of the wanted ids is enough.
            if let Some(obj_expr) = path_to_jsonb_value_expr(path) {
                qb.push(format!(" AND (CASE WHEN jsonb_typeof({obj_expr}) = 'array' THEN {obj_expr} ELSE jsonb_build_array({obj_expr}) END) ?| "))
                    .push_bind(vals.clone());
            }
        } else if let Some(expr) = path_to_jsonb_expr(path) {
            qb.push(format!(" AND ({expr}) = ANY("))
                .push_bind(vals.clone())
                .push(")");
        }
    }
    for (path, patterns) in &p.like_filters {
        let wrapped: Vec<String> = patterns
            .iter()
            .filter(|p| !p.is_empty())
            .map(|p| format!("%{p}%"))
            .collect();
        if wrapped.is_empty() {
            continue;
        }
        let col_name = path.split('.').next().unwrap_or(path.as_str());
        if col_has_type(col_types, col_name, "array") {
            if let Some(obj_expr) = path_to_jsonb_value_expr(path) {
                qb.push(format!(" AND EXISTS (SELECT 1 FROM jsonb_array_elements_text({obj_expr}) _t WHERE _t ILIKE ANY("))
                  .push_bind(wrapped).push("))");
            }
        } else if let Some(expr) = path_to_jsonb_expr(path) {
            qb.push(format!(" AND ({expr}) ILIKE ANY("))
                .push_bind(wrapped)
                .push(")");
        }
    }
    if let Some(q) = p.q.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let pat = format!("%{q}%");
        let mut paths = vec![
            "full_name".to_string(),
            "name".to_string(),
            "title".to_string(),
            "description".to_string(),
        ];
        for (path, types) in col_types {
            if types
                .iter()
                .any(|t| matches!(t.as_str(), "text" | "string"))
            {
                paths.push(path.clone());
            }
        }
        paths.sort();
        paths.dedup();

        qb.push(" AND (");
        qb.push(
            "to_tsvector('simple', COALESCE(full_name, '')) @@ websearch_to_tsquery('simple', ",
        )
        .push_bind(q.to_string())
        .push(") OR full_name ILIKE ")
        .push_bind(pat.clone());
        let mut pushed = true;
        for path in paths {
            if path == "full_name" {
                continue;
            }
            if let Some(expr) = path_to_jsonb_expr(&path) {
                if pushed {
                    qb.push(" OR ");
                }
                qb.push(format!("({expr}) ILIKE ")).push_bind(pat.clone());
                pushed = true;
            }
        }
        if !pushed {
            qb.push("FALSE");
        }
        qb.push(")");
    }
}

/// Build the JSONB expression for a column index, using source_path when available.
/// User-created columns default to their stable column id, not the renameable name/title.
/// Text columns sort (and are B-tree indexed) by a prefix: an index entry caps at ~2.7 KB, so a
/// long cell value (a script, pasted notes) would otherwise make every write to it fail.
/// Must match the `left(…, 256)` in the pg_schema migration of older indexes.
const TEXT_SORT_PREFIX_CHARS: usize = 256;

/// Text order must not depend on a store's default collation (e.g. Supabase en_US vs Neon C): the stores
/// would page rows differently and readers would see the order flip with whichever store answers first.
/// ICU's root collation sorts naturally and is available in every Postgres we target.
const TEXT_SORT_COLLATION: &str = "\"und-x-icu\"";

fn text_sort_key(expr: &str) -> String {
    format!("left({expr}, {TEXT_SORT_PREFIX_CHARS}) COLLATE {TEXT_SORT_COLLATION}")
}

fn build_index_expr(id: &str, input: &crate::custom_column::CustomColumnInput) -> String {
    let path = input.source_path.as_deref().unwrap_or(&[]);
    if path.len() >= 2 {
        let n = path.len();
        let mut expr = String::from("custom_vals");
        for key in &path[..n - 1] {
            expr.push_str(&format!("->'{}'", key.replace('\'', "''")));
        }
        expr.push_str(&format!("->>'{}'", path[n - 1].replace('\'', "''")));
        expr
    } else if path.len() == 1 {
        format!("custom_vals->>'{}'", path[0].replace('\'', "''"))
    } else {
        format!("custom_vals->>'{}'", id.replace('\'', "''"))
    }
}

/// Additional AND-conditions for `table_rows` (WHERE table_id=? AND hidden_rows already applied).
/// Pushes `WITH RECURSIVE … up(table_id, row_id)`: the node and every ancestor — parent rows up the tree
/// (any parent of a multi-parent node), then its table and the tables above it. Cycle-safe (UNION).
fn push_node_ancestors_cte(qb: &mut QueryBuilder<'_, Postgres>, table_id: &str, row_id: Option<&str>) {
    let (tables_start, rows) = match row_id {
        Some(row_id) if table_id == TABLES_REGISTRY_ID => (row_id, None),
        Some(row_id) => (table_id, Some(row_id)),
        None => (table_id, None),
    };
    qb.push("WITH RECURSIVE tables_up(id) AS (SELECT ")
        .push_bind(tables_start.to_string())
        .push("::text UNION SELECT t.id FROM tables t JOIN tables_up ON t.parent_child @> jsonb_build_array(tables_up.id))");
    match rows {
        Some(row_id) => {
            qb.push(", rows_up(id) AS (SELECT ")
                .push_bind(row_id.to_string())
                .push(format!(
                    "::text UNION SELECT p.id FROM {} p JOIN rows_up ON p.parent_child @> jsonb_build_array(rows_up.id))",
                    user_table_ident(table_id)
                ))
                .push(", up(table_id, row_id) AS (SELECT 'tables'::text, id FROM tables_up UNION ALL SELECT ")
                .push_bind(node_scope(table_id).to_string())
                .push("::text, id FROM rows_up) ");
        }
        None => {
            qb.push(", up(table_id, row_id) AS (SELECT 'tables'::text, id FROM tables_up) ");
        }
    }
}

/// Restricts a row listing to the nodes shared with `principals` and everything under them.
fn push_shared_rows_filter(qb: &mut QueryBuilder<'_, Postgres>, table_id: &str, principals: &[String]) {
    qb.push(" AND id IN (WITH RECURSIVE reach(id) AS (SELECT row_id FROM node_grants WHERE table_id = ")
        .push_bind(node_scope(table_id).to_string())
        .push(" AND principal = ANY(")
        .push_bind(principals.to_vec())
        .push(format!(
            ") AND access_rank(level) >= 1 UNION SELECT child.id FROM reach JOIN {} p ON p.id = reach.id \
             CROSS JOIN LATERAL jsonb_array_elements_text(p.parent_child) AS child(id)) SELECT id FROM reach)",
            user_table_ident(table_id)
        ));
}

/// Restricts a listing to the nodes a view shows: instances of its classes (and of their subclasses), and below
/// them (down the tree) children of the classes it allows as children (by default its own classes; subclasses
/// count too) or of no class at all.
/// Read from the registry in the same query (no extra round trip); a view with no registry entry shows
/// the class with its id.
fn push_view_filter(qb: &mut QueryBuilder<'_, Postgres>, view_id: &str) {
    // Instances of subclasses carry the view's classes among their effective classes: no walk of the class tree.
    qb.push(" AND id IN (WITH RECURSIVE view_classes AS (SELECT COALESCE((SELECT class_ids FROM tables WHERE id = ")
        .push_bind(view_id.to_string())
        .push(" AND cardinality(class_ids) > 0), ARRAY[")
        .push_bind(view_id.to_string())
        .push("::text]) AS class_ids), view_children AS (SELECT COALESCE((SELECT ARRAY(SELECT jsonb_array_elements_text(view_options->'child_class_ids')) FROM tables WHERE id = ")
        .push_bind(view_id.to_string())
        .push(
            " AND jsonb_typeof(view_options->'child_class_ids') = 'array'), (SELECT class_ids FROM view_classes)) AS class_ids), \
             members(id) AS (SELECT n.id FROM nodes n WHERE n.effective_classes ?| (SELECT class_ids FROM view_classes) \
             UNION SELECT child.id FROM members JOIN nodes p ON p.id = members.id \
             CROSS JOIN LATERAL jsonb_array_elements_text(p.parent_child) AS c(id) JOIN nodes child ON child.id = c.id \
             WHERE child.effective_classes ?| (SELECT class_ids FROM view_children) OR child.classes = '[]'::jsonb) \
             SELECT id FROM members)",
        );
}

fn push_table_row_filters<'q>(
    qb: &mut QueryBuilder<'q, Postgres>,
    p: &'q RowQuery,
    col_types: &std::collections::HashMap<String, Vec<String>>,
) {
    push_filter_conditions(qb, p, col_types);
}

/// Validate and split a dot-path into segments.
/// Each segment must be non-empty and contain only alphanumeric/underscore chars
/// (SQL-injection guard). Returns None if any segment is invalid.
fn validated_path_parts(path: &str) -> Option<Vec<&str>> {
    let parts: Vec<&str> = path.split('.').collect();
    if parts
        .iter()
        .any(|p| p.is_empty() || !p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
    {
        return None;
    }
    Some(parts)
}

/// Validate that a field_id is a safe SQL identifier (lowercase letters, digits, underscores).
/// Used to guard dynamic column names in UPDATE statements.
fn validate_field_id(field_id: &str) -> Result<()> {
    if field_id.is_empty()
        || !field_id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    {
        return Err(anyhow::anyhow!(
            "invalid field_id '{}': must be lowercase letters, digits, or underscores",
            field_id
        ));
    }
    Ok(())
}

fn unique_item_ids(item_ids: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    item_ids
        .iter()
        .filter(|id| !id.is_empty() && seen.insert(id.as_str()))
        .cloned()
        .collect()
}

async fn validate_many_to_many_items(
    transaction: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    table_id: &str,
    field_id: &str,
    item_ids: &[String],
) -> Result<()> {
    if item_ids.is_empty() {
        return Ok(());
    }
    if field_id == "classes" || field_id == "superclasses" {
        // Classes may live in the per-table row_classes (legacy) OR globally as class nodes.
        let found: i64 = sqlx::query_scalar(
            r#"SELECT COUNT(*) FROM (
                 SELECT id FROM row_classes WHERE table_id = $1 AND id = ANY($2)
                 UNION
                 SELECT id FROM nodes WHERE id = ANY($2) AND when_deleted IS NULL AND classes ? 'classes'
               ) combined"#,
        )
        .bind(table_id)
        .bind(item_ids)
        .fetch_one(&mut **transaction)
        .await?;
        ensure_all_exist(found, item_ids, || format!("one or more row classes do not exist in table '{table_id}'"))?;
    }
    if table_id == COLUMNS_SCOPE {
        let found: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM columns WHERE id = ANY($1) AND when_deleted IS NULL")
            .bind(item_ids)
            .fetch_one(&mut **transaction)
            .await?;
        ensure_all_exist(found, item_ids, || "one or more columns do not exist".to_string())?;
    }
    if table_id == TABLES_REGISTRY_ID {
        let found: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tables WHERE id = ANY($1)")
            .bind(item_ids)
            .fetch_one(&mut **transaction)
            .await?;
        ensure_all_exist(found, item_ids, || "one or more child tables do not exist".to_string())?;
    }
    Ok(())
}

fn ensure_all_exist(found: i64, item_ids: &[String], message: impl FnOnce() -> String) -> Result<()> {
    if found as usize == item_ids.len() {
        Ok(())
    } else {
        Err(super::MissingReference(format!("{}: {item_ids:?}", message())).into())
    }
}

/// Recompute the current item_ids for (row_id, field_id) from many_to_many_assignments
/// and write them to the denormalized JSONB column on the per-table row.
/// One writer per relation list at a time (other lists are not blocked); released at commit.
async fn lock_relation_list(
    transaction: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    table_id: &str,
    row_id: &str,
    field_id: &str,
) -> Result<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("m2m:{table_id}:{row_id}:{field_id}"))
        .execute(&mut **transaction)
        .await?;
    Ok(())
}

/// The list's items in order with their position keys. A list written before positions existed gets keys
/// once, in its current order (a one-time migration of that list).
async fn positioned_relation_items(
    transaction: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    table_id: &str,
    row_id: &str,
    field_id: &str,
) -> Result<Vec<(String, String)>> {
    let rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT item_id, position FROM many_to_many_assignments
         WHERE table_id = $1 AND row_id = $2 AND field_id = $3
         ORDER BY position NULLS LAST, when_created",
    )
    .bind(table_id)
    .bind(row_id)
    .bind(field_id)
    .fetch_all(&mut **transaction)
    .await?;
    if rows.iter().all(|(_, position)| position.is_some()) {
        return Ok(rows.into_iter().map(|(id, position)| (id, position.unwrap_or_default())).collect());
    }
    let mut previous: Option<FractionalIndex> = None;
    let mut keyed = Vec::with_capacity(rows.len());
    for (item_id, _) in rows {
        let key = FractionalIndex::new(previous.as_ref(), None).unwrap_or_default();
        sqlx::query(
            "UPDATE many_to_many_assignments SET position = $5
             WHERE table_id = $1 AND row_id = $2 AND field_id = $3 AND item_id = $4",
        )
        .bind(table_id)
        .bind(row_id)
        .bind(field_id)
        .bind(&item_id)
        .bind(key.to_string())
        .execute(&mut **transaction)
        .await?;
        keyed.push((item_id, key.to_string()));
        previous = Some(key);
    }
    Ok(keyed)
}

/// Recompute the row's denormalized list column from the assignments; returns the list.
async fn sync_many_to_many_jsonb(
    transaction: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    table_id: &str,
    row_id: &str,
    field_id: &str,
) -> Result<Vec<String>> {
    let item_ids: Vec<String> = sqlx::query_scalar(
        "SELECT item_id FROM many_to_many_assignments
         WHERE row_id = $1 AND field_id = $2 AND table_id = $3
         ORDER BY position NULLS LAST, when_created",
    )
    .bind(row_id)
    .bind(field_id)
    .bind(table_id)
    .fetch_all(&mut **transaction)
    .await?;

    let legacy_result = if field_id == "superclasses" {
        Some(
            sqlx::query(
                "UPDATE row_classes
                 SET superclasses = $1, when_last_modified = NOW(), modify_count = modify_count + 1
                 WHERE id = $2",
            )
            .bind(serde_json::to_value(&item_ids)?)
            .bind(row_id)
            .execute(&mut **transaction)
            .await?,
        )
    } else {
        None
    };
    let result = if let Some(result) =
        legacy_result.filter(|result| result.rows_affected() == 1)
    {
        result
    } else {
        let tname = row_table_ident(table_id);
        // field_id is validated before calling this function — safe to interpolate.
        sqlx::query(&format!(
            "UPDATE {tname}
             SET {field_id} = $1, when_last_modified = NOW(), modify_count = modify_count + 1
             WHERE id = $2"
        ))
        .bind(serde_json::to_value(&item_ids)?)
        .bind(row_id)
        .execute(&mut **transaction)
        .await?
    };
    // Top-level columns' parent is their class / view (a node elsewhere): no list to keep on it here.
    if result.rows_affected() != 1 && table_id != COLUMNS_SCOPE {
        return Err(super::MissingReference(format!("row '{row_id}' does not exist in table '{table_id}'")).into());
    }

    Ok(item_ids)
}

/// A cell upsert skips soft-deleted rows (`WHERE when_deleted IS NULL`), so no affected row means deleted.
fn ensure_row_written(result: sqlx::postgres::PgQueryResult, table_id: &str, row_id: &str) -> Result<()> {
    if result.rows_affected() == 0 {
        return Err(super::RowDeleted { table_id: table_id.to_string(), row_id: row_id.to_string() }.into());
    }
    Ok(())
}

/// Returns a JSONB expression (all `->` navigation, last segment also `->`)
/// for use with operators like `?|` that need a JSONB value, not text.
fn path_to_jsonb_value_expr(path: &str) -> Option<String> {
    if path == "full_name" {
        return Some("to_jsonb(full_name)".to_string());
    }
    if CLASS_LIST_COLUMNS.contains(&path) {
        return Some(path.to_string());
    }
    let parts = validated_path_parts(path)?;
    let mut expr = String::from("custom_vals");
    for &seg in &parts {
        expr.push_str(&format!("->'{seg}'"));
    }
    Some(expr)
}

/// Build a PostgreSQL text expression for navigating `custom_vals` by a dot-path.
/// Each segment must be alphanumeric/underscore only (SQL-injection guard).
/// "stars"           → custom_vals->>'stars'
/// "stars_diff.6h"   → custom_vals->'stars_diff'->>'6h'
/// "a.b.c"           → custom_vals->'a'->'b'->>'c'
fn path_to_jsonb_expr(path: &str) -> Option<String> {
    // Physical columns (`id` lets readers fetch specific rows, e.g. to confirm a divergence).
    if path == "full_name" || path == "id" {
        return Some(path.to_string());
    }
    let parts = validated_path_parts(path)?;
    let n = parts.len();
    let mut expr = String::from("custom_vals");
    for &seg in &parts[..n - 1] {
        expr.push_str(&format!("->'{seg}'"));
    }
    expr.push_str(&format!("->>'{}'", parts[n - 1]));
    Some(expr)
}

/// Build a sort expression from a dot-path and an optional type hint.
/// col_type values match custom_columns.types elements: "integer", "text", "timestamptz", …
fn col_to_sort_expr(col: &str, col_type: Option<&str>) -> Option<String> {
    if col
        .chars()
        .any(|c| !c.is_ascii_alphanumeric() && c != '_' && c != '.')
    {
        return None;
    }
    let base = match col {
        "id" | "when_created" | "who_created" | "when_last_modified" | "when_last_touched" | "who_last_modified" => {
            return Some(col.to_string());
        }
        "full_name" => return Some(format!("full_name COLLATE {TEXT_SORT_COLLATION}")),
        "classes" | EFFECTIVE_CLASSES | ROW_POSITION_COL => return Some(col.to_string()),
        _ => path_to_jsonb_expr(col)?,
    };
    let cast = match col_type {
        Some("integer") | Some("bigint") | Some("numeric") | Some("rating") => "::numeric",
        Some("timestamptz") => "::timestamptz",
        Some("boolean") => "::boolean",
        _ => "",
    };
    Some(if cast.is_empty() {
        text_sort_key(&base)
    } else {
        format!("({base}){cast}")
    })
}

#[cfg(test)]
pub(super) fn validated_sort(sort: Option<&str>) -> String {
    validated_sort_with_types(sort, &std::collections::HashMap::new())
}

#[cfg(test)]
pub(super) fn validated_sort_with_types(
    sort: Option<&str>,
    col_types: &std::collections::HashMap<String, Vec<String>>,
) -> String {
    validated_sort_with_paths(sort, col_types, &std::collections::HashMap::new())
}

pub(super) fn validated_sort_with_paths(
    sort: Option<&str>,
    col_types: &std::collections::HashMap<String, Vec<String>>,
    col_paths: &std::collections::HashMap<String, String>,
) -> String {
    // Sort param format: "col:dir[:type]" where type is a custom_columns.types element.
    // Multiple sorts are comma-separated.
    let parts: Vec<String> = sort
        .unwrap_or("")
        .split(',')
        .filter_map(|s| {
            let s = s.trim();
            if s.is_empty() {
                return None;
            }
            let mut it = s.splitn(3, ':');
            let col = it.next()?;
            let dir = it.next().unwrap_or("desc");
            let expr_col = col_paths.get(col).map(String::as_str).unwrap_or(col);
            let col_type = it.next().or_else(|| {
                col_types
                    .get(col)
                    .or_else(|| col_types.get(expr_col))
                    .and_then(|types| types.first().map(String::as_str))
            });
            let expr = col_to_sort_expr(expr_col, col_type)?;
            let dir_sql = if dir.eq_ignore_ascii_case("asc") {
                "ASC"
            } else {
                "DESC"
            };
            Some(format!("{expr} {dir_sql} NULLS LAST"))
        })
        .collect();

    if parts.is_empty() {
        "when_created DESC NULLS LAST".to_string()
    } else {
        parts.join(", ")
    }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    // ── schema migrations ────────────────────────────────────────────────────

    #[test]
    fn schema_statement_id_is_human_readable_sql_name() {
        assert_eq!(
            schema_statement_id("CREATE TABLE IF NOT EXISTS custom_columns (id TEXT PRIMARY KEY);"),
            "create_table_if_not_exists_custom_columns_id_text_primary_key"
        );
    }

    #[test]
    fn schema_statement_hash_is_stable_across_line_endings() {
        assert_eq!(
            schema_statement_hash("ALTER TABLE custom_columns\r\nADD COLUMN title TEXT;"),
            schema_statement_hash("ALTER TABLE custom_columns\nADD COLUMN title TEXT;")
        );
    }

    // ── validated_path_parts ──────────────────────────────────────────────────

    #[test]
    fn valid_single_segment() {
        assert_eq!(validated_path_parts("stars"), Some(vec!["stars"]));
    }

    #[test]
    fn valid_two_segments() {
        assert_eq!(
            validated_path_parts("stars_diff.6h"),
            Some(vec!["stars_diff", "6h"])
        );
    }

    #[test]
    fn valid_three_segments() {
        assert_eq!(validated_path_parts("a.b.c"), Some(vec!["a", "b", "c"]));
    }

    #[test]
    fn rejects_empty_path() {
        assert!(validated_path_parts("").is_none());
    }

    #[test]
    fn rejects_empty_segment() {
        assert!(validated_path_parts("a..b").is_none());
    }

    #[test]
    fn rejects_special_chars() {
        assert!(validated_path_parts("'; DROP TABLE --").is_none());
        assert!(validated_path_parts("a.b-c").is_none());
        assert!(validated_path_parts("a.b c").is_none());
    }

    // ── path_to_jsonb_expr ────────────────────────────────────────────────────

    #[test]
    fn jsonb_expr_single() {
        assert_eq!(
            path_to_jsonb_expr("stars"),
            Some("custom_vals->>'stars'".into())
        );
    }

    #[test]
    fn jsonb_expr_two_segments() {
        assert_eq!(
            path_to_jsonb_expr("stars_diff.6h"),
            Some("custom_vals->'stars_diff'->>'6h'".into())
        );
    }

    #[test]
    fn jsonb_expr_three_segments() {
        assert_eq!(
            path_to_jsonb_expr("a.b.c"),
            Some("custom_vals->'a'->'b'->>'c'".into())
        );
    }

    #[test]
    fn jsonb_expr_rejects_injection() {
        assert!(path_to_jsonb_expr("'; DROP TABLE --").is_none());
        assert!(path_to_jsonb_expr("").is_none());
    }

    #[test]
    fn index_expr_defaults_to_stable_column_id() {
        let input = crate::custom_column::CustomColumnInput {
            title: Some("User-facing title".into()),
            ..Default::default()
        };
        assert_eq!(
            build_index_expr("col_123", &input),
            "custom_vals->>'col_123'"
        );
    }

    #[test]
    fn index_expr_uses_source_path_when_present() {
        let input = crate::custom_column::CustomColumnInput {
            title: Some("Stars diff 24h".into()),
            source_path: Some(vec!["stars_diff".into(), "24h".into()]),
            ..Default::default()
        };
        assert_eq!(
            build_index_expr("gh_stars_diff_24h", &input),
            "custom_vals->'stars_diff'->>'24h'"
        );
    }

    // ── path_to_jsonb_value_expr ──────────────────────────────────────────────

    #[test]
    fn jsonb_value_expr_single() {
        assert_eq!(
            path_to_jsonb_value_expr("stars"),
            Some("custom_vals->'stars'".into())
        );
    }

    #[test]
    fn jsonb_value_expr_builtin_classes() {
        assert_eq!(path_to_jsonb_value_expr("classes"), Some("classes".into()));
    }

    #[test]
    fn jsonb_value_expr_builtin_full_name() {
        assert_eq!(
            path_to_jsonb_value_expr("full_name"),
            Some("to_jsonb(full_name)".into())
        );
    }

    #[test]
    fn jsonb_value_expr_two_segments() {
        assert_eq!(
            path_to_jsonb_value_expr("topics.name"),
            Some("custom_vals->'topics'->'name'".into())
        );
    }

    #[test]
    fn jsonb_value_expr_rejects_injection() {
        assert!(path_to_jsonb_value_expr("bad-key").is_none());
    }

    // ── col_to_sort_expr ──────────────────────────────────────────────────────

    #[test]
    fn sort_expr_builtin_id() {
        assert_eq!(col_to_sort_expr("id", None), Some("id".into()));
    }

    #[test]
    fn sort_expr_builtin_when_created() {
        assert_eq!(
            col_to_sort_expr("when_created", None),
            Some("when_created".into())
        );
    }

    #[test]
    fn sort_expr_builtin_classes() {
        assert_eq!(col_to_sort_expr("classes", None), Some("classes".into()));
    }

    #[test]
    fn sort_expr_builtin_full_name() {
        assert_eq!(
            col_to_sort_expr("full_name", None),
            Some("full_name COLLATE \"und-x-icu\"".into())
        );
    }

    #[test]
    fn sort_expr_custom_no_type() {
        assert_eq!(
            col_to_sort_expr("name", None),
            Some("left(custom_vals->>'name', 256) COLLATE \"und-x-icu\"".into())
        );
    }

    #[test]
    fn sort_expr_custom_integer() {
        assert_eq!(
            col_to_sort_expr("stars", Some("integer")),
            Some("(custom_vals->>'stars')::numeric".into())
        );
    }

    #[test]
    fn sort_expr_custom_rating() {
        assert_eq!(
            col_to_sort_expr("my_rating", Some("rating")),
            Some("(custom_vals->>'my_rating')::numeric".into())
        );
    }

    #[test]
    fn sort_expr_custom_timestamptz() {
        assert_eq!(
            col_to_sort_expr("pushed_at", Some("timestamptz")),
            Some("(custom_vals->>'pushed_at')::timestamptz".into())
        );
    }

    #[test]
    fn sort_expr_rejects_injection() {
        assert!(col_to_sort_expr("'; DROP TABLE", None).is_none());
    }

    // ── validated_sort ────────────────────────────────────────────────────────

    #[test]
    fn sort_defaults_to_when_created_desc() {
        assert_eq!(validated_sort(None), "when_created DESC NULLS LAST");
        assert_eq!(validated_sort(Some("")), "when_created DESC NULLS LAST");
    }

    #[test]
    fn sort_single_column_desc() {
        assert_eq!(
            validated_sort(Some("stars:desc:integer")),
            "(custom_vals->>'stars')::numeric DESC NULLS LAST"
        );
    }

    #[test]
    fn sort_uses_known_type_for_dot_path_without_explicit_type() {
        let mut col_types = std::collections::HashMap::new();
        col_types.insert("metrics.views".to_string(), vec!["numeric".to_string()]);
        assert_eq!(
            validated_sort_with_types(Some("metrics.views:desc"), &col_types),
            "(custom_vals->'metrics'->>'views')::numeric DESC NULLS LAST"
        );
    }

    #[test]
    fn sort_uses_source_path_for_stable_nested_column_id() {
        let mut col_types = std::collections::HashMap::new();
        col_types.insert("metrics__views".to_string(), vec!["numeric".to_string()]);
        let mut col_paths = std::collections::HashMap::new();
        col_paths.insert("metrics__views".to_string(), "metrics.views".to_string());
        assert_eq!(
            validated_sort_with_paths(Some("metrics__views:desc"), &col_types, &col_paths),
            "(custom_vals->'metrics'->>'views')::numeric DESC NULLS LAST"
        );
    }

    #[test]
    fn sort_single_column_asc() {
        assert_eq!(
            validated_sort(Some("name:asc")),
            "left(custom_vals->>'name', 256) COLLATE \"und-x-icu\" ASC NULLS LAST"
        );
    }

    #[test]
    fn view_rule_key_reads_column_and_row_rules() {
        assert_eq!(view_rule_key("column_validation__stars"), Some(("column_validations", "stars")));
        assert_eq!(view_rule_key("column_validation__stars_diff__7d"), Some(("column_validations", "stars_diff__7d")));
        assert_eq!(view_rule_key("row_validation__abc"), Some(("row_validations", "abc")));
        assert_eq!(view_rule_key("subtree_validation__abc"), Some(("subtree_validations", "abc")));
        assert_eq!(view_rule_key("column_validation__"), None);
        assert_eq!(view_rule_key("summary__s1"), Some(("summaries", "s1")));
        assert_eq!(view_rule_key("summary_title__s1"), Some(("summary_titles", "s1")));
        assert_eq!(view_rule_key("pivot__p1"), Some(("pivots", "p1")));
        assert_eq!(view_rule_key("column_color__stars_diff__7d"), Some(("column_colors", "stars_diff__7d")));
        assert_eq!(view_rule_key("column_format__price"), Some(("column_formats", "price")));
        assert_eq!(view_rule_key("description"), None);
    }

    #[test]
    fn sort_builtin_column() {
        assert_eq!(
            validated_sort(Some("when_created:asc")),
            "when_created ASC NULLS LAST"
        );
    }

    #[test]
    fn sort_multi_column() {
        let result = validated_sort(Some("stars:desc:integer,name:asc"));
        assert_eq!(
            result,
            "(custom_vals->>'stars')::numeric DESC NULLS LAST, left(custom_vals->>'name', 256) COLLATE \"und-x-icu\" ASC NULLS LAST"
        );
    }

    #[test]
    fn sort_skips_invalid_columns() {
        // A column name with SQL-injection chars is silently dropped; valid ones survive.
        let result = validated_sort(Some("'; DROP TABLE:asc,name:asc"));
        assert_eq!(result, "left(custom_vals->>'name', 256) COLLATE \"und-x-icu\" ASC NULLS LAST");
    }

    #[test]
    fn sort_all_invalid_falls_back_to_default() {
        assert_eq!(
            validated_sort(Some("'; DROP TABLE:asc")),
            "when_created DESC NULLS LAST"
        );
    }
}
