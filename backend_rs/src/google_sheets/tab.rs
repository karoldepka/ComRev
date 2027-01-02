//! The tab of a table in a spreadsheet: one of its own, so nothing else there is ever written over.

use ring::digest::{digest, SHA256};
use serde_json::{json, Value};

use super::changes::{size_of, Change, Tab};
use super::client::{SheetsClient, Spreadsheet};
use super::grid::Grid;
use super::notes::HAS_NOTES;
use super::problem::Problem;

/// Noted about a tab made here: of which table it is.
const TABLE_ID: &str = "structable_table_id";
const LONGEST_TITLE: usize = 100;

/// The number of the table's tab, always the same: it is found again when it was renamed or moved, and making it a second
/// time (the server stopped before it heard that it was made) is refused by Google.
pub fn tab_id_of(table_id: &str) -> i64 {
    let hash = digest(&SHA256, table_id.as_bytes());
    let number = u32::from_be_bytes(hash.as_ref()[..4].try_into().expect("four bytes")) & 0x7fff_ffff;
    // (0 is the first tab of most sheets.)
    i64::from(number.max(1))
}

/// Opens the tab.
pub fn address_of(spreadsheet_id: &str, table_id: &str) -> String {
    format!("https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit#gid={}", tab_id_of(table_id))
}

/// The table's tab as it is now, made if it is not there.
pub async fn tab_of(client: &SheetsClient, spreadsheet_id: &str, spreadsheet: &Spreadsheet, table: (&str, &str), grid: &Grid) -> Result<Tab, Problem> {
    let (table_id, title) = table;
    let id = tab_id_of(table_id);
    let Some(found) = spreadsheet.sheets.iter().find(|tab| tab.properties.sheet_id == id) else {
        let (row_count, column_count) = size_of(grid);
        let taken: Vec<&str> = spreadsheet.sheets.iter().map(|tab| tab.properties.title.as_str()).collect();
        client.change(spreadsheet_id, &requests_to_make(id, table_id, &free_title(title, &taken), (row_count, column_count))).await?;
        return Ok(Tab { id, row_count, column_count, ..Default::default() });
    };
    // Who knows of this check can't get at a tab that somebody else made in a sheet they only know the address of.
    if found.note(TABLE_ID) != Some(table_id) {
        return Err(Problem::lasting("a tab that this table did not make stands where its own would be: take another sheet"));
    }
    let size = &found.properties.grid_properties;
    let has_our_notes = found.note(HAS_NOTES).is_some();
    let read_notes = async { if grid.notes.is_some() { client.notes(spreadsheet_id, id).await.map(Some) } else { Ok(None) } };
    let (cells, notes) = futures::try_join!(client.cells(spreadsheet_id, id), read_notes)?;
    Ok(Tab { id, row_count: size.row_count, column_count: size.column_count, cells, notes, has_our_notes })
}

fn requests_to_make(id: i64, table_id: &str, title: &str, (row_count, column_count): (usize, usize)) -> [Value; 3] {
    let size = json!({ "rowCount": row_count, "columnCount": column_count, "frozenRowCount": 1 });
    [
        json!({ "addSheet": { "properties": { "sheetId": id, "title": title, "gridProperties": size } } }),
        json!({ "createDeveloperMetadata": { "developerMetadata": {
            "metadataKey": TABLE_ID, "metadataValue": table_id, "location": { "sheetId": id }, "visibility": "DOCUMENT",
        } } }),
        json!({ "repeatCell": {
            "range": { "sheetId": id, "startRowIndex": 0, "endRowIndex": 1 },
            "cell": { "userEnteredFormat": { "textFormat": { "bold": true } } },
            "fields": "userEnteredFormat.textFormat.bold",
        } }),
    ]
}

/// "Tasks", else "Tasks (2)"… (Google takes no two tabs of the same name, in whatever letters.)
fn free_title(title: &str, taken: &[&str]) -> String {
    let taken: Vec<String> = taken.iter().map(|title| title.to_lowercase()).collect();
    let title = if title.trim().is_empty() { "Structable" } else { title.trim() };
    let numbered = |number: usize| {
        let number = if number == 1 { String::new() } else { format!(" ({number})") };
        title.chars().take(LONGEST_TITLE - number.len()).chain(number.chars()).collect::<String>()
    };
    (1..).map(numbered).find(|title| !taken.contains(&title.to_lowercase())).expect("there are more numbers than tabs")
}

/// The changes of a tab, sent in parts.
pub async fn write(client: &SheetsClient, spreadsheet_id: &str, changes: Vec<Change>) -> Result<(), Problem> {
    for requests in super::changes::in_groups(changes) {
        client.change(spreadsheet_id, &requests).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_table_always_has_the_same_tab() {
        assert_eq!(tab_id_of("tasks"), tab_id_of("tasks"));
        assert_ne!(tab_id_of("tasks"), tab_id_of("Tasks"));
        assert!((0..1000).all(|number| (1..=i64::from(i32::MAX)).contains(&tab_id_of(&format!("table {number}")))));
    }

    #[test]
    fn a_tab_gets_a_name_that_is_free() {
        assert_eq!(free_title("Tasks", &["Sheet1"]), "Tasks");
        assert_eq!(free_title("Tasks", &["TASKS", "tasks (2)"]), "Tasks (3)");
        assert_eq!(free_title(" ", &[]), "Structable");
        let long = "ż".repeat(150);
        let (first, second) = (free_title(&long, &[]), free_title(&long, &[&"ż".repeat(100)]));
        assert_eq!((first.chars().count(), second.chars().count(), second.ends_with("ż (2)")), (100, 100, true));
    }
}
