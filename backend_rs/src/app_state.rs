//! What every request has at hand. The store itself is out of its reach: what someone reads goes through `Reading`, what
//! they change through `apply`, and both ask who they are and what they were given.

use std::sync::Arc;

use anyhow::{Context, Result};
use serde_json::Value;
use sync_model::access::{AccessLevel, Accesses, TABLES_REGISTRY};
use sync_model::permissions::{asked, needs_of_import, refusal_of};
use sync_model::proto::{client_op::Payload, ClientOp};
use sync_model::service::{actor_principals, current_actor, refused, Announcer, SyncService};

use crate::file::StoredFile;
use crate::reading::Reading;
use crate::store::DataStore;
use crate::sync_backend::Backend;
use crate::write_errors;

#[derive(Clone)]
pub struct AppState {
    store: Arc<dyn DataStore>,
    sync: SyncService<Backend>,
}

impl AppState {
    /// `announcer`: tells every page what happened (the store too, of its problems).
    pub fn new(store: Arc<dyn DataStore>, announcer: Announcer) -> Self {
        let sync = SyncService::new(Backend::new(Arc::clone(&store), announcer));
        Self { store, sync }
    }

    /// The same operations over gRPC.
    pub fn sync_service(&self) -> SyncService<Backend> {
        self.sync.clone()
    }

    /// What the current actor may read.
    pub async fn reading(&self) -> Result<Reading> {
        Reading::new(Arc::clone(&self.store)).await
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
        let granted = self.store.granted(&actor_principals(actor.as_ref())).await?;
        let needs = needs_of_import(table_id, &ids_of_import(&rows), &granted.sharing).map_err(refused)?;
        let places = self.store.places(&asked(&needs, &[])).await?;
        if let Some(reason) = refusal_of(&needs, &Accesses::new(&granted, &places), actor.is_some()) {
            return Err(refused(reason));
        }
        let written = self.store.upsert_rows_batch(table_id, &rows).await?;
        self.sync.announce_changed_table(table_id);
        Ok(written)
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

    // ── Deleting everything ───────────────────────────────────────────────────

    /// For good: only for whoever owns the app.
    pub async fn nuke_user_data(&self) -> Result<()> {
        self.needs_to_own_the_app().await?;
        self.store.nuke_user_data().await
    }

    pub async fn nuke_db(&self) -> Result<()> {
        self.needs_to_own_the_app().await?;
        self.store.nuke_db().await
    }

    async fn needs_to_own_the_app(&self) -> Result<()> {
        let granted = self.store.granted(&actor_principals(current_actor().as_ref())).await?;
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
