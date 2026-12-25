// gRPC server-side sync service.
//
// Compiled only for non-WASM targets (enabled via the `server` Cargo feature).
// The `SyncBackend` trait decouples the service from any concrete database
// implementation; `backend_rs` provides the implementation for `AppState`.

use std::pin::Pin;
use std::sync::Arc;

use async_trait::async_trait;
use futures_core::Stream;
use tokio::sync::broadcast;
use tokio_stream::{wrappers::BroadcastStream, StreamExt};
use tonic::{Request, Response, Status};

use crate::access::{
    grant_change_refusal, is_valid_principal, may_revoke_own_grant,
    principals_of, public_grant_refusal, user_principal, AccessLevel,
    PUBLIC_PRINCIPAL,
};
use crate::operations::AppliedOperations;
use crate::proto::{
    client_op::Payload as OpPayload,
    sync_server::{Sync as SyncGrpc, SyncServer},
    *,
};

// ── Event channel ─────────────────────────────────────────────────────────────

pub const EVENT_CHANNEL_SIZE: usize = 512;
pub type EventTx = broadcast::Sender<ServerEvent>;

pub fn make_channel() -> EventTx {
    broadcast::channel(EVENT_CHANNEL_SIZE).0
}

// ── SyncBackend trait ─────────────────────────────────────────────────────────
//
// Implement this for your application state. All methods take and return proto
// types so the service layer is free of any domain-model coupling.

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
    Conflict {
        value: String,
        field: String,
        values: String,
        field_hlc: String,
    },
}

#[async_trait]
pub trait SyncBackend: Send + std::marker::Sync + 'static {
    // ── Reads ─────────────────────────────────────────────────────────────────
    async fn list_flags(&self) -> anyhow::Result<Vec<Flag>>;
    async fn list_remarks(&self) -> anyhow::Result<Vec<Remark>>;
    async fn list_hidden_rows(&self) -> anyhow::Result<Vec<HiddenRow>>;
    async fn list_hidden_columns(&self) -> anyhow::Result<Vec<HiddenCol>>;
    async fn list_custom_columns(
        &self,
        table_id: &str,
    ) -> anyhow::Result<Vec<CustomCol>>;
    async fn list_repos(
        &self,
        req: ListReposRequest,
    ) -> anyhow::Result<PagedRepos>;

    // ── Writes (return proto types) ───────────────────────────────────────────
    async fn upsert_flag(
        &self,
        id: &str,
        key: &str,
        color: &str,
    ) -> anyhow::Result<Flag>;
    async fn delete_flag(&self, key: &str) -> anyhow::Result<()>;
    async fn upsert_remark(&self, op: UpsertRemarkOp)
        -> anyhow::Result<Remark>;
    async fn delete_remark(&self, id: &str) -> anyhow::Result<()>;
    async fn add_hidden_row(
        &self,
        id: &str,
        row_id: &str,
    ) -> anyhow::Result<HiddenRow>;
    async fn remove_hidden_row(&self, row_id: &str) -> anyhow::Result<()>;
    async fn add_hidden_col(
        &self,
        id: &str,
        column_id: &str,
    ) -> anyhow::Result<HiddenCol>;
    async fn remove_hidden_col(&self, column_id: &str) -> anyhow::Result<()>;
    async fn create_custom_col(
        &self,
        table_id: &str,
        id: &str,
        op: CreateCustomColOp,
    ) -> anyhow::Result<CustomCol>;
    async fn delete_custom_col(&self, id: &str) -> anyhow::Result<()>;
    async fn create_row_class(
        &self,
        op: CreateRowClassOp,
    ) -> anyhow::Result<RowClass>;
    async fn delete_row_class(
        &self,
        table_id: &str,
        id: &str,
    ) -> anyhow::Result<()>;
    async fn set_many_to_many(
        &self,
        op: SetManyToManyOp,
    ) -> anyhow::Result<ManyToManyValue>;
    /// Create a row (idempotent); returns the stored row as JSON.
    async fn create_row(
        &self,
        op: CreateRowOp,
    ) -> anyhow::Result<serde_json::Value>;
    async fn delete_row(
        &self,
        table_id: &str,
        row_id: &str,
    ) -> anyhow::Result<()>;
    /// Place a row in the manual order; returns its new position key.
    async fn place_row(&self, op: PlaceRowOp) -> anyhow::Result<String>;
    /// Undo a soft delete; returns the restored row as JSON.
    async fn restore_row(
        &self,
        table_id: &str,
        row_id: &str,
    ) -> anyhow::Result<serde_json::Value>;
    /// Writes one cell unless a later edit of it (by `hlc`) is stored already; with a base (the value the edit
    /// started from) a text cell edited meanwhile elsewhere gets both edits merged.
    async fn patch_cell(
        &self,
        op: PatchCellOp,
        hlc: &str,
    ) -> anyhow::Result<CellWriteResult>;
    /// Moves an item between lists (see MoveRelationItemOp). Returns whether it applied (false: a later move
    /// of the item was applied already) and the resulting lists it touched (to correct every screen).
    async fn move_relation_item(
        &self,
        op: MoveRelationItemOp,
        hlc: &str,
    ) -> anyhow::Result<(bool, Vec<ManyToManyValue>)>;
    async fn set_matrix_cell(&self, op: SetMatrixCellOp) -> anyhow::Result<()>;
    /// Place / remove one item of an ordered relation list; return the resulting list.
    async fn place_relation_item(
        &self,
        op: PlaceRelationItemOp,
    ) -> anyhow::Result<ManyToManyValue>;
    async fn remove_relation_item(
        &self,
        op: RemoveRelationItemOp,
    ) -> anyhow::Result<ManyToManyValue>;

    // ── Sharing ───────────────────────────────────────────────────────────────
    /// Highest level any of `principals` has on the node, granted on it or on an ancestor
    /// (a row's ancestors are its parents up the tree, then its table; a table is row `table_id` of "tables").
    /// `row_id` None = the whole table.
    async fn access_level(
        &self,
        principals: &[String],
        table_id: &str,
        row_id: Option<&str>,
    ) -> anyhow::Result<AccessLevel>;
    /// The level granted to `principal` on exactly this node (not inherited); None when there is no grant.
    async fn direct_grant(
        &self,
        table_id: &str,
        row_id: &str,
        principal: &str,
    ) -> anyhow::Result<AccessLevel>;
    /// Set (or, with an empty level, remove) one grant.
    async fn set_node_grant(&self, op: SetNodeGrantOp) -> anyhow::Result<()>;

    fn event_tx(&self) -> &EventTx;
}

// ── Service struct ────────────────────────────────────────────────────────────

pub struct SyncServiceImpl<B: SyncBackend> {
    backend: Arc<B>,
    /// A change sent again (its answer got lost) gets the same answer, without being applied or announced twice.
    applied: Arc<std::sync::Mutex<AppliedOperations>>,
}

impl<B: SyncBackend> SyncServiceImpl<B> {
    /// The service without the gRPC server around it (tests call its methods directly).
    pub fn new(backend: B) -> Self {
        Self {
            backend: Arc::new(backend),
            applied: Arc::default(),
        }
    }
}

pub fn make_server<B: SyncBackend>(
    backend: B,
) -> SyncServer<SyncServiceImpl<B>> {
    SyncServer::new(SyncServiceImpl::new(backend))
}

// ── Stream type alias ─────────────────────────────────────────────────────────

type SubscribeStream =
    Pin<Box<dyn Stream<Item = Result<ServerEvent, Status>> + Send + 'static>>;

// ── Helper ────────────────────────────────────────────────────────────────────

fn require_table_id(table_id: String, ctx: &str) -> Result<String, Status> {
    if table_id.is_empty() {
        Err(Status::invalid_argument(format!(
            "{ctx}: table_id is required"
        )))
    } else {
        Ok(table_id)
    }
}

// ── Tonic Sync implementation ─────────────────────────────────────────────────

#[tonic::async_trait]
impl<B: SyncBackend> SyncGrpc for SyncServiceImpl<B> {
    // ── Reads ─────────────────────────────────────────────────────────────────

    async fn list_flags(
        &self,
        _: Request<ListRequest>,
    ) -> Result<Response<FlagList>, Status> {
        let flags = self
            .backend
            .list_flags()
            .await
            .map_err(|e| Status::internal(format!("list_flags: {e}")))?;
        Ok(Response::new(FlagList { flags }))
    }

    async fn list_remarks(
        &self,
        _: Request<ListRequest>,
    ) -> Result<Response<RemarkList>, Status> {
        let remarks = self
            .backend
            .list_remarks()
            .await
            .map_err(|e| Status::internal(format!("list_remarks: {e}")))?;
        Ok(Response::new(RemarkList { remarks }))
    }

    async fn list_hidden_rows(
        &self,
        _: Request<ListRequest>,
    ) -> Result<Response<HiddenRowList>, Status> {
        let rows =
            self.backend.list_hidden_rows().await.map_err(|e| {
                Status::internal(format!("list_hidden_rows: {e}"))
            })?;
        Ok(Response::new(HiddenRowList { rows }))
    }

    async fn list_hidden_columns(
        &self,
        _: Request<ListRequest>,
    ) -> Result<Response<HiddenColumnList>, Status> {
        let cols = self.backend.list_hidden_columns().await.map_err(|e| {
            Status::internal(format!("list_hidden_columns: {e}"))
        })?;
        Ok(Response::new(HiddenColumnList { cols }))
    }

    async fn list_custom_columns(
        &self,
        request: Request<ListRequest>,
    ) -> Result<Response<CustomColumnList>, Status> {
        let table_id = require_table_id(
            request.into_inner().table_id,
            "list_custom_columns",
        )?;
        let cols =
            self.backend
                .list_custom_columns(&table_id)
                .await
                .map_err(|e| {
                    Status::internal(format!("list_custom_columns: {e}"))
                })?;
        Ok(Response::new(CustomColumnList { cols }))
    }

    async fn list_repos(
        &self,
        request: Request<ListReposRequest>,
    ) -> Result<Response<PagedRepos>, Status> {
        // Rows are filtered to what the caller may see.
        let actor = request.extensions().get::<Actor>().cloned();
        let req = request.into_inner();
        require_table_id(req.table_id.clone(), "list_repos")?;
        let paged = with_actor(actor, self.backend.list_repos(req))
            .await
            .map_err(|e| Status::internal(format!("list_repos: {e}")))?;
        Ok(Response::new(paged))
    }

    // ── Mutation ──────────────────────────────────────────────────────────────

    async fn apply_op(
        &self,
        request: Request<ClientOp>,
    ) -> Result<Response<OpResult>, Status> {
        // Who sent it (set by the server's auth check); the store records them as creator / last modifier.
        let actor = request.extensions().get::<Actor>().cloned();
        let op = request.into_inner();
        let op_id = op.op_id.clone();
        let device_hlc = op.hlc.clone();
        let server_time_ms = now_ms();
        let operation_id = operation_id_of(&op);
        if let Some(response) = self.applied().answer(&operation_id) {
            tracing::info!("apply_op({op_id}): operation {operation_id} was applied before; same answer again");
            return Ok(Response::new(OpResult {
                op_id,
                ok: true,
                error: String::new(),
                response,
                server_time_ms,
            }));
        }
        // When it was done: the device's clock, unless it has none or runs too far ahead (see hlc.rs).
        let hlc = crate::hlc::effective(&op.hlc, server_time_ms);
        let payload = op
            .payload
            .ok_or_else(|| Status::invalid_argument("missing payload"))?;
        let work = async {
            let creator_grants = authorize(&*self.backend, &payload).await?;
            let applied = self.dispatch(op_id.clone(), payload, &hlc).await?;
            for grant in creator_grants {
                self.backend.set_node_grant(grant).await?;
            }
            Ok::<_, anyhow::Error>(applied)
        };
        match with_actor(actor, with_edit(&operation_id, &device_hlc, work))
            .await
        {
            Ok((events, response)) => {
                self.applied().remember(&operation_id, &response);
                for (part, event) in events.into_iter().enumerate() {
                    let event = ServerEvent {
                        operation_id: operation_id.clone(),
                        operation_part: part as u32,
                        ..event
                    };
                    let _ = self.backend.event_tx().send(event);
                }
                Ok(Response::new(OpResult {
                    op_id,
                    ok: true,
                    error: String::new(),
                    response,
                    server_time_ms,
                }))
            }
            // A definite "no" (not allowed, invalid): the client keeps it as refused (Retry / Discard).
            Err(e) if e.downcast_ref::<Refused>().is_some() => {
                tracing::warn!("apply_op({op_id}) refused: {e}");
                Ok(Response::new(OpResult {
                    op_id,
                    ok: false,
                    error: e.to_string(),
                    response: vec![],
                    server_time_ms,
                }))
            }
            // Anything else (a database timing out, a lost connection…) may work next time: the client retries.
            Err(e) => {
                tracing::error!(
                    "apply_op({op_id}) failed (the client will retry): {e:#}"
                );
                Err(Status::aborted(format!("could not apply it now: {e}")))
            }
        }
    }

    // ── Subscribe stream ──────────────────────────────────────────────────────

    type SubscribeStream = SubscribeStream;

    async fn subscribe(
        &self,
        request: Request<SubscribeRequest>,
    ) -> Result<Response<SubscribeStream>, Status> {
        let actor = request.extensions().get::<Actor>().cloned();
        let client_id = request.into_inner().client_id;
        tracing::info!(
            "subscribe: client {client_id} ({})",
            actor
                .as_ref()
                .map_or("signed out", |actor| actor.user_id.as_str())
        );
        let principals = actor_principals(actor.as_ref());
        let mut events =
            BroadcastStream::new(self.backend.event_tx().subscribe());
        let (sender, receiver) = tokio::sync::mpsc::channel(EVENT_CHANNEL_SIZE);
        let backend = Arc::clone(&self.backend);
        // Each subscriber only hears about nodes it may see.
        tokio::spawn(async move {
            while let Some(next) = events.next().await {
                let event = match next {
                    Ok(event) => event,
                    Err(e) => {
                        tracing::warn!(
                            "subscribe({client_id}): broadcast lagged: {e}"
                        );
                        continue;
                    }
                };
                if !may_read_event(&*backend, &principals, &event).await {
                    continue;
                }
                if sender.send(Ok(event)).await.is_err() {
                    break; // the client went away
                }
            }
        });
        Ok(Response::new(Box::pin(
            tokio_stream::wrappers::ReceiverStream::new(receiver),
        )))
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
}

// ── Refusals ──────────────────────────────────────────────────────────────────

/// A definite "no" to an op (not allowed, invalid): sending it again would get the same answer, so the client
/// keeps it as refused. Every other failure is taken as temporary and the op is sent again.
#[derive(Debug)]
pub struct Refused(pub String);

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Refused {}

pub fn refused(message: impl Into<String>) -> anyhow::Error {
    anyhow::Error::new(Refused(message.into()))
}

/// An invalid request (e.g. no table id) as a refusal.
fn refused_status(status: Status) -> anyhow::Error {
    refused(status.message().to_string())
}

// ── Who is acting ─────────────────────────────────────────────────────────────

/// The signed-in user behind a request (verified by the server before it reaches the service).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Actor {
    pub user_id: String,
    pub email: Option<String>,
}

tokio::task_local! {
    static CURRENT_ACTOR: Option<Actor>;
}

/// The user the current request runs for (None when signed out, or outside a request).
pub fn current_actor() -> Option<Actor> {
    CURRENT_ACTOR.try_with(Clone::clone).ok().flatten()
}

/// Runs `work` as `actor` (see current_actor).
pub async fn with_actor<F: std::future::Future>(
    actor: Option<Actor>,
    work: F,
) -> F::Output {
    CURRENT_ACTOR.scope(actor, work).await
}

/// One edit as its device made it: its writes are logged under ids made from its clock.
struct EditLog {
    /// The device clock of the edit, as sent.
    clock: String,
    base: String,
    writes: std::sync::atomic::AtomicU32,
}

tokio::task_local! {
    static CURRENT_EDIT: EditLog;
}

/// The operation's own id; for an op from an older build without one, its clock (as unique, but not random).
fn operation_id_of(op: &ClientOp) -> String {
    if !op.operation_id.is_empty() {
        return op.operation_id.clone();
    }
    op.hlc
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}

/// Runs `work` as one operation, which the device stamped `device_hlc`. Its id is the same when it is sent again
/// (a retry, another tab), so its writes are logged once (see next_edit_log_id).
pub async fn with_edit<F: std::future::Future>(
    operation_id: &str,
    device_hlc: &str,
    work: F,
) -> F::Output {
    if operation_id.is_empty() {
        return work.await;
    }
    let edit = EditLog {
        clock: device_hlc.to_string(),
        base: operation_id.to_string(),
        writes: std::sync::atomic::AtomicU32::new(0),
    };
    CURRENT_EDIT.scope(edit, work).await
}

/// The device clock of the edit being applied (empty outside one): events carry it, so a device holding a later
/// edit of the same cell does not show an older value coming back.
pub fn current_edit_clock() -> String {
    CURRENT_EDIT
        .try_with(|edit| edit.clock.clone())
        .unwrap_or_default()
}

/// The operations-log id of the current operation's next write (its first: the operation's id; then `__2`,
/// `__3`…); None outside an operation.
pub fn next_edit_log_id() -> Option<String> {
    CURRENT_EDIT
        .try_with(|edit| {
            match edit
                .writes
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            {
                0 => edit.base.clone(),
                done => format!("{}__{}", edit.base, done + 1),
            }
        })
        .ok()
}

// ── Dispatch ──────────────────────────────────────────────────────────────────

impl<B: SyncBackend> SyncServiceImpl<B> {
    fn applied(&self) -> std::sync::MutexGuard<'_, AppliedOperations> {
        // A panic while it was held left at worst one answer out: still usable.
        self.applied
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn record_id(op_id: &str, provided_id: &str) -> String {
        if !provided_id.is_empty() {
            return provided_id.to_string();
        }
        op_id
            .rsplit(':')
            .next()
            .filter(|id| !id.is_empty())
            .unwrap_or(op_id)
            .to_string()
    }

    /// Applies an op; `hlc` is when it was done (cells and moves keep the later of concurrent edits).
    /// Returns the events to broadcast and the response for the sender.
    async fn dispatch(
        &self,
        op_id: String,
        payload: OpPayload,
        hlc: &str,
    ) -> anyhow::Result<(Vec<ServerEvent>, Vec<u8>)> {
        match payload {
            OpPayload::UpsertFlag(p) => {
                let id = Self::record_id(&op_id, &p.id);
                let f = self.backend.upsert_flag(&id, &p.key, &p.color).await?;
                let resp = serde_json::to_vec(
                    &serde_json::json!({ "id": f.id, "key": f.key, "color": f.color }),
                )?;
                Ok((vec![flag_event(EventKind::Upsert, f)], resp))
            }
            OpPayload::DeleteFlag(p) => {
                self.backend.delete_flag(&p.key).await?;
                Ok((
                    vec![flag_event(
                        EventKind::Delete,
                        Flag {
                            id: String::new(),
                            key: p.key,
                            color: String::new(),
                        },
                    )],
                    vec![],
                ))
            }
            OpPayload::UpsertRemark(p) => {
                let r = self.backend.upsert_remark(p).await?;
                let resp = serde_json::to_vec(
                    &serde_json::json!({ "id": r.id, "body": r.body, "kind": r.kind }),
                )?;
                Ok((vec![remark_event(EventKind::Upsert, r)], resp))
            }
            OpPayload::DeleteRemark(p) => {
                self.backend.delete_remark(&p.id).await?;
                Ok((
                    vec![remark_event(
                        EventKind::Delete,
                        Remark {
                            id: p.id,
                            ..Default::default()
                        },
                    )],
                    vec![],
                ))
            }
            OpPayload::AddHiddenRow(p) => {
                let id = Self::record_id(&op_id, &p.id);
                let row = self.backend.add_hidden_row(&id, &p.row_id).await?;
                let resp = serde_json::to_vec(
                    &serde_json::json!({ "id": row.id, "row_id": row.row_id }),
                )?;
                Ok((vec![hidden_row_event(EventKind::Upsert, row)], resp))
            }
            OpPayload::RemoveHiddenRow(p) => {
                self.backend.remove_hidden_row(&p.row_id).await?;
                Ok((
                    vec![hidden_row_event(
                        EventKind::Delete,
                        HiddenRow {
                            id: String::new(),
                            row_id: p.row_id,
                        },
                    )],
                    vec![],
                ))
            }
            OpPayload::AddHiddenCol(p) => {
                let id = Self::record_id(&op_id, &p.id);
                let col =
                    self.backend.add_hidden_col(&id, &p.column_id).await?;
                let resp =
                    serde_json::to_vec(&serde_json::json!({ "id": col.id }))?;
                Ok((vec![hidden_col_event(EventKind::Upsert, col)], resp))
            }
            OpPayload::RemoveHiddenCol(p) => {
                self.backend.remove_hidden_col(&p.column_id).await?;
                Ok((
                    vec![hidden_col_event(
                        EventKind::Delete,
                        HiddenCol {
                            id: String::new(),
                            column_id: p.column_id,
                        },
                    )],
                    vec![],
                ))
            }
            OpPayload::CreateCustomCol(p) => {
                let table_id =
                    require_table_id(p.table_id.clone(), "CreateCustomCol")
                        .map_err(refused_status)?;
                let id = Self::record_id(&op_id, &p.id);
                let col =
                    self.backend.create_custom_col(&table_id, &id, p).await?;
                let resp =
                    serde_json::to_vec(&serde_json::json!({ "id": col.id }))?;
                Ok((vec![custom_col_event(EventKind::Upsert, col)], resp))
            }
            OpPayload::DeleteCustomCol(p) => {
                self.backend.delete_custom_col(&p.id).await?;
                Ok((
                    vec![custom_col_event(
                        EventKind::Delete,
                        CustomCol {
                            id: p.id,
                            ..Default::default()
                        },
                    )],
                    vec![],
                ))
            }
            OpPayload::CreateRowClass(p) => {
                require_table_id(p.table_id.clone(), "CreateRowClass")
                    .map_err(refused_status)?;
                let row_class = self.backend.create_row_class(p).await?;
                let resp = serde_json::to_vec(&serde_json::json!({
                    "id": row_class.id,
                    "table_id": row_class.table_id,
                    "name": row_class.name,
                    "color": row_class.color,
                }))?;
                Ok((vec![row_class_event(EventKind::Upsert, row_class)], resp))
            }
            OpPayload::DeleteRowClass(p) => {
                let table_id = require_table_id(p.table_id, "DeleteRowClass")
                    .map_err(refused_status)?;
                self.backend.delete_row_class(&table_id, &p.id).await?;
                Ok((
                    vec![row_class_event(
                        EventKind::Delete,
                        RowClass {
                            id: p.id,
                            table_id,
                            ..Default::default()
                        },
                    )],
                    vec![],
                ))
            }
            OpPayload::SetManyToMany(p) => {
                require_table_id(p.table_id.clone(), "SetManyToMany")
                    .map_err(refused_status)?;
                let value = self.backend.set_many_to_many(p).await?;
                let resp = serde_json::to_vec(&serde_json::json!({
                    "table_id": value.table_id,
                    "row_id": value.row_id,
                    "field_id": value.field_id,
                    "item_ids": value.item_ids,
                }))?;
                Ok((vec![many_to_many_event(EventKind::Upsert, value)], resp))
            }
            OpPayload::CreateRow(p) => {
                let table_id =
                    require_table_id(p.table_id.clone(), "CreateRow")
                        .map_err(refused_status)?;
                let row_id = p.row_id.clone();
                let row = self.backend.create_row(p).await?;
                let resp = serde_json::to_vec(&row)?;
                Ok((
                    vec![row_created_event(table_id, row_id, row.to_string())],
                    resp,
                ))
            }
            OpPayload::DeleteRow(p) => {
                let table_id = require_table_id(p.table_id, "DeleteRow")
                    .map_err(refused_status)?;
                self.backend.delete_row(&table_id, &p.row_id).await?;
                Ok((vec![row_deleted_event(table_id, p.row_id)], vec![]))
            }
            OpPayload::PlaceRelationItem(p) => {
                require_table_id(p.table_id.clone(), "PlaceRelationItem")
                    .map_err(refused_status)?;
                let value = self.backend.place_relation_item(p).await?;
                let resp = serde_json::to_vec(
                    &serde_json::json!({ "row_id": value.row_id, "item_ids": value.item_ids }),
                )?;
                Ok((vec![many_to_many_event(EventKind::Upsert, value)], resp))
            }
            OpPayload::RemoveRelationItem(p) => {
                require_table_id(p.table_id.clone(), "RemoveRelationItem")
                    .map_err(refused_status)?;
                let value = self.backend.remove_relation_item(p).await?;
                let resp = serde_json::to_vec(
                    &serde_json::json!({ "row_id": value.row_id, "item_ids": value.item_ids }),
                )?;
                Ok((vec![many_to_many_event(EventKind::Upsert, value)], resp))
            }
            OpPayload::PlaceRow(p) => {
                let table_id = require_table_id(p.table_id.clone(), "PlaceRow")
                    .map_err(refused_status)?;
                let row_id = p.row_id.clone();
                let position = self.backend.place_row(p).await?;
                let value_json = serde_json::to_string(&position)?;
                Ok((
                    vec![cell_value_event(
                        table_id,
                        row_id,
                        "position",
                        value_json.clone(),
                    )],
                    value_json.into_bytes(),
                ))
            }
            OpPayload::RestoreRow(p) => {
                let table_id = require_table_id(p.table_id, "RestoreRow")
                    .map_err(refused_status)?;
                let row =
                    self.backend.restore_row(&table_id, &p.row_id).await?;
                let resp = serde_json::to_vec(&row)?;
                Ok((
                    vec![row_created_event(
                        table_id,
                        p.row_id,
                        row.to_string(),
                    )],
                    resp,
                ))
            }
            OpPayload::SetMatrixCell(p) => {
                require_table_id(p.table_id.clone(), "SetMatrixCell")
                    .map_err(refused_status)?;
                let event = matrix_cell_event(&p);
                self.backend.set_matrix_cell(p).await?;
                Ok((vec![event], vec![]))
            }
            OpPayload::PatchCell(p) => {
                require_table_id(p.table_id.clone(), "PatchCell")
                    .map_err(refused_status)?;
                let (table_id, row_id, col_id) =
                    (p.table_id.clone(), p.row_id.clone(), p.col_id.clone());
                let sent_value = p.value_json.clone();
                // Everyone (the sender too, whose screen shows its own value) gets what is stored now: the sent
                // value, both edits merged, or (an older edit, not written) the value that won.
                let mut conflict = None;
                let (applied, merged, value) =
                    match self.backend.patch_cell(p, hlc).await? {
                        CellWriteResult::Written => (true, false, sent_value),
                        CellWriteResult::Merged(value) => (true, true, value),
                        CellWriteResult::NotApplied(value) => {
                            (false, false, value)
                        }
                        CellWriteResult::Conflict {
                            value,
                            field,
                            values,
                            field_hlc,
                        } => {
                            conflict = Some(cell_value_event_at(
                                &table_id, &row_id, field, values, field_hlc,
                            ));
                            (true, false, value)
                        }
                    };
                let resp = serde_json::to_vec(
                    &serde_json::json!({ "applied": applied, "merged": merged, "conflict": conflict.is_some() }),
                )?;
                let mut events =
                    vec![cell_value_event(table_id, row_id, col_id, value)];
                events.extend(conflict);
                Ok((events, resp))
            }
            OpPayload::MoveRelationItem(p) => {
                require_table_id(p.table_id.clone(), "MoveRelationItem")
                    .map_err(refused_status)?;
                // Not applied: a later move of the item stands; the lists still go out, so the sender's screen
                // (which shows its own move) shows where the item is.
                let (applied, lists) =
                    self.backend.move_relation_item(p, hlc).await?;
                let resp = serde_json::to_vec(
                    &serde_json::json!({ "applied": applied }),
                )?;
                Ok((
                    lists
                        .into_iter()
                        .map(|value| {
                            many_to_many_event(EventKind::Upsert, value)
                        })
                        .collect(),
                    resp,
                ))
            }
            OpPayload::SetNodeGrant(p) => {
                let event = node_grant_event(&p);
                self.backend.set_node_grant(p).await?;
                Ok((vec![event], vec![]))
            }
        }
    }
}

// ── Sharing: who may apply an op ──────────────────────────────────────────────

/// Table id of the registry whose rows are the tables themselves.
pub const TABLES_REGISTRY: &str = "tables";

/// Every principal `actor` acts as (signed out: only the public).
pub fn actor_principals(actor: Option<&Actor>) -> Vec<String> {
    principals_of(
        actor.map(|actor| actor.user_id.as_str()),
        actor.and_then(|actor| actor.email.as_deref()),
    )
}

/// One access check: `level` on a node (`row_id` None = the whole table).
#[derive(Debug, PartialEq, Eq)]
pub struct AccessNeed {
    pub table_id: String,
    pub row_id: Option<String>,
    pub level: AccessLevel,
}

fn need(
    table_id: &str,
    row_id: Option<&str>,
    level: AccessLevel,
) -> AccessNeed {
    AccessNeed {
        table_id: table_id.to_string(),
        row_id: row_id.map(str::to_string),
        level,
    }
}

/// What applying `payload` needs. Creating rows and changing grants have their own rules (see authorize);
/// ops that carry no table (flags, remarks, per-device hidden rows/columns, column deletion) need nothing yet.
pub fn access_needs(payload: &OpPayload) -> Vec<AccessNeed> {
    use AccessLevel::Edit;
    match payload {
        OpPayload::CreateCustomCol(p) => vec![need(&p.table_id, None, Edit)],
        OpPayload::CreateRowClass(p) => vec![need(&p.table_id, None, Edit)],
        OpPayload::DeleteRowClass(p) => vec![need(&p.table_id, None, Edit)],
        OpPayload::SetManyToMany(p) => {
            vec![need(&p.table_id, Some(&p.row_id), Edit)]
        }
        OpPayload::DeleteRow(p) => {
            vec![need(&p.table_id, Some(&p.row_id), Edit)]
        }
        OpPayload::RestoreRow(p) => {
            vec![need(&p.table_id, Some(&p.row_id), Edit)]
        }
        OpPayload::PlaceRow(p) => {
            vec![need(&p.table_id, Some(&p.row_id), Edit)]
        }
        OpPayload::PatchCell(p) => {
            vec![need(&p.table_id, Some(&p.row_id), Edit)]
        }
        OpPayload::SetMatrixCell(p) => {
            vec![need(&p.table_id, Some(&p.row_id), Edit)]
        }
        OpPayload::PlaceRelationItem(p) if p.field_id == "parent_child" => {
            // Moving a node under another changes who sees it, so both must be editable.
            vec![
                need(&p.table_id, Some(&p.row_id), Edit),
                need(&p.table_id, Some(&p.item_id), Edit),
            ]
        }
        OpPayload::PlaceRelationItem(p) => {
            vec![need(&p.table_id, Some(&p.row_id), Edit)]
        }
        OpPayload::RemoveRelationItem(p) => {
            vec![need(&p.table_id, Some(&p.row_id), Edit)]
        }
        OpPayload::MoveRelationItem(p) => {
            [&p.row_id, &p.from_row_id, &p.item_id]
                .into_iter()
                .filter(|row_id| !row_id.is_empty())
                .map(|row_id| need(&p.table_id, Some(row_id), Edit))
                .collect()
        }
        OpPayload::UpsertRemark(p) => remark_needs(p),
        _ => vec![],
    }
}

/// A note needs note access to what it is attached to, a comment comment access. Targets with no table id
/// (made outside a table) are not checked.
fn remark_needs(op: &UpsertRemarkOp) -> Vec<AccessNeed> {
    let level = if op.kind == "comment" {
        AccessLevel::Comment
    } else {
        AccessLevel::Note
    };
    op.targets
        .iter()
        .filter(|target| !target.table_id.is_empty())
        .map(|target| {
            need(
                &target.table_id,
                Some(target.row_id.as_str())
                    .filter(|row_id| !row_id.is_empty()),
                level,
            )
        })
        .collect()
}

/// Refuses an op the current user may not apply; returns grants to add once it is applied
/// (a new node gets its creator as owner when nothing above it already lets them edit it).
pub async fn authorize<B: SyncBackend + ?Sized>(
    backend: &B,
    payload: &OpPayload,
) -> anyhow::Result<Vec<SetNodeGrantOp>> {
    let actor = current_actor();
    let principals = actor_principals(actor.as_ref());
    let needs = access_needs(payload);
    let created_in = match payload {
        OpPayload::CreateRow(p) => Some(p.table_id.as_str()),
        _ => None,
    };
    if needs
        .iter()
        .map(|need| need.table_id.as_str())
        .chain(created_in)
        .any(|id| id.starts_with(crate::access::VIRTUAL_TABLE_PREFIX))
    {
        return Err(refused(
            "not stored: columns setup is local-only and cannot be saved",
        ));
    }
    for need in needs {
        let has = backend
            .access_level(&principals, &need.table_id, need.row_id.as_deref())
            .await?;
        if has < need.level {
            return Err(refused(format!(
                "not allowed: needs {} access to {} (you have {has})",
                need.level,
                describe_node(&need.table_id, need.row_id.as_deref())
            )));
        }
    }
    match payload {
        OpPayload::CreateRow(p) => {
            creator_grants(
                backend,
                &principals,
                actor.as_ref(),
                &p.table_id,
                &p.row_id,
            )
            .await
        }
        OpPayload::SetNodeGrant(p) => {
            check_grant_change(backend, &principals, p).await?;
            Ok(vec![])
        }
        _ => Ok(vec![]),
    }
}

/// A new table belongs to its creator (signed out: to everyone, as before sharing). A new row in a table
/// the creator can edit needs nothing; elsewhere a signed-in creator owns it (e.g. a child they add under
/// a node shared with them).
pub async fn creator_grants<B: SyncBackend + ?Sized>(
    backend: &B,
    principals: &[String],
    actor: Option<&Actor>,
    table_id: &str,
    row_id: &str,
) -> anyhow::Result<Vec<SetNodeGrantOp>> {
    let grant = |principal: String, level: AccessLevel| SetNodeGrantOp {
        table_id: table_id.to_string(),
        row_id: row_id.to_string(),
        principal,
        level: level.as_str().to_string(),
    };
    if table_id == TABLES_REGISTRY {
        return Ok(vec![match actor {
            Some(actor) => {
                grant(user_principal(&actor.user_id), AccessLevel::Owner)
            }
            None => grant(PUBLIC_PRINCIPAL.to_string(), AccessLevel::Edit),
        }]);
    }
    if backend.access_level(principals, table_id, None).await?
        >= AccessLevel::Edit
    {
        return Ok(vec![]);
    }
    match actor {
        Some(actor) => Ok(vec![grant(user_principal(&actor.user_id), AccessLevel::Owner)]),
        None => Err(refused(format!("not allowed: adding to {} needs edit access (sign in, or ask for access)", describe_node(table_id, None)))),
    }
}

async fn check_grant_change<B: SyncBackend + ?Sized>(
    backend: &B,
    principals: &[String],
    op: &SetNodeGrantOp,
) -> anyhow::Result<()> {
    if op.table_id.is_empty() || op.row_id.is_empty() {
        return Err(refused("sharing: table_id and row_id are required"));
    }
    if !is_valid_principal(&op.principal) {
        return Err(refused(format!(
            "sharing: '{}' is not a person or 'public'",
            op.principal
        )));
    }
    let wanted = if op.level.is_empty() {
        AccessLevel::None
    } else {
        AccessLevel::parse(&op.level)
            .filter(|level| *level != AccessLevel::None)
            .ok_or_else(|| {
                refused(format!("sharing: unknown level '{}'", op.level))
            })?
    };
    if let Some(reason) = public_grant_refusal(&op.principal, wanted) {
        return Err(refused(format!("not allowed: {reason}")));
    }
    let has = backend
        .access_level(principals, &op.table_id, Some(&op.row_id))
        .await?;
    let current = backend
        .direct_grant(&op.table_id, &op.row_id, &op.principal)
        .await?;
    // Anyone can revoke their own non-owner grant. This is intentionally limited to a
    // removal: it cannot be used to grant themselves a higher level or affect others.
    let self_revoke =
        may_revoke_own_grant(principals, &op.principal, current, wanted);
    if !self_revoke {
        if let Some(reason) = grant_change_refusal(has, current, wanted) {
            return Err(refused(format!("not allowed: {reason}")));
        }
    }
    Ok(())
}

pub fn describe_node(table_id: &str, row_id: Option<&str>) -> String {
    match row_id {
        Some(row_id) if table_id == TABLES_REGISTRY => {
            format!("table {row_id}")
        }
        Some(row_id) => format!("row {row_id} of table {table_id}"),
        None => format!("table {table_id}"),
    }
}

/// The node an event is about, if it is about one (others are not secret: flags, columns, …).
fn event_node(event: &ServerEvent) -> Option<(&str, &str)> {
    match event.payload.as_ref()? {
        server_event::Payload::CellValue(e) => Some((&e.table_id, &e.row_id)),
        server_event::Payload::RowDeleted(e) => Some((&e.table_id, &e.row_id)),
        server_event::Payload::RowCreated(e) => Some((&e.table_id, &e.row_id)),
        server_event::Payload::MatrixCell(e) => Some((&e.table_id, &e.row_id)),
        server_event::Payload::NodeGrant(e) => Some((&e.table_id, &e.row_id)),
        server_event::Payload::ManyToMany(e) => e
            .data
            .as_ref()
            .map(|data| (data.table_id.as_str(), data.row_id.as_str())),
        _ => None,
    }
}

async fn may_read_event<B: SyncBackend + ?Sized>(
    backend: &B,
    principals: &[String],
    event: &ServerEvent,
) -> bool {
    let Some((table_id, row_id)) = event_node(event) else {
        return true;
    };
    match backend
        .access_level(principals, table_id, Some(row_id))
        .await
    {
        Ok(level) => level >= AccessLevel::View,
        Err(e) => {
            // Withheld rather than leaked; the client catches up on its next read.
            tracing::warn!(
                "subscribe: could not check access to {}: {e}",
                describe_node(table_id, Some(row_id))
            );
            false
        }
    }
}

// ── Event constructors ────────────────────────────────────────────────────────

pub fn flag_event(kind: EventKind, data: Flag) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::Flag(FlagEvent {
            kind: kind.into(),
            data: Some(data),
        })),
        ..Default::default()
    }
}
pub fn remark_event(kind: EventKind, data: Remark) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::Remark(RemarkEvent {
            kind: kind.into(),
            data: Some(data),
        })),
        ..Default::default()
    }
}
pub fn hidden_row_event(kind: EventKind, data: HiddenRow) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::HiddenRow(HiddenRowEvent {
            kind: kind.into(),
            data: Some(data),
        })),
        ..Default::default()
    }
}
pub fn hidden_col_event(kind: EventKind, data: HiddenCol) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::HiddenCol(HiddenColEvent {
            kind: kind.into(),
            data: Some(data),
        })),
        ..Default::default()
    }
}
pub fn custom_col_event(kind: EventKind, data: CustomCol) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::CustomCol(CustomColEvent {
            kind: kind.into(),
            data: Some(data),
        })),
        ..Default::default()
    }
}
pub fn row_class_event(kind: EventKind, data: RowClass) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::RowClass(RowClassEvent {
            kind: kind.into(),
            data: Some(data),
        })),
        ..Default::default()
    }
}
pub fn many_to_many_event(
    kind: EventKind,
    data: ManyToManyValue,
) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::ManyToMany(ManyToManyEvent {
            kind: kind.into(),
            data: Some(data),
        })),
        ..Default::default()
    }
}
pub fn cell_value_event(
    table_id: impl Into<String>,
    row_id: impl Into<String>,
    col_id: impl Into<String>,
    value_json: impl Into<String>,
) -> ServerEvent {
    cell_value_event_at(
        table_id,
        row_id,
        col_id,
        value_json,
        current_edit_clock(),
    )
}
/// `cell_value_event` of a cell the current edit changed besides its own, with that cell's clock.
fn cell_value_event_at(
    table_id: impl Into<String>,
    row_id: impl Into<String>,
    col_id: impl Into<String>,
    value_json: impl Into<String>,
    hlc: String,
) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::CellValue(CellValueEvent {
            table_id: table_id.into(),
            row_id: row_id.into(),
            col_id: col_id.into(),
            value_json: value_json.into(),
            hlc,
        })),
        ..Default::default()
    }
}
pub fn row_deleted_event(
    table_id: impl Into<String>,
    row_id: impl Into<String>,
) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::RowDeleted(RowDeletedEvent {
            table_id: table_id.into(),
            row_id: row_id.into(),
        })),
        ..Default::default()
    }
}
pub fn matrix_cell_event(op: &SetMatrixCellOp) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::MatrixCell(MatrixCellEvent {
            table_id: op.table_id.clone(),
            row_id: op.row_id.clone(),
            col_id: op.col_id.clone(),
            instance_id: op.instance_id.clone(),
            value_json: op.value_json.clone(),
            hlc: current_edit_clock(),
        })),
        ..Default::default()
    }
}
pub fn row_created_event(
    table_id: impl Into<String>,
    row_id: impl Into<String>,
    row_json: impl Into<String>,
) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::RowCreated(RowCreatedEvent {
            table_id: table_id.into(),
            row_id: row_id.into(),
            row_json: row_json.into(),
        })),
        ..Default::default()
    }
}
pub fn node_grant_event(op: &SetNodeGrantOp) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::NodeGrant(NodeGrantEvent {
            table_id: op.table_id.clone(),
            row_id: op.row_id.clone(),
            principal: op.principal.clone(),
            level: op.level.clone(),
        })),
        ..Default::default()
    }
}
pub fn store_error_event(
    method: impl Into<String>,
    message: impl Into<String>,
) -> ServerEvent {
    ServerEvent {
        payload: Some(server_event::Payload::StoreError(StoreErrorEvent {
            method: method.into(),
            message: message.into(),
        })),
        ..Default::default()
    }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    // ── record_id ─────────────────────────────────────────────────────────────

    struct DummyBackend; // needed to call SyncServiceImpl::record_id (static)

    #[async_trait]
    impl SyncBackend for DummyBackend {
        async fn list_flags(&self) -> anyhow::Result<Vec<Flag>> {
            Ok(vec![])
        }
        async fn list_remarks(&self) -> anyhow::Result<Vec<Remark>> {
            Ok(vec![])
        }
        async fn list_hidden_rows(&self) -> anyhow::Result<Vec<HiddenRow>> {
            Ok(vec![])
        }
        async fn list_hidden_columns(&self) -> anyhow::Result<Vec<HiddenCol>> {
            Ok(vec![])
        }
        async fn list_custom_columns(
            &self,
            _: &str,
        ) -> anyhow::Result<Vec<CustomCol>> {
            Ok(vec![])
        }
        async fn list_repos(
            &self,
            _: ListReposRequest,
        ) -> anyhow::Result<PagedRepos> {
            Ok(PagedRepos {
                rows_json: vec![],
                total: 0,
                page: 1,
                per_page: 50,
            })
        }
        async fn upsert_flag(
            &self,
            id: &str,
            key: &str,
            color: &str,
        ) -> anyhow::Result<Flag> {
            Ok(Flag {
                id: id.into(),
                key: key.into(),
                color: color.into(),
            })
        }
        async fn delete_flag(&self, _: &str) -> anyhow::Result<()> {
            Ok(())
        }
        async fn upsert_remark(
            &self,
            op: UpsertRemarkOp,
        ) -> anyhow::Result<Remark> {
            Ok(Remark {
                id: op.id,
                body: op.body,
                kind: op.kind,
                user_ids_can_read: op.user_ids_can_read,
                ..Default::default()
            })
        }
        async fn delete_remark(&self, _: &str) -> anyhow::Result<()> {
            Ok(())
        }
        async fn add_hidden_row(
            &self,
            id: &str,
            row_id: &str,
        ) -> anyhow::Result<HiddenRow> {
            Ok(HiddenRow {
                id: id.into(),
                row_id: row_id.into(),
            })
        }
        async fn remove_hidden_row(&self, _: &str) -> anyhow::Result<()> {
            Ok(())
        }
        async fn add_hidden_col(
            &self,
            id: &str,
            column_id: &str,
        ) -> anyhow::Result<HiddenCol> {
            Ok(HiddenCol {
                id: id.into(),
                column_id: column_id.into(),
            })
        }
        async fn remove_hidden_col(&self, _: &str) -> anyhow::Result<()> {
            Ok(())
        }
        async fn create_custom_col(
            &self,
            _: &str,
            id: &str,
            _: CreateCustomColOp,
        ) -> anyhow::Result<CustomCol> {
            Ok(CustomCol {
                id: id.into(),
                ..Default::default()
            })
        }
        async fn delete_custom_col(&self, _: &str) -> anyhow::Result<()> {
            Ok(())
        }
        async fn create_row_class(
            &self,
            op: CreateRowClassOp,
        ) -> anyhow::Result<RowClass> {
            Ok(RowClass {
                id: op.id,
                table_id: op.table_id,
                name: op.name,
                color: op.color,
            })
        }
        async fn delete_row_class(
            &self,
            _: &str,
            _: &str,
        ) -> anyhow::Result<()> {
            Ok(())
        }
        async fn set_many_to_many(
            &self,
            op: SetManyToManyOp,
        ) -> anyhow::Result<ManyToManyValue> {
            Ok(ManyToManyValue {
                table_id: op.table_id,
                row_id: op.row_id,
                field_id: op.field_id,
                item_ids: op.item_ids,
            })
        }
        async fn create_row(
            &self,
            op: CreateRowOp,
        ) -> anyhow::Result<serde_json::Value> {
            Ok(serde_json::json!({ "id": op.row_id }))
        }
        async fn delete_row(&self, _: &str, _: &str) -> anyhow::Result<()> {
            Ok(())
        }
        async fn place_row(&self, _: PlaceRowOp) -> anyhow::Result<String> {
            Ok("80".into())
        }
        async fn restore_row(
            &self,
            _: &str,
            row_id: &str,
        ) -> anyhow::Result<serde_json::Value> {
            Ok(serde_json::json!({ "id": row_id }))
        }
        async fn patch_cell(
            &self,
            _: PatchCellOp,
            _: &str,
        ) -> anyhow::Result<CellWriteResult> {
            Ok(CellWriteResult::Written)
        }
        async fn move_relation_item(
            &self,
            _: MoveRelationItemOp,
            _: &str,
        ) -> anyhow::Result<(bool, Vec<ManyToManyValue>)> {
            Ok((true, vec![]))
        }
        async fn set_matrix_cell(
            &self,
            _: SetMatrixCellOp,
        ) -> anyhow::Result<()> {
            Ok(())
        }
        async fn place_relation_item(
            &self,
            op: PlaceRelationItemOp,
        ) -> anyhow::Result<ManyToManyValue> {
            Ok(ManyToManyValue {
                table_id: op.table_id,
                row_id: op.row_id,
                field_id: op.field_id,
                item_ids: vec![op.item_id],
            })
        }
        async fn remove_relation_item(
            &self,
            op: RemoveRelationItemOp,
        ) -> anyhow::Result<ManyToManyValue> {
            Ok(ManyToManyValue {
                table_id: op.table_id,
                row_id: op.row_id,
                field_id: op.field_id,
                item_ids: vec![],
            })
        }
        /// Tables named "private…" are closed to everyone but user "owner"; others are open for editing;
        /// row "mine" of a private table is shared with user "ana" (edit).
        async fn access_level(
            &self,
            principals: &[String],
            table_id: &str,
            row_id: Option<&str>,
        ) -> anyhow::Result<AccessLevel> {
            let is =
                |principal: &str| principals.iter().any(|p| p == principal);
            if !table_id.starts_with("private") || is("user:owner") {
                return Ok(if is("user:owner") {
                    AccessLevel::Owner
                } else {
                    AccessLevel::Edit
                });
            }
            Ok(if row_id == Some("mine") && is("user:ana") {
                AccessLevel::Edit
            } else {
                AccessLevel::None
            })
        }
        async fn direct_grant(
            &self,
            _: &str,
            _: &str,
            principal: &str,
        ) -> anyhow::Result<AccessLevel> {
            Ok(if principal == "user:owner" {
                AccessLevel::Owner
            } else {
                AccessLevel::None
            })
        }
        async fn set_node_grant(
            &self,
            _: SetNodeGrantOp,
        ) -> anyhow::Result<()> {
            Ok(())
        }
        fn event_tx(&self) -> &EventTx {
            unimplemented!()
        }
    }

    type S = SyncServiceImpl<DummyBackend>;

    // ── authorize ─────────────────────────────────────────────────────────────

    fn person(user_id: &str) -> Option<Actor> {
        Some(Actor {
            user_id: user_id.into(),
            email: None,
        })
    }

    fn patch(table_id: &str, row_id: &str) -> OpPayload {
        OpPayload::PatchCell(PatchCellOp {
            table_id: table_id.into(),
            row_id: row_id.into(),
            col_id: "c".into(),
            value_json: "1".into(),
            base_json: String::new(),
        })
    }

    fn create_row(table_id: &str) -> OpPayload {
        OpPayload::CreateRow(CreateRowOp {
            table_id: table_id.into(),
            row_id: "new".into(),
            values_json: "{}".into(),
        })
    }

    async fn authorize_as(
        actor: Option<Actor>,
        payload: OpPayload,
    ) -> anyhow::Result<Vec<SetNodeGrantOp>> {
        with_actor(actor, authorize(&DummyBackend, &payload)).await
    }

    #[tokio::test]
    async fn edits_need_edit_access_on_the_node() {
        assert!(authorize_as(None, patch("open", "r1")).await.is_ok());
        let refused = authorize_as(person("bob"), patch("private_t", "r1"))
            .await
            .unwrap_err();
        assert!(
            refused.to_string().contains("needs edit access to row r1"),
            "{refused}"
        );
        // A definite "no": kept as refused by the client, not retried.
        assert!(refused.downcast_ref::<Refused>().is_some());
        assert!(authorize_as(person("ana"), patch("private_t", "mine"))
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn moving_a_node_needs_edit_on_both_parent_and_child() {
        let place = |item_id: &str| {
            OpPayload::PlaceRelationItem(PlaceRelationItemOp {
                table_id: "private_t".into(),
                row_id: "mine".into(),
                field_id: "parent_child".into(),
                item_id: item_id.into(),
                after_id: String::new(),
                before_id: String::new(),
            })
        };
        assert!(authorize_as(person("ana"), place("other")).await.is_err());
        assert!(authorize_as(person("owner"), place("other")).await.is_ok());
    }

    #[test]
    fn a_note_needs_note_access_and_a_comment_comment_access() {
        let remark = |kind: &str, table_id: &str| {
            OpPayload::UpsertRemark(UpsertRemarkOp {
                id: "r".into(),
                body: "b".into(),
                kind: kind.into(),
                user_ids_can_read: vec![],
                targets: vec![RemarkTarget {
                    row_id: "n1".into(),
                    column_id: "full_name".into(),
                    table_id: table_id.into(),
                    quote: String::new(),
                }],
            })
        };
        assert_eq!(
            access_needs(&remark("note", "t")),
            vec![need("t", Some("n1"), AccessLevel::Note)]
        );
        assert_eq!(
            access_needs(&remark("comment", "t")),
            vec![need("t", Some("n1"), AccessLevel::Comment)]
        );
        assert!(
            access_needs(&remark("comment", "")).is_empty(),
            "made outside a table: not checked"
        );
    }

    #[tokio::test]
    async fn new_nodes_get_their_creator_as_owner_where_needed() {
        let table = authorize_as(person("bob"), create_row(TABLES_REGISTRY))
            .await
            .unwrap();
        assert_eq!(
            (table[0].principal.as_str(), table[0].level.as_str()),
            ("user:bob", "owner")
        );
        let guest_table = authorize_as(None, create_row(TABLES_REGISTRY))
            .await
            .unwrap();
        assert_eq!(
            (
                guest_table[0].principal.as_str(),
                guest_table[0].level.as_str()
            ),
            ("public", "edit")
        );
        assert!(
            authorize_as(person("bob"), create_row("open"))
                .await
                .unwrap()
                .is_empty(),
            "the table already lets bob edit"
        );
        let child = authorize_as(person("ana"), create_row("private_t"))
            .await
            .unwrap();
        assert_eq!(child[0].principal, "user:ana");
        assert!(
            authorize_as(None, create_row("private_t")).await.is_err(),
            "signed out cannot add to a closed table"
        );
    }

    #[tokio::test]
    async fn grant_changes_need_admin_and_owners_need_owner() {
        let share = |principal: &str, level: &str| {
            OpPayload::SetNodeGrant(SetNodeGrantOp {
                table_id: "private_t".into(),
                row_id: "mine".into(),
                principal: principal.into(),
                level: level.into(),
            })
        };
        assert!(
            authorize_as(person("ana"), share("user:bob", "view"))
                .await
                .is_err(),
            "edit is not admin"
        );
        assert!(authorize_as(
            person("owner"),
            share("email:bob@example.com", "edit")
        )
        .await
        .is_ok());
        assert!(
            authorize_as(
                person("owner"),
                share("email:Bob@example.com", "edit")
            )
            .await
            .is_err(),
            "emails are stored lowercased"
        );
        assert!(authorize_as(person("owner"), share("user:bob", "root"))
            .await
            .is_err());
        assert!(
            authorize_as(person("owner"), share("user:owner", ""))
                .await
                .is_ok(),
            "an owner can step down"
        );
    }

    #[test]
    fn record_id_uses_provided_id() {
        assert_eq!(S::record_id("op:abc123", "explicit-id"), "explicit-id");
    }

    #[test]
    fn record_id_falls_back_to_op_id_suffix() {
        assert_eq!(S::record_id("op:abc123", ""), "abc123");
    }

    #[test]
    fn record_id_uses_full_op_id_when_no_colon() {
        assert_eq!(S::record_id("plainopid", ""), "plainopid");
    }

    // ── event constructors ────────────────────────────────────────────────────

    #[test]
    fn flag_event_has_correct_payload() {
        let ev = flag_event(
            EventKind::Upsert,
            Flag {
                id: "1".into(),
                key: "k".into(),
                color: "red".into(),
            },
        );
        assert!(matches!(ev.payload, Some(server_event::Payload::Flag(_))));
    }

    #[test]
    fn store_error_event_carries_method_and_message() {
        let ev = store_error_event("list_flags", "db error");
        if let Some(server_event::Payload::StoreError(e)) = ev.payload {
            assert_eq!(e.method, "list_flags");
            assert_eq!(e.message, "db error");
        } else {
            panic!("wrong payload variant");
        }
    }

    // ── dispatch (tokio async tests) ──────────────────────────────────────────

    #[tokio::test]
    async fn an_edit_sent_again_is_logged_under_the_same_ids() {
        let ids = || {
            with_edit(
                "V1StGXR8Z5jdHi6BmyT3a",
                "1796640074140-00000-I3S5qbFf",
                async { (next_edit_log_id(), next_edit_log_id()) },
            )
        };
        let first = ids().await;
        assert_eq!(
            first,
            (
                Some("V1StGXR8Z5jdHi6BmyT3a".into()),
                Some("V1StGXR8Z5jdHi6BmyT3a__2".into())
            )
        );
        assert_eq!(ids().await, first);
        assert_eq!(next_edit_log_id(), None);
        assert_eq!(with_edit("", "", async { next_edit_log_id() }).await, None);
    }

    #[tokio::test]
    async fn a_cell_event_carries_the_clock_of_its_edit() {
        let clock_of = |event: ServerEvent| match event.payload {
            Some(server_event::Payload::CellValue(cell)) => cell.hlc,
            _ => panic!("not a cell event"),
        };
        let event = with_edit(
            "V1StGXR8Z5jdHi6BmyT3a",
            "1796640074140-00000-I3S5qbFf",
            async { cell_value_event("t", "r", "c", "1") },
        )
        .await;
        assert_eq!(clock_of(event), "1796640074140-00000-I3S5qbFf");
        assert_eq!(clock_of(cell_value_event("t", "r", "c", "1")), "");
    }

    #[tokio::test]
    async fn dispatch_upsert_flag_broadcasts_flag_event() {
        let svc = SyncServiceImpl::new(DummyBackend);
        let op = OpPayload::UpsertFlag(UpsertFlagOp {
            id: "f1".into(),
            key: "header:name".into(),
            color: "blue".into(),
        });
        let (ev, resp) = svc.dispatch("op:f1".into(), op, "").await.unwrap();
        assert!(matches!(
            ev[0].payload,
            Some(server_event::Payload::Flag(_))
        ));
        assert!(!resp.is_empty());
    }

    #[tokio::test]
    async fn dispatch_delete_flag_returns_empty_response() {
        let svc = SyncServiceImpl::new(DummyBackend);
        let op = OpPayload::DeleteFlag(DeleteFlagOp {
            key: "header:name".into(),
        });
        let (_, resp) = svc.dispatch("op:del".into(), op, "").await.unwrap();
        assert!(resp.is_empty());
    }

    #[tokio::test]
    async fn dispatch_create_row_broadcasts_row_created() {
        let svc = SyncServiceImpl::new(DummyBackend);
        let op = OpPayload::CreateRow(CreateRowOp {
            table_id: "t1".into(),
            row_id: "r1".into(),
            values_json: r#"{"full_name":"A"}"#.into(),
        });
        let (ev, resp) =
            svc.dispatch("create_row:r1".into(), op, "").await.unwrap();
        match &ev[0].payload {
            Some(server_event::Payload::RowCreated(created)) => {
                assert_eq!(
                    (created.table_id.as_str(), created.row_id.as_str()),
                    ("t1", "r1")
                );
            }
            other => panic!("expected RowCreated, got {other:?}"),
        }
        assert!(!resp.is_empty());
    }

    #[tokio::test]
    async fn dispatch_patch_cell_broadcasts_cell_value() {
        let svc = SyncServiceImpl::new(DummyBackend);
        let op = OpPayload::PatchCell(PatchCellOp {
            table_id: "t1".into(),
            row_id: "r1".into(),
            col_id: "when_done".into(),
            value_json: "null".into(),
            base_json: String::new(),
        });
        let (ev, _) = svc
            .dispatch("patch_cell:t1:r1:when_done".into(), op, "")
            .await
            .unwrap();
        assert!(matches!(
            ev[0].payload,
            Some(server_event::Payload::CellValue(_))
        ));
    }

    #[tokio::test]
    async fn dispatch_place_relation_item_broadcasts_resulting_list() {
        let svc = SyncServiceImpl::new(DummyBackend);
        let op = OpPayload::PlaceRelationItem(PlaceRelationItemOp {
            table_id: "t1".into(),
            row_id: "parent".into(),
            field_id: "parent_child".into(),
            item_id: "child".into(),
            after_id: "older".into(),
            before_id: String::new(),
        });
        let (ev, _) = svc
            .dispatch(
                "place_relation_item:t1:parent:parent_child:child".into(),
                op,
                "",
            )
            .await
            .unwrap();
        match &ev[0].payload {
            Some(server_event::Payload::ManyToMany(event)) => {
                assert_eq!(
                    event.data.as_ref().map(|value| value.item_ids.clone()),
                    Some(vec!["child".to_string()])
                );
            }
            other => panic!("expected ManyToMany, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn dispatch_row_ops_require_table_id() {
        let svc = SyncServiceImpl::new(DummyBackend);
        let op = OpPayload::DeleteRow(DeleteRowOp {
            table_id: String::new(),
            row_id: "r1".into(),
        });
        assert!(svc.dispatch("delete_row:r1".into(), op, "").await.is_err());
    }

    #[tokio::test]
    async fn changes_to_virtual_tables_are_refused() {
        let create = OpPayload::CreateRow(CreateRowOp {
            table_id: "__columns__:t1".into(),
            row_id: "r1".into(),
            ..Default::default()
        });
        let place = OpPayload::PlaceRelationItem(PlaceRelationItemOp {
            table_id: "__columns__:t1".into(),
            row_id: "a".into(),
            field_id: "parent_child".into(),
            item_id: "b".into(),
            ..Default::default()
        });
        for op in [create, place] {
            let error =
                authorize(&DummyBackend, &op).await.unwrap_err().to_string();
            assert!(error.contains("columns setup is local-only"), "{error}");
        }
    }

    #[tokio::test]
    async fn dispatch_create_custom_col_requires_table_id() {
        let svc = SyncServiceImpl::new(DummyBackend);
        let op = OpPayload::CreateCustomCol(CreateCustomColOp {
            id: "c1".into(),
            title: "Stars".into(),
            table_id: String::new(),
            ..Default::default()
        });
        assert!(svc.dispatch("op:c1".into(), op, "").await.is_err());
    }
}

#[cfg(test)]
mod actor_tests {
    use super::*;

    #[tokio::test]
    async fn current_actor_is_scoped_to_the_work() {
        assert_eq!(current_actor(), None);
        let ana = Actor {
            user_id: "u1".into(),
            email: Some("ana@example.com".into()),
        };
        let seen =
            with_actor(Some(ana.clone()), async { current_actor() }).await;
        assert_eq!(seen, Some(ana));
        assert_eq!(current_actor(), None, "outside the scope nobody is acting");
    }
}
