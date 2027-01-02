//! The notes and comments of a table on the cells of its sheet, when whoever linked it asked for them: those that
//! everyone who sees the table may read, as the app's export words them. In the sheet, everyone it is shared with reads
//! them: what is for some people only, or done with, stays here.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde_json::{json, Value};
use sync_model::proto::Remark;

use super::changes::{Change, Tab};
use super::words::words_of;

/// Noted about a tab that has notes of ours: once they are not wanted any more, they are taken out.
pub const HAS_NOTES: &str = "structable_notes";
/// What the app calls the place of a remark on a whole node (components/tree-table/columns.ts NODE_REMARK_COLUMN_ID).
const WHOLE_NODE: &str = "__node__";
const COMMENT: &str = "comment";
const VALUE_NOTE: &str = "__value_note";
/// More than anyone reads in a note's little window.
const LONGEST_NOTE: usize = 10_000;
/// A request for one cell is about as long as the values of this many.
const CELLS_PER_NOTE: usize = 10;

/// Notes by the row and column of the sheet they are on, counted from 0 (row 0: the header).
pub type NotesByCell = BTreeMap<(usize, usize), String>;

/// What is said about the nodes and columns of one table.
#[derive(Debug, Default)]
pub struct Notes {
    /// By row id and column id ('': the whole node, or the header).
    said: HashMap<(String, String), Vec<String>>,
    /// The remarks that say it.
    pub remark_ids: HashSet<String>,
}

impl Notes {
    /// `remarks`: those that everyone may read, in the order they were made.
    pub fn of(remarks: &[Remark], table_id: &str) -> Self {
        let mut notes = Self::default();
        for remark in remarks.iter().filter(|remark| remark.resolved_at.is_empty()) {
            let body = words_of(&remark.body);
            if body.trim().is_empty() {
                continue;
            }
            // (About the header of another table, or that table: said there.)
            for target in remark.targets.iter().filter(|target| !target.row_id.is_empty() || target.table_id.is_empty() || target.table_id == table_id) {
                let column_id = if target.column_id == WHOLE_NODE { String::new() } else { target.column_id.clone() };
                let about = if target.quote.is_empty() { String::new() } else { format!("“{}”: ", target.quote.trim()) };
                let kind = if remark.kind == COMMENT { "Comment: " } else { "" };
                notes.said.entry((target.row_id.clone(), column_id)).or_default().push(format!("{kind}{about}{}", body.trim()));
                notes.remark_ids.insert(remark.id.clone());
            }
        }
        notes
    }

    /// What is said about the header of a column ('': the table).
    pub fn of_header(&self, column_id: &str) -> Vec<String> {
        self.said_at("", column_id)
    }

    /// What is said about a node as a whole.
    pub fn of_node(&self, row: &Value) -> Vec<String> {
        self.said_at(row["id"].as_str().unwrap_or_default(), "")
    }

    /// What is said about a cell: the note on its value first.
    pub fn of_cell(&self, row: &Value, column_id: &str) -> Vec<String> {
        let value_note = row[format!("{column_id}{VALUE_NOTE}").as_str()].as_str().map(words_of).unwrap_or_default();
        let value_note = Some(value_note.trim().to_string()).filter(|note| !note.is_empty());
        value_note.into_iter().chain(self.said_at(row["id"].as_str().unwrap_or_default(), column_id)).collect()
    }

    fn said_at(&self, row_id: &str, column_id: &str) -> Vec<String> {
        self.said.get(&(row_id.to_string(), column_id.to_string())).cloned().unwrap_or_default()
    }
}

/// What goes on one cell (None: nothing).
pub fn note_of(said: &[String]) -> Option<String> {
    let note = said.join("\n\n").replace("\r\n", "\n");
    match note.char_indices().nth(LONGEST_NOTE) {
        _ if note.is_empty() => None,
        Some((end, _)) => Some(format!("{}…", &note[..end])),
        None => Some(note),
    }
}

/// Everything that puts `wanted` on the cells of the tab (None: no notes are, and those put there before go).
pub fn changes_of_notes(wanted: Option<&NotesByCell>, tab: &Tab) -> Vec<Change> {
    let Some(wanted) = wanted else {
        return if tab.has_our_notes { taken_out(tab.id) } else { vec![] };
    };
    let nothing = NotesByCell::new();
    let there = tab.notes.as_ref().unwrap_or(&nothing);
    let differs: Vec<(usize, usize)> = wanted.iter().filter(|(cell, note)| there.get(cell) != Some(note)).map(|(cell, _)| *cell).collect();
    let gone = there.keys().filter(|cell| !wanted.contains_key(cell)).copied();
    let mut cells: Vec<(usize, usize)> = differs.into_iter().chain(gone).collect();
    cells.sort_unstable();
    // First of all, so that no note of ours is ever in a tab that does not say so.
    let noted = (!tab.has_our_notes && !wanted.is_empty()).then(|| Change::small(json!({ "createDeveloperMetadata": { "developerMetadata": {
        "metadataKey": HAS_NOTES, "metadataValue": "true", "location": { "sheetId": tab.id }, "visibility": "DOCUMENT",
    } } })));
    let neighbours = cells.chunk_by(|a, b| a.0 == b.0 && a.1 + 1 == b.1);
    noted.into_iter().chain(neighbours.map(|cells| written(tab.id, cells, wanted))).collect()
}

/// The notes of cells side by side.
fn written(tab_id: i64, cells: &[(usize, usize)], wanted: &NotesByCell) -> Change {
    let (row, first) = cells[0];
    let values: Vec<Value> = cells.iter().map(|cell| wanted.get(cell).map_or_else(|| json!({}), |note| json!({ "note": note }))).collect();
    let range = json!({ "sheetId": tab_id, "startRowIndex": row, "endRowIndex": row + 1, "startColumnIndex": first, "endColumnIndex": first + cells.len() });
    Change::sized(json!({ "updateCells": { "range": range, "rows": [{ "values": values }], "fields": "note" } }), cells.len() * CELLS_PER_NOTE)
}

fn taken_out(tab_id: i64) -> Vec<Change> {
    vec![
        Change::small(json!({ "repeatCell": { "range": { "sheetId": tab_id }, "cell": {}, "fields": "note" } })),
        Change::small(json!({ "deleteDeveloperMetadata": { "dataFilter": { "developerMetadataLookup": {
            "metadataKey": HAS_NOTES, "metadataLocation": { "sheetId": tab_id },
        } } } })),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use sync_model::proto::RemarkTarget;

    fn remark(id: &str, kind: &str, body: &str, at: &[(&str, &str, &str)]) -> Remark {
        let target = |(table_id, row_id, column_id): &(&str, &str, &str)| RemarkTarget { table_id: table_id.to_string(), row_id: row_id.to_string(), column_id: column_id.to_string(), ..Default::default() };
        Remark { id: id.into(), kind: kind.into(), body: body.into(), targets: at.iter().map(target).collect(), ..Default::default() }
    }

    #[test]
    fn remarks_are_worded_as_in_the_apps_export() {
        let mut quoting = remark("r3", "comment", "Which one?", &[("tasks", "milk", "due")]);
        quoting.targets[0].quote = "Friday".into();
        let resolved = Remark { resolved_at: "2026-12-31T10:00:00Z".into(), ..remark("r4", "comment", "Done", &[("tasks", "milk", "due")]) };
        let remarks = [
            remark("r1", "note", "Ask <b>Ana</b><br>first", &[("tasks", "milk", "due"), ("tasks", "milk", "__node__")]),
            quoting, resolved, remark("r5", "note", "<b> </b>", &[("tasks", "milk", "due")]),
            remark("r6", "note", "In days", &[("tasks", "", "due")]), remark("r7", "note", "Elsewhere", &[("diary", "", "due")]), remark("r8", "note", "All of it", &[("tasks", "", "")]),
        ];
        let notes = Notes::of(&remarks, "tasks");
        let milk = json!({ "id": "milk", "due__value_note": "about" });
        assert_eq!(notes.of_cell(&milk, "due"), ["about", "Ask Ana\nfirst", "Comment: “Friday”: Which one?"]);
        assert_eq!((notes.of_node(&milk), notes.of_header("due"), notes.of_header("")), (vec!["Ask Ana\nfirst".to_string()], vec!["In days".to_string()], vec!["All of it".to_string()]));
        assert_eq!(notes.remark_ids, ["r1", "r3", "r6", "r8"].map(String::from).into());
        assert_eq!((note_of(&[]), note_of(&["a".into(), "b".into()])), (None, Some("a\n\nb".into())));
        assert_eq!(note_of(&["ż".repeat(LONGEST_NOTE + 5)]).unwrap().chars().count(), LONGEST_NOTE + 1);
    }

    fn by_cell(notes: &[(usize, usize, &str)]) -> NotesByCell {
        notes.iter().map(|(row, column, note)| ((*row, *column), note.to_string())).collect()
    }

    #[test]
    fn only_notes_that_differ_are_written() {
        let tab = Tab { id: 7, notes: Some(by_cell(&[(1, 0, "same"), (1, 1, "old"), (4, 2, "gone")])), has_our_notes: true, ..Default::default() };
        let wanted = by_cell(&[(1, 0, "same"), (1, 1, "new"), (1, 2, "another")]);
        let requests: Vec<Value> = changes_of_notes(Some(&wanted), &tab).into_iter().map(|change| change.request).collect();
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0]["updateCells"]["rows"], json!([{ "values": [{ "note": "new" }, { "note": "another" }] }]));
        assert_eq!((&requests[1]["updateCells"]["rows"], &requests[1]["updateCells"]["range"]["startRowIndex"]), (&json!([{ "values": [{}] }]), &json!(4)));
        assert!(requests.iter().all(|request| request["updateCells"]["fields"] == "note"), "values and formats stay");
        assert_eq!(changes_of_notes(tab.notes.as_ref(), &tab), vec![]);
    }

    #[test]
    fn a_tab_says_it_has_notes_before_it_has_them_and_loses_them_when_they_are_not_wanted() {
        let tab = Tab { id: 7, ..Default::default() };
        let first = changes_of_notes(Some(&by_cell(&[(1, 0, "a")])), &tab);
        assert!(first[0].request.get("createDeveloperMetadata").is_some() && first.len() == 2);
        assert_eq!(changes_of_notes(None, &tab), vec![], "notes that somebody made by hand in a sheet without ours");
        let kinds: Vec<String> = changes_of_notes(None, &Tab { has_our_notes: true, ..tab }).iter().map(|change| change.request.as_object().unwrap().keys().next().unwrap().clone()).collect();
        assert_eq!(kinds, ["repeatCell", "deleteDeveloperMetadata"]);
    }
}
