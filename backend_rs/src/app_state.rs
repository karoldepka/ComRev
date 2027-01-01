//! What every request has at hand. The store itself is out of its reach: what someone reads goes through `Reading`, what
//! they change through `apply`, and both ask who they are and what they were given.

use std::sync::Arc;

use anyhow::{Context, Result};
use serde_json::Value;
use sync_model::access::{AccessLevel, Accesses, Links, TABLES_REGISTRY};
use sync_model::permissions::{asked, needs_of_import, refusal_of};
use sync_model::proto::{client_op::Payload, ClientOp};
use sync_model::service::{actor_principals, current_actor, refused, Announcer, SyncService};

use crate::file::StoredFile;
use crate::google_sheets::GoogleSheets;
use crate::own_tables::ensure_own_tables;
use crate::ownership::{SetupCode, TakeOver};
use crate::reading::Reading;
use crate::store::pg::write_hlc;
use crate::store::DataStore;
use crate::sync_backend::Backend;
use crate::write_errors;

#[derive(Clone)]
pub struct AppState {
    store: Arc<dyn DataStore>,
    sync: SyncService<Backend>,
    setup_code: Option<SetupCode>,
    google_sheets: GoogleSheets,
}

impl AppState {
    /// `announcer`: tells every page what happened (the store too, of its problems).
    pub fn new(store: Arc<dyn DataStore>, announcer: Announcer) -> Self {
        let sync = SyncService::new(Backend::new(Arc::clone(&store), announcer));
        Self { store, sync, setup_code: None, google_sheets: GoogleSheets::default() }
    }

    /// Whoever has this code may own the app, as long as nobody does.
    pub fn with_setup_code(self, code: SetupCode) -> Self {
        Self { setup_code: Some(code), ..self }
    }

    /// Writes tables into Google Sheets.
    pub fn with_google_sheets(self, google_sheets: GoogleSheets) -> Self {
        Self { google_sheets, ..self }
    }

    /// The same operations over gRPC.
    pub fn sync_service(&self) -> SyncService<Backend> {
        self.sync.clone()
    }

    /// What the current actor may read.
    pub async fn reading(&self) -> Result<Reading> {
        Reading::new(Arc::clone(&self.store)).await
    }

    /// The same, asked about these tables and nodes: naming them shows the link to them.
    pub async fn reading_of(&self, ids: &[&str]) -> Result<Reading> {
        Reading::of(Arc::clone(&self.store), ids).await
    }

    /// Refuses whoever has less than this level on anything at all.
    pub async fn needs_somewhere(&self, level: AccessLevel) -> Result<()> {
        self.reading().await?.needs_somewhere(level)
    }

    /// Applies an operation as the current actor, announced like one from a page. Returns its answer (JSON).
    pub async fn apply(&self, payload: Payload) -> Result<Vec<u8>> {
        let (sync, actor) = (self.sync.clone(), current_actor());
        let operation = ClientOp { payload: Some(payload), ..Default::default() };
        // In a task of its own: to its end also when nobody waits for the answer any more.
        let applying = tokio::spawn(write_errors::noted_during(async move { sync.apply_here(actor, operation).await }));
        let (answer, refused_by_single_databases) = applying.await.context("it was cut short")?;
        refused_by_single_databases.iter().for_each(|error| write_errors::push(error));
        answer
    }

    /// `apply`, for an operation that answers with the thing as it is stored now.
    pub async fn apply_and_read<Answer: serde::de::DeserializeOwned>(&self, payload: Payload) -> Result<Answer> {
        let answer = self.apply(payload).await?;
        serde_json::from_slice(&answer).context("the answer of an operation could not be read")
    }

    /// Writes many rows into a table at once. Checked like single ones, but told as one change of the table. Returns how
    /// many were written.
    pub async fn import_rows(&self, table_id: &str, rows: Vec<Value>) -> Result<usize> {
        let actor = current_actor();
        let granted = self.store.granted(&actor_principals(actor.as_ref()), &Links::Any).await?;
        let needs = needs_of_import(table_id, &ids_of_import(&rows), &granted.sharing).map_err(refused)?;
        let places = self.store.places(&asked(&needs, &[])).await?;
        if let Some(reason) = refusal_of(&needs, &Accesses::new(&granted, &places), actor.is_some()) {
            return Err(refused(reason));
        }
        let written = self.store.upsert_rows_batch(table_id, &rows).await?;
        self.sync.announce_changed_table(table_id);
        Ok(written)
    }

    /// How a table gets into its Google Sheet: for who may edit the table. (Linking it is an operation like any other
    /// change.)
    pub async fn google_sheets_of(&self, table_id: &str) -> Result<&GoogleSheets> {
        self.reading_of(&[table_id]).await?.needs_to_edit(table_id, None).await?;
        Ok(&self.google_sheets)
    }

    // ── Files ─────────────────────────────────────────────────────────────────

    /// (Asked for by `needs_somewhere` before the content is taken in.)
    pub async fn put_file(&self, file: &StoredFile) -> Result<()> {
        self.store.put_file(file).await
    }

    /// Whoever knows a file's id may read it: the id can't be guessed, and is only in cells they could read.
    pub async fn file(&self, id: &str) -> Result<Option<StoredFile>> {
        self.store.get_file(id).await
    }

    // ── Owning everything ─────────────────────────────────────────────────────

    /// The current actor becomes the owner of all that nobody owns; it is closed to others, but for `open_ids`. Returns
    /// how many tables, classes and nodes that are.
    pub async fn take_over(&self, code: &str, open_ids: Vec<String>) -> Result<u64> {
        let Some(actor) = current_actor() else { return Err(refused("sign in first: what is taken over belongs to an account")) };
        if !self.setup_code.as_ref().is_some_and(|setup| setup.is(code)) {
            return Err(refused("this link is not the one this server made"));
        }
        let granted = self.store.granted(&actor.principals(), &Links::Any).await?;
        let has_owner = granted.sharing.table(TABLES_REGISTRY).is_some_and(|registry| registry.grants.values().any(|given| given.level() == AccessLevel::Owner));
        if has_owner {
            return Err(refused("the app has an owner already: this link was used"));
        }
        let owned = self.store.take_over_unowned(&TakeOver { user_id: actor.user_id, open_ids, hlc: write_hlc() }).await?;
        tracing::warn!("the app has an owner now, who owns {owned} tables, classes and nodes that nobody owned");
        Ok(owned)
    }

    // ── Deleting everything ───────────────────────────────────────────────────

    /// For good: only for whoever owns the app.
    pub async fn nuke_user_data(&self) -> Result<()> {
        self.needs_to_own_the_app().await?;
        self.store.nuke_user_data().await?;
        ensure_own_tables(&*self.store).await
    }

    pub async fn nuke_db(&self) -> Result<()> {
        self.needs_to_own_the_app().await?;
        self.store.nuke_db().await?;
        ensure_own_tables(&*self.store).await
    }

    async fn needs_to_own_the_app(&self) -> Result<()> {
        let granted = self.store.granted(&actor_principals(current_actor().as_ref()), &Links::Any).await?;
        if granted.table_access(TABLES_REGISTRY).level() == AccessLevel::Owner {
            return Ok(());
        }
        Err(refused(
            "only the owner of the whole app may delete everything (on the server itself: the options --NUKE-USER-DATA and --NUKE__ALL_DB)",
        ))
    }
}

/// The ids of the rows of an import, as the store tells them apart: by `id`, else by `github_id`.
fn ids_of_import(rows: &[Value]) -> Vec<String> {
    let text = |value: &Value| match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    };
    let id_of = |row: &Value| row.get("id").and_then(text).or_else(|| row.get("github_id").and_then(text));
    rows.iter().filter_map(id_of).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rows_of_an_import_are_known_by_their_id_or_their_github_id() {
        let rows = [json!({ "id": "a", "github_id": 7 }), json!({ "id": null, "github_id": 7 }), json!({ "github_id": "x" }), json!({ "full_name": "no id" })];
        assert_eq!(ids_of_import(&rows), ["a", "7", "x"]);
    }
}
