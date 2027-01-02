//! One table written into its sheet: read as whoever linked it, compared with what is in the tab, and the rest sent.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::Arc;

use serde_json::Value;
use sync_model::access::{user_id_of, TABLES_REGISTRY};
use sync_model::permissions::GOOGLE_SHEET_FIELD;
use sync_model::service::{with_actor, Actor};

use super::changes::changes_to_show;
use super::client::SheetsClient;
use super::grid::{name_of_row, Grid, Names, ShownColumns};
use super::link::SheetLink;
use super::notes::Notes;
use super::problem::Problem;
use super::relevant::Shown;
use super::tab::{address_of, tab_of, write};
use crate::reading::Reading;
use crate::store::DataStore;
use crate::types::RowQuery;

const ROWS_PER_PAGE: u32 = 200;
/// Rows made while the pages are read come last, moving none to another page.
const OLDEST_FIRST: &str = "when_created:asc";

/// What was written.
#[derive(Debug, Default)]
pub struct Written {
    pub row_count: usize,
    /// Opens the tab.
    pub address: String,
    /// Calculated columns, by name: they are not in the sheet.
    pub left_out: Vec<String>,
    pub shown: Shown,
    /// How many requests it took (0: nothing had changed).
    pub changes: usize,
}

/// What a table holds, as one person reads it.
struct TableRead {
    title: String,
    columns: ShownColumns,
    rows: Vec<Value>,
    names: Names,
    /// None: the sheet is to have none.
    notes: Option<Notes>,
}

/// None: the table is in no sheet (any more).
pub async fn write_table(store: &Arc<dyn DataStore>, client: &SheetsClient, table_id: &str) -> Result<Option<Written>, Problem> {
    let Some(link) = link_of(store, table_id).await? else { return Ok(None) };
    // Google first: while the sheet is out of reach the table need not be read.
    let spreadsheet = client.spreadsheet(&link.spreadsheet_id).await?;
    let actor = actor_of(store, link.linked_by.as_deref()).await?;
    let table = with_actor(actor, read_table(store, table_id, &link)).await?;
    let grid = Grid::of(&table.columns, &table.rows, &table.names, spreadsheet.zone(), table.notes.as_ref());
    let tab = tab_of(client, &link.spreadsheet_id, &spreadsheet, (table_id, &table.title), &grid).await?;
    let changes = changes_to_show(&grid, &tab);
    let change_count = changes.len();
    write(client, &link.spreadsheet_id, changes).await?;
    let has_notes = table.notes.is_some();
    let remark_ids = table.notes.into_iter().flat_map(|notes| notes.remark_ids);
    Ok(Some(Written {
        row_count: grid.rows.len(),
        address: address_of(&link.spreadsheet_id, table_id),
        left_out: table.columns.calculated,
        shown: Shown { ids: table.names.into_keys().chain(remark_ids).collect(), has_notes },
        changes: change_count,
    }))
}

async fn link_of(store: &Arc<dyn DataStore>, table_id: &str) -> Result<Option<SheetLink>, Problem> {
    let table = store.stored_row(TABLES_REGISTRY, table_id).await?.filter(|table| table["when_deleted"].is_null());
    let link = table.map(|table| SheetLink::read(&table["view_options"][GOOGLE_SHEET_FIELD])).transpose();
    Ok(link.map_err(|reason| Problem::lasting(format!("the table's setting {reason}")))?.flatten())
}

/// Who linked it, as they would be signed in now (None: someone signed out).
async fn actor_of(store: &Arc<dyn DataStore>, linked_by: Option<&str>) -> Result<Option<Actor>, Problem> {
    let Some(principal) = linked_by else { return Ok(None) };
    let user_id = user_id_of(principal).ok_or_else(|| Problem::lasting("it is not known who linked the sheet: link it again"))?.to_string();
    let email = store.user_emails(std::slice::from_ref(&user_id)).await?.remove(&user_id);
    Ok(Some(Actor { user_id, email }))
}

/// As the current actor.
async fn read_table(store: &Arc<dyn DataStore>, table_id: &str, link: &SheetLink) -> Result<TableRead, Problem> {
    let reading = Reading::of(Arc::clone(store), &[table_id]).await?;
    // Nothing is written then: an empty tab would look like lost data.
    let no_access = || Problem::lasting("whoever linked the sheet has no access to the table any more: someone who has can link it again");
    let opened = reading.table(table_id).await?.ok_or_else(no_access)?;
    let columns = ShownColumns::of(reading.columns(table_id).await?, &link.left_out_column_ids);
    let rows = all_rows(&reading, table_id).await?;
    let names = names_in(&reading, &columns.linked_ids(&rows), &rows).await?;
    let notes = if link.with_notes { Some(Notes::of(&reading.remarks_for_everyone().await?, table_id)) } else { None };
    Ok(TableRead { title: opened.listed.table.title, columns, rows, names, notes })
}

async fn all_rows(reading: &Reading, table_id: &str) -> Result<Vec<Value>, Problem> {
    let (mut rows, mut ids) = (Vec::new(), HashSet::new());
    for page in 1.. {
        let query = RowQuery { page, per_page: ROWS_PER_PAGE, sort: Some(OLDEST_FIRST.to_string()), ..Default::default() };
        let answer = reading.rows(table_id, query).await?;
        let is_last = answer.data.len() < ROWS_PER_PAGE as usize;
        rows.extend(answer.data.into_iter().filter(|row| ids.insert(row["id"].as_str().unwrap_or_default().to_string())));
        if is_last {
            break;
        }
    }
    Ok(rows)
}

/// What the rows, and the nodes their cells name, are called.
async fn names_in(reading: &Reading, linked: &BTreeMap<String, BTreeSet<String>>, rows: &[Value]) -> Result<Names, Problem> {
    let mut names: Names = rows.iter().filter_map(name_of_row).collect();
    for (table_id, ids) in linked {
        let unknown: Vec<String> = ids.iter().filter(|id| !names.contains_key(*id)).cloned().collect();
        for ids in unknown.chunks(ROWS_PER_PAGE as usize) {
            names.extend(reading.named(table_id, ids).await?.iter().filter_map(name_of_row));
        }
    }
    Ok(names)
}
