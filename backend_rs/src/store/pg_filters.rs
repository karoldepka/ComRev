//! The filters of a rows query (`RowQuery`) as SQL conditions, each narrowing the rows further.
//!
//! The app answers the same filters from the device's own rows, at once and offline
//! (structable/services/localRowQuery.ts), so both must keep the same rows: what counts as empty, and what the words
//! of a formatted text are (`plain_words` here, structable/utils/plainWords.ts there; one list of cases for both:
//! sync_model/cases/plain_words.json).

use std::collections::{BTreeSet, HashMap};

use sqlx::{Encode, Postgres, QueryBuilder, Type};
use sync_model::conflict::VALUE_NOTE_SUFFIX;

use super::pg::{path_to_jsonb_expr, path_to_jsonb_value_expr, CLASS_LIST_COLUMNS};
use crate::types::{RowQuery, EMPTY_VALUE};

/// Columns of the `nodes` table itself (the others are kept in its `custom_vals`).
const OWN_COLUMNS: [&str; 7] =
    ["id", "full_name", "who_created", "when_created", "who_last_modified", "when_last_modified", "when_last_touched"];

/// What sorting and filtering need to know of a view's columns.
pub(super) struct ViewColumns {
    /// A column's types, by its id and (when kept deeper in `custom_vals`) by its path too.
    pub types: HashMap<String, Vec<String>>,
    /// The dot-path of each column kept deeper in `custom_vals`, by its id: "stars_diff__7d" is at "stars_diff.7d".
    pub paths: HashMap<String, String>,
}

impl Default for ViewColumns {
    /// The columns every view has.
    fn default() -> Self {
        let types = [("full_name", "text"), ("classes", "array")];
        Self {
            types: types.into_iter().map(|(id, kind)| (id.to_owned(), vec![kind.to_owned()])).collect(),
            paths: HashMap::new(),
        }
    }
}

impl ViewColumns {
    /// (A path to what the `nodes` table keeps itself is none: its columns are found by their own ids only, so what is
    /// kept from a reader can't be looked for under another name.)
    pub fn add(&mut self, id: String, types: Vec<String>, source_path: Option<Vec<String>>) {
        let path = source_path.filter(|path| !path.is_empty()).map(|path| path.join("."));
        if let Some(path) = path.filter(|path| !OWN_COLUMNS.contains(&path.as_str())) {
            self.types.insert(path.clone(), types.clone());
            self.paths.insert(id.clone(), path);
        }
        self.types.insert(id, types);
    }

    /// Where a column's values are kept: a filter may name the column by its id or by its path.
    fn path<'a>(&'a self, column: &'a str) -> &'a str {
        self.paths.get(column).map_or(column, String::as_str)
    }

    fn has_type(&self, column: &str, wanted: &[&str]) -> bool {
        let group = column.split('.').next().unwrap_or(column);
        let types = self.types.get(column).or_else(|| self.types.get(group));
        types.is_some_and(|types| types.iter().any(|one| wanted.contains(&one.as_str())))
    }

    /// The column's value as text, in SQL; None for an id that can't be a column's.
    fn text_sql(&self, column: &str) -> Option<String> {
        let path = self.path(column);
        if OWN_COLUMNS.contains(&path) { Some(format!("{path}::text")) } else { path_to_jsonb_expr(path) }
    }

    /// For columns whose cells hold lists: the value as a list, in SQL (a reference holds one node's id or several).
    fn list_sql(&self, column: &str) -> Option<String> {
        let path = self.path(column);
        // Always lists, in columns of their own with an index: "one of these classes" is one lookup in it.
        if CLASS_LIST_COLUMNS.contains(&path) {
            return Some(path.to_owned());
        }
        let value = path_to_jsonb_value_expr(path).filter(|_| self.has_type(column, &["array", "reference"]))?;
        Some(format!("(CASE WHEN jsonb_typeof({value}) = 'array' THEN {value} ELSE jsonb_build_array({value}) END)"))
    }

    /// Where the texts the whole-table search looks through are kept, besides the name.
    fn searched_paths(&self) -> BTreeSet<&str> {
        let texts = self.types.keys().filter(|column| self.has_type(column, &["text", "string"])).map(|column| self.path(column));
        ["name", "title", "description"].into_iter().chain(texts).filter(|path| *path != "full_name").collect()
    }
}

/// Adds every filter of `query` to a WHERE clause already begun.
pub(super) fn push_row_filters(sql: &mut QueryBuilder<'_, Postgres>, query: &RowQuery, columns: &ViewColumns) {
    for (column, min, max) in &query.range_filters {
        push_range(sql, columns, column, "numeric", *min, *max);
    }
    for (column, after, before) in &query.date_filters {
        push_range(sql, columns, column, "timestamptz", *after, *before);
    }
    for (column, values) in &query.value_filters {
        push_one_of(sql, columns, column, values);
    }
    for (column, parts) in &query.like_filters {
        push_containing(sql, columns, column, parts);
    }
    if let Some(words) = query.q.as_deref().map(str::trim).filter(|words| !words.is_empty()) {
        push_search(sql, columns, words, query.search_fields.as_deref());
    }
}

/// Values from `low` to `high`, both included; a bound left out is no bound.
fn push_range<'args, T>(
    sql: &mut QueryBuilder<'args, Postgres>,
    columns: &ViewColumns,
    column: &str,
    kind: &str,
    low: Option<T>,
    high: Option<T>,
) where
    T: Encode<'args, Postgres> + Type<Postgres> + Send + 'args,
{
    let Some(value) = columns.text_sql(column) else { return };
    for (comparison, bound) in [(">=", low), ("<=", high)] {
        if let Some(bound) = bound {
            sql.push(format!(" AND ({value})::{kind} {comparison} ")).push_bind(bound);
        }
    }
}

/// Rows whose value is one of `values` (for a list: that hold one of them). `EMPTY_VALUE` among them also keeps the
/// rows without a value.
fn push_one_of(sql: &mut QueryBuilder<'_, Postgres>, columns: &ViewColumns, column: &str, values: &[String]) {
    if values.is_empty() {
        return;
    }
    let (one_of, is_empty) = if let Some(list) = columns.list_sql(column) {
        (format!("{list} ?| "), format!("{list} IN ('[]'::jsonb, '[null]'::jsonb, '[\"\"]'::jsonb)"))
    } else if let Some(text) = columns.text_sql(column) {
        (format!("({text}) = ANY"), format!("COALESCE({text}, '') !~ '\\S'"))
    } else {
        return;
    };
    let wanted: Vec<String> = values.iter().filter(|value| *value != EMPTY_VALUE).cloned().collect();
    let empty_too = wanted.len() < values.len();
    sql.push(" AND (");
    let mut choices = sql.separated(" OR ");
    if !wanted.is_empty() {
        choices.push(one_of).push_unseparated("(").push_bind_unseparated(wanted).push_unseparated(")");
    }
    if empty_too {
        choices.push(is_empty);
    }
    sql.push(")");
}

/// Rows whose text has one of `parts` in it, in any case: the words as people read them, not the tags around them.
fn push_containing(sql: &mut QueryBuilder<'_, Postgres>, columns: &ViewColumns, column: &str, parts: &[String]) {
    let patterns: Vec<String> = parts.iter().filter(|part| !part.is_empty()).map(|part| containing(part)).collect();
    if patterns.is_empty() {
        return;
    }
    let list = columns.list_sql(column).filter(|_| columns.has_type(column, &["array"]));
    if let Some(list) = list {
        sql.push(format!(" AND EXISTS (SELECT 1 FROM jsonb_array_elements_text({list}) AS item(words) WHERE plain_words(item.words) ILIKE ANY("))
            .push_bind(patterns)
            .push("))");
    } else if let Some(text) = columns.text_sql(column) {
        sql.push(format!(" AND plain_words({text}) ILIKE ANY(")).push_bind(patterns).push(")");
    }
}

/// The whole-table search: the name's words in any order; or `words` as typed in the name, in a text column or in a
/// note on a value. `only`: the fields this reader may read (their readable text columns and the notes on their
/// values, named one by one); without it, every text column and every note on a value.
fn push_search(sql: &mut QueryBuilder<'_, Postgres>, columns: &ViewColumns, words: &str, only: Option<&[String]>) {
    let pattern = containing(words);
    let searched: Vec<String> = match only {
        Some(fields) => fields.to_vec(),
        None => columns.searched_paths().into_iter().map(str::to_owned).collect(),
    };
    let (deeper, fields): (Vec<String>, Vec<String>) = searched.into_iter().partition(|path| path.contains('.'));
    sql.push(" AND (to_tsvector('simple', COALESCE(full_name, '')) @@ websearch_to_tsquery('simple', ")
        .push_bind(words.to_owned())
        .push(") OR plain_words(full_name) ILIKE ")
        .push_bind(pattern.clone());
    // One pass over the row's values: reading them one by one would unpack a long row again for each column.
    // `plain_words` is slow, and a row has many texts: it is asked only about those that can have the words at all.
    sql.push(" OR EXISTS (SELECT 1 FROM jsonb_each_text(custom_vals) AS field(id, words) WHERE (field.id = ANY(")
        .push_bind(fields);
    if only.is_none() {
        sql.push(format!(") OR right(field.id, {}) = '{VALUE_NOTE_SUFFIX}')", VALUE_NOTE_SUFFIX.len()));
    } else {
        sql.push("))");
    }
    sql
        .push(" AND field.words ILIKE CASE WHEN strpos(field.words, '<') > 0 OR strpos(field.words, '](') > 0 THEN ")
        .push_bind(letters_in_order(words))
        .push(" ELSE ")
        .push_bind(pattern.replace(' ', "_"))
        .push(" END AND plain_words(field.words) ILIKE ")
        .push_bind(pattern.clone())
        .push(")");
    for text in deeper.iter().filter_map(|path| path_to_jsonb_expr(path)) {
        sql.push(format!(" OR plain_words({text}) ILIKE ")).push_bind(pattern.clone());
    }
    sql.push(")");
}

/// The LIKE pattern that finds `text` anywhere.
fn containing(text: &str) -> String {
    format!("%{}%", text.chars().map(ordinary).collect::<String>())
}

/// The LIKE pattern of every text with tags, entities or links in it that may read as `text` once they are taken out.
fn letters_in_order(text: &str) -> String {
    let letters = text.chars().filter(|character| !matches!(character, ' ' | '&' | '<' | '>'));
    format!("%{}", letters.map(|letter| ordinary(letter) + "%").collect::<String>())
}

/// The character in a LIKE pattern: `%`, `_` and `\` stand for themselves.
fn ordinary(character: char) -> String {
    if matches!(character, '%' | '_' | '\\') { format!("\\{character}") } else { character.to_string() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn columns() -> ViewColumns {
        let mut columns = ViewColumns::default();
        let types = |kind: &str| vec![kind.to_owned()];
        columns.add("done".into(), types("boolean"), None);
        columns.add("person".into(), types("reference"), None);
        columns.add("notes".into(), types("text"), None);
        columns.add("stars_diff__7d".into(), types("numeric"), Some(vec!["stars_diff".into(), "7d".into()]));
        columns.add("stars_diff__why".into(), types("text"), Some(vec!["stars_diff".into(), "why".into()]));
        columns
    }

    fn sql_of(params: &[(&str, &str)]) -> String {
        let map = params.iter().map(|(key, value)| (key.to_string(), value.to_string())).collect();
        let mut sql = QueryBuilder::new("TRUE");
        push_row_filters(&mut sql, &RowQuery::from_map(&map), &columns());
        sql.sql().to_string()
    }

    #[test]
    fn values_and_the_lack_of_one_are_alternatives() {
        assert_eq!(sql_of(&[("done", "true")]), "TRUE AND ((custom_vals->>'done') = ANY($1))");
        assert_eq!(sql_of(&[("done", "__empty__")]), "TRUE AND (COALESCE(custom_vals->>'done', '') !~ '\\S')");
        assert_eq!(
            sql_of(&[("done", "false,__empty__")]),
            "TRUE AND ((custom_vals->>'done') = ANY($1) OR COALESCE(custom_vals->>'done', '') !~ '\\S')"
        );
    }

    #[test]
    fn a_class_is_looked_up_in_its_own_indexed_column() {
        assert_eq!(sql_of(&[("effective_classes", "task")]), "TRUE AND (effective_classes ?| ($1))");
    }

    #[test]
    fn a_column_kept_deeper_is_found_by_its_id() {
        assert_eq!(sql_of(&[("stars_diff__7d_min", "5")]), "TRUE AND (custom_vals->'stars_diff'->>'7d')::numeric >= $1");
        assert_eq!(sql_of(&[("stars_diff.7d_min", "5")]), sql_of(&[("stars_diff__7d_min", "5")]), "or by its path");
    }

    #[test]
    fn who_made_a_row_is_not_found_under_another_name() {
        let mut columns = columns();
        columns.add("maker".into(), vec!["text".into()], Some(vec!["who_created".into()]));
        assert_eq!(columns.path("maker"), "maker");
        assert_eq!(columns.text_sql("maker").as_deref(), Some("custom_vals->>'maker'"));
        assert_eq!(columns.text_sql("who_created").as_deref(), Some("who_created::text"));
    }

    #[test]
    fn an_id_that_can_not_be_a_columns_adds_nothing() {
        assert_eq!(sql_of(&[("x'; DROP TABLE nodes; --", "1")]), "TRUE");
        assert_eq!(sql_of(&[("done", " , ")]), "TRUE", "no value given");
    }

    #[test]
    fn the_search_looks_through_every_text_and_note() {
        let sql = sql_of(&[("q", "docs")]);
        assert!(sql.contains("right(field.id, 12) = '__value_note'"), "{sql}");
        assert!(sql.contains("plain_words(custom_vals->'stars_diff'->>'why') ILIKE"), "{sql}");
        assert_eq!(columns().searched_paths().into_iter().collect::<Vec<_>>(), ["description", "name", "notes", "stars_diff.why", "title"]);
    }

    #[test]
    fn a_scoped_search_looks_only_through_the_fields_it_is_given() {
        // What a reader who may not read some columns gets: their readable fields named one by one, and no
        // "every note on a value" clause that would look through the others' notes too.
        let query = RowQuery {
            q: Some("docs".into()),
            search_fields: Some(vec!["notes".into(), "notes__value_note".into(), "stars_diff.why".into()]),
            ..Default::default()
        };
        let mut sql = QueryBuilder::new("TRUE");
        push_row_filters(&mut sql, &query, &columns());
        let sql = sql.sql().to_string();
        assert!(!sql.contains("right(field.id"), "{sql}");
        assert!(sql.contains("field.id = ANY($3)"), "{sql}");
        assert!(sql.contains("plain_words(custom_vals->'stars_diff'->>'why') ILIKE"), "{sql}");
    }

    #[test]
    fn typed_wildcards_are_ordinary_characters() {
        assert_eq!(containing("100% of a_b\\c"), "%100\\% of a\\_b\\\\c%");
        assert_eq!(letters_in_order("5% <a & b"), "%5%\\%%a%b%", "tags and entities may stand anywhere between");
    }
}
