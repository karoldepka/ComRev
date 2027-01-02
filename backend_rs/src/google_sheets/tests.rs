//! Tables into sheets from end to end: changes as the app sends them, a real database, and a stand-in for Google that keeps
//! spreadsheets as Google does (as far as it is asked) and refuses what Google would.

use std::collections::HashSet;
use std::future::IntoFuture;
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::json;
use sync_model::access::TABLES_REGISTRY;
use sync_model::proto::{client_op::Payload, server_event, CreateCustomColOp, DeleteRemarkOp, DeleteRowOp, MoveRelationItemOp, PatchCellOp, RemarkTarget, UpsertRemarkOp};

use super::account::tests::key_file;
use super::notes::{NotesByCell, HAS_NOTES};
use super::*;
use crate::reading::tests::{App, Reader};

const SHEET: &str = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg";
const SOON: Pace = Pace { quiet: Duration::from_millis(20), most: Duration::from_millis(60) };

// ── A stand-in for Google ─────────────────────────────────────────────────────

/// One tab: its properties as Google answers them, its notes, and its cells as JSON values.
#[derive(Debug, Clone, Default)]
struct FakeTab {
    title: String,
    size: (usize, usize),
    notes: Vec<Value>,
    cells: Vec<Vec<Value>>,
    date_columns: HashSet<usize>,
    notes_on_cells: NotesByCell,
}

#[derive(Default)]
struct FakeGoogle {
    tabs: Mutex<Vec<(i64, FakeTab)>>,
    /// Everything is refused with this status (0: nothing is).
    refuses_with: AtomicU16,
    batches: AtomicUsize,
    /// How often the notes were asked for.
    notes_read: AtomicUsize,
    tokens: AtomicUsize,
}

type Answer = Result<Json<Value>, (StatusCode, Json<Value>)>;

fn refusal(status: u16, message: &str) -> (StatusCode, Json<Value>) {
    (StatusCode::from_u16(status).unwrap(), Json(json!({ "error": { "code": status, "message": message } })))
}

impl FakeGoogle {
    /// Returns it with its address.
    async fn start() -> (Arc<Self>, String) {
        let google = Arc::new(Self::default());
        google.tabs.lock().unwrap().push((0, FakeTab { title: "Budget".into(), size: (1000, 26), cells: vec![vec![json!("mine")]], ..Default::default() }));
        let routes = Router::new()
            .route("/token", post(Self::token))
            .route("/v4/spreadsheets/:id", get(Self::spreadsheet).post(Self::change))
            .route("/v4/spreadsheets/:id/:what", post(Self::values))
            .with_state(Arc::clone(&google));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(axum::serve(listener, routes).into_future());
        (google, address)
    }

    async fn token(State(google): State<Arc<Self>>, body: String) -> Json<Value> {
        assert!(body.contains("assertion=") && body.contains("jwt-bearer"), "{body}");
        google.tokens.fetch_add(1, Ordering::Relaxed);
        Json(json!({ "access_token": "a token", "expires_in": 3599, "token_type": "Bearer" }))
    }

    fn allowed(&self, id: &str) -> Result<(), (StatusCode, Json<Value>)> {
        match self.refuses_with.load(Ordering::Relaxed) {
            0 if id.split(':').next() == Some(SHEET) => Ok(()),
            0 => Err(refusal(404, "Requested entity was not found.")),
            status => Err(refusal(status, "refused")),
        }
    }

    async fn spreadsheet(State(google): State<Arc<Self>>, Path(id): Path<String>) -> Answer {
        google.allowed(&id)?;
        let tabs = google.tabs.lock().unwrap();
        let sheets = tabs.iter().map(|(id, tab)| {
            json!({ "properties": { "sheetId": id, "title": tab.title, "gridProperties": { "rowCount": tab.size.0, "columnCount": tab.size.1 } }, "developerMetadata": tab.notes })
        });
        Ok(Json(json!({ "properties": { "timeZone": "Europe/Warsaw" }, "sheets": sheets.collect::<Vec<_>>() })))
    }

    async fn values(State(google): State<Arc<Self>>, Path((id, what)): Path<(String, String)>, Json(asked): Json<Value>) -> Answer {
        google.allowed(&id)?;
        assert_eq!(what, "values:batchGetByDataFilter");
        let tab_id = asked["dataFilters"][0]["gridRange"]["sheetId"].as_i64().unwrap();
        // Empty cells at the ends are left out, and a tab without any has no `values`.
        let trimmed = |row: &Vec<Value>| row[..row.iter().rposition(|cell| !cell.is_null()).map_or(0, |last| last + 1)].to_vec();
        let mut rows: Vec<Vec<Value>> = google.tab(tab_id).cells.iter().map(trimmed).collect();
        rows.truncate(rows.iter().rposition(|row| !row.is_empty()).map_or(0, |last| last + 1));
        rows.iter_mut().flatten().filter(|cell| cell.is_null()).for_each(|cell| *cell = json!(""));
        let range = if rows.is_empty() { json!({ "majorDimension": "ROWS" }) } else { json!({ "majorDimension": "ROWS", "values": rows }) };
        Ok(Json(json!({ "valueRanges": [{ "valueRange": range }] })))
    }

    /// (`:batchUpdate` or `:getByDataFilter` is part of what the route takes for the id.)
    async fn change(State(google): State<Arc<Self>>, Path(id): Path<String>, Json(asked): Json<Value>) -> Answer {
        google.allowed(&id)?;
        if id.ends_with(":getByDataFilter") {
            google.notes_read.fetch_add(1, Ordering::Relaxed);
            let noted = google.tab(asked["dataFilters"][0]["gridRange"]["sheetId"].as_i64().unwrap()).notes_on_cells;
            let end = |ends: &mut dyn Iterator<Item = usize>| ends.max().map_or(0, |last| last + 1);
            let (row_count, width) = (end(&mut noted.keys().map(|cell| cell.0)), end(&mut noted.keys().map(|cell| cell.1)));
            let cell = |cell: (usize, usize)| noted.get(&cell).map_or_else(|| json!({}), |note| json!({ "note": note }));
            let rows = (0..row_count).map(|row| json!({ "values": (0..width).map(|column| cell((row, column))).collect::<Vec<_>>() }));
            return Ok(Json(json!({ "sheets": [{ "data": [{ "rowData": rows.collect::<Vec<_>>() }] }] })));
        }
        assert!(id.ends_with(":batchUpdate"), "{id}");
        // All requests, or none.
        let mut tabs = google.tabs.lock().unwrap().clone();
        for request in asked["requests"].as_array().unwrap() {
            apply(&mut tabs, request).map_err(|reason| refusal(400, &reason))?;
        }
        *google.tabs.lock().unwrap() = tabs;
        google.batches.fetch_add(1, Ordering::Relaxed);
        Ok(Json(json!({ "replies": [] })))
    }

    fn tab(&self, id: i64) -> FakeTab {
        self.tabs.lock().unwrap().iter().find(|(tab_id, _)| *tab_id == id).map(|(_, tab)| tab.clone()).unwrap_or_default()
    }

    fn change_tab(&self, id: i64, change: impl FnOnce(&mut FakeTab)) {
        change(&mut self.tabs.lock().unwrap().iter_mut().find(|(tab_id, _)| *tab_id == id).unwrap().1);
    }

    /// The rows of a table's tab, as words.
    fn shown(&self, table_id: &str) -> Vec<String> {
        let word = |cell: &Value| cell.as_str().map_or_else(|| if cell.is_null() { "·".into() } else { cell.to_string() }, str::to_string);
        let rows = self.tab(tab::tab_id_of(table_id)).cells;
        rows.iter().map(|row| row.iter().map(word).collect::<Vec<_>>().join(" | ")).filter(|row| row.chars().any(|c| !"· |".contains(c))).collect()
    }
}

/// One request of a batch, as far as they are used.
fn apply(tabs: &mut Vec<(i64, FakeTab)>, request: &Value) -> Result<(), String> {
    let (kind, body) = request.as_object().unwrap().iter().next().unwrap();
    let count = |value: &Value| value.as_u64().map(|number| number as usize);
    if kind == "addSheet" {
        let (properties, size) = (&body["properties"], &body["properties"]["gridProperties"]);
        let (id, title) = (properties["sheetId"].as_i64().unwrap(), properties["title"].as_str().unwrap());
        if tabs.iter().any(|(taken, tab)| *taken == id || tab.title.eq_ignore_ascii_case(title)) {
            return Err(format!("A sheet with the name \"{title}\" or this id already exists"));
        }
        if count(&size["rowCount"]) <= count(&size["frozenRowCount"]) {
            return Err("You can't freeze all visible rows on the sheet".into());
        }
        tabs.push((id, FakeTab { title: title.into(), size: (count(&size["rowCount"]).unwrap(), count(&size["columnCount"]).unwrap()), ..Default::default() }));
        return Ok(());
    }
    let place = match kind.as_str() {
        "createDeveloperMetadata" => &body["developerMetadata"]["location"],
        "updateSheetProperties" => &body["properties"],
        "repeatCell" | "updateCells" => &body["range"],
        "deleteDeveloperMetadata" => &body["dataFilter"]["developerMetadataLookup"]["metadataLocation"],
        other => return Err(format!("Invalid JSON payload: unknown name \"{other}\"")),
    };
    let tab = &mut tabs.iter_mut().find(|(id, _)| Some(*id) == place["sheetId"].as_i64()).ok_or("No grid with this id")?.1;
    let (rows, columns) = (
        count(&place["startRowIndex"]).unwrap_or(0)..count(&place["endRowIndex"]).unwrap_or(tab.size.0),
        count(&place["startColumnIndex"]).unwrap_or(0)..count(&place["endColumnIndex"]).unwrap_or(tab.size.1),
    );
    if rows.end > tab.size.0 || columns.end > tab.size.1 || rows.is_empty() || columns.is_empty() {
        return Err(format!("Range ({rows:?}, {columns:?}) exceeds grid limits {:?}", tab.size));
    }
    match kind.as_str() {
        "createDeveloperMetadata" => tab.notes.push(body["developerMetadata"].clone()),
        "deleteDeveloperMetadata" => {
            let key = &body["dataFilter"]["developerMetadataLookup"]["metadataKey"];
            tab.notes.retain(|noted| noted["metadataKey"] != *key);
        }
        "repeatCell" if body["fields"] == "note" => tab.notes_on_cells.clear(),
        "updateCells" if body["fields"] == "note" => {
            for (row, column) in rows.clone().flat_map(|row| columns.clone().map(move |column| (row, column))) {
                match body["rows"][row - rows.start]["values"][column - columns.start]["note"].as_str() {
                    Some(note) => tab.notes_on_cells.insert((row, column), note.to_string()),
                    None => tab.notes_on_cells.remove(&(row, column)),
                };
            }
        }
        "updateSheetProperties" => {
            assert_eq!(body["fields"], "gridProperties.rowCount,gridProperties.columnCount");
            let size = &place["gridProperties"];
            tab.size = (count(&size["rowCount"]).unwrap(), count(&size["columnCount"]).unwrap());
        }
        "repeatCell" if body["fields"] == "userEnteredFormat.numberFormat" => {
            let is_date = body["cell"]["userEnteredFormat"]["numberFormat"]["type"] == "DATE_TIME";
            columns.for_each(|column| if is_date { tab.date_columns.insert(column); } else { tab.date_columns.remove(&column); });
        }
        "repeatCell" => assert_eq!(body["fields"], "userEnteredFormat.textFormat.bold"),
        _ => {
            assert_eq!(body["fields"], "userEnteredValue");
            tab.cells.resize(tab.size.0, vec![]);
            for row in rows.clone() {
                let values = &body["rows"][row - rows.start]["values"];
                tab.cells[row].resize(tab.size.1, Value::Null);
                for column in columns.clone() {
                    let value = values[column - columns.start]["userEnteredValue"].as_object().and_then(|value| value.values().next());
                    tab.cells[row][column] = value.cloned().unwrap_or(Value::Null);
                }
            }
        }
    }
    Ok(())
}

// ── The tests ─────────────────────────────────────────────────────────────────

/// Waits until something is so that the server does by itself.
async fn eventually<Asking: std::future::Future<Output = bool>>(what: &str, is_so: impl Fn() -> Asking) {
    for _ in 0..500 {
        if is_so().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("not within 10 s: {what}");
}

struct Linked {
    app: App,
    google: Arc<FakeGoogle>,
    sheets: GoogleSheets,
}

fn cell(table_id: &str, row_id: &str, col_id: &str, value: Value) -> Payload {
    Payload::PatchCell(PatchCellOp { table_id: table_id.into(), row_id: row_id.into(), col_id: col_id.into(), value_json: value.to_string(), ..Default::default() })
}

/// What tables have beside what these tests are about.
const LEFT_OUT: [&str; 9] = [
    "classes", "when_happened", "effective_classes", "when_created", "when_last_modified", "when_last_touched", "who_created", "who_last_modified", "modify_count",
];

fn link() -> Value {
    json!({ "spreadsheet_id": SHEET, "left_out_column_ids": LEFT_OUT })
}

impl Linked {
    /// Tasks (see `App`), linked by Ana.
    async fn new() -> Self {
        let (app, (google, address)) = tokio::join!(App::new(), FakeGoogle::start());
        let sheets = Self::server(&app, &address);
        let linked = Self { app, google, sheets };
        linked.app.apply(cell(TABLES_REGISTRY, "tasks", GOOGLE_SHEET_FIELD, link())).await;
        linked
    }

    /// The part of the server that writes sheets, started.
    fn server(app: &App, google: &str) -> GoogleSheets {
        let account = Account::from_key_file(&key_file(&format!("{google}/token")).0).unwrap();
        let sheets = GoogleSheets::new(&app.store.inner, &app.announcer, SheetsClient::at(google.to_string(), account).unwrap(), SOON);
        sheets.start();
        sheets
    }

    async fn shows(&self, rows: &[&str]) {
        for _ in 0..500 {
            if self.google.shown("tasks") == rows {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(self.google.shown("tasks"), rows, "after 10 s; {:?}", self.sheets.answer("tasks").status);
    }

    fn status(&self) -> SheetStatus {
        self.sheets.answer("tasks").status.expect("it is linked")
    }

    async fn has_state(&self, state: SheetState) -> SheetStatus {
        eventually(&format!("it is {state:?}"), || async { self.sheets.answer("tasks").status.is_some_and(|status| status.state == state) }).await;
        self.status()
    }
}

#[tokio::test]
async fn what_changes_in_the_table_shows_in_its_sheet() {
    let linked = Linked::new().await;
    linked.shows(&["Level | Full Name | Due", "1.0 | Buy milk | soon", "2.0 | Find a shop | ·", "1.0 | Bake bread | ·"]).await;
    let status = linked.has_state(SheetState::UpToDate).await;
    assert_eq!((status.row_count, status.problem), (Some(3), None));
    assert!(status.address.unwrap().starts_with(&format!("https://docs.google.com/spreadsheets/d/{SHEET}/edit#gid=")));
    assert_eq!(linked.google.tab(0).cells, [[json!("mine")]], "other tabs are not touched");

    linked.app.apply(cell("tasks", "bread", "due", json!("=NOW()"))).await;
    linked.app.make("tasks", "tea", json!({ "full_name": "<b>Make</b> tea" }), "").await;
    linked.app.apply(Payload::MoveRelationItem(MoveRelationItemOp { table_id: "tasks".into(), field_id: "parent_child".into(), item_id: "shop".into(), from_row_id: "milk".into(), row_id: "bread".into(), ..Default::default() })).await;
    linked.shows(&["Level | Full Name | Due", "1.0 | Buy milk | soon", "1.0 | Bake bread | =NOW()", "2.0 | Find a shop | ·", "1.0 | Make tea | ·"]).await;

    linked.app.apply(Payload::CreateCustomCol(CreateCustomColOp { id: "stars".into(), title: "Stars".into(), table_id: "tasks".into(), types: vec!["rating".into()], ..Default::default() })).await;
    linked.app.apply(cell("tasks", "milk", "stars", json!(4))).await;
    linked.app.apply(Payload::DeleteRow(DeleteRowOp { table_id: "tasks".into(), row_id: "bread".into() })).await;
    linked.shows(&["Full Name | Due | Stars", "Buy milk | soon | 4.0", "Find a shop | · | ·", "Make tea | · | ·"]).await;
}

#[tokio::test]
async fn the_sheet_is_a_mirror_and_only_what_differs_is_written() {
    let linked = Linked::new().await;
    linked.has_state(SheetState::UpToDate).await;
    let (before, tab_id) = (linked.google.shown("tasks"), tab::tab_id_of("tasks"));
    let batches = || linked.google.batches.load(Ordering::Relaxed);
    let written = batches();
    linked.app.apply(cell("diary", "monday", "full_name", json!("Tuesday"))).await;
    linked.sheets.write_soon("tasks");
    linked.has_state(SheetState::UpToDate).await;
    assert_eq!(batches(), written, "nothing had changed");

    linked.google.change_tab(tab_id, |tab| {
        tab.title = "Renamed by hand".into();
        tab.cells[1][1] = json!("typed over");
    });
    linked.sheets.write_soon("tasks");
    eventually("what was typed over is gone", || async { linked.google.shown("tasks") == before }).await;
    assert_eq!(linked.google.tab(tab_id).title, "Renamed by hand");

    linked.google.tabs.lock().unwrap().retain(|(id, _)| *id != tab_id);
    linked.sheets.write_soon("tasks");
    eventually("a deleted tab is made again", || async { linked.google.shown("tasks") == before }).await;
    assert_eq!(linked.google.tokens.load(Ordering::Relaxed), 1, "a token serves many requests");
}

#[tokio::test]
async fn trouble_is_told_in_words_and_passes() {
    let linked = Linked::new().await;
    linked.has_state(SheetState::UpToDate).await;
    let mut pages = linked.app.announcer.listen();
    linked.google.refuses_with.store(403, Ordering::Relaxed);
    linked.app.apply(cell("tasks", "milk", "due", json!("today"))).await;
    let status = linked.has_state(SheetState::Failed).await;
    assert!(status.problem.as_ref().unwrap().contains("not shared with sheets@example.iam.gserviceaccount.com"), "{status:?}");
    assert!(status.when_tried_again.unwrap() > Utc::now() && status.when_written.is_some(), "{status:?}");
    linked.sheets.write_soon("tasks");
    eventually("it was tried again", || async { linked.sheets.writer.as_ref().unwrap().tables()["tasks"].plan.failures() == 2 }).await;
    let told = std::iter::from_fn(|| pages.try_recv().ok()).filter(|announced| matches!(&announced.event.payload, Some(server_event::Payload::StoreError(_))));
    assert_eq!(told.count(), 1, "told once, not at each try");

    linked.google.refuses_with.store(0, Ordering::Relaxed);
    linked.sheets.write_soon("tasks");
    let status = linked.has_state(SheetState::UpToDate).await;
    assert_eq!((status.problem, status.when_tried_again), (None, None));
    assert!(linked.google.shown("tasks")[1].ends_with("today"));
}

#[tokio::test]
async fn a_server_that_starts_writes_what_changed_while_it_was_off() {
    let linked = Linked::new().await;
    linked.has_state(SheetState::UpToDate).await;
    // (The first one never hears of it: it goes straight to the database.)
    linked.app.store.inner.patch_row_value("tasks", "milk", "due", json!("tomorrow")).await.unwrap();
    let (google, address) = FakeGoogle::start().await;
    *google.tabs.lock().unwrap() = linked.google.tabs.lock().unwrap().clone();
    let _second = Linked::server(&linked.app, &address);
    eventually("the new server wrote it", || async { google.shown("tasks").get(1).is_some_and(|row| row.ends_with("tomorrow")) }).await;
    assert_eq!(google.batches.load(Ordering::Relaxed), 1, "one row");
}

#[tokio::test]
async fn unlinking_leaves_the_sheet_as_it_is() {
    let linked = Linked::new().await;
    linked.has_state(SheetState::UpToDate).await;
    let before = linked.google.shown("tasks");
    linked.app.apply(cell(TABLES_REGISTRY, "tasks", GOOGLE_SHEET_FIELD, Value::Null)).await;
    eventually("it is forgotten", || async { linked.sheets.answer("tasks").status.is_none() }).await;
    linked.app.apply(cell("tasks", "milk", "due", json!("never written"))).await;
    tokio::time::sleep(SOON.most * 3).await;
    assert_eq!(linked.google.shown("tasks"), before);
}

/// The comments and notes everyone may read, when they are asked for: none of a private one, and none once not wanted.
#[tokio::test]
async fn notes_and_comments_are_on_the_cells_if_they_are_wanted() {
    let linked = Linked::new().await;
    let (app, google, tab_id) = (&linked.app, &linked.google, tab::tab_id_of("tasks"));
    linked.has_state(SheetState::UpToDate).await;
    google.change_tab(tab_id, |tab| drop(tab.notes_on_cells.insert((2, 1), "by hand".into())));
    linked.sheets.write_soon("tasks");
    linked.has_state(SheetState::UpToDate).await;
    assert_eq!((google.notes_read.load(Ordering::Relaxed), google.tab(tab_id).notes_on_cells.len()), (0, 1), "nobody asked for notes");

    let with_notes = json!({ "spreadsheet_id": SHEET, "left_out_column_ids": LEFT_OUT, "with_notes": true });
    app.apply(cell(TABLES_REGISTRY, "tasks", GOOGLE_SHEET_FIELD, with_notes)).await;
    let noted = |place: (usize, usize)| google.tab(tab_id).notes_on_cells.get(&place).cloned().unwrap_or_default();
    // (Milk has a note, a comment, and one that only Ana may read.)
    eventually("the notes are there", || async { noted((1, 1)).matches("Why?").count() == 2 && noted((1, 1)).contains("Comment: Why?") }).await;
    assert!(!google.tab(tab_id).notes_on_cells.values().any(|note| note == "by hand"), "a mirror, as the values are");

    let target = RemarkTarget { table_id: "tasks".into(), row_id: "bread".into(), column_id: "due".into(), ..Default::default() };
    let secret = UpsertRemarkOp { id: "secret".into(), body: "secret".into(), kind: "note".into(), targets: vec![target.clone()], user_ids_can_read: vec!["ana".into()] };
    app.apply(Payload::UpsertRemark(secret)).await;
    app.apply(Payload::UpsertRemark(UpsertRemarkOp { id: "rye".into(), body: "<b>Rye</b>, please".into(), kind: "comment".into(), targets: vec![target], ..Default::default() })).await;
    eventually("a new one comes", || async { noted((3, 2)) == "Comment: Rye, please" }).await;
    app.apply(Payload::DeleteRemark(DeleteRemarkOp { id: "rye".into() })).await;
    eventually("a deleted one goes", || async { noted((3, 2)).is_empty() }).await;

    app.apply(cell(TABLES_REGISTRY, "tasks", GOOGLE_SHEET_FIELD, link())).await;
    eventually("none is left", || async { google.tab(tab_id).notes_on_cells.is_empty() }).await;
    assert!(!google.tab(tab_id).notes.iter().any(|noted| noted["metadataKey"] == HAS_NOTES));
    assert_eq!(google.shown("tasks")[1], "1.0 | Buy milk | soon", "the values stay");
}

/// Bob manages the table and may read nobody else's diary; the sheet has what he may read.
#[tokio::test]
async fn the_sheet_has_what_whoever_linked_it_may_read() {
    let linked = Linked::new().await;
    let app = &linked.app;
    linked.has_state(SheetState::UpToDate).await;
    app.apply(Payload::CreateCustomCol(CreateCustomColOp {
        id: "day".into(), title: "Day".into(), table_id: "tasks".into(), types: vec!["reference".into()], ref_table_id: "diary".into(), ..Default::default()
    })).await;
    app.apply(cell("tasks", "milk", "day", json!("monday"))).await;
    eventually("Ana's sheet names the day", || async { linked.google.shown("tasks").get(1).is_some_and(|row| row.ends_with("Monday")) }).await;

    assert!(app.apply_as(Reader::Bob, cell(TABLES_REGISTRY, "tasks", GOOGLE_SHEET_FIELD, link())).await.is_err(), "not his to link");
    app.share(TABLES_REGISTRY, "tasks", "email:bob@example.com", "admin").await;
    app.store.inner.upsert_user("bob", Some("bob@example.com")).await.unwrap();
    let as_ana = json!({ "spreadsheet_id": SHEET, "left_out_column_ids": LEFT_OUT, "linked_by": "user:ana" });
    app.apply_as(Reader::Bob, cell(TABLES_REGISTRY, "tasks", GOOGLE_SHEET_FIELD, as_ana)).await.unwrap();
    eventually("Bob's does not", || async { linked.google.shown("tasks").get(1).is_some_and(|row| row.ends_with("Private item")) }).await;

    linked.has_state(SheetState::UpToDate).await;
    let before = linked.google.shown("tasks");
    app.share(TABLES_REGISTRY, "tasks", "email:bob@example.com", "").await;
    let status = linked.has_state(SheetState::Failed).await;
    assert!(status.problem.unwrap().contains("has no access to the table any more"));
    assert_eq!(linked.google.shown("tasks"), before, "not emptied");
}

#[tokio::test]
async fn a_tab_that_is_not_the_tables_own_is_not_touched() {
    let (google, address) = FakeGoogle::start().await;
    let app = App::new().await;
    google.tabs.lock().unwrap().push((tab::tab_id_of("tasks"), FakeTab { title: "Someone's".into(), size: (10, 2), cells: vec![vec![json!("theirs")]], ..Default::default() }));
    let linked = Linked { sheets: Linked::server(&app, &address), app, google };
    linked.app.apply(cell(TABLES_REGISTRY, "tasks", GOOGLE_SHEET_FIELD, link())).await;
    assert!(linked.has_state(SheetState::Failed).await.problem.unwrap().contains("take another sheet"));
    assert_eq!(linked.google.tab(tab::tab_id_of("tasks")).cells, [[json!("theirs")]]);
}
