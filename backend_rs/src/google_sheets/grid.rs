//! A table as a grid: a header, and one row per node in the order of the outline. What the app's CSV export has
//! (structable/services/exportOutline.ts), with real numbers, yes/no and dates.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use chrono::{DateTime, NaiveDate, Utc};
use chrono_tz::Tz;
use serde_json::Value;
use sync_model::access::CLASS_OF_CLASSES;

use super::cell::SheetCell;
use super::notes::{note_of, Notes, NotesByCell};
use super::words::words_of;
use crate::custom_column::CustomColumn;
use crate::store::{CLASSES_FIELD, PARENT_CHILD};

const FULL_NAME: &str = "full_name";
const NO_NAME: &str = "Untitled";
/// What stands for a linked node that whoever linked the sheet may not read (services/access.ts says it the same way).
const PRIVATE_ITEM: &str = "Private item";

#[derive(Debug, Clone, PartialEq)]
enum Kind {
    /// Whatever its values are: words, numbers, yes/no.
    Plain,
    /// Numbers, also ones stored as text.
    Number,
    Date,
    /// Ids of nodes, shown by name; they are in the list of this table.
    Links(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct SheetColumn {
    id: String,
    label: String,
    /// Where a row has its value.
    path: Vec<String>,
    kind: Kind,
}

/// The columns of a table that go into its sheet, and what is known to be missing.
#[derive(Debug, Default)]
pub struct ShownColumns {
    columns: Vec<SheetColumn>,
    /// Matrix columns: each gets a column per node it has a value at.
    matrices: Vec<(usize, CustomColumn)>,
    /// Ids that are left out: also of one node's column of a matrix (`<column>__<node>`).
    left_out: HashSet<String>,
    /// Calculated ones, by name: only the app works them out.
    pub calculated: Vec<String>,
}

#[derive(Debug, Default, PartialEq)]
pub struct Grid {
    pub header: Vec<String>,
    /// Where dates are: numbers that need a format to be read.
    pub date_columns: Vec<usize>,
    pub rows: Vec<Vec<SheetCell>>,
    /// None: the sheet is to have no notes.
    pub notes: Option<NotesByCell>,
}

impl SheetColumn {
    fn new(id: &str, label: &str, path: Vec<String>, kind: Kind) -> Self {
        Self { id: id.to_string(), label: label.to_string(), path, kind }
    }

    fn of(column: &CustomColumn) -> Self {
        let has = |kind: &str| column.types.iter().any(|one| one == kind);
        let kind = match &column.ref_table_id {
            Some(table_id) if has("reference") => Kind::Links(table_id.clone()),
            _ if has("timestamptz") => Kind::Date,
            _ if has("numeric") || has("integer") || has("rating") => Kind::Number,
            _ => Kind::Plain,
        };
        let path = column.source_path.clone().filter(|path| !path.is_empty()).unwrap_or_else(|| vec![column.id.clone()]);
        Self::new(&column.id, &label_of(column), path, kind)
    }

    fn value<'a>(&self, row: &'a Value) -> &'a Value {
        self.path.iter().fold(row, |held, key| &held[key.as_str()])
    }
}

/// A column without a name is called by its id, in words.
fn label_of(column: &CustomColumn) -> String {
    let title = column.title.as_deref().map(words_of).unwrap_or_default();
    if !title.trim().is_empty() {
        return title.trim().to_string();
    }
    let capitalized = |word: &str| word.chars().take(1).flat_map(char::to_uppercase).chain(word.chars().skip(1)).collect::<String>();
    column.id.split('_').filter(|word| !word.is_empty()).map(capitalized).collect::<Vec<_>>().join(" ")
}

impl ShownColumns {
    /// Of `columns` as the table lists them, without the ones left out. (Those of subclasses are not the table's own, and
    /// groups hold no values.)
    pub fn of(columns: Vec<CustomColumn>, left_out: &[String]) -> Self {
        let groups: HashMap<String, String> = columns.iter().filter(|column| column.is_group).map(|group| (group.id.clone(), label_of(group))).collect();
        let is_wanted = |id: &str| !left_out.iter().any(|left_out| left_out == id);
        let mut shown = Self { left_out: left_out.iter().cloned().collect(), ..Self::default() };
        let mut group_of = Vec::new();
        for column in columns.into_iter().filter(|column| !column.is_group && column.class_distance >= 0 && column.id != PARENT_CHILD) {
            if !is_wanted(&column.id) {
                continue;
            }
            if column.expression.as_deref().is_some_and(|formula| !formula.trim().is_empty()) {
                shown.calculated.push(label_of(&column));
                continue;
            }
            let is_matrix = column.types.iter().any(|kind| kind == "matrix");
            group_of.push(column.tree_parent_id.as_ref().and_then(|id| groups.get(id)).cloned());
            shown.columns.push(SheetColumn::of(&column));
            if is_matrix {
                shown.matrices.push((shown.columns.len() - 1, column));
            }
        }
        // (Last, as on the screen.)
        if is_wanted(CLASSES_FIELD) {
            group_of.push(None);
            shown.columns.push(SheetColumn::new(CLASSES_FIELD, "Classes", vec![CLASSES_FIELD.to_string()], Kind::Links(CLASS_OF_CLASSES.to_string())));
        }
        shown.tell_apart(&group_of);
        shown
    }

    /// Columns of the same name ("7d" of Stars and of Forks) are called by their groups too.
    fn tell_apart(&mut self, group_of: &[Option<String>]) {
        let mut count: HashMap<String, usize> = HashMap::new();
        self.columns.iter().for_each(|column| *count.entry(column.label.clone()).or_default() += 1);
        for (column, group) in self.columns.iter_mut().zip(group_of) {
            if let Some(group) = group.as_ref().filter(|_| count[&column.label] > 1) {
                column.label = format!("{group}: {}", column.label);
            }
        }
    }

    /// The ids of the nodes that cells name, by the table whose list has them. (`rows`: those of this table.)
    pub fn linked_ids(&self, rows: &[Value]) -> BTreeMap<String, BTreeSet<String>> {
        let mut linked: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for column in &self.columns {
            if let Kind::Links(table_id) = &column.kind {
                linked.entry(table_id.clone()).or_default().extend(rows.iter().flat_map(|row| ids_in(column.value(row))));
            }
        }
        for (at, column) in &self.matrices {
            let instances = rows.iter().flat_map(|row| instance_ids(self.columns[*at].value(row)));
            // The nodes a matrix is about are of its classes: each class is a table.
            let tables = column.ref_class_ids.iter().chain(&column.ref_table_id);
            let instances: BTreeSet<String> = instances.collect();
            tables.for_each(|table_id| linked.entry(table_id.clone()).or_default().extend(instances.iter().cloned()));
        }
        linked.retain(|_, ids| !ids.is_empty());
        linked
    }

    /// Its matrix columns spread out: one column for each node there is a value at, in the order of their names.
    fn spread(&self, rows: &[Value], names: &Names) -> Vec<SheetColumn> {
        let mut columns = Vec::new();
        for (at, column) in self.columns.iter().enumerate() {
            let Some((_, matrix)) = self.matrices.iter().find(|(place, _)| *place == at) else {
                columns.push(column.clone());
                continue;
            };
            let instances: BTreeSet<String> = rows.iter().flat_map(|row| instance_ids(column.value(row))).collect();
            let instances = instances.into_iter().filter(|id| !self.left_out.contains(&format!("{}__{id}", matrix.id)));
            let mut instances: Vec<(String, String)> = instances.map(|id| (name_of(&id, names), id)).collect();
            instances.sort();
            let is_number = matrix.types.iter().any(|kind| kind == "numeric" || kind == "rating");
            columns.extend(instances.into_iter().map(|(name, id)| {
                let column_id = format!("{}__{id}", matrix.id);
                let path = column.path.iter().cloned().chain([id]).collect();
                SheetColumn::new(&column_id, &format!("{}: {name}", column.label), path, if is_number { Kind::Number } else { Kind::Plain })
            }));
        }
        columns
    }
}

/// What nodes are called, by id.
pub type Names = HashMap<String, String>;

/// The name of a row, as words.
pub fn name_of_row(row: &Value) -> Option<(String, String)> {
    let name = words_of(row[FULL_NAME].as_str().unwrap_or_default());
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    Some((row["id"].as_str()?.to_string(), if name.is_empty() { NO_NAME.to_string() } else { name }))
}

fn name_of(id: &str, names: &Names) -> String {
    names.get(id).cloned().unwrap_or_else(|| PRIVATE_ITEM.to_string())
}

fn instance_ids(value: &Value) -> Vec<String> {
    value.as_object().into_iter().flat_map(|values| values.keys().cloned()).collect()
}

fn ids_in(value: &Value) -> Vec<String> {
    match value {
        Value::String(id) if !id.is_empty() => vec![id.clone()],
        Value::Array(ids) => ids.iter().flat_map(ids_in).collect(),
        _ => vec![],
    }
}

impl Grid {
    /// `zone`: the sheet's, whose dates have none of their own.
    pub fn of(shown: &ShownColumns, rows: &[Value], names: &Names, zone: Tz, notes: Option<&Notes>) -> Self {
        let columns = shown.spread(rows, names);
        let nodes = outline(rows);
        let with_level = nodes.iter().any(|(_, depth)| *depth > 0);
        let level = |depth: usize| with_level.then_some(SheetCell::Number(depth as f64 + 1.0));
        let notes = notes.map(|notes| notes_on_cells(notes, &columns, &nodes, usize::from(with_level)));
        Self {
            notes,
            header: with_level.then(|| "Level".to_string()).into_iter().chain(columns.iter().map(|column| column.label.clone())).collect(),
            date_columns: columns.iter().enumerate().filter(|(_, column)| column.kind == Kind::Date).map(|(at, _)| at + usize::from(with_level)).collect(),
            rows: nodes
                .into_iter()
                .map(|(row, depth)| level(depth).into_iter().chain(columns.iter().map(|column| cell_of(column, row, names, zone))).collect())
                .collect(),
        }
    }
}

/// `first`: where the first of `columns` is. What is about a whole node is on its name, what is about the table on the
/// first cell.
fn notes_on_cells(notes: &Notes, columns: &[SheetColumn], nodes: &[(&Value, usize)], first: usize) -> NotesByCell {
    let of_nodes = columns.iter().position(|column| column.id == FULL_NAME).unwrap_or_default();
    let header = columns.iter().enumerate().map(|(at, column)| ((0, at + first), notes.of_header(&column.id)));
    let cells = nodes.iter().enumerate().flat_map(|(row_at, (row, _))| {
        columns.iter().enumerate().map(move |(at, column)| {
            let of_node = if at == of_nodes { notes.of_node(row) } else { vec![] };
            ((row_at + 1, at + first), of_node.into_iter().chain(notes.of_cell(row, &column.id)).collect())
        })
    });
    let mut said: BTreeMap<(usize, usize), Vec<String>> = BTreeMap::from([((0, 0), notes.of_header(""))]);
    header.chain(cells).for_each(|(cell, more)| said.entry(cell).or_default().extend(more));
    said.into_iter().filter_map(|(cell, said)| Some((cell, note_of(&said)?))).collect()
}

/// The rows in the order of the outline, each with how deep it is: those at the top in the order people gave them (else
/// as they were made), those under another as it lists them. One under two others comes twice, and none under itself (nodes
/// in a ring come last: none is left out).
fn outline(rows: &[Value]) -> Vec<(&Value, usize)> {
    let by_id: HashMap<&str, &Value> = rows.iter().filter_map(|row| Some((row["id"].as_str()?, row))).collect();
    let is_under_another: HashSet<&str> = rows.iter().flat_map(|row| child_ids(row, &by_id)).collect();
    let mut tops: Vec<&Value> = rows.iter().filter(|row| !is_under_another.contains(row["id"].as_str().unwrap_or_default())).collect();
    let position = |row: &Value| row["position"].as_str().filter(|key| !key.is_empty()).map(str::to_string);
    tops.sort_by_key(|row| (position(row).is_none(), position(row)));
    let (mut found, mut placed) = (Vec::with_capacity(rows.len()), HashSet::new());
    let in_rings = rows.iter().filter(|row| is_under_another.contains(row["id"].as_str().unwrap_or_default()));
    for (top, is_in_ring) in tops.into_iter().map(|row| (row, false)).chain(in_rings.map(|row| (row, true))) {
        if is_in_ring && placed.contains(top["id"].as_str().unwrap_or_default()) {
            continue;
        }
        let branch = branch_of(top, &by_id);
        placed.extend(branch.iter().filter_map(|(row, _)| row["id"].as_str()));
        found.extend(branch);
    }
    found
}

/// A row with everything under it.
fn branch_of<'a>(top: &'a Value, by_id: &HashMap<&str, &'a Value>) -> Vec<(&'a Value, usize)> {
    let mut found = Vec::new();
    // What is still to be looked at, the next one last; `above`: the nodes above the one looked at.
    let (mut next, mut above) = (vec![(top, 0)], Vec::new());
    while let Some((row, depth)) = next.pop() {
        let id = row["id"].as_str().unwrap_or_default();
        above.truncate(depth);
        if above.contains(&id) {
            continue;
        }
        above.push(id);
        found.push((row, depth));
        next.extend(child_ids(row, by_id).into_iter().rev().map(|child_id| (by_id[child_id], depth + 1)));
    }
    found
}

fn child_ids<'a>(row: &'a Value, by_id: &HashMap<&str, &Value>) -> Vec<&'a str> {
    let children = row[PARENT_CHILD].as_array().into_iter().flatten().filter_map(Value::as_str);
    children.filter(|id| Some(*id) != row["id"].as_str() && by_id.contains_key(id)).collect()
}

fn cell_of(column: &SheetColumn, row: &Value, names: &Names, zone: Tz) -> SheetCell {
    let value = column.value(row);
    match &column.kind {
        Kind::Links(_) => SheetCell::text(&ids_in(value).iter().map(|id| name_of(id, names)).collect::<Vec<_>>().join(", ")),
        Kind::Date => value.as_str().and_then(|text| date(text, zone)).map_or_else(|| plain_cell(value), SheetCell::Number),
        Kind::Number => value.as_str().and_then(number).map_or_else(|| plain_cell(value), SheetCell::Number),
        Kind::Plain => plain_cell(value),
    }
}

fn plain_cell(value: &Value) -> SheetCell {
    match value {
        Value::Bool(is_so) => SheetCell::Bool(*is_so),
        Value::Number(number) => number.as_f64().map_or(SheetCell::Empty, SheetCell::Number),
        _ => SheetCell::text(&text_of(value)),
    }
}

fn number(text: &str) -> Option<f64> {
    text.trim().parse().ok().filter(|number: &f64| number.is_finite())
}

/// Any value as words: lists with commas, files by name, an estimate from least to most.
fn text_of(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => words_of(text),
        Value::Array(items) => items.iter().map(text_of).filter(|text| !text.is_empty()).collect::<Vec<_>>().join(", "),
        Value::Object(fields) if fields.get("name").is_some_and(Value::is_string) => text_of(&fields["name"]),
        Value::Object(fields) => estimate(fields).unwrap_or_else(|| if fields.is_empty() { String::new() } else { value.to_string() }),
        other => other.to_string(),
    }
}

/// `{min, mode, max}` as the app shows it ("2 – 5 – 10"; without a mode it is half-way; "5" when it is certain).
fn estimate(fields: &serde_json::Map<String, Value>) -> Option<String> {
    let number = |field: &str| fields.get(field).and_then(Value::as_f64);
    let (min, max) = (number("min")?, number("max")?);
    let mode = number("mode").unwrap_or((min + max) / 2.0);
    let rounded = |number: f64| ((number * 1000.0).round() / 1000.0).to_string();
    Some(if min == max { rounded(min) } else { [min, mode, max].map(rounded).join(" – ") })
}

/// A moment as sheets count them: in days since the end of 1899, by the clock of `zone`. To the second.
fn date(text: &str, zone: Tz) -> Option<f64> {
    let first_day = NaiveDate::from_ymd_opt(1899, 12, 30)?.and_hms_opt(0, 0, 0)?;
    let there = DateTime::parse_from_rfc3339(text).ok()?.with_timezone(&Utc).with_timezone(&zone).naive_local();
    Some((there - first_day).num_seconds() as f64 / 86_400.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::custom_column::CustomColumnInput;
    use serde_json::json;

    fn column(id: &str, title: &str, types: &[&str]) -> CustomColumn {
        let input = CustomColumnInput { title: Some(title.to_string()), types: Some(types.iter().map(|kind| kind.to_string()).collect()), ..Default::default() };
        let mut column = json!(input);
        for (field, value) in [("id", json!(id)), ("is_frozen", json!(false)), ("data_types", json!([]))] {
            column[field] = value;
        }
        serde_json::from_value(column).unwrap()
    }

    fn name() -> CustomColumn {
        column(FULL_NAME, "Full Name", &["text"])
    }

    fn grid(columns: Vec<CustomColumn>, left_out: &[&str], rows: &[Value], names: &[(&str, &str)]) -> Grid {
        let left_out: Vec<String> = left_out.iter().map(|id| id.to_string()).collect();
        let names = names.iter().map(|(id, name)| (id.to_string(), name.to_string())).collect();
        Grid::of(&ShownColumns::of(columns, &left_out), rows, &names, chrono_tz::Europe::Warsaw, None)
    }

    fn words(grid: &Grid) -> Vec<String> {
        let word = |cell: &SheetCell| match cell {
            SheetCell::Empty => "·".to_string(),
            SheetCell::Text(text) => text.clone(),
            SheetCell::Number(number) => number.to_string(),
            SheetCell::Bool(is_so) => is_so.to_string().to_uppercase(),
        };
        std::iter::once(grid.header.join(" | ")).chain(grid.rows.iter().map(|row| row.iter().map(word).collect::<Vec<_>>().join(" | "))).collect()
    }

    #[test]
    fn rows_are_in_the_order_of_the_outline() {
        let row = |id: &str, children: &[&str], position: Option<&str>| json!({ "id": id, "full_name": id, "parent_child": children, "position": position });
        let rows = [
            row("made first", &[], None), row("b", &["c", "a", "gone"], Some("a1")), row("a", &["c"], None), row("c", &["b"], None),
            row("first by hand", &["first by hand"], Some("a0")),
        ];
        let grid = grid(vec![name()], &[CLASSES_FIELD], &rows, &[]);
        assert_eq!(words(&grid), ["Level | Full Name", "1 | first by hand", "1 | made first", "1 | b", "2 | c", "2 | a", "3 | c"], "a ring has no top");
        let rows = [row("x", &[], None), row("b", &["c", "a"], Some("a1")), row("a", &["c"], None), row("c", &[], None), row("first", &[], Some("a0"))];
        let grid = super::tests::grid(vec![name()], &[CLASSES_FIELD], &rows, &[]);
        assert_eq!(words(&grid), ["Level | Full Name", "1 | first", "1 | b", "2 | c", "2 | a", "3 | c", "1 | x"]);
    }

    #[test]
    fn values_keep_their_kind() {
        let rows = [
            json!({ "id": "1", "full_name": "<b>Buy</b> milk", "stars": 4.5, "price": "12.50", "done": true, "when": "2026-12-31T23:30:00Z", "tags": ["a", "b"],
                    "effort": { "min": 2, "max": 10 }, "files": [{ "id": "f1", "name": "plan.pdf" }], "metrics": { "views": 3 } }),
            json!({ "id": "2", "full_name": "", "stars": null, "price": "about 5", "done": false, "when": "soon", "effort": { "min": 5, "max": 5 }, "files": [], "note": "=A1" }),
        ];
        let views = CustomColumn { source_path: Some(vec!["metrics".into(), "views".into()]), ..column("metrics__views", "", &["numeric"]) };
        let columns = vec![
            name(), column("stars", "Stars", &["rating"]), column("price", "Price", &["numeric"]), column("done", "Done", &["boolean"]),
            column("when", "When", &["timestamptz"]), column("tags", "Tags", &["text", "array"]), column("effort", "Effort", &["triangular"]),
            column("files", "Files", &["file"]), column("note", "Note", &["text"]), views,
        ];
        let grid = grid(columns, &[CLASSES_FIELD], &rows, &[]);
        assert_eq!(words(&grid), [
            "Full Name | Stars | Price | Done | When | Tags | Effort | Files | Note | Metrics Views",
            "Buy milk | 4.5 | 12.5 | TRUE | 46388.020833333336 | a, b | 2 – 6 – 10 | plan.pdf | · | 3",
            "· | · | about 5 | FALSE | soon | · | 5 | · | =A1 | ·",
        ]);
        assert_eq!(grid.date_columns, [4], "half past midnight on 1 January 2027 in Warsaw");
    }

    #[test]
    fn links_are_names_and_never_ids() {
        let owner = CustomColumn { ref_table_id: Some("people".into()), ..column("owner", "Owner", &["reference"]) };
        let rows = [json!({ "id": "1", "full_name": "A", "classes": ["task", "secret"], "owner": ["ana", "bob"] }), json!({ "id": "2", "full_name": "B", "owner": "ana" })];
        let shown = ShownColumns::of(vec![name(), owner.clone()], &[]);
        let ids = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect::<BTreeSet<_>>();
        assert_eq!(shown.linked_ids(&rows), BTreeMap::from([("classes".to_string(), ids(&["secret", "task"])), ("people".to_string(), ids(&["ana", "bob"]))]));
        let grid = grid(vec![name(), owner], &[], &rows, &[("task", "Task"), ("ana", "Ana")]);
        assert_eq!(words(&grid), ["Full Name | Owner | Classes", "A | Ana, Private item | Task, Private item", "B | Ana | ·"]);
    }

    #[test]
    fn a_matrix_has_a_column_for_each_node_it_has_values_at() {
        let matrix = CustomColumn { ref_class_ids: vec!["country".into()], ..column("price", "Price", &["matrix", "numeric"]) };
        let rows = [json!({ "id": "1", "full_name": "Tea", "price": { "pl": 4, "de": 5 } }), json!({ "id": "2", "full_name": "Coffee", "price": { "pl": 9 } })];
        let shown = ShownColumns::of(vec![name(), matrix.clone()], &[]);
        assert_eq!(shown.linked_ids(&rows)["country"].len(), 2);
        let names = [("pl", "Poland"), ("de", "Germany")];
        let whole = grid(vec![name(), matrix.clone()], &[CLASSES_FIELD], &rows, &names);
        assert_eq!(words(&whole), ["Full Name | Price: Germany | Price: Poland", "Tea | 5 | 4", "Coffee | · | 9"]);
        let hidden = grid(vec![name(), matrix], &[CLASSES_FIELD, "price__de"], &rows, &names);
        assert_eq!(words(&hidden), ["Full Name | Price: Poland", "Tea | 4", "Coffee | 9"]);
    }

    #[test]
    fn notes_are_on_the_cells_they_are_about() {
        use sync_model::proto::{Remark, RemarkTarget};
        let note = |body: &str, row_id: &str, column_id: &str| Remark {
            id: body.into(), body: body.into(), kind: "note".into(),
            targets: vec![RemarkTarget { table_id: "tasks".into(), row_id: row_id.into(), column_id: column_id.into(), ..Default::default() }], ..Default::default()
        };
        let price = CustomColumn { ref_class_ids: vec!["country".into()], ..column("price", "Price", &["matrix", "numeric"]) };
        let rows = [json!({ "id": "a", "full_name": "A", "parent_child": ["b"], "price": { "pl": 4 } }), json!({ "id": "b", "full_name": "B", "full_name__value_note": "why" })];
        let remarks = [
            note("table", "", ""), note("names", "", "full_name"), note("node", "b", "__node__"), note("cell", "b", "full_name"),
            note("polish", "a", "price__pl"), note("hidden", "a", "secret"), note("elsewhere", "z", "full_name"),
        ];
        let shown = ShownColumns::of(vec![name(), price], &[CLASSES_FIELD.to_string()]);
        let grid = Grid::of(&shown, &rows, &Names::new(), chrono_tz::Europe::Warsaw, Some(&Notes::of(&remarks, "tasks")));
        let notes: Vec<_> = grid.notes.as_ref().unwrap().iter().map(|(cell, note)| (*cell, note.replace("\n\n", " + "))).collect();
        assert_eq!(notes, [((0, 0), "table".into()), ((0, 1), "names".into()), ((1, 2), "polish".into()), ((2, 1), "node + why + cell".into())], "{:?}", grid.header);
    }

    #[test]
    fn left_out_are_the_columns_hidden_when_it_was_linked_and_what_only_the_app_can_tell() {
        let in_group = |id: &str, group: &str| CustomColumn { tree_parent_id: Some(group.into()), ..column(id, "7d", &["numeric"]) };
        let group = |id: &str, title: &str| CustomColumn { is_group: true, ..column(id, title, &[]) };
        let columns = vec![
            name(), group("stars", "Stars"), in_group("stars__7d", "stars"), group("forks", "Forks"), in_group("forks__7d", "forks"),
            column("secret", "Secret", &["text"]), CustomColumn { class_distance: -1, ..column("of_subclass", "Of a subclass", &["text"]) },
            CustomColumn { expression: Some("stars * 2".into()), ..column("score", "Score", &["numeric"]) },
        ];
        let shown = ShownColumns::of(columns.clone(), &["secret".to_string()]);
        assert_eq!(shown.calculated, ["Score"]);
        assert_eq!(grid(columns, &["secret", CLASSES_FIELD], &[], &[]).header, ["Full Name", "Stars: 7d", "Forks: 7d"], "told apart by their groups");
    }
}
