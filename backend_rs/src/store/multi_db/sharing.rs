//! Who may do what, put together from all databases: one that missed a change must neither give what was taken away, nor
//! take away what was given.
//!
//! What was read is remembered (`access_memory`) until a write changes it. So only one server may write into these
//! databases.
//!
//! A database that cannot answer is only logged here, not announced: a page that hears of a problem asks again, which
//! would fail again.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use futures::StreamExt;
use serde_json::json;
use sync_model::access::{Access, Granted, Links, Places};
use sync_model::permissions::Asked;
use tokio::time::{timeout_at, Instant};

use super::reads::{read_timeout, Answers};
use super::{Database, MultiStore};
use crate::ownership::TakeOver;
use crate::store::access::{Combined, Grant, SharingState, SharingStore};
use crate::store::access_changes::AccessChange;
use crate::store::access_memory::AccessMemory;
use crate::store::DatabaseStore;

/// How long the other databases are waited for once one has answered; what they say later is still taken into account.
const PATIENCE: Duration = Duration::from_secs(2);
/// The same while they agree, as they do unless one missed a change.
const PATIENCE_WHILE_THEY_AGREE: Duration = Duration::from_millis(300);
/// Where things are is asked with every operation: a database that takes longer is left out.
const PLACES_TIMEOUT: Duration = Duration::from_secs(5);

#[async_trait]
impl SharingStore for MultiStore {
    async fn sharing_state(&self) -> Result<SharingState> {
        self.together("sharing_state", |store| async move { store.sharing_state().await }).await
    }

    async fn node_grants_of(&self, principals: &[String]) -> Result<Vec<Grant>> {
        self.together("node_grants_of", |store| {
            let principals = principals.to_vec();
            async move { store.node_grants_of(&principals).await }
        })
        .await
    }

    async fn classes_under(&self, node_ids: &[String]) -> Result<HashSet<String>> {
        self.first_answer("classes_under", |store| async move { store.classes_under(node_ids).await }).await
    }

    /// The first answer that lacks nothing; what one database lacks, another one may have.
    async fn stored_places(&self, asked: &Asked) -> Result<Places> {
        let mut answers = self.ask_all("stored_places", PLACES_TIMEOUT, |store| {
            let asked = asked.clone();
            async move { store.stored_places(&asked).await }
        });
        let mut found = Places::default();
        let mut failed = None;
        while let Some((database, answer)) = answers.next().await {
            match answer {
                Ok(places) => add_unknown(&mut found, places),
                Err(e) => {
                    failed = Some(e.context(format!("store[{}] could not tell where something is", database.name)));
                    continue;
                }
            }
            if lacks_nothing(&found, asked) {
                return Ok(found);
            }
        }
        // That something is nowhere is only sure when every database said so.
        failed.map_or(Ok(found), Err)
    }

    async fn grants_on(&self, ids: &[String]) -> Result<Vec<Grant>> {
        self.together("grants_on", |store| {
            let ids = ids.to_vec();
            async move { store.grants_on(&ids).await }
        })
        .await
    }

    async fn set_node_grant(&self, table_id: &str, row_id: &str, principal: &str, wanted: Access, hlc: &str) -> Result<Grant> {
        let payload = json!({
            "table_id": table_id, "row_id": row_id, "principal": principal,
            "level": wanted.level(), "share_up_to": wanted.share_up_to(), "hlc": hlc,
        });
        self.write("node_grant.set", payload, |store| store.set_node_grant(table_id, row_id, principal, wanted, hlc)).await
    }

    async fn take_over_unowned(&self, taking: &TakeOver) -> Result<u64> {
        self.write("ownership.take_over", serde_json::to_value(taking)?, |store| store.take_over_unowned(taking)).await
    }

    async fn granted(&self, principals: &[String], links: &Links) -> Result<Arc<Granted>> {
        self.memory.granted(self, principals, links).await
    }

    async fn places(&self, asked: &Asked) -> Result<Places> {
        self.memory.places(self, asked).await
    }
}

// ── Where things are ──────────────────────────────────────────────────────────

/// Adds what is not known yet. (What two databases both have, the first one's answer stands for.)
fn add_unknown(known: &mut Places, more: Places) {
    fn add<Item>(known: &mut HashMap<String, Item>, more: HashMap<String, Item>) {
        for (id, item) in more {
            known.entry(id).or_insert(item);
        }
    }
    add(&mut known.nodes, more.nodes);
    add(&mut known.column_owners, more.column_owners);
    add(&mut known.parents_of_new, more.parents_of_new);
    known.used_class_ids.extend(more.used_class_ids);
    let nodes = &known.nodes;
    known.parents_of_new.retain(|id, _| !nodes.contains_key(id));
}

/// Whether everything that was asked for is there (a new node need not be), with everything above it.
fn lacks_nothing(places: &Places, asked: &Asked) -> bool {
    let above = places.nodes.values().flat_map(|place| &place.parent_ids).chain(places.parents_of_new.values().flatten());
    let is_known = |id: &String| places.nodes.contains_key(id) || places.parents_of_new.contains_key(id);
    asked.node_ids.iter().all(|id| places.nodes.contains_key(id))
        && asked.column_ids.iter().all(|id| places.column_owners.contains_key(id))
        && above.into_iter().all(is_known)
}

// ── Who was given what ────────────────────────────────────────────────────────

impl MultiStore {
    /// What the databases say together: all that answer within a while of the first one.
    async fn together<T, Asking>(&self, method: &'static str, ask: impl Fn(Arc<dyn DatabaseStore>) -> Asking) -> Result<T>
    where
        T: Combined + Clone + Send + Sync + 'static,
        Asking: Future<Output = Result<T>> + Send + 'static,
    {
        let patience = if self.agreed.on(method) { PATIENCE_WHILE_THEY_AGREE } else { PATIENCE };
        let mut answers = self.ask_all(method, read_timeout(None), ask);
        let mut said = Said::default();
        while said.of.is_empty() {
            let Some(answer) = answers.next().await else { return Err(anyhow!("no database could tell {method}")) };
            said.add(answer);
        }
        let until = Instant::now() + patience;
        while let Ok(Some(answer)) = timeout_at(until, answers.next()).await {
            said.add(answer);
        }
        let given = said.together();
        let settling = Settling { method, given: given.clone(), memory: Arc::clone(&self.memory), agreed: self.agreed.clone() };
        tokio::spawn(settling.finish(said, answers));
        Ok(given)
    }
}

/// The questions of who may do what that the databases gave the same answer to when they were asked last.
#[derive(Clone, Default)]
pub(super) struct Agreed(Arc<Mutex<HashSet<&'static str>>>);

impl Agreed {
    fn on(&self, method: &'static str) -> bool {
        self.methods().contains(method)
    }

    fn note(&self, method: &'static str, is_agreed: bool) {
        if is_agreed {
            self.methods().insert(method);
        } else {
            self.methods().remove(method);
        }
    }

    fn methods(&self) -> MutexGuard<'_, HashSet<&'static str>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// What each database said so far.
struct Said<T> {
    of: Vec<(Database, T)>,
    /// One could not answer.
    is_silent: bool,
}

impl<T> Default for Said<T> {
    fn default() -> Self {
        Self { of: Vec::new(), is_silent: false }
    }
}

impl<T: Combined + Clone> Said<T> {
    fn add(&mut self, (database, answer): (Database, Result<T>)) {
        match answer {
            Ok(answer) => self.of.push((database, answer)),
            // (Logged where it was asked.)
            Err(_) => self.is_silent = true,
        }
        // Whoever answers first, together they say the same.
        self.of.sort_by_key(|(database, _)| database.place);
    }

    /// (There is at least one.)
    fn together(&self) -> T {
        let answers = self.of.iter().map(|(_, answer)| answer.clone());
        answers.reduce(T::merged_with).expect("a database answered")
    }

    fn agree(&self) -> bool {
        !self.is_silent && self.of.windows(2).all(|two| two[0].1.gives_the_same(&two[1].1))
    }
}

/// What is left to do once an answer was given.
struct Settling<T> {
    method: &'static str,
    given: T,
    memory: Arc<AccessMemory>,
    agreed: Agreed,
}

impl<T: Combined + Clone> Settling<T> {
    /// Hears the rest out, corrects what was given if it has to be, and gives every database the grants it lacks.
    async fn finish(self, mut said: Said<T>, mut answers: Answers<T>) {
        while let Some(answer) = answers.next().await {
            said.add(answer);
        }
        let method = self.method;
        self.agreed.note(method, said.agree());
        let together = said.together();
        if !together.gives_the_same(&self.given) {
            tracing::warn!("{method}: a database that answered late knows more, so who may do what is read again");
            self.memory.forget(AccessChange::Everything);
        }
        for (Database { name, store, .. }, answer) in &said.of {
            let missing = together.grants_missing_in(answer);
            if missing.is_empty() {
                continue;
            }
            match store.copy_grants(&missing).await {
                // It has them, but lacks the classes they are on: so it did not tell them.
                Ok(0) => tracing::debug!("{method}: {} grant(s) are on classes that store[{name}] does not know", missing.len()),
                Ok(copied) => tracing::warn!("REPAIR [{method}]: {copied} grant(s) that store[{name}] had missed copied into it"),
                Err(e) => tracing::error!("REPAIR [{method}]: {} grant(s) that store[{name}] lacks could not be copied into it: {e:#}", missing.len()),
            }
        }
    }
}
