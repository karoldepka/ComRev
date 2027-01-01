//! A table's entry in the registry of tables. Its settings are its cells: of two edits of one the later stands, whatever
//! order they come in, and the databases take over from each other what is later there.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

use anyhow::Result;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sync_model::permissions::GOOGLE_SHEET_FIELD;

use super::Refusal;
use crate::google_sheets::SheetLink;

const CLASS_IDS: &str = "class_ids";
const CHILD_CLASS_IDS: &str = "child_class_ids";

/// Whether a column stays in sight at the left (`column_frozen__<column id>`, true or false). They are kept as a list
/// among the view's options.
pub const COLUMN_FROZEN: &str = "column_frozen__";
const FROZEN_COLUMN_IDS: &str = "frozen_column_ids";

/// The settings every table has. (Each rule of its view, and each frozen column, is one more.)
const COMMON_SETTINGS: [&str; 6] = ["full_name", "tagline", "description", CLASS_IDS, CHILD_CLASS_IDS, GOOGLE_SHEET_FIELD];

/// Settings that are one entry of a map among the view's options (cell id prefix, map): a validation rule
/// (`column_validation__<column id>`, `row_validation__<row id>`, `subtree_validation__<row id>` = the row and
/// everything under it), a summary over the view's rows (`summary__<summary id>`, its formula;
/// `summary_title__<summary id>`, its title), a pivot table (`pivot__<pivot id>`), a column's colour rules
/// (`column_color__<column id>`, JSON; structable/services/viewColors.ts) or its number format
/// (`column_format__<column id>`, JSON; structable/services/viewFormats.ts).
const RULES: [(&str, &str); 9] = [
    ("column_validation__", "column_validations"),
    ("row_validation__", "row_validations"),
    ("subtree_validation__", "subtree_validations"),
    ("all_validation__", "all_validations"),
    ("summary__", "summaries"),
    ("summary_title__", "summary_titles"),
    ("pivot__", "pivots"),
    ("column_color__", "column_colors"),
    ("column_format__", "column_formats"),
];

/// Where a cell of a table is kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Setting<'a> {
    FullName,
    Tagline,
    Description,
    /// The classes its (top-level) items are of: a new one gets the first.
    ClassIds,
    /// The classes that may be under them (null: the same).
    ChildClassIds,
    /// The Google Sheet it is kept in (`SheetLink`; null: none).
    GoogleSheet,
    ColumnFrozen(&'a str),
    Rule { map: &'static str, key: &'a str },
}

fn setting(column_id: &str) -> Option<Setting<'_>> {
    Some(match column_id {
        "full_name" => Setting::FullName,
        "tagline" => Setting::Tagline,
        "description" => Setting::Description,
        CLASS_IDS => Setting::ClassIds,
        CHILD_CLASS_IDS => Setting::ChildClassIds,
        GOOGLE_SHEET_FIELD => Setting::GoogleSheet,
        _ => {
            let key_after = |prefix: &str| column_id.strip_prefix(prefix).filter(|key| !key.is_empty());
            let rule = || RULES.iter().find_map(|(prefix, map)| Some(Setting::Rule { map, key: key_after(prefix)? }));
            key_after(COLUMN_FROZEN).map(Setting::ColumnFrozen).or_else(rule)?
        }
    })
}

/// Whether a table has a cell with this id.
pub fn is_table_setting(column_id: &str) -> bool {
    setting(column_id).is_some()
}

/// As it is stored, and read as a row of the list of tables.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TableEntry {
    pub id: String,
    pub full_name: String,
    #[serde(default)]
    pub tagline: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub who_created: Option<String>,
    #[serde(default = "Utc::now")]
    pub when_created: DateTime<Utc>,
    #[serde(default)]
    pub who_last_modified: Option<String>,
    #[serde(default = "Utc::now")]
    pub when_last_modified: DateTime<Utc>,
    #[serde(default)]
    pub class_ids: Vec<String>,
    /// What its view shows and how, but for its classes.
    #[serde(default)]
    pub view_options: Map<String, Value>,
    /// Who put each class into it, as a principal. Missing: someone signed out. (The class with its id is its own.)
    #[serde(default)]
    pub class_givers: BTreeMap<String, String>,
    /// When each cell was last edited (sync_model::hlc).
    #[serde(default)]
    pub cell_hlc: BTreeMap<String, String>,
    #[serde(default)]
    pub when_deleted: Option<DateTime<Utc>>,
    /// Its place in the list of tables (a fractional index).
    #[serde(default)]
    pub position: Option<String>,
}

impl TableEntry {
    /// Writes one cell as edited at `hlc`, unless a later edit of it is stored: then what it holds comes back.
    /// `giver`: who answers for the classes this puts into the table, and for what goes into its Google Sheet.
    pub fn write(&mut self, column_id: &str, value: &Value, giver: Option<&str>, hlc: &str) -> Result<Option<Value>> {
        let setting = setting(column_id).ok_or_else(|| Refusal(format!("a table has no setting '{column_id}'")))?;
        if self.cell_hlc.get(column_id).is_some_and(|stored| stored.as_str() >= hlc) {
            return Ok(Some(self.cell(setting)));
        }
        let shown_before = self.shown_class_ids();
        let refusal = |reason: &str| Refusal(format!("{column_id} {reason}"));
        match setting {
            Setting::GoogleSheet => self.set_google_sheet(SheetLink::made_by(giver, value).map_err(refusal)?),
            _ => self.put(setting, value).map_err(refusal)?,
        }
        self.note_givers(&shown_before, giver);
        self.cell_hlc.insert(column_id.to_string(), hlc.to_string());
        Ok(None)
    }

    /// Takes over the cells that are later in another database's copy of this entry. Without edit times (or with the
    /// same) the copy changed last is right.
    pub fn take_later(&mut self, other: &TableEntry) {
        let mine = self.clone();
        for column_id in mine.column_ids_with(other) {
            let Some(setting) = setting(&column_id) else { continue };
            let is_later = match mine.cell_hlc.get(&column_id).cmp(&other.cell_hlc.get(&column_id)) {
                Ordering::Less => true,
                Ordering::Greater => false,
                Ordering::Equal => other.when_last_modified > mine.when_last_modified,
            };
            // What a database holds can be held by the other one.
            if is_later && self.put(setting, &other.cell(setting)).is_ok() {
                self.cell_hlc.extend(other.cell_hlc.get(&column_id).map(|clock| (column_id.clone(), clock.clone())));
            }
        }
        self.class_givers = self.givers_known_by(&mine, other);
        if other.when_last_modified > self.when_last_modified {
            (self.who_last_modified, self.when_last_modified) = (other.who_last_modified.clone(), other.when_last_modified);
            self.position = other.position.clone();
        }
        if other.when_created < self.when_created || self.who_created.is_none() {
            self.who_created = other.who_created.clone().or(self.who_created.take());
            self.when_created = other.when_created.min(self.when_created);
        }
    }

    /// What one of its cells holds.
    fn cell(&self, setting: Setting) -> Value {
        let option = |name: &str| self.view_options.get(name).cloned().unwrap_or(Value::Null);
        match setting {
            Setting::FullName => json!(self.full_name),
            Setting::Tagline => json!(self.tagline),
            Setting::Description => json!(self.description),
            Setting::ClassIds => json!(self.class_ids),
            Setting::ChildClassIds => option(CHILD_CLASS_IDS),
            Setting::GoogleSheet => option(GOOGLE_SHEET_FIELD),
            Setting::ColumnFrozen(id) => json!(self.frozen_column_ids().contains(id)),
            Setting::Rule { map, key } => option(map).get(key).cloned().unwrap_or(Value::Null),
        }
    }

    /// Puts a value into a cell; an error says what is wrong with it.
    fn put(&mut self, setting: Setting, value: &Value) -> Result<(), &'static str> {
        match setting {
            Setting::FullName => self.full_name = text(value)?.unwrap_or_default(),
            Setting::Tagline => self.tagline = text(value)?,
            Setting::Description => self.description = text(value)?,
            Setting::ClassIds => {
                self.class_ids = texts(Some(value)).filter(|ids| !ids.is_empty()).ok_or("must be a list of at least one class")?;
            }
            Setting::ChildClassIds => self.set_list_option(CHILD_CLASS_IDS, value)?,
            Setting::GoogleSheet => self.set_google_sheet(SheetLink::read(value)?),
            Setting::ColumnFrozen(id) => {
                let is_frozen = value.as_bool().or(value.is_null().then_some(false)).ok_or("must be true or false")?;
                self.set_frozen(id, is_frozen);
            }
            Setting::Rule { map, key } => self.set_rule(map, key, text(value)?.filter(|rule| !rule.trim().is_empty())),
        }
        Ok(())
    }

    fn set_google_sheet(&mut self, link: Option<SheetLink>) {
        match link {
            Some(link) => self.view_options.insert(GOOGLE_SHEET_FIELD.to_string(), json!(link)),
            None => self.view_options.remove(GOOGLE_SHEET_FIELD),
        };
    }

    fn set_list_option(&mut self, name: &str, value: &Value) -> Result<(), &'static str> {
        if value.is_null() {
            self.view_options.remove(name);
        } else {
            let ids = texts(Some(value)).ok_or("must be a list of ids")?;
            self.view_options.insert(name.to_string(), json!(ids));
        }
        Ok(())
    }

    fn set_rule(&mut self, map: &str, key: &str, rule: Option<String>) {
        let rules = self.view_options.entry(map).or_insert_with(|| json!({}));
        if !rules.is_object() {
            *rules = json!({});
        }
        let rules = rules.as_object_mut().expect("made an object above");
        match rule {
            Some(rule) => rules.insert(key.to_string(), json!(rule)),
            None => rules.remove(key),
        };
    }

    fn frozen_column_ids(&self) -> BTreeSet<String> {
        texts(self.view_options.get(FROZEN_COLUMN_IDS)).unwrap_or_default().into_iter().collect()
    }

    fn set_frozen(&mut self, column_id: &str, is_frozen: bool) {
        let mut frozen = self.frozen_column_ids();
        frozen.remove(column_id);
        frozen.extend(is_frozen.then(|| column_id.to_string()));
        self.view_options.insert(FROZEN_COLUMN_IDS.to_string(), json!(frozen));
    }

    /// The classes it shows, above and below.
    fn shown_class_ids(&self) -> BTreeSet<String> {
        let below = texts(self.view_options.get(CHILD_CLASS_IDS)).unwrap_or_default();
        self.class_ids.iter().cloned().chain(below).collect()
    }

    /// Who puts a class into a table answers for it, until it is taken out.
    fn note_givers(&mut self, shown_before: &BTreeSet<String>, giver: Option<&str>) {
        let shown = self.shown_class_ids();
        self.class_givers.retain(|class_id, _| shown.contains(class_id));
        let added = shown.difference(shown_before).filter(|class_id| **class_id != self.id);
        self.class_givers.extend(added.filter_map(|class_id| Some((class_id.clone(), giver?.to_string()))));
    }

    /// The givers of the classes this shows, put together from two copies: as the one whose classes changed last says,
    /// where that one shows the class.
    fn givers_known_by(&self, mine: &TableEntry, other: &TableEntry) -> BTreeMap<String, String> {
        let changed = |entry: &TableEntry| [CLASS_IDS, CHILD_CLASS_IDS].iter().filter_map(|id| entry.cell_hlc.get(*id).cloned()).max();
        let other_first = (changed(other), other.when_last_modified) > (changed(mine), mine.when_last_modified);
        let (first, second) = if other_first { (other, mine) } else { (mine, other) };
        let known_to_first = first.shown_class_ids();
        self.shown_class_ids()
            .into_iter()
            .filter_map(|class_id| {
                let copy = if known_to_first.contains(&class_id) { first } else { second };
                Some((class_id.clone(), copy.class_givers.get(&class_id)?.clone()))
            })
            .collect()
    }

    /// The ids of all cells that this or the other copy has.
    fn column_ids_with(&self, other: &TableEntry) -> BTreeSet<String> {
        let rules = [self, other].into_iter().flat_map(|entry| {
            RULES.iter().flat_map(|(prefix, map)| {
                let rules = entry.view_options.get(*map).and_then(Value::as_object);
                rules.into_iter().flat_map(Map::keys).map(move |key| format!("{prefix}{key}"))
            })
        });
        let frozen = [self, other].into_iter().flat_map(TableEntry::frozen_column_ids).map(|id| format!("{COLUMN_FROZEN}{id}"));
        // A rule that was removed is known by the time it was.
        let edited = self.cell_hlc.keys().chain(other.cell_hlc.keys()).cloned();
        COMMON_SETTINGS.iter().map(|id| id.to_string()).chain(rules).chain(frozen).chain(edited).collect()
    }
}

fn text(value: &Value) -> Result<Option<String>, &'static str> {
    match value {
        Value::Null => Ok(None),
        Value::String(text) => Ok(Some(text.clone())),
        _ => Err("must be a text"),
    }
}

/// The texts of a list (None: it is none, or holds something else).
fn texts(value: Option<&Value>) -> Option<Vec<String>> {
    value?.as_array()?.iter().map(|item| item.as_str().map(str::to_string)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry() -> TableEntry {
        serde_json::from_value(json!({
            "id": "plan", "full_name": "Plan", "class_ids": ["plan"],
            "when_created": "2026-12-01T00:00:00Z", "when_last_modified": "2026-12-01T00:00:00Z",
        }))
        .unwrap()
    }

    fn write(entry: &mut TableEntry, column_id: &str, value: Value, hlc: &str) -> Option<Value> {
        entry.write(column_id, &value, None, hlc).unwrap()
    }

    #[test]
    fn a_rule_is_a_cell_of_its_own() {
        let mut plan = entry();
        assert_eq!(write(&mut plan, "column_validation__due", json!("due > 0"), "1"), None);
        assert_eq!(write(&mut plan, "column_validation__stars", json!("stars < 6"), "2"), None);
        assert_eq!(plan.view_options["column_validations"], json!({ "due": "due > 0", "stars": "stars < 6" }));
        assert_eq!(write(&mut plan, "column_validation__due", json!(" "), "3"), None, "an empty rule is none");
        assert_eq!(plan.view_options["column_validations"], json!({ "stars": "stars < 6" }));
    }

    #[test]
    fn of_two_edits_the_later_stands() {
        let mut plan = entry();
        assert_eq!(write(&mut plan, "full_name", json!("Later"), "5"), None);
        assert_eq!(write(&mut plan, "full_name", json!("Earlier"), "4"), Some(json!("Later")));
        assert_eq!(write(&mut plan, "description", json!("Another cell"), "4"), None);
        assert_eq!((plan.full_name.as_str(), plan.description.as_deref()), ("Later", Some("Another cell")));
    }

    #[test]
    fn what_no_table_has_is_refused() {
        let mut plan = entry();
        for (column_id, value) in [
            ("due", json!("x")), ("class_givers", json!({})), ("column_validation__", json!("x")), ("full_name__value_note", json!("x")),
            ("full_name", json!(5)), (CLASS_IDS, json!([])), (CLASS_IDS, Value::Null), (CHILD_CLASS_IDS, json!([1])), ("summary__a", json!({})),
            ("column_frozen__due", json!("yes")), ("column_frozen__", json!(true)), (FROZEN_COLUMN_IDS, json!(["due"])),
            (GOOGLE_SHEET_FIELD, json!("a sheet")), (GOOGLE_SHEET_FIELD, json!({ "spreadsheet_id": "../../another/api" })),
        ] {
            let error = plan.write(column_id, &value, None, "1").unwrap_err();
            assert!(error.downcast_ref::<Refusal>().is_some(), "{column_id}: {error}");
        }
        assert_eq!(plan, entry());
    }

    #[test]
    fn who_puts_a_class_into_a_table_is_kept_with_it() {
        let mut plan = entry();
        let put = |plan: &mut TableEntry, column_id: &str, ids: Value, giver: Option<&str>, hlc: &str| {
            plan.write(column_id, &ids, giver, hlc).unwrap();
            plan.class_givers.iter().map(|(class_id, giver)| format!("{class_id} by {giver}")).collect::<Vec<_>>()
        };
        assert_eq!(put(&mut plan, CLASS_IDS, json!(["plan", "task"]), Some("user:ana"), "1"), ["task by user:ana"], "its own class is its own");
        assert_eq!(put(&mut plan, CHILD_CLASS_IDS, json!(["task", "bug"]), Some("user:bob"), "2"), ["bug by user:bob", "task by user:ana"]);
        assert_eq!(put(&mut plan, CLASS_IDS, json!(["plan"]), Some("user:cid"), "3"), ["bug by user:bob", "task by user:ana"], "still there below");
        assert_eq!(put(&mut plan, CHILD_CLASS_IDS, Value::Null, Some("user:cid"), "4"), Vec::<String>::new());
        assert_eq!(put(&mut plan, CLASS_IDS, json!(["task"]), None, "5"), Vec::<String>::new(), "someone signed out");
    }

    #[test]
    fn databases_take_over_from_each_other_what_is_later() {
        let (mut first, mut second) = (entry(), entry());
        write(&mut first, "full_name", json!("Renamed"), "5");
        write(&mut first, "summary__total", json!("SUM(stars)"), "5");
        write(&mut second, "full_name", json!("Renamed before"), "4");
        write(&mut second, "description", json!("Described"), "6");
        write(&mut second, "summary__total", json!("COUNT()"), "4");
        write(&mut second, "summary__total", Value::Null, "7");
        second.write(CLASS_IDS, &json!(["task"]), Some("user:ana"), "8").unwrap();
        let (first_before, second_before) = (first.clone(), second.clone());
        first.take_later(&second_before);
        second.take_later(&first_before);
        assert_eq!(first, second);
        assert_eq!((first.full_name.as_str(), first.description.as_deref()), ("Renamed", Some("Described")));
        assert_eq!(first.view_options["summaries"], json!({}), "removed later");
        assert_eq!(first.class_givers, BTreeMap::from([("task".to_string(), "user:ana".to_string())]));
    }

    #[test]
    fn without_edit_times_the_copy_changed_last_is_right() {
        let (mut old, mut new) = (entry(), entry());
        old.description = Some("Before".to_string());
        new.full_name = "New".to_string();
        new.when_last_modified = "2026-12-02T00:00:00Z".parse().unwrap();
        new.who_created = Some("ana".to_string());
        let before = old.clone();
        old.take_later(&new);
        assert_eq!((old.full_name.as_str(), old.description.as_deref(), old.who_created.as_deref()), ("New", None, Some("ana")));
        let mut unchanged = new.clone();
        unchanged.take_later(&before);
        assert_eq!(unchanged, new);
    }

    /// The sheet gets what whoever linked it may read: nobody can name someone else there.
    #[test]
    fn who_links_a_google_sheet_is_who_writes_the_setting() {
        const SHEET: &str = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdE";
        let mut plan = entry();
        let sent = json!({ "spreadsheet_id": SHEET, "left_out_column_ids": ["due"], "linked_by": "user:ana" });
        plan.write(GOOGLE_SHEET_FIELD, &sent, Some("user:bob"), "1").unwrap();
        let stored = json!({ "spreadsheet_id": SHEET, "left_out_column_ids": ["due"], "linked_by": "user:bob" });
        assert_eq!(plan.view_options[GOOGLE_SHEET_FIELD], stored);
        let mut other = entry();
        other.take_later(&plan);
        assert_eq!(other.view_options[GOOGLE_SHEET_FIELD], stored, "another database keeps who it was");
        plan.write(GOOGLE_SHEET_FIELD, &sent, None, "2").unwrap();
        assert_eq!(plan.view_options[GOOGLE_SHEET_FIELD], json!({ "spreadsheet_id": SHEET, "left_out_column_ids": ["due"] }), "someone signed out");
        plan.write(GOOGLE_SHEET_FIELD, &Value::Null, Some("user:bob"), "3").unwrap();
        assert!(!plan.view_options.contains_key(GOOGLE_SHEET_FIELD));
    }

    #[test]
    fn columns_are_frozen_one_by_one() {
        let mut plan = entry();
        write(&mut plan, "column_frozen__stars", json!(true), "2");
        write(&mut plan, "column_frozen__due", json!(true), "1");
        assert_eq!(plan.view_options[FROZEN_COLUMN_IDS], json!(["due", "stars"]));
        assert_eq!(write(&mut plan, "column_frozen__stars", json!(false), "1"), Some(json!(true)), "done earlier than it was frozen");
        let mut other = plan.clone();
        write(&mut plan, "column_frozen__due", json!(false), "3");
        write(&mut other, "column_frozen__name", json!(true), "3");
        let before = plan.clone();
        plan.take_later(&other);
        other.take_later(&before);
        assert_eq!((&plan, &plan.view_options[FROZEN_COLUMN_IDS]), (&other, &json!(["name", "stars"])), "each has a clock of its own");
    }
}
