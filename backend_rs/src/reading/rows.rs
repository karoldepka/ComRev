//! Pages of rows: only those their reader may see, and of each only what it tells them.

use std::collections::HashSet;
use std::sync::Arc;

use anyhow::Result;
use serde_json::Value;
use sync_model::access::{AccessLevel, CLASS_OF_CLASSES, TABLES_REGISTRY};
use sync_model::conflict::VALUE_NOTE_SUFFIX;
use sync_model::permissions::{is_for_editors, without_people, Subject};

use super::Reading;
use crate::custom_column::CustomColumn;
use crate::new_rows::without_kept;
use crate::store::access::Readable;
use crate::types::{PagedResponse, RowQuery, EMPTY_VALUE};

/// What the reader may do with a row, where that is not what they may do with its table.
const MY_LEVEL: &str = "my_level";

/// Said of a class where classes are listed: whether the reader may delete it. (Tables say it with their levels.)
const MAY_MANAGE: &str = "may_manage";

/// Names read at once (`Reading::named`).
const NAMED_PER_PAGE: u32 = 200;

/// Fields every row answer keeps, readable schema or not: what names and places the row, its classes (filtered to
/// the ones they may see), and when it was made and changed. Who made it is among them here and taken out below
/// Edit by `without_people`, as before. A field that is also a column they may not read (`description`, `icon`…)
/// is taken out all the same: the column decides.
const STRUCTURAL_FIELDS: [&str; 24] = [
    "id", "full_name", "title", "name", "tagline", "icon", "color", "classes", "effective_classes", "parent_child",
    "position", "superclasses", "part_of", "when_created", "when_last_modified", "when_last_touched", "when_happened",
    "when_deleted", "modify_count", "who_created", "who_last_modified", "user_ids_can_read", "my_level", "table_id",
];

/// Fields whose values are class ids: filtering by one they may not see would tell which rows are in it.
const CLASS_FIELDS: [&str; 6] = ["classes", "effective_classes", "superclasses", "part_of", "class_ids", "child_class_ids"];

/// What belongs to a cell beside its value: kept only with a column they may read.
const CELL_SUFFIXES: [&str; 3] = [VALUE_NOTE_SUFFIX, "__formula", "__conflict"];

/// The schema of a table as one reader may read it (docs/auth.md §4): the columns of the table they may see, by
/// the same rule that lists them (`Reading::columns`), and the rest. A row answer for anyone but who may edit the
/// whole table keeps only these columns' fields (and the structural ones), may be filtered, sorted and selected
/// only by them, and is searched only through them.
struct ReadableSchema {
    readable: Vec<CustomColumn>,
    unreadable: Vec<CustomColumn>,
}

impl ReadableSchema {
    fn readable_ids(&self) -> HashSet<&str> {
        self.readable.iter().map(|column| column.id.as_str()).collect()
    }

    fn unreadable_ids(&self) -> HashSet<&str> {
        self.unreadable.iter().map(|column| column.id.as_str()).collect()
    }

    /// Where a column's values are kept, as a dot-path (its id, when they are kept under it).
    fn path_of(column: &CustomColumn) -> String {
        match &column.source_path {
            Some(path) if !path.is_empty() => path.join("."),
            _ => column.id.clone(),
        }
    }

    /// Whether `name` (a column id, a dot-path, or what belongs to a cell) is a column they may not read.
    fn is_unreadable(&self, name: &str) -> bool {
        let base = CELL_SUFFIXES.iter().find_map(|suffix| name.strip_suffix(suffix)).unwrap_or(name);
        self.unreadable.iter().any(|column| column.id == base || Self::path_of(column) == name)
    }

    /// Whether a query may filter, sort or select by `name`: a readable column (by id or by where its values are
    /// kept, or deeper in a readable column's value), what belongs to such a cell, or a structural field. Anything
    /// else — a column they may not read, or a field no column of the table has — is refused, so it can't be
    /// probed by looking for its values.
    fn may_look_at(&self, name: &str) -> bool {
        if self.is_unreadable(name) {
            return false;
        }
        let base = CELL_SUFFIXES.iter().find_map(|suffix| name.strip_suffix(suffix)).unwrap_or(name);
        let readable = self.readable_ids();
        STRUCTURAL_FIELDS.contains(&name)
            || CLASS_FIELDS.contains(&name)
            || readable.contains(base)
            || self.readable.iter().any(|column| {
                let path = Self::path_of(column);
                path == name || name.strip_prefix(&path).is_some_and(|rest| rest.starts_with('.'))
            })
    }

    /// The fields the whole-table search may look through for this reader: their readable text columns and the
    /// notes on the values of every readable column.
    fn search_fields(&self) -> Vec<String> {
        let mut fields: Vec<String> = Vec::new();
        for column in &self.readable {
            if column.types.iter().any(|kind| kind == "text" || kind == "string") {
                fields.push(Self::path_of(column));
            }
            fields.push(format!("{}{VALUE_NOTE_SUFFIX}", column.id));
        }
        fields.sort();
        fields.dedup();
        fields
    }

    /// Takes out of a row what its reader may not read: every field that is no readable column and no structural
    /// field, what belongs to such a cell, and the classes they may not see. A value kept deeper in another
    /// field (`source_path`) is pruned to the readable columns kept there.
    fn strip(&self, row: &mut Value, sees_class: impl Fn(&str) -> bool) {
        let Some(fields) = row.as_object_mut() else { return };
        let (readable, unreadable) = (self.readable_ids(), self.unreadable_ids());
        // Fields that hold readable columns deeper in them, though they are no readable column themselves.
        let roots: HashSet<&str> = self
            .readable
            .iter()
            .filter_map(|column| column.source_path.as_deref())
            .filter(|path| path.len() > 1)
            .map(|path| path[0].as_str())
            .collect();
        fields.retain(|field_id, _| {
            let base = CELL_SUFFIXES.iter().find_map(|suffix| field_id.strip_suffix(suffix)).unwrap_or(field_id);
            !unreadable.contains(base)
                && (readable.contains(base) || STRUCTURAL_FIELDS.contains(&field_id.as_str()) || roots.contains(field_id.as_str()))
        });
        // What is kept deeper: only the readable columns there, when the field itself is none of theirs.
        for root in &roots {
            if readable.contains(root) {
                // Their own column's value, whole; still take out the unreadable columns kept in it.
                if let Some(held) = fields.get_mut(*root) {
                    for column in &self.unreadable {
                        if let Some(path) = column.source_path.as_deref().filter(|path| path.len() > 1 && path[0] == *root) {
                            remove_deeper(held, &path[1..]);
                        }
                    }
                }
            } else if let Some(held) = fields.get(*root).cloned() {
                let mut kept = Value::Object(Default::default());
                for column in &self.readable {
                    if let Some(path) = column.source_path.as_deref().filter(|path| path.len() > 1 && path[0] == *root) {
                        if let Some(value) = deeper(&held, &path[1..]) {
                            put_deeper(&mut kept, &path[1..], value.clone());
                        }
                    }
                }
                fields.insert(root.to_string(), kept);
            }
        }
        for field_id in ["classes", "effective_classes"] {
            if let Some(classes) = fields.get_mut(field_id).and_then(Value::as_array_mut) {
                classes.retain(|class| class.as_str().is_some_and(&sees_class));
            }
        }
    }
}

fn deeper<'a>(value: &'a Value, path: &[String]) -> Option<&'a Value> {
    path.iter().try_fold(value, |held, key| held.get(key))
}

fn put_deeper(value: &mut Value, path: &[String], put: Value) {
    let Some((key, rest)) = path.split_first() else { return };
    let held = value.as_object_mut().expect("kept deeper in an object").entry(key.clone()).or_insert_with(|| Value::Object(Default::default()));
    if rest.is_empty() {
        *held = put;
    } else {
        put_deeper(held, rest, put);
    }
}

fn remove_deeper(value: &mut Value, path: &[String]) {
    let Some((key, rest)) = path.split_first() else { return };
    if let Some(held) = value.as_object_mut() {
        if rest.is_empty() {
            held.remove(key);
        } else if let Some(next) = held.get_mut(key) {
            remove_deeper(next, rest);
        }
    }
}

impl Reading {
    /// A page of what a table shows. A table they may not open looks like one that is not there: empty, and with no
    /// access (`my_level`), which the page tells in words.
    pub async fn rows(&self, table_id: &str, mut query: RowQuery) -> Result<PagedResponse> {
        let access = self.granted.opened_table(table_id);
        let (my_level, my_share_up_to) = (Some(access.level()), Some(access.may_give().level()));
        if access.level() == AccessLevel::None {
            return Ok(PagedResponse { page: query.page, per_page: query.per_page, my_level, my_share_up_to, ..Default::default() });
        }
        let schema = self.readable_schema(table_id).await?;
        self.may_look_at_columns_of(table_id, &query, schema.as_ref())?;
        if let Some(schema) = &schema {
            query.search_fields = Some(schema.search_fields());
        }
        let needed = if query.deleted_only { AccessLevel::Edit } else { AccessLevel::View };
        query.only = self.readable_rows(table_id, needed).map(Arc::new);
        query.hidden_by = Some(self.person.clone().unwrap_or_default());
        let mut page = self.store.list_data_rows(table_id, &query).await?;
        if let Some(schema) = &schema {
            for row in &mut page.data {
                schema.strip(row, |class_id| self.sees_class(class_id));
            }
        }
        match table_id {
            TABLES_REGISTRY => self.tell_levels_of_tables(&mut page.data).await?,
            _ => self.tell_levels_of_nodes(table_id, access.level(), &mut page.data).await?,
        }
        page.data.iter_mut().for_each(without_kept);
        Ok(PagedResponse { my_level, my_share_up_to, ..page })
    }

    /// Those of `ids` in the list of a table that they may see, with their names: what cells link to. (Also ones they have
    /// hidden for themselves: a link to one still shows its name.)
    pub async fn named(&self, table_id: &str, ids: &[String]) -> Result<Vec<Value>> {
        if self.granted.opened_table(table_id).level() == AccessLevel::None {
            return Ok(vec![]);
        }
        let mut named = Vec::new();
        for page in 1.. {
            let query = RowQuery {
                page,
                per_page: NAMED_PER_PAGE,
                value_filters: vec![("id".to_string(), ids.to_vec())],
                select: Some(vec!["full_name".to_string()]),
                only: self.readable_rows(table_id, AccessLevel::View).map(Arc::new),
                ..Default::default()
            };
            let found = self.store.list_data_rows(table_id, &query).await?.data;
            let is_last = found.len() < NAMED_PER_PAGE as usize;
            // (The list of tables comes whole.)
            named.extend(found.into_iter().filter(|row| ids.iter().any(|id| id == id_of(row))));
            if is_last {
                break;
            }
        }
        Ok(named)
    }

    /// The table's schema as this reader may read it. None: the registry of tables (unchanged), and who may edit
    /// the whole table, who sees everything as before.
    async fn readable_schema(&self, table_id: &str) -> Result<Option<ReadableSchema>> {
        if table_id == TABLES_REGISTRY || self.granted.has_whole_table(table_id, AccessLevel::Edit) {
            return Ok(None);
        }
        let (readable, unreadable) = self.store.list_custom_columns(table_id).await?.into_iter().partition(|column| self.sees_column(column));
        Ok(Some(ReadableSchema { readable, unreadable }))
    }

    /// Looking for the items someone made, or sorting by it, would tell who made them; looking by a column they
    /// may not read would tell its values. (The list of tables is not filtered or sorted here.)
    fn may_look_at_columns_of(&self, table_id: &str, query: &RowQuery, schema: Option<&ReadableSchema>) -> Result<()> {
        if table_id == TABLES_REGISTRY || self.granted.has_whole_table(table_id, AccessLevel::Edit) {
            return Ok(());
        }
        if let Some(column_id) = query.columns_looked_at().find(|column_id| is_for_editors(column_id)) {
            return Err(self.refusal(format!("only who may edit the whole table can filter or sort it by {}", column_id.replace('_', " "))));
        }
        let Some(schema) = schema else { return Ok(()) };
        let selected = query.select.iter().flatten().map(String::as_str);
        if let Some(column_id) = query.columns_looked_at().chain(selected).find(|column_id| !schema.may_look_at(column_id)) {
            return Err(self.refusal(format!("you may not read the column {column_id}, so this table can not be filtered, sorted or selected by it")));
        }
        // Filtering by a class they may not see tells which rows are in it.
        let by_class = query.value_filters.iter().chain(&query.like_filters).filter(|(column_id, _)| CLASS_FIELDS.contains(&column_id.as_str()));
        for (_, values) in by_class {
            if let Some(class_id) = values.iter().find(|value| value.as_str() != EMPTY_VALUE && !self.sees_class(value)) {
                return Err(self.refusal(format!("you may not read the class {class_id}, so this table can not be filtered by it")));
            }
        }
        Ok(())
    }

    /// The rows of a table on which they have this level. None: all of them.
    fn readable_rows(&self, table_id: &str, level: AccessLevel) -> Option<Readable> {
        if table_id == TABLES_REGISTRY {
            return Some(Readable::Tables(self.listed_table_ids()));
        }
        (!self.granted.has_whole_table(table_id, level)).then(|| Readable::Nodes(self.granted.reach(level)))
    }

    async fn tell_levels_of_nodes(&self, table_id: &str, of_table: AccessLevel, rows: &mut [Value]) -> Result<()> {
        let levels = self.levels_of_nodes(table_id, of_table, rows).await?;
        for (row, level) in rows.iter_mut().zip(levels) {
            if level < AccessLevel::Edit {
                without_people(row);
            }
            let may_manage = (table_id == CLASS_OF_CLASSES).then(|| self.granted.may_manage(id_of(row)));
            let Some(fields) = row.as_object_mut() else { continue };
            fields.extend((level != of_table).then(|| (MY_LEVEL.to_string(), level.as_str().into())));
            fields.extend(may_manage.map(|may_manage| (MAY_MANAGE.to_string(), may_manage.into())));
        }
        Ok(())
    }

    /// Looked up one by one only where they may differ.
    async fn levels_of_nodes(&self, table_id: &str, of_table: AccessLevel, rows: &[Value]) -> Result<Vec<AccessLevel>> {
        if !self.granted.rows_may_differ(table_id) {
            return Ok(vec![of_table; rows.len()]);
        }
        let subjects: Vec<Subject> = rows.iter().map(|row| Subject::Node(id_of(row).to_string())).collect();
        let places = self.places(&subjects).await?;
        let accesses = self.accesses(&places);
        // (They have the row before them, so they may see it, even when it is moved away just now.)
        Ok(subjects.iter().map(|subject| subject.access(&accesses).level().max(AccessLevel::View)).collect())
    }

    async fn tell_levels_of_tables(&self, rows: &mut [Value]) -> Result<()> {
        let public = self.public().await?;
        for row in rows {
            let levels = self.levels_of_table(id_of(row), &public);
            if levels.my_level < AccessLevel::Edit {
                without_people(row);
            }
            if let (Some(fields), Value::Object(levels)) = (row.as_object_mut(), serde_json::to_value(levels)?) {
                fields.extend(levels);
            }
        }
        Ok(())
    }
}

impl PagedResponse {
    /// Its rows that their reader may edit.
    pub fn into_editable_rows(self) -> impl Iterator<Item = Value> {
        let of_table = self.my_level.unwrap_or_default();
        self.data.into_iter().filter(move |row| row[MY_LEVEL].as_str().and_then(AccessLevel::parse).unwrap_or(of_table) >= AccessLevel::Edit)
    }
}

fn id_of(row: &Value) -> &str {
    row["id"].as_str().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn column(id: &str, types: &[&str], source_path: Option<&[&str]>) -> CustomColumn {
        CustomColumn {
            id: id.to_string(),
            title: None,
            description: None,
            expression: None,
            position_before: None,
            position_after: None,
            read_only: false,
            types: types.iter().map(|kind| kind.to_string()).collect(),
            source_path: source_path.map(|path| path.iter().map(|part| part.to_string()).collect()),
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
            validation: None,
        }
    }

    /// `due` and a nested `metrics__views` may be read; `secret` and `metrics__pay` may not.
    fn schema() -> ReadableSchema {
        ReadableSchema {
            readable: vec![
                column("full_name", &["text"], None),
                column("due", &["text"], None),
                column("metrics__views", &["numeric"], Some(&["metrics", "views"])),
            ],
            unreadable: vec![column("secret", &["text"], None), column("metrics__pay", &["numeric"], Some(&["metrics", "pay"]))],
        }
    }

    #[test]
    fn a_row_keeps_only_readable_columns_and_what_names_it() {
        let mut row = json!({
            "id": "t1", "full_name": "Milk", "due": "soon", "due__value_note": "why", "secret": "hidden",
            "secret__value_note": "also hidden", "secret__formula": "=1", "orphan": "no column of this table",
            "metrics": { "views": 3, "pay": 9, "other": 1 },
            "classes": ["task", "note"], "effective_classes": ["task", "work", "note"],
            "parent_child": ["t2"], "position": "a0", "who_created": "ana",
        });
        schema().strip(&mut row, |class_id| class_id != "note");
        assert_eq!(
            row,
            json!({
                "id": "t1", "full_name": "Milk", "due": "soon", "due__value_note": "why",
                "metrics": { "views": 3 },
                "classes": ["task"], "effective_classes": ["task", "work"],
                "parent_child": ["t2"], "position": "a0", "who_created": "ana",
            })
        );
    }

    #[test]
    fn filtering_sorting_and_selecting_go_by_the_readable_schema() {
        let schema = schema();
        for allowed in ["due", "due__value_note", "full_name", "classes", "when_created", "metrics__views", "metrics.views"] {
            assert!(schema.may_look_at(allowed), "{allowed}");
        }
        for refused in ["secret", "secret__value_note", "metrics__pay", "metrics.pay", "orphan", "metrics"] {
            assert!(!schema.may_look_at(refused), "{refused}");
        }
    }

    #[test]
    fn the_search_looks_through_readable_text_and_value_notes_only() {
        assert_eq!(
            schema().search_fields(),
            ["due", "due__value_note", "full_name", "full_name__value_note", "metrics__views__value_note"]
        );
    }
}
