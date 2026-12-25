//! The gRPC service of syncing (feature `server`): operations come in, are checked, applied and announced to every page
//! that may hear of them.
//!
//! `SyncBackend` keeps it free of any concrete database: `backend_rs` implements it. Who sent a request and which edit
//! it is are in `request`, whether they may do it in `authorize`, what it does in `dispatch`, who hears of it in
//! `announce`, and a listening page in `listen`.

mod announce;
mod applied;
mod authorize;
mod dispatch;
mod events;
mod listen;
mod request;
#[cfg(test)]
mod tests;

use std::pin::Pin;
use std::sync::Arc;

use async_trait::async_trait;
use futures_core::Stream;
use tonic::{Request, Response, Status};

use crate::access::{AccessLevel, Accesses, Granted, Links, Places, LINKS_HEADER};
use crate::permissions::{asked, Asked, StoredGrant, Subject};
use crate::proto::{
    client_op::Payload as OpPayload,
    sync_server::{Sync as SyncGrpc, SyncServer},
    *,
};

pub use announce::{Announced, Announcer, Audience, Hearer};
pub use request::{
    actor_principals, current_actor, current_edit_clock, next_edit_log_id, refused, shown_links, with_actor, with_edit, with_links, Actor, Refused,
};

// ── The store behind it ───────────────────────────────────────────────────────

/// What a cell write did (see SyncBackend::patch_cell); the values are JSON.
#[derive(Debug, Clone, PartialEq)]
pub enum CellWriteResult {
    /// Stored as sent.
    Written,
    /// The cell was edited meanwhile elsewhere: both edits merged into this.
    Merged(String),
    /// An older edit than the one stored: not written; the stored value.
    NotApplied(String),
    /// Two edits that cannot both stand (see conflict.rs): the cell shows `value`; `values`, all of them, are in
    /// the row's cell `field`, until someone chooses.
    Conflict { value: String, field: String, values: String, field_hlc: String },
}

/// What the service needs of an application's store. All methods take and return proto types: no domain model here.
#[async_trait]
pub trait SyncBackend: Send + std::marker::Sync + 'static {
    // ── Reads: what the current actor may see ─────────────────────────────────
    async fn list_flags(&self) -> anyhow::Result<Vec<Flag>>;
    async fn list_remarks(&self) -> anyhow::Result<Vec<Remark>>;
    async fn list_hidden_rows(&self) -> anyhow::Result<Vec<HiddenRow>>;
    async fn list_hidden_columns(&self) -> anyhow::Result<Vec<HiddenCol>>;
    async fn list_custom_columns(&self, table_id: &str) -> anyhow::Result<Vec<CustomCol>>;
    async fn list_repos(&self, req: ListReposRequest) -> anyhow::Result<PagedRepos>;

    // ── Writes (checked before) ───────────────────────────────────────────────
    async fn upsert_flag(&self, id: &str, key: &str, color: &str) -> anyhow::Result<Flag>;
    async fn delete_flag(&self, key: &str) -> anyhow::Result<()>;
    async fn upsert_remark(&self, op: UpsertRemarkOp) -> anyhow::Result<Remark>;
    async fn delete_remark(&self, id: &str) -> anyhow::Result<()>;
    async fn add_hidden_row(&self, id: &str, row_id: &str) -> anyhow::Result<HiddenRow>;
    async fn remove_hidden_row(&self, row_id: &str) -> anyhow::Result<()>;
    async fn add_hidden_col(&self, id: &str, column_id: &str) -> anyhow::Result<HiddenCol>;
    async fn remove_hidden_col(&self, column_id: &str) -> anyhow::Result<()>;
    async fn create_custom_col(
        &self,
        table_id: &str,
        id: &str,
        op: CreateCustomColOp,
    ) -> anyhow::Result<CustomCol>;
    async fn delete_custom_col(&self, id: &str) -> anyhow::Result<()>;
    async fn create_row_class(&self, op: CreateRowClassOp) -> anyhow::Result<RowClass>;
    async fn delete_row_class(&self, table_id: &str, id: &str) -> anyhow::Result<()>;
    async fn set_many_to_many(&self, op: SetManyToManyOp) -> anyhow::Result<ManyToManyValue>;
    /// Create a row (idempotent); returns the stored row as JSON.
    async fn create_row(&self, op: CreateRowOp) -> anyhow::Result<serde_json::Value>;
    async fn delete_row(&self, table_id: &str, row_id: &str) -> anyhow::Result<()>;
    /// Place a row in the manual order; returns its new position key.
    async fn place_row(&self, op: PlaceRowOp) -> anyhow::Result<String>;
    /// Undo a soft delete; returns the restored row as JSON.
    async fn restore_row(&self, table_id: &str, row_id: &str) -> anyhow::Result<serde_json::Value>;
    /// The row was opened (or worked in) at `when`: its when_last_touched becomes that time unless a later one is
    /// stored. Returns the stored time (empty: no such node).
    async fn touch_row(&self, table_id: &str, row_id: &str, when: &str) -> anyhow::Result<String>;
    /// Writes one cell unless a later edit of it (by `hlc`) is stored already; with a base (the value the edit
    /// started from) a text cell edited meanwhile elsewhere gets both edits merged.
    async fn patch_cell(&self, op: PatchCellOp, hlc: &str) -> anyhow::Result<CellWriteResult>;
    /// Moves an item between lists (see MoveRelationItemOp). Returns whether it applied (false: a later move
    /// of the item was applied already) and the resulting lists it touched (to correct every screen).
    async fn move_relation_item(&self, op: MoveRelationItemOp, hlc: &str) -> anyhow::Result<(bool, Vec<ManyToManyValue>)>;
    async fn set_matrix_cell(&self, op: SetMatrixCellOp) -> anyhow::Result<()>;
    /// Place / remove one item of an ordered relation list; return the resulting list.
    async fn place_relation_item(&self, op: PlaceRelationItemOp) -> anyhow::Result<ManyToManyValue>;
    async fn remove_relation_item(&self, op: RemoveRelationItemOp) -> anyhow::Result<ManyToManyValue>;

    // ── Sharing ───────────────────────────────────────────────────────────────
    /// Everything `principals` were given, and whoever has these links. Asked for with every operation and every event:
    /// kept in memory by the backend until something about sharing changes.
    async fn granted(&self, principals: &[String], links: &Links) -> anyhow::Result<Arc<Granted>>;
    /// Where these nodes and columns belong, deleted ones too. Kept in memory likewise.
    async fn places(&self, asked: &Asked) -> anyhow::Result<Arc<Places>>;
    /// The remark as it is stored, whoever may read it.
    async fn stored_remark(&self, id: &str) -> anyhow::Result<Option<Remark>>;
    /// The grants on a table or node, and on everything above it.
    async fn stored_grants(&self, table_id: &str, row_id: &str) -> anyhow::Result<Vec<StoredGrant>>;
    /// Sets one grant, or takes it away (an empty level), as a change made at `hlc` (see `clock_of_changed_grant`).
    /// Returns the grant as it is stored now.
    async fn set_node_grant(&self, op: SetNodeGrantOp, hlc: &str) -> anyhow::Result<SetNodeGrantOp>;

    fn announcer(&self) -> &Announcer;

    /// Why the store itself said no for good (what it is about is gone, a value it can't hold…). None: the failure may
    /// be gone next time.
    fn definite_refusal(&self, _error: &anyhow::Error) -> Option<String> {
        None
    }
}

// ── The service ───────────────────────────────────────────────────────────────

/// Its clones share the backend and what was applied lately.
pub struct SyncService<B: SyncBackend> {
    backend: Arc<B>,
    applied: Arc<applied::Applied>,
}

impl<B: SyncBackend> Clone for SyncService<B> {
    fn clone(&self) -> Self {
        Self { backend: Arc::clone(&self.backend), applied: Arc::clone(&self.applied) }
    }
}

impl<B: SyncBackend> SyncService<B> {
    pub fn new(backend: B) -> Self {
        Self { backend: Arc::new(backend), applied: Arc::default() }
    }

    /// The gRPC server around it.
    pub fn into_server(self) -> SyncServer<Self> {
        SyncServer::new(self)
    }

    /// Applies an operation as `actor` and announces it. Returns the answer for whoever sent it; `Refused` is a
    /// definite "no", any other failure may work next time.
    ///
    /// It is applied to its end also when nobody waits for the answer any more (a phone that lost its connection): else
    /// it might be stored in part, and nobody told of it.
    pub async fn apply(&self, actor: Option<Actor>, op: ClientOp) -> anyhow::Result<Vec<u8>> {
        let service = self.clone();
        let applying = tokio::spawn(async move { service.apply_here(actor, op).await });
        applying.await.unwrap_or_else(|cut_short| Err(anyhow::anyhow!("it was cut short: {cut_short}")))
    }

    /// As `apply`, but cut short with its caller: for one that runs it in a task of its own already.
    pub async fn apply_here(&self, actor: Option<Actor>, op: ClientOp) -> anyhow::Result<Vec<u8>> {
        let operation_id = request::operation_id_of(&op);
        // Known by who sent it too: an answer is for them only.
        let known_as = if operation_id.is_empty() { String::new() } else { format!("{}/{operation_id}", actor.as_ref().map_or("", |actor| &actor.user_id)) };
        // When it was done: the device's clock, unless it has none or runs too far ahead (see hlc.rs).
        let hlc = crate::hlc::effective(&op.hlc, now_ms());
        let payload = op.payload.ok_or_else(|| refused("there is nothing to do in this operation"))?;
        let work = self.apply_payload(actor.as_ref(), &operation_id, &op.op_id, payload, &hlc);
        // The store records the actor as creator / last modifier.
        let applied = self.applied.once(&known_as, with_actor(actor.clone(), with_edit(&operation_id, &op.hlc, work))).await;
        applied.map_err(|error| self.as_told(error))
    }

    /// Applies an operation and says how it went; an error: it could not be done just now, and is to be sent again.
    async fn answer(&self, actor: Option<Actor>, op: ClientOp) -> Result<OpResult, Status> {
        let result = OpResult { op_id: op.op_id.clone(), ok: true, server_time_ms: now_ms(), ..Default::default() };
        match self.apply(actor, op).await {
            Ok(response) => Ok(OpResult { response, ..result }),
            // Not allowed, invalid: the client keeps it as refused (Retry / Discard).
            Err(error) if error.downcast_ref::<Refused>().is_some() => {
                tracing::warn!("operation {} refused: {error}", result.op_id);
                Ok(OpResult { ok: false, error: error.to_string(), ..result })
            }
            // A database timing out, a lost connection…: the client sends it again.
            Err(error) => {
                tracing::error!("operation {} failed (the client will retry): {error:#}", result.op_id);
                Err(Status::aborted(format!("could not apply it now: {error}")))
            }
        }
    }

    /// What the store refuses for good is told as refused: sent again, it would be refused again.
    fn as_told(&self, error: anyhow::Error) -> anyhow::Error {
        let is_refused = error.downcast_ref::<Refused>().is_some();
        match self.backend.definite_refusal(&error) {
            Some(reason) if !is_refused => refused(reason),
            _ => error,
        }
    }

    async fn apply_payload(&self, actor: Option<&Actor>, operation_id: &str, op_id: &str, payload: OpPayload, hlc: &str) -> anyhow::Result<Vec<u8>> {
        let permit = authorize::authorize(&*self.backend, payload, actor).await?;
        let Some(payload) = permit.payload else { return Ok(permit.answer) };
        for grant in permit.maker_grants {
            self.backend.set_node_grant(grant, hlc).await?;
        }
        let (events, answer) = dispatch::dispatch(&*self.backend, op_id, payload, hlc).await?;
        let events = numbered(events, operation_id);
        let person = actor.map(|actor| actor.user_id.as_str());
        self.announce(events, person, permit.places, permit.stored_remark.as_ref()).await;
        Ok(answer)
    }

    /// Who hears of it goes by where things are now, and where they were `before`: what someone loses sight of
    /// changed for them too.
    async fn announce(&self, events: Vec<ServerEvent>, person: Option<&str>, before: Arc<Places>, stored_remark: Option<&Remark>) {
        let places = match self.backend.places(&asked(&[], &announce::subjects_of_events(&events))).await {
            Ok(now) if now == before => before,
            Ok(now) => Arc::new(Places::clone(&before).merged_with(Places::clone(&now))),
            Err(error) => {
                tracing::warn!("could not read who may hear of a change, so everyone reads again: {error:#}");
                return self.backend.announcer().announce(events::resync_event(), Audience::Everyone);
            }
        };
        let circumstances = announce::Circumstances { person, places, stored_remark };
        for event in events {
            let audience = circumstances.audience_of(&event);
            self.backend.announcer().announce(event, audience);
        }
    }

    /// Much came into a table at once, without an event each (an import): the pages that show it read it again.
    pub fn announce_changed_table(&self, table_id: &str) {
        self.backend.announcer().announce(events::resync_event_of(table_id), Audience::SeesTable(table_id.to_string()));
    }

    /// Runs a read as whoever sent the request: it answers with what they may see.
    async fn read<Asks, Answer>(&self, name: &str, request: &Request<Asks>, work: impl std::future::Future<Output = anyhow::Result<Answer>>) -> Result<Response<Answer>, Status> {
        let answer = with_links(links_of(request), with_actor(actor_of(request), work)).await;
        answer.map(Response::new).map_err(|error| match error.downcast_ref::<Refused>() {
            Some(reason) => Status::permission_denied(reason.to_string()),
            None => Status::internal(format!("{name}: {error}")),
        })
    }

    async fn tell_presence(&self, actor: Option<Actor>, presence: Presence) -> Result<(), Status> {
        let audience = self.presence_audience(&actor_principals(actor.as_ref()), &presence).await;
        let Some(audience) = audience.map_err(|error| Status::unavailable(format!("could not check who may see it: {error}")))? else {
            return Err(Status::permission_denied("where someone is shows to others only with comment access"));
        };
        let presence = bounded_presence(presence, actor.map(|actor| actor.user_id).unwrap_or_default());
        self.backend.announcer().announce(events::presence_event(presence), audience);
        Ok(())
    }

    /// Where the presence is, when whoever sent it may show themselves there.
    async fn presence_audience(&self, principals: &[String], presence: &Presence) -> anyhow::Result<Option<Audience>> {
        let subject = Subject::of_row(&presence.table_id, &presence.row_id);
        let granted = self.backend.granted(principals, &Links::Any).await?;
        let places = self.backend.places(&asked(&[], std::slice::from_ref(&subject))).await?;
        let level = subject.access(&Accesses::new(&granted, &places)).level();
        // Who only looks at something neither shows themselves there nor sees who else does.
        let needed = AccessLevel::Comment;
        Ok((level >= needed).then_some(Audience::With { subject, level: needed, places }))
    }
}

/// Each event of an operation with its number: a page recognises those it showed already.
fn numbered(events: Vec<ServerEvent>, operation_id: &str) -> Vec<ServerEvent> {
    let numbers = 0u32..;
    events.into_iter().zip(numbers).map(|(event, operation_part)| ServerEvent { operation_id: operation_id.to_string(), operation_part, ..event }).collect()
}

/// Who sent a request (set by the server's auth check).
fn actor_of<T>(request: &Request<T>) -> Option<Actor> {
    request.extensions().get::<Actor>().cloned()
}

/// The links a request shows.
fn links_of<T>(request: &Request<T>) -> Links {
    let header = request.metadata().get(LINKS_HEADER).and_then(|header| header.to_str().ok());
    header.map(Links::shown_in).unwrap_or_default()
}

fn now_ms() -> u64 {
    let since_epoch = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    since_epoch.map(|elapsed| elapsed.as_millis() as u64).unwrap_or_default()
}

// ── gRPC ──────────────────────────────────────────────────────────────────────

/// Events a slow page may have waiting before the listener waits for it.
const PAGE_BUFFER: usize = 512;

type SubscribeStream = Pin<Box<dyn Stream<Item = Result<ServerEvent, Status>> + Send + 'static>>;
type AnswerStream = Pin<Box<dyn Stream<Item = Result<OpResult, Status>> + Send + 'static>>;

#[tonic::async_trait]
impl<B: SyncBackend> SyncGrpc for SyncService<B> {
    async fn list_flags(&self, request: Request<ListRequest>) -> Result<Response<FlagList>, Status> {
        self.read("list_flags", &request, async { Ok(FlagList { flags: self.backend.list_flags().await? }) }).await
    }

    async fn list_remarks(&self, request: Request<ListRequest>) -> Result<Response<RemarkList>, Status> {
        self.read("list_remarks", &request, async { Ok(RemarkList { remarks: self.backend.list_remarks().await? }) }).await
    }

    async fn list_hidden_rows(&self, request: Request<ListRequest>) -> Result<Response<HiddenRowList>, Status> {
        self.read("list_hidden_rows", &request, async { Ok(HiddenRowList { rows: self.backend.list_hidden_rows().await? }) }).await
    }

    async fn list_hidden_columns(&self, request: Request<ListRequest>) -> Result<Response<HiddenColumnList>, Status> {
        self.read("list_hidden_columns", &request, async { Ok(HiddenColumnList { cols: self.backend.list_hidden_columns().await? }) }).await
    }

    async fn list_custom_columns(&self, request: Request<ListRequest>) -> Result<Response<CustomColumnList>, Status> {
        let table_id = needing_table_id(&request.get_ref().table_id)?;
        self.read("list_custom_columns", &request, async { Ok(CustomColumnList { cols: self.backend.list_custom_columns(&table_id).await? }) }).await
    }

    async fn list_repos(&self, request: Request<ListReposRequest>) -> Result<Response<PagedRepos>, Status> {
        needing_table_id(&request.get_ref().table_id)?;
        let asked_for = request.get_ref().clone();
        self.read("list_repos", &request, self.backend.list_repos(asked_for)).await
    }

    async fn apply_op(&self, request: Request<ClientOp>) -> Result<Response<OpResult>, Status> {
        let actor = actor_of(&request);
        self.answer(actor, request.into_inner()).await.map(Response::new)
    }

    type ApplyOpsStream = AnswerStream;

    async fn apply_ops(&self, request: Request<ClientOps>) -> Result<Response<AnswerStream>, Status> {
        let actor = actor_of(&request);
        let ops = request.into_inner().ops;
        tracing::debug!("apply_ops: {} operations", ops.len());
        let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
        let service = self.clone();
        // To its end also when nobody waits for the answers any more: the device sends them again, and gets them then.
        tokio::spawn(async move {
            for op in ops {
                let answer = service.answer(actor.clone(), op).await;
                let is_end = answer.is_err();
                let _ = sender.send(answer);
                if is_end {
                    return;
                }
            }
        });
        Ok(Response::new(Box::pin(tokio_stream::wrappers::UnboundedReceiverStream::new(receiver))))
    }

    async fn send_presence(&self, request: Request<Presence>) -> Result<Response<PresenceAck>, Status> {
        let actor = actor_of(&request);
        let presence = request.into_inner();
        if presence.session_id.is_empty() || presence.table_id.is_empty() || presence.row_id.is_empty() {
            return Err(Status::invalid_argument("presence needs a session and the node it is on"));
        }
        // To its end also when nobody waits for the answer any more: a page says that it leaves while it closes.
        let service = self.clone();
        let telling = tokio::spawn(async move { service.tell_presence(actor, presence).await });
        telling.await.unwrap_or_else(|cut_short| Err(Status::unavailable(format!("it was cut short: {cut_short}"))))?;
        Ok(Response::new(PresenceAck {}))
    }

    type SubscribeStream = SubscribeStream;

    async fn subscribe(&self, request: Request<SubscribeRequest>) -> Result<Response<SubscribeStream>, Status> {
        let (actor, links) = (actor_of(&request), links_of(&request));
        let client_id = request.into_inner().client_id;
        tracing::info!("subscribe: client {client_id} ({})", actor.as_ref().map_or("signed out", |actor| actor.user_id.as_str()));
        let happened = self.backend.announcer().listen();
        let (sender, receiver) = tokio::sync::mpsc::channel(PAGE_BUFFER);
        let listener = listen::Listener::new(Arc::clone(&self.backend), actor.as_ref(), links, client_id);
        tokio::spawn(listener.run(happened, sender));
        Ok(Response::new(Box::pin(tokio_stream::wrappers::ReceiverStream::new(receiver))))
    }
}

fn needing_table_id(table_id: &str) -> Result<String, Status> {
    if table_id.is_empty() {
        return Err(Status::invalid_argument("a table id is needed"));
    }
    Ok(table_id.to_string())
}

/// Presence as passed on: who sent it as the server knows them, and no field larger than a page needs.
fn bounded_presence(presence: Presence, user_id: String) -> Presence {
    const MAX_SELECTED: usize = 500;
    /// Drafts larger than this are left out (a huge freehand stroke): the stored change still shows it, a moment later.
    const MAX_DRAFTS_BYTES: usize = 256 * 1024;
    let elements_json = if presence.elements_json.len() <= MAX_DRAFTS_BYTES { presence.elements_json } else { String::new() };
    Presence {
        elements_json,
        name: presence.name.chars().take(80).collect(),
        color: presence.color.chars().take(32).collect(),
        selected_ids: presence.selected_ids.into_iter().take(MAX_SELECTED).collect(),
        user_id,
        ..presence
    }
}
