//! Reads: every database is asked, the first answer is given at once, and the others are compared with it in the
//! background.

use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Result};
use futures::future::BoxFuture;
use futures::stream::FuturesUnordered;
use futures::StreamExt;
use serde::Serialize;
use serde_json::Value;
use sync_model::service::Announcer;

use super::copies::{ListOf, Listed};
use super::row_pages::{self, Page};
use super::write_clock::{ReadMark, WriteClock};
use super::{Database, MultiStore};
use crate::store::access_changes::AccessChange;
use crate::store::access_memory::AccessMemory;
use crate::store::divergence_log::{item_details, item_label};
use crate::store::DatabaseStore;
use crate::types::{PagedResponse, RowQuery};

const DEFAULT_READ_TIMEOUT_SECS: u64 = 60;

/// How long a database may take: what the request says, else the environment variable `FAN_READ_TIMEOUT_SECS`, else a
/// minute.
pub(super) fn read_timeout(of_request: Option<u64>) -> Duration {
    let of_server = || std::env::var("FAN_READ_TIMEOUT_SECS").ok()?.parse().ok();
    Duration::from_secs(of_request.or_else(of_server).unwrap_or(DEFAULT_READ_TIMEOUT_SECS))
}

/// The answers of all databases, as they come.
pub(super) type Answers<T> = FuturesUnordered<BoxFuture<'static, (Database, Result<T>)>>;

impl MultiStore {
    pub(super) fn ask_all<T, Asking>(&self, method: &'static str, timeout: Duration, ask: impl Fn(Arc<dyn DatabaseStore>) -> Asking) -> Answers<T>
    where
        T: Send + 'static,
        Asking: Future<Output = Result<T>> + Send + 'static,
    {
        let asked = self.databases.iter().cloned().map(|database| {
            let asking = tokio::time::timeout(timeout, ask(Arc::clone(&database.store)));
            let answer = async move {
                let started = Instant::now();
                let answer = asking.await.unwrap_or_else(|_| Err(anyhow!("timed out after {}s", timeout.as_secs())));
                let ms = started.elapsed().as_millis();
                match &answer {
                    Ok(_) => tracing::info!("store[{}] {method} read OK in {ms}ms", database.name),
                    Err(e) => tracing::warn!("store[{}] {method} read FAILED in {ms}ms: {e}", database.name),
                }
                (database, answer)
            };
            Box::pin(answer) as BoxFuture<'static, _>
        });
        asked.collect()
    }

    /// The first answer. Everyone who may do something about it is told which databases could not give one before.
    pub(super) async fn first_of<T>(&self, method: &str, answers: &mut Answers<T>) -> Result<(Database, T)> {
        while let Some((database, answer)) = answers.next().await {
            match answer {
                Ok(answer) => return Ok((database, answer)),
                Err(e) => self.announcer.announce_store_error(method, format!("{method}: store[{}] failed: {e}", database.name)),
            }
        }
        Err(anyhow!("ALL STORES FAILED to read {method}"))
    }

    /// A small read, answered by the first database that can, in the order they are configured. The others are not asked.
    pub(super) async fn first_answer<T, Asking>(&self, method: &str, ask: impl Fn(Arc<dyn DatabaseStore>) -> Asking) -> Result<T>
    where
        Asking: Future<Output = Result<T>>,
    {
        let mut last_error = anyhow!("{method}: no stores configured");
        for database in &self.databases {
            match ask(Arc::clone(&database.store)).await {
                Ok(answer) => return Ok(answer),
                Err(e) => {
                    tracing::warn!("store[{}] {method} failed, trying the next store: {e}", database.name);
                    last_error = e;
                }
            }
        }
        Err(last_error)
    }

    /// Something one database may lack while another has it: from the first that has it. (None: no database has it. When
    /// one of them could not say, that is an error.)
    pub(super) async fn first_found<T, Asking>(&self, method: &str, ask: impl Fn(Arc<dyn DatabaseStore>) -> Asking) -> Result<Option<T>>
    where
        Asking: Future<Output = Result<Option<T>>>,
    {
        let mut unanswered = None;
        for database in &self.databases {
            match ask(Arc::clone(&database.store)).await {
                Ok(Some(found)) => return Ok(Some(found)),
                Ok(None) => {}
                Err(e) => {
                    tracing::warn!("store[{}] {method} failed: {e}", database.name);
                    unanswered = Some(e);
                }
            }
        }
        unanswered.map_or(Ok(None), Err)
    }

    /// A list. `listed` tells what each item is known by, and how to copy it into a database that lacks it.
    pub(super) async fn first_list<T, Asking>(
        &self,
        method: &'static str,
        ask: impl Fn(Arc<dyn DatabaseStore>) -> Asking,
        listed: impl Fn(&T) -> Listed + Send + Sync + 'static,
    ) -> Result<Vec<T>>
    where
        T: Serialize + Send + 'static,
        Asking: Future<Output = Result<Vec<T>>> + Send + 'static,
    {
        let comparing = self.comparing(method);
        let mut answers = self.ask_all(method, read_timeout(None), ask);
        let (database, items) = self.first_of(method, &mut answers).await?;
        if !answers.is_empty() {
            let first = ListOf::new(database, &items, &listed);
            tokio::spawn(async move {
                while let Some((database, items)) = comparing.next_answer(&mut answers).await {
                    let other = ListOf::new(database, &items, &listed);
                    let copied = first.settle_missing_in(&other, comparing.report()).await;
                    let copied_back = other.settle_missing_in(&first, comparing.report()).await;
                    if copied || copied_back {
                        // Of all lists only that of columns says where something belongs.
                        comparing.memory.forget(AccessChange::Columns);
                    }
                }
            });
        }
        Ok(items)
    }

    /// A page of a table's rows. Where the databases differ, the later edit of each cell is brought into the other.
    pub(super) async fn first_page(&self, table_id: &str, query: &RowQuery) -> Result<PagedResponse> {
        const METHOD: &str = "list_data_rows";
        let comparing = self.comparing(METHOD);
        let mut answers = self.ask_all(METHOD, read_timeout(query.read_timeout_secs), |store| {
            let (table_id, query) = (table_id.to_string(), query.clone());
            async move { store.list_data_rows(&table_id, &query).await }
        });
        let (database, page) = self.first_of(METHOD, &mut answers).await?;
        if !answers.is_empty() {
            let (first, table_id) = (Page::new(database, &page), table_id.to_string());
            tokio::spawn(async move {
                while let Some((database, page)) = comparing.next_answer(&mut answers).await {
                    let other = Page::new(database, &page);
                    comparing.memory.forget(row_pages::settle(&table_id, comparing.report(), &first, &other).await);
                }
            });
        }
        Ok(page)
    }

    /// To be made before the read.
    fn comparing(&self, method: &'static str) -> Comparing {
        Comparing {
            method,
            announcer: self.announcer.clone(),
            read_at: self.write_clock.mark(),
            write_clock: Arc::clone(&self.write_clock),
            memory: Arc::clone(&self.memory),
        }
    }
}

/// The comparison of a read's later answers with its first.
struct Comparing {
    method: &'static str,
    announcer: Announcer,
    read_at: ReadMark,
    write_clock: Arc<WriteClock>,
    memory: Arc<AccessMemory>,
}

impl Comparing {
    /// The next answer there is. A database that cannot give one (busy with a burst of requests, say) is only logged:
    /// the read is answered already, so nothing anybody sees is wrong or lost.
    async fn next_answer<T>(&self, answers: &mut Answers<T>) -> Option<(Database, T)> {
        while let Some((database, answer)) = answers.next().await {
            match answer {
                Ok(answer) => return Some((database, answer)),
                Err(e) => tracing::warn!("{}: store[{}] background check skipped (could not read): {e}", self.method, database.name),
            }
        }
        None
    }

    fn report(&self) -> Report<'_> {
        Report { method: self.method, announcer: &self.announcer, settling: self.write_clock.overlapped(self.read_at) }
    }
}

/// Objects named to users; the server's log has them all.
const NAMED_TO_USERS: usize = 3;

/// Where the findings of a comparison go: to users, and as errors into the server's log; or, while a write is on its way,
/// only into the log, as information: the databases may just not have caught up yet. (Repairs are done either way: they
/// write nothing that is there already.)
#[derive(Clone, Copy)]
pub(super) struct Report<'a> {
    pub method: &'static str,
    announcer: &'a Announcer,
    pub settling: bool,
}

impl Report<'_> {
    pub(super) fn tell(&self, headline: &str, details: &str, to_users: &str) {
        if self.settling {
            tracing::info!("{headline} while a write was on its way (stores catching up; not reported to users):{details}");
        } else {
            tracing::error!("{headline}:{details}");
            self.announcer.announce_store_error(self.method, to_users);
        }
    }

    /// Objects one database has and another lacks (key, object): logged with everything they hold; users are told how many
    /// there are, and the names of a few.
    pub(super) fn missing(&self, noun: &str, present_in: &str, missing_from: &str, items: &[(String, Value)]) {
        let headline =
            format!("DATA DIVERGENCE [{}]: {} {noun}(s) in store[{present_in}] but missing from store[{missing_from}]", self.method, items.len());
        let named: Vec<String> = items.iter().take(NAMED_TO_USERS).map(|(key, item)| item_label(item, key)).collect();
        let more = items.len().saturating_sub(named.len());
        let rest = if more > 0 { format!(" and {more} more (see server log)") } else { String::new() };
        self.tell(&headline, &item_details(items), &format!("{headline}, e.g. {}{rest}", named.join(", ")));
    }
}
