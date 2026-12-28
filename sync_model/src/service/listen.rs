//! One page listening to what happens: it hears what its person may see, a heartbeat, and when it has to read
//! everything again.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{broadcast, mpsc};
use tonic::Status;

use super::announce::{Announced, Hearer};
use super::events::{heartbeat_event, resync_event};
use super::request::{actor_principals, Actor};
use super::SyncBackend;
use crate::access::{Granted, Links};
use crate::proto::ServerEvent;

/// How often a page is told that it is still connected: one that hears nothing for several times this connects anew.
const HEARTBEAT_EVERY: Duration = Duration::from_secs(10);
/// How often it is looked up whether the person has access to other things now.
const LOOK_AGAIN_EVERY: Duration = Duration::from_secs(20);

pub(super) struct Listener<B: SyncBackend> {
    backend: Arc<B>,
    client_id: String,
    person: Option<String>,
    principals: Vec<String>,
    links: Links,
    /// What the person had when the page heard something last.
    granted: Option<Arc<Granted>>,
    /// Something happened while it could not be read what they have: whether they may hear of it was not known.
    missed: bool,
}

/// Until the page goes away. The first beat comes at once: the page knows it is connected.
async fn beat(page: mpsc::Sender<Result<ServerEvent, Status>>) {
    let mut heartbeat = tokio::time::interval(HEARTBEAT_EVERY);
    loop {
        heartbeat.tick().await;
        if page.send(Ok(heartbeat_event())).await.is_err() {
            return;
        }
    }
}

impl<B: SyncBackend> Listener<B> {
    pub(super) fn new(backend: Arc<B>, actor: Option<&Actor>, links: Links, client_id: String) -> Self {
        let person = actor.map(|actor| actor.user_id.clone());
        Self { backend, client_id, person, principals: actor_principals(actor), links, granted: None, missed: false }
    }

    /// Until the page goes away.
    pub(super) async fn run(self, happened: broadcast::Receiver<Arc<Announced>>, page: mpsc::Sender<Result<ServerEvent, Status>>) {
        // Side by side: what happens is told once the database says who may hear of it, and while that takes long the
        // page must not take the connection for lost.
        tokio::select! {
            _ = beat(page.clone()) => {}
            _ = self.listen(happened, page) => {}
        }
    }

    async fn listen(mut self, mut happened: broadcast::Receiver<Arc<Announced>>, page: mpsc::Sender<Result<ServerEvent, Status>>) {
        let mut look_again = tokio::time::interval(LOOK_AGAIN_EVERY);
        loop {
            let events = tokio::select! {
                biased;
                _ = page.closed() => return,
                _ = look_again.tick() => self.look_again().await,
                next = happened.recv() => match next {
                    Ok(announced) => self.hear(&announced).await,
                    Err(broadcast::error::RecvError::Lagged(missed)) => {
                        tracing::warn!("subscribe({}): {missed} events missed, it reads everything again", self.client_id);
                        vec![resync_event()]
                    }
                    Err(broadcast::error::RecvError::Closed) => return,
                },
            };
            for event in events {
                if page.send(Ok(event)).await.is_err() {
                    return;
                }
            }
        }
    }

    pub(super) async fn look_again(&mut self) -> Vec<ServerEvent> {
        let reads_again = self.granted_now().await.is_some_and(|(_, reads_again)| reads_again);
        reads_again.then(resync_event).into_iter().collect()
    }

    pub(super) async fn hear(&mut self, announced: &Announced) -> Vec<ServerEvent> {
        let Some((granted, reads_again)) = self.granted_now().await else {
            // It reads everything again once that can be read: just now, that would fail too.
            self.missed = true;
            return vec![];
        };
        let hearer = Hearer { person: self.person.as_deref(), principals: &self.principals, granted: &granted };
        reads_again.then(resync_event).into_iter().chain(announced.told_to(&hearer)).collect()
    }

    /// What the person has now, and whether the page has to read everything again: they had something else when it heard
    /// something last, or it missed something. (None: it can't be read just now.)
    async fn granted_now(&mut self) -> Option<(Arc<Granted>, bool)> {
        let now = match self.backend.granted(&self.principals, &self.links).await {
            Ok(now) => now,
            Err(error) => {
                tracing::warn!("subscribe({}): could not read what they have access to: {error:#}", self.client_id);
                return None;
            }
        };
        let before = self.granted.replace(Arc::clone(&now));
        let changed = before.is_some_and(|before| !Arc::ptr_eq(&before, &now) && now.changed_since(&before));
        Some((now, changed || std::mem::take(&mut self.missed)))
    }
}
