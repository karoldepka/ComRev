use chrono::{DateTime, Utc};
use serde_json::Value as JsonValue;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use sync_model::access::AccessLevel;

use crate::store::access::Readable;

/// Among the values of a filter: rows where the column has none ("not set"). The app knows it too
/// (structable/utils/columnFilters.ts).
pub const EMPTY_VALUE: &str = "__empty__";

#[derive(serde::Serialize, Clone, Default)]
pub struct PagedResponse {
    pub data: Vec<JsonValue>,
    pub total: i64,
    pub page: u32,
    pub per_page: u32,
    /// Non-empty when stores have conflicting data or a fan-out write partially failed.
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub errors: Vec<String>,
    /// What its reader may do with the table, and up to which level they may share it. None: the server's own reads.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub my_level: Option<AccessLevel>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub my_share_up_to: Option<AccessLevel>,
}

/// Generic query parameters for listing rows of any table.
///
/// Filter encoding (all driven by custom_columns.source_path and .types):
///   `{dot-path}_min=N`      — numeric lower bound
///   `{dot-path}_max=N`      — numeric upper bound
///   `{dot-path}_after=ISO`  — datetime lower bound
///   `{dot-path}_before=ISO` — datetime upper bound
///   `{dot-path}_like=a,b`   — text containing one of these, in any case (the words people read, not their formatting)
///   `{dot-path}=v1,v2`      — one of these values (for a list: holding one of them); `__empty__`: no value (`EMPTY_VALUE`)
///   `q=text`                — text search across the name, the text columns and the notes on values
///
/// The notes on a column's values are a field like any other: `done__value_note_like=docs`, `done__value_note=__empty__`.
///   `select=full_name,c1`   — only these columns of each row (and its id); all when absent
#[derive(Debug, Default, Clone)]
pub struct RowQuery {
    /// The recycle bin (`deleted=only`): soft-deleted rows instead of live ones, newest deletion first.
    pub deleted_only: bool,
    pub sort: Option<String>,
    pub page: u32,
    pub per_page: u32,
    pub q: Option<String>,

    /// Numeric range filters built from `*_min` / `*_max` URL params.
    /// Each entry: (dot-path, min, max)
    pub range_filters: Vec<(String, Option<f64>, Option<f64>)>,

    /// Date/time range filters built from `*_after` / `*_before` URL params.
    /// Each entry: (dot-path, after, before)
    pub date_filters: Vec<(String, Option<DateTime<Utc>>, Option<DateTime<Utc>>)>,

    /// Exact / categorical / boolean / array-containment filters.
    /// Values are pre-split on comma.  The backend picks the SQL operator
    /// based on custom_columns.types for the column.
    /// Each entry: (dot-path, [value, ...])
    pub value_filters: Vec<(String, Vec<String>)>,

    /// ILIKE filters built from `*_like` URL params.
    /// Patterns are pre-split on comma; '%' wrapping is added in SQL.
    /// Each entry: (dot-path, [pattern, ...])
    pub like_filters: Vec<(String, Vec<String>)>,

    /// Per-request fan-read timeout override for MultiStore reads (seconds).
    /// Passed as `?read_timeout_secs=N` in the query string.
    /// Falls back to the `FAN_READ_TIMEOUT_SECS` env var, then 60 s.
    pub read_timeout_secs: Option<u64>,

    /// Sharing: only the rows its reader may see. None: all of them.
    pub only: Option<Arc<Readable>>,
    /// Leaves out the rows this person has hidden ('' for everyone signed out). None: hidden ones come too.
    pub hidden_by: Option<String>,

    /// `?select=full_name,c1`: the columns the client wants of each row (its id always comes); None = all.
    /// A quick read (e.g. names only for a picker) sends far less. Ids that are not plain column ids are ignored.
    pub select: Option<Vec<String>>,

    /// The fields `q` may look through (column ids, dot-paths and `<column>__value_note` fields), set by the
    /// server from what the reader may read, never from the URL. None: every text field, as for who may read the
    /// whole table. The name is always searched: every reader of a row may read it.
    pub search_fields: Option<Vec<String>>,
}

impl RowQuery {
    /// True when the query needs column types (to build filters or a non-default sort).
    pub fn needs_column_types(&self) -> bool {
        self.sort.is_some()
            || self.q.is_some()
            || !self.range_filters.is_empty()
            || !self.date_filters.is_empty()
            || !self.value_filters.is_empty()
            || !self.like_filters.is_empty()
    }

    /// The columns it filters or sorts by: by their ids, or by where their values are kept.
    pub fn columns_looked_at(&self) -> impl Iterator<Item = &str> {
        let sorted = self.sort.iter().flat_map(|sort| sort.split(',')).map(|by| by.split(':').next().unwrap_or(by));
        let in_ranges = self.range_filters.iter().map(|(column, ..)| column.as_str());
        let in_dates = self.date_filters.iter().map(|(column, ..)| column.as_str());
        let by_value = self.value_filters.iter().chain(&self.like_filters).map(|(column, _)| column.as_str());
        sorted.chain(in_ranges).chain(in_dates).chain(by_value).map(str::trim)
    }

    pub fn from_map(map: &HashMap<String, String>) -> Self {
        const KNOWN: &[&str] = &["sort", "page", "per_page", "q", "deleted", "read_timeout_secs", "select"];

        let mut min_map: HashMap<String, f64> = HashMap::new();
        let mut max_map: HashMap<String, f64> = HashMap::new();
        let mut after_map: HashMap<String, DateTime<Utc>> = HashMap::new();
        let mut before_map: HashMap<String, DateTime<Utc>> = HashMap::new();
        let mut value_map: HashMap<String, Vec<String>> = HashMap::new();
        let mut like_map: HashMap<String, Vec<String>> = HashMap::new();

        for (key, val) in map {
            if KNOWN.contains(&key.as_str()) {
                continue;
            }

            if let Some(path) = key.strip_suffix("_min") {
                if let Ok(n) = val.parse::<f64>() {
                    min_map.insert(path.to_owned(), n);
                }
            } else if let Some(path) = key.strip_suffix("_max") {
                if let Ok(n) = val.parse::<f64>() {
                    max_map.insert(path.to_owned(), n);
                }
            } else if let Some(path) = key.strip_suffix("_after") {
                if let Ok(dt) = val.parse::<DateTime<Utc>>() {
                    after_map.insert(path.to_owned(), dt);
                }
            } else if let Some(path) = key.strip_suffix("_before") {
                if let Ok(dt) = val.parse::<DateTime<Utc>>() {
                    before_map.insert(path.to_owned(), dt);
                }
            } else if let Some(path) = key.strip_suffix("_like") {
                let patterns: Vec<String> = val
                    .split(',')
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .collect();
                if !patterns.is_empty() {
                    like_map.insert(path.to_owned(), patterns);
                }
            } else {
                let vals: Vec<String> = val
                    .split(',')
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .collect();
                if !vals.is_empty() {
                    value_map.insert(key.to_owned(), vals);
                }
            }
        }

        fn merge_pair<V: Clone>(
            keys: &mut HashSet<String>,
            a: &HashMap<String, V>,
            b: &HashMap<String, V>,
        ) {
            a.keys().chain(b.keys()).for_each(|k| {
                keys.insert(k.clone());
            });
        }

        let mut range_keys: HashSet<String> = HashSet::new();
        merge_pair(&mut range_keys, &min_map, &max_map);
        let range_filters = range_keys
            .into_iter()
            .map(|p| {
                (
                    p.clone(),
                    min_map.get(&p).copied(),
                    max_map.get(&p).copied(),
                )
            })
            .collect();

        let mut date_keys: HashSet<String> = HashSet::new();
        merge_pair(&mut date_keys, &after_map, &before_map);
        let date_filters = date_keys
            .into_iter()
            .map(|p| {
                (
                    p.clone(),
                    after_map.get(&p).copied(),
                    before_map.get(&p).copied(),
                )
            })
            .collect();

        RowQuery {
            deleted_only: map.get("deleted").is_some_and(|v| matches!(v.as_str(), "only" | "1" | "true")),
            sort: map.get("sort").cloned(),
            page: map.get("page").and_then(|v| v.parse().ok()).unwrap_or(1),
            per_page: map
                .get("per_page")
                .and_then(|v| v.parse().ok())
                .unwrap_or(50),
            q: map.get("q").cloned(),
            range_filters,
            date_filters,
            value_filters: value_map.into_iter().collect(),
            like_filters: like_map.into_iter().collect(),
            read_timeout_secs: map.get("read_timeout_secs").and_then(|v| v.parse().ok()),
            // Set by the server from who is asking, never from the URL.
            only: None,
            hidden_by: None,
            search_fields: None,
            select: map.get("select").map(|value| selected_columns(value)),
        }
    }
}

/// Whether a column's id is made of letters, digits, `_` and `-` only: safe within SQL, and in the name of an index.
pub fn is_plain_column_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
}

/// The plain column ids of a `select=` list, each once, in the order given.
fn selected_columns(value: &str) -> Vec<String> {
    let mut columns: Vec<String> = Vec::new();
    for id in value.split(',').map(str::trim).filter(|id| !id.is_empty()) {
        if !is_plain_column_id(id) {
            tracing::warn!(column_id = id, "row query: `select` names a column id that is not plain; ignored");
        } else if !columns.iter().any(|known| known == id) {
            columns.push(id.to_owned());
        }
    }
    columns
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_query_tells_every_column_it_looks_at() {
        let asked = [
            ("sort", "due:asc:timestamptz, who_created :desc"),
            ("stars_min", "5"),
            ("when_created_after", "2026-01-01T00:00:00Z"),
            ("done", "true"),
            ("notes_like", "milk"),
            ("select", "secret"),
            ("q", "words"),
        ];
        let query = RowQuery::from_map(&asked.map(|(key, value)| (key.to_string(), value.to_string())).into());
        let mut columns: Vec<&str> = query.columns_looked_at().collect();
        columns.sort();
        assert_eq!(columns, ["done", "due", "notes", "stars", "when_created", "who_created"]);
        assert_eq!(RowQuery::default().columns_looked_at().count(), 0);
    }
}
