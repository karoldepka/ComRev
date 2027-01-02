//! What has to be written so that a tab of a sheet shows a table: only what differs from what is in it. The tab is read
//! first, every time: nothing has to be remembered, so writing that was cut short is completed by the next one.
//! (The requests: https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request)

use serde_json::{json, Value};

use super::cell::SheetCell;
use super::grid::Grid;
use super::notes::{changes_of_notes, NotesByCell};

/// Cells written by one request, and by the requests sent together: Google asks for a few megabytes at most.
const MOST_CELLS_AT_ONCE: usize = 20_000;
/// A tab can not have fewer rows than one below its frozen header.
const FEWEST_ROWS: usize = 2;

/// The tab as it is.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Tab {
    pub id: i64,
    pub row_count: usize,
    pub column_count: usize,
    /// What its cells hold; empty ones at the ends are missing.
    pub cells: Vec<Vec<SheetCell>>,
    /// What is noted on its cells. None: that was not asked, as the table's notes are not wanted there.
    pub notes: Option<NotesByCell>,
    /// The notes in it are the table's.
    pub has_our_notes: bool,
}

/// One request, and how many cells it writes.
#[derive(Debug, Clone, PartialEq)]
pub struct Change {
    pub request: Value,
    cells: usize,
}

/// How many rows and columns the tab of this grid has at least.
pub fn size_of(grid: &Grid) -> (usize, usize) {
    ((grid.rows.len() + 1).max(FEWEST_ROWS), grid.header.len().max(1))
}

/// Everything that makes the tab show the grid (none: it does).
pub fn changes_to_show(grid: &Grid, tab: &Tab) -> Vec<Change> {
    let (row_count, column_count) = size_of(grid);
    let (row_count, column_count) = (row_count.max(tab.row_count), column_count.max(tab.column_count));
    let mut changes = Vec::new();
    if (row_count, column_count) != (tab.row_count, tab.column_count) {
        changes.push(Change::small(json!({ "updateSheetProperties": {
            "properties": { "sheetId": tab.id, "gridProperties": { "rowCount": row_count, "columnCount": column_count } },
            "fields": "gridProperties.rowCount,gridProperties.columnCount",
        } })));
    }
    let wanted: Vec<Vec<SheetCell>> = std::iter::once(grid.header.iter().map(|label| SheetCell::text(label)).collect()).chain(grid.rows.iter().cloned()).collect();
    let has_other_columns = !is_same_row(&wanted[0], tab.cells.first().map_or(&[], Vec::as_slice));
    changes.extend(number_formats(grid, tab, has_other_columns));
    changes.extend(changed_rows(&wanted, tab));
    changes.extend(changes_of_notes(grid.notes.as_ref(), tab));
    changes
}

/// The requests in groups to send one after the other. What a group holds is done as one.
pub fn in_groups(changes: Vec<Change>) -> Vec<Vec<Value>> {
    let mut groups: Vec<(usize, Vec<Value>)> = Vec::new();
    for change in changes {
        match groups.last_mut() {
            Some((cells, requests)) if *cells + change.cells <= MOST_CELLS_AT_ONCE => {
                *cells += change.cells;
                requests.push(change.request);
            }
            _ => groups.push((change.cells, vec![change.request])),
        }
    }
    groups.into_iter().map(|(_, requests)| requests).collect()
}

impl Change {
    pub fn small(request: Value) -> Self {
        Self::sized(request, 0)
    }

    /// `cells`: how many cells' values are about as much to send.
    pub fn sized(request: Value, cells: usize) -> Self {
        Self { request, cells }
    }
}

/// How numbers look: dates as dates. Said where the columns are other ones than before, where a column had no dates yet,
/// and in new rows; a format set by hand stays otherwise.
fn number_formats(grid: &Grid, tab: &Tab, has_other_columns: bool) -> Vec<Change> {
    let format = |column: usize, from_row: usize| {
        let cell = if grid.date_columns.contains(&column) {
            json!({ "userEnteredFormat": { "numberFormat": { "type": "DATE_TIME", "pattern": "yyyy-mm-dd hh:mm" } } })
        } else {
            json!({})
        };
        Change::small(json!({ "repeatCell": {
            "range": { "sheetId": tab.id, "startRowIndex": from_row, "startColumnIndex": column, "endColumnIndex": column + 1 },
            "cell": cell,
            "fields": "userEnteredFormat.numberFormat",
        } }))
    };
    if has_other_columns {
        return (0..grid.header.len()).map(|column| format(column, 1)).collect();
    }
    let has_numbers = |column: usize| tab.cells.iter().skip(1).any(|row| matches!(row.get(column), Some(SheetCell::Number(_))));
    let has_new_rows = size_of(grid).0 > tab.row_count;
    let from_row = |column: usize| if has_numbers(column) { has_new_rows.then_some(tab.row_count) } else { Some(1) };
    let has_dates = |column: &usize| grid.rows.iter().any(|row| matches!(row.get(*column), Some(SheetCell::Number(_))));
    grid.date_columns.iter().filter(|column| has_dates(column)).filter_map(|column| Some(format(*column, from_row(*column)?))).collect()
}

/// Rows that differ, neighbours together. Below and right of the table the tab is empty.
fn changed_rows(wanted: &[Vec<SheetCell>], tab: &Tab) -> Vec<Change> {
    let width = wanted.iter().chain(&tab.cells).map(Vec::len).max().unwrap_or_default();
    if width == 0 {
        return vec![];
    }
    let empty: &[SheetCell] = &[];
    let (now, then) = (|at: usize| tab.cells.get(at).map_or(empty, Vec::as_slice), |at: usize| wanted.get(at).map_or(empty, Vec::as_slice));
    let differs: Vec<usize> = (0..wanted.len().max(tab.cells.len())).filter(|at| !is_same_row(now(*at), then(*at))).collect();
    let most_rows = (MOST_CELLS_AT_ONCE / width).max(1);
    let mut changes = Vec::new();
    for neighbours in differs.chunk_by(|a, b| a + 1 == *b) {
        for rows in neighbours.chunks(most_rows) {
            let (first, end) = (rows[0], rows[rows.len() - 1] + 1);
            let values: Vec<Value> = rows.iter().map(|at| json!({ "values": then(*at).iter().map(SheetCell::entered).collect::<Vec<_>>() })).collect();
            let range = json!({ "sheetId": tab.id, "startRowIndex": first, "endRowIndex": end, "startColumnIndex": 0, "endColumnIndex": width });
            // Only the values: what is in the range and not among the rows is emptied, formats stay.
            let request = json!({ "updateCells": { "range": range, "rows": values, "fields": "userEnteredValue" } });
            changes.push(Change { request, cells: rows.len() * width });
        }
    }
    changes
}

fn is_same_row(a: &[SheetCell], b: &[SheetCell]) -> bool {
    (0..a.len().max(b.len())).all(|at| a.get(at).unwrap_or(&SheetCell::Empty).is_same(b.get(at).unwrap_or(&SheetCell::Empty)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(text: &str) -> SheetCell {
        SheetCell::text(text)
    }

    fn grid(header: &[&str], rows: &[&[SheetCell]]) -> Grid {
        Grid { header: header.iter().map(|label| label.to_string()).collect(), date_columns: vec![], rows: rows.iter().map(|row| row.to_vec()).collect(), notes: None }
    }

    fn tab(grid: &Grid) -> Tab {
        let header = grid.header.iter().map(|label| text(label)).collect();
        let (row_count, column_count) = size_of(grid);
        Tab { id: 7, row_count, column_count, cells: std::iter::once(header).chain(grid.rows.iter().cloned()).collect(), ..Default::default() }
    }

    /// The kinds of the requests, with the rows each writes.
    fn told(changes: &[Change]) -> Vec<String> {
        let told = |change: &Change| {
            let (kind, body) = change.request.as_object().unwrap().iter().next().unwrap();
            let (from, to) = (&body["range"]["startRowIndex"], &body["range"]["endRowIndex"]);
            if kind == "updateCells" { format!("rows {from}..{to}") } else { kind.to_string() }
        };
        changes.iter().map(told).collect()
    }

    #[test]
    fn a_tab_that_shows_the_table_stays_as_it_is() {
        let table = grid(&["Name", "Stars"], &[&[text("a"), SheetCell::Number(1.0)], &[text("b"), SheetCell::Empty]]);
        let mut shown = tab(&table);
        shown.cells[2].truncate(1);
        assert_eq!(changes_to_show(&table, &shown), vec![], "empty cells at the end are not answered by Google");
    }

    #[test]
    fn only_rows_that_differ_are_written() {
        let rows: Vec<Vec<SheetCell>> = (0..6).map(|at| vec![text(&format!("row {at}")), SheetCell::Number(at as f64)]).collect();
        let before = grid(&["Name", "Stars"], &rows.iter().map(Vec::as_slice).collect::<Vec<_>>());
        let mut after = Grid { rows, ..grid(&["Name", "Stars"], &[]) };
        after.rows[1][1] = SheetCell::Empty;
        after.rows[2][0] = text("another");
        after.rows[5][0] = text("last");
        let changes = changes_to_show(&after, &tab(&before));
        assert_eq!(told(&changes), ["rows 2..4", "rows 6..7"]);
        assert_eq!(changes[0].request["updateCells"]["rows"][0], json!({ "values": [{ "userEnteredValue": { "stringValue": "row 1" } }, {}] }));
        assert_eq!(changes[0].request["updateCells"]["fields"], "userEnteredValue", "formats stay");
    }

    #[test]
    fn what_is_gone_from_the_table_is_emptied() {
        let before = grid(&["Name", "Stars"], &[&[text("a"), SheetCell::Number(1.0)], &[text("b"), SheetCell::Number(2.0)], &[text("c")]]);
        let after = grid(&["Name"], &[&[text("a")]]);
        let changes = changes_to_show(&after, &tab(&before));
        assert_eq!(told(&changes), ["repeatCell", "rows 0..4"]);
        let written = &changes[1].request["updateCells"];
        assert_eq!((&written["range"]["endColumnIndex"], &written["rows"][3]), (&json!(2), &json!({ "values": [] })));
    }

    #[test]
    fn a_tab_grows_with_the_table_and_never_shrinks() {
        let (small, big) = (grid(&["Name"], &[&[text("a")]]), grid(&["Name", "B"], &[&[text("a")], &[text("b")], &[text("c")]]));
        let grown = changes_to_show(&big, &tab(&small));
        assert_eq!(grown[0].request["updateSheetProperties"]["properties"]["gridProperties"], json!({ "rowCount": 4, "columnCount": 2 }));
        assert!(!told(&changes_to_show(&small, &tab(&big))).contains(&"updateSheetProperties".to_string()));
    }

    #[test]
    fn dates_get_the_format_of_dates_once() {
        let day = SheetCell::Number(46388.5);
        let dated = |rows: &[&[SheetCell]]| Grid { date_columns: vec![1], ..grid(&["Name", "When"], rows) };
        let (one, two) = (dated(&[&[text("a"), day.clone()]]), dated(&[&[text("a"), day.clone()], &[text("b"), day.clone()]]));
        let of_kind = |changes: &[Change], kind: &str| changes.iter().filter_map(|change| change.request.get(kind).cloned()).collect::<Vec<_>>();
        let first = of_kind(&changes_to_show(&one, &Tab { id: 7, row_count: 2, column_count: 2, ..Default::default() }), "repeatCell");
        assert_eq!(first.len(), 2, "every column is another one");
        assert_eq!((&first[0]["cell"], &first[1]["cell"]["userEnteredFormat"]["numberFormat"]["type"]), (&json!({}), &json!("DATE_TIME")));
        let edited = dated(&[&[text("renamed"), day.clone()]]);
        assert_eq!(told(&changes_to_show(&edited, &tab(&one))), ["rows 1..2"], "a format set by hand stays");
        let grown = of_kind(&changes_to_show(&two, &tab(&one)), "repeatCell");
        assert_eq!((grown.len(), &grown[0]["range"]["startRowIndex"]), (1, &json!(2)), "the new row");
        let was_text = grid(&["Name", "When"], &[&[text("a"), text("soon")]]);
        assert_eq!(of_kind(&changes_to_show(&one, &tab(&was_text)), "repeatCell").len(), 1, "it has dates now");
    }

    #[test]
    fn much_is_written_in_parts() {
        let rows: Vec<Vec<SheetCell>> = (0..30_000).map(|at| vec![SheetCell::Number(at as f64), text("x")]).collect();
        let table = Grid { rows, ..grid(&["Number", "Word"], &[]) };
        let changes = changes_to_show(&table, &Tab { id: 7, row_count: 2, column_count: 1, ..Default::default() });
        let written: usize = changes.iter().map(|change| change.request["updateCells"]["rows"].as_array().map_or(0, Vec::len)).sum();
        assert_eq!(written, 30_001);
        let groups = in_groups(changes);
        assert_eq!(groups.len(), 4);
        assert!(groups[0][0].get("updateSheetProperties").is_some(), "there is room for the rows before they are written");
    }
}
