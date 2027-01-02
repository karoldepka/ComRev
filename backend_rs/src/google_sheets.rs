//! Tables kept in Google Sheets, one way: what changes here is written there (docs/google-sheets.md).
//!
//! Which sheet is a setting of the table (`SheetLink`). `GoogleSheets` hears of every change, as the pages do, and a moment
//! later writes the tables it may be about (`writing`): the table as whoever linked it reads it, made into a grid (`grid`),
//! compared with what is in the table's own tab (`tab`), and only what differs is sent (`changes`).

mod account;
mod cell;
mod changes;
mod client;
mod grid;
mod link;
mod notes;
mod plan;
mod problem;
mod relevant;
mod tab;
#[cfg(test)]
mod tests;
mod words;
mod writing;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use sync_model::permissions::GOOGLE_SHEET_FIELD;
use sync_model::proto::ServerEvent;
use sync_model::service::{Announced, Announcer};
use tokio::sync::broadcast::{error::RecvError, Receiver};
use tokio::sync::Notify;
use tokio::time::Instant;

use crate::store::DataStore;
use account::Account;
use client::SheetsClient;
use plan::{Pace, Plan};
use problem::Problem;
use relevant::{may_change, table_set_up, Shown};
use writing::{write_table, Written};

pub use link::SheetLink;

/// What may pass is told on the pages when it failed this often in a row: a short trouble of Google's is not worth it.
const FAILURES_UNTIL_TOLD: u32 = 5;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SheetState {
    /// There are changes to write.
    #[default]
    Waiting,
    Writing,
    UpToDate,
    Failed,
}

/// How a table in a Google Sheet stands.
#[derive(Debug, Clone, Default, Serialize)]
pub struct SheetStatus {
    pub state: SheetState,
    /// When the sheet was the same as the table last.
    pub when_written: Option<DateTime<Utc>>,
    pub row_count: Option<usize>,
    /// Opens the table's tab.
    pub address: Option<String>,
    /// Calculated columns, by name: only the app works them out.
    pub left_out: Vec<String>,
    pub problem: Option<String>,
    pub when_tried_again: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
pub struct SheetAnswer {
    /// The email to share a sheet with. None: this server has no Google account, so it writes no sheets.
    pub account: Option<String>,
    /// None: the table is in no sheet, as far as this server has heard.
    pub status: Option<SheetStatus>,
}

/// Its clones are the same.
#[derive(Clone, Default)]
pub struct GoogleSheets {
    /// None: this server has no Google account.
    writer: Option<Arc<Writer>>,
}

struct Writer {
    store: Arc<dyn DataStore>,
    client: SheetsClient,
    announcer: Announcer,
    pace: Pace,
    /// The tables that are in a sheet, by id.
    tables: Mutex<HashMap<String, TableInSheet>>,
    planned: Notify,
}

#[derive(Default)]
struct TableInSheet {
    plan: Plan,
    status: SheetStatus,
    /// None: not written yet.
    shown: Option<Shown>,
    /// The problem was told on the pages: once, until it is over.
    is_told: bool,
}

impl GoogleSheets {
    pub fn from_env(store: &Arc<dyn DataStore>, announcer: &Announcer) -> Self {
        let client = Account::from_env().and_then(|account| account.map(SheetsClient::new).transpose());
        match client {
            Ok(Some(client)) => {
                tracing::info!("tables can be kept in Google Sheets that are shared with {}", client.account.email);
                Self::new(store, announcer, client, Pace::default())
            }
            Ok(None) => {
                tracing::info!("no Google account is set up: tables are not written into Google Sheets (docs/google-sheets.md)");
                Self::default()
            }
            Err(error) => {
                tracing::error!("tables are not written into Google Sheets: {error:#}");
                Self::default()
            }
        }
    }

    fn new(store: &Arc<dyn DataStore>, announcer: &Announcer, client: SheetsClient, pace: Pace) -> Self {
        let writer = Writer { store: Arc::clone(store), client, announcer: announcer.clone(), pace, tables: Mutex::default(), planned: Notify::new() };
        Self { writer: Some(Arc::new(writer)) }
    }

    /// Hears of changes and writes them, as long as the server runs.
    pub fn start(&self) {
        let Some(writer) = &self.writer else { return };
        // Listening first: what changes while the tables are looked up is heard.
        let happened = writer.announcer.listen();
        tokio::spawn(Arc::clone(writer).hear(happened));
        tokio::spawn(Arc::clone(writer).write_when_due());
    }

    pub fn answer(&self, table_id: &str) -> SheetAnswer {
        let Some(writer) = &self.writer else { return SheetAnswer { account: None, status: None } };
        let status = writer.tables().get(table_id).map(|table| table.status.clone());
        SheetAnswer { account: Some(writer.client.account.email.clone()), status }
    }

    pub fn write_soon(&self, table_id: &str) {
        if let Some(writer) = &self.writer {
            writer.plan_at_once(table_id);
        }
    }
}

impl Writer {
    fn tables(&self) -> MutexGuard<'_, HashMap<String, TableInSheet>> {
        // (Each change of the map is complete by itself, so one cut short leaves nothing half done.)
        self.tables.lock().unwrap_or_else(PoisonError::into_inner)
    }

    // ── Hearing ───────────────────────────────────────────────────────────────

    async fn hear(self: Arc<Self>, mut happened: Receiver<Arc<Announced>>) {
        self.plan_linked_tables().await;
        loop {
            match happened.recv().await {
                Ok(announced) => self.heard(&announced.event),
                Err(RecvError::Lagged(missed)) => {
                    tracing::warn!("Google Sheets: {missed} events missed, every linked table is compared again");
                    self.plan_linked_tables().await;
                }
                Err(RecvError::Closed) => return,
            }
        }
    }

    fn heard(&self, event: &ServerEvent) {
        if let Some(table_id) = table_set_up(event) {
            self.plan_at_once(table_id);
        }
        let now = Instant::now();
        let mut is_planned = false;
        for (table_id, table) in self.tables().iter_mut() {
            if may_change(event, table_id, table.shown.as_ref()) {
                table.plan.changed(now, self.pace);
                if table.status.state == SheetState::UpToDate {
                    table.status.state = SheetState::Waiting;
                }
                is_planned = true;
            }
        }
        if is_planned {
            self.planned.notify_one();
        }
    }

    /// Whether the table is in a sheet is looked up when it is written: one that is in none is forgotten again.
    fn plan_at_once(&self, table_id: &str) {
        self.tables().entry(table_id.to_string()).or_default().plan.at_once(Instant::now());
        self.planned.notify_one();
    }

    /// At the start, and after events were missed: all of them may have changed.
    async fn plan_linked_tables(&self) {
        let mut pause = Duration::from_secs(5);
        let tables = loop {
            match self.store.list_tables().await {
                Ok(tables) => break tables,
                Err(error) => {
                    tracing::error!("Google Sheets: the tables could not be listed, trying again in {pause:?}: {error:#}");
                    tokio::time::sleep(pause).await;
                    pause = (pause * 2).min(Duration::from_secs(300));
                }
            }
        };
        let is_linked = |options: &Option<Value>| options.as_ref().is_some_and(|options| options[GOOGLE_SHEET_FIELD].is_object());
        tables.iter().filter(|table| is_linked(&table.view_options)).for_each(|table| self.plan_at_once(&table.id));
    }

    // ── Writing ───────────────────────────────────────────────────────────────

    async fn write_when_due(self: Arc<Self>) {
        loop {
            let next = self.tables().iter().filter_map(|(id, table)| Some((table.plan.due()?, id.clone()))).min();
            let Some((due, table_id)) = next else {
                self.planned.notified().await;
                continue;
            };
            tokio::select! {
                // (Another one may be due sooner now.)
                _ = self.planned.notified() => {}
                _ = tokio::time::sleep_until(due) => self.write(&table_id).await,
            }
        }
    }

    async fn write(&self, table_id: &str) {
        let started = Instant::now();
        if let Some(table) = self.tables().get_mut(table_id) {
            table.plan.started();
            table.status.state = SheetState::Writing;
        }
        // A mistake in this program about one table must not end the writing of all.
        let (store, writing) = (Arc::clone(&self.store), table_id.to_string());
        let written = futures::FutureExt::catch_unwind(std::panic::AssertUnwindSafe(write_table(&store, &self.client, &writing))).await;
        match written.unwrap_or_else(|_| Err(Problem::lasting("the server has a mistake in it: see its log"))) {
            Ok(Some(written)) => {
                tracing::info!("table {table_id} is in its Google Sheet: {} rows, {} changes, in {:?}", written.row_count, written.changes, started.elapsed());
                self.succeeded(table_id, written);
            }
            Ok(None) => self.unlinked(table_id),
            Err(problem) => self.failed(table_id, problem),
        }
    }

    fn succeeded(&self, table_id: &str, written: Written) {
        let mut tables = self.tables();
        let Some(table) = tables.get_mut(table_id) else { return };
        table.plan.succeeded();
        table.status = SheetStatus {
            state: if table.plan.due().is_some() { SheetState::Waiting } else { SheetState::UpToDate },
            when_written: Some(Utc::now()),
            row_count: Some(written.row_count),
            address: Some(written.address),
            left_out: written.left_out,
            problem: None,
            when_tried_again: None,
        };
        table.shown = Some(written.shown);
        table.is_told = false;
    }

    /// (Unless it was linked again meanwhile.)
    fn unlinked(&self, table_id: &str) {
        self.tables().retain(|id, table| id != table_id || table.plan.due().is_some());
    }

    fn failed(&self, table_id: &str, problem: Problem) {
        let mut tables = self.tables();
        let Some(table) = tables.get_mut(table_id) else { return };
        let pause = table.plan.failed(Instant::now(), problem.may_pass);
        tracing::warn!("table {table_id} could not be written into its Google Sheet, trying again in {pause:?}: {}", problem.words);
        table.status.state = SheetState::Failed;
        table.status.when_tried_again = Some(Utc::now() + pause);
        let is_worth_telling = !problem.may_pass || table.plan.failures() >= FAILURES_UNTIL_TOLD;
        if is_worth_telling && !std::mem::replace(&mut table.is_told, true) {
            self.tell(table_id, &problem.words);
        }
        table.status.problem = Some(problem.words);
    }

    /// On the pages of those who may edit the table.
    fn tell(&self, table_id: &str, problem: &str) {
        self.announcer.announce_problem_of_table(table_id, GOOGLE_SHEET_FIELD, format!("A table is not written into its Google Sheet: {problem}"));
    }
}
