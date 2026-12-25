//! Sync corner cases, end to end: ops from several devices (some offline, delivered late or twice) go
//! through the sync service (as the gRPC server applies them) into every configured Postgres (Supabase and
//! Neon, each in its own `_test_` schema). Skipped when no database is configured.
//!
//! One test: a fresh schema costs minutes on far-away databases, so every scenario shares one, each in its
//! own table, and they run concurrently. A failure names the scenario.
//!
//!   cargo test tests_sync -- --nocapture

use super::{test_databases::make_telling_multi_test_store, tests_integration::fetch_row};
use super::{DataStore, DatabaseStore};
use crate::app_state::AppState;
use crate::sync_backend::Backend;
use std::sync::Arc;
use sync_model::access::AccessLevel;
use sync_model::hlc::Clock;
use sync_model::proto::{
    client_op::Payload, server_event, sync_server::Sync, ClientOp, CreateRowOp, DeleteRowOp, MoveRelationItemOp, OpResult,
    PatchCellOp, PlaceRelationItemOp, ServerEvent, TouchRowOp,
};
use sync_model::service::{Announced, Announcer, SyncService};

const CHILDREN: &str = "parent_child";
/// Scenarios running at once (each holds a database connection while it applies an op).
const CONCURRENT_SCENARIOS: usize = 4;

/// Each database on its own, for scenarios that make them diverge on purpose (set before scenarios run).
static DATABASES: std::sync::OnceLock<Vec<Arc<dyn DatabaseStore>>> = std::sync::OnceLock::new();

/// One scenario: its own table (open for editing to everyone; access is tested elsewhere) in the shared store.
/// Node ids are global (all tables share one node store), so a scenario's node "plan" is `plan_<suffix>`.
struct Scenario {
    table: String,
    suffix: String,
    service: SyncService<Backend>,
    store: Arc<dyn DataStore>,
    events: tokio::sync::broadcast::Receiver<Arc<Announced>>,
}

impl Scenario {
    async fn new(store: Arc<dyn DataStore>, name: &str, nodes: &[&str]) -> Self {
        let started = std::time::Instant::now();
        let suffix = nanoid::nanoid!(6, &ALPHANUMERIC);
        let table = format!("sync_{name}_{suffix}");
        store.create_table(&table, name).await.unwrap();
        store.set_node_grant("tables", &table, "public", AccessLevel::Edit.into(), &super::pg::write_hlc()).await.unwrap();
        for node in nodes {
            store.create_row(&table, &format!("{node}_{suffix}"), Some(node), None).await.unwrap();
        }
        eprintln!("[{name}] table + {} nodes in {} ms", nodes.len(), started.elapsed().as_millis());
        let announcer = Announcer::default();
        let events = announcer.listen();
        let service = AppState::new(store.clone(), announcer).sync_service();
        Self { table, suffix, service, store, events }
    }

    /// The id of the scenario's node `name`.
    fn id(&self, name: &str) -> String {
        if name.is_empty() { String::new() } else { format!("{name}_{}", self.suffix) }
    }

    /// The scenario's name of node `id`.
    fn name_of(&self, id: &str) -> String {
        id.strip_suffix(&format!("_{}", self.suffix)).unwrap_or(id).to_string()
    }

    fn rename(&self, node: &str, name: &str) -> Payload {
        self.cell(node, "full_name", serde_json::json!(name))
    }

    fn cell(&self, node: &str, column: &str, value: serde_json::Value) -> Payload {
        Payload::PatchCell(PatchCellOp { table_id: self.table.clone(), row_id: self.id(node), col_id: column.into(), value_json: value.to_string(), base_json: String::new() })
    }

    /// A text edit that says what the text was when the user started (so it merges with edits made meanwhile).
    fn edit_text(&self, node: &str, column: &str, base: &str, text: &str) -> Payload {
        self.edit_from(node, column, serde_json::json!(base), serde_json::json!(text))
    }

    /// An edit of a cell that held `base` when the user started.
    fn edit_from(&self, node: &str, column: &str, base: serde_json::Value, value: serde_json::Value) -> Payload {
        Payload::PatchCell(PatchCellOp {
            table_id: self.table.clone(),
            row_id: self.id(node),
            col_id: column.into(),
            value_json: value.to_string(),
            base_json: base.to_string(),
        })
    }

    fn open(&self, node: &str) -> Payload {
        Payload::TouchRow(TouchRowOp { table_id: self.table.clone(), row_id: self.id(node), when: chrono::Utc::now().to_rfc3339() })
    }

    fn delete(&self, node: &str) -> Payload {
        Payload::DeleteRow(DeleteRowOp { table_id: self.table.clone(), row_id: self.id(node) })
    }

    /// Moves `node` from `from` (empty: top level) into `to`, first.
    fn move_into(&self, node: &str, from: &str, to: &str) -> Payload {
        Payload::MoveRelationItem(MoveRelationItemOp {
            table_id: self.table.clone(),
            row_id: self.id(to),
            field_id: CHILDREN.into(),
            item_id: self.id(node),
            after_id: String::new(),
            before_id: String::new(),
            from_row_id: self.id(from),
        })
    }

    fn place_into(&self, node: &str, parent: &str) -> Payload {
        Payload::PlaceRelationItem(PlaceRelationItemOp {
            table_id: self.table.clone(),
            row_id: self.id(parent),
            field_id: CHILDREN.into(),
            item_id: self.id(node),
            after_id: String::new(),
            before_id: String::new(),
        })
    }

    /// Delivers an op to the server; panics on a transport-level failure (none is expected here).
    async fn send(&self, op: ClientOp) -> OpResult {
        let started = std::time::Instant::now();
        let result = self.service.apply_op(tonic::Request::new(op)).await.expect("apply_op answered").into_inner();
        eprintln!("[{}] apply_op: ok={} in {} ms {}", self.table, result.ok, started.elapsed().as_millis(), result.error);
        result
    }

    async fn applied(&self, op: ClientOp) -> bool {
        let result = self.send(op).await;
        assert!(result.ok, "op refused: {}", result.error);
        serde_json::from_slice::<serde_json::Value>(&result.response).ok().and_then(|response| response["applied"].as_bool()).unwrap_or(true)
    }

    /// `applied`, sent by signed-in user `user_id` (as the server's auth check marks a request).
    async fn applied_as(&self, user_id: &str, op: ClientOp) -> bool {
        let mut request = tonic::Request::new(op);
        request.extensions_mut().insert(crate::auth::Actor { user_id: user_id.to_string(), email: None });
        let result = self.service.apply_op(request).await.expect("apply_op answered").into_inner();
        assert!(result.ok, "op refused: {}", result.error);
        true
    }

    /// The edits of this scenario's table, of node `node`, or of its cell `column` (by `who`), newest first.
    async fn history(&self, node: Option<&str>, column: Option<&str>, who: Option<&str>) -> super::HistoryPage {
        let query = sync_model::history::HistoryQuery {
            table_ids: Some(vec![self.table.clone()]),
            row_id: node.map(|node| self.id(node)),
            column_id: column.map(str::to_owned),
            who: who.map(|who| self.id(who)),
            limit: 50,
            ..Default::default()
        };
        self.store.edit_history(&query).await.expect("history read")
    }

    /// The nodes `who` used last (in this scenario's table, or in any), the latest first.
    async fn recently_used(&self, who: &str, in_any_table: bool) -> Vec<super::RecentNode> {
        let table_id = (!in_any_table).then(|| self.table.clone());
        let query = sync_model::history::UsesQuery { who: Some(self.id(who)), table_id, limit: 10 };
        self.store.recently_used(&query).await.expect("recently used read")
    }

    async fn row(&self, node: &str) -> serde_json::Value {
        fetch_row(self.store.as_ref(), &self.table, &self.id(node)).await.unwrap_or_else(|| panic!("node {node} not listed"))
    }

    async fn children(&self, node: &str) -> Vec<String> {
        let row = self.row(node).await;
        row[CHILDREN].as_array().into_iter().flatten().filter_map(|id| id.as_str().map(|id| self.name_of(id))).collect()
    }

    /// Parents of `node` (every node listing it as a child).
    async fn parents(&self, node: &str, among: &[&str]) -> Vec<String> {
        let mut parents = Vec::new();
        for candidate in among {
            if self.children(candidate).await.iter().any(|child| child == node) {
                parents.push(candidate.to_string());
            }
        }
        parents
    }

    /// The events announced since the last look.
    fn announced(&mut self) -> Vec<ServerEvent> {
        std::iter::from_fn(|| self.events.try_recv().ok()).map(|announced| announced.event.clone()).collect()
    }

    /// The operation (and which of its events) of each event announced since the last look.
    fn announced_operations(&mut self) -> Vec<(String, u32)> {
        self.announced().into_iter().map(|event| (event.operation_id, event.operation_part)).collect()
    }

    /// The last cell value broadcast for `node`'s `column`.
    fn last_cell_event(&mut self, node: &str, column: &str) -> Option<String> {
        let mut last = None;
        for event in self.announced() {
            if let Some(server_event::Payload::CellValue(value)) = event.payload {
                if value.table_id == self.table && value.row_id == self.id(node) && value.col_id == column {
                    last = Some(value.value_json);
                }
            }
        }
        last
    }
}

const ALPHANUMERIC: [char; 36] = [
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v',
    'w', 'x', 'y', 'z', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
];

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64
}

/// A device: stamps its ops with its own clock at the moment the user acted.
struct Device {
    clock: Clock,
}

impl Device {
    fn new(name: &str) -> Self {
        Self { clock: Clock::new(name) }
    }

    /// An op made `ago_ms` ago (an offline device's ops reach the server long after they were made).
    fn op(&mut self, ago_ms: u64, payload: Payload) -> ClientOp {
        ClientOp {
            op_id: nanoid::nanoid!(),
            seq: 0,
            hlc: self.clock.tick(now_ms() - ago_ms),
            operation_id: sync_model::operations::new_operation_id(),
            payload: Some(payload),
        }
    }
}

type ScenarioFuture = std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>;

/// Every scenario, concurrently, in one shared schema; then one report naming each that failed.
#[tokio::test]
async fn sync_corner_cases() {
    let problems = Announcer::default();
    let mut told_problems = problems.listen();
    let (store, databases) = make_telling_multi_test_store(problems).await;
    let store: Arc<dyn DataStore> = store;
    let _ = DATABASES.set(databases.iter().map(|database| database.database.clone()).collect());
    let started = std::time::Instant::now();
    let scenarios: Vec<(&str, fn(Arc<dyn DataStore>) -> ScenarioFuture)> = vec![
        ("later_edit_wins_when_the_earlier_arrives_last", |store| Box::pin(later_edit_of_a_cell_wins_when_the_earlier_arrives_last(store))),
        ("later_edit_wins_when_it_arrives_last", |store| Box::pin(later_edit_of_a_cell_wins_when_it_arrives_last(store))),
        ("different_cells_never_conflict", |store| Box::pin(edits_of_different_cells_never_conflict(store))),
        ("delivered_twice", |store| Box::pin(an_op_delivered_twice_changes_nothing_more(store))),
        ("clock_far_ahead", |store| Box::pin(a_clock_running_far_ahead_does_not_win_forever(store))),
        ("edit_of_deleted_node", |store| Box::pin(edit_of_a_node_deleted_elsewhere_is_refused_at_once(store))),
        ("not_json", |store| Box::pin(a_value_that_is_not_json_is_refused_at_once(store))),
        ("moves_of_different_nodes", |store| Box::pin(moves_of_different_nodes_both_stand(store))),
        ("concurrent_moves_later_wins", |store| Box::pin(concurrent_moves_of_one_node_later_wins(store))),
        ("move_after_it_moved_on", |store| Box::pin(concurrent_move_finds_the_node_after_it_moved_on(store))),
        ("move_into_own_subtree", |store| Box::pin(a_move_into_its_own_subtree_is_refused(store))),
        ("move_into_deleted_node", |store| Box::pin(a_move_into_a_node_deleted_elsewhere_is_refused_and_the_node_stays(store))),
        ("adding_a_parent_keeps_the_others", |store| Box::pin(adding_a_parent_keeps_the_others(store))),
        ("two_edits_of_one_note_both_kept", |store| Box::pin(two_edits_of_one_note_are_both_kept(store))),
        ("same_words_changed_later_wins", |store| Box::pin(the_same_words_changed_on_two_devices_later_wins(store))),
        ("conflict_kept_until_chosen", |store| Box::pin(a_conflict_keeps_both_values_until_someone_chooses(store))),
        ("created_values_carry_the_devices_clock", |store| Box::pin(a_created_nodes_values_carry_the_devices_clock(store))),
        ("names_merge_too", |store| Box::pin(concurrent_renames_of_different_words_merge(store))),
        ("diverged_databases_converge", |store| Box::pin(databases_that_diverged_converge_on_the_next_read(store))),
        ("history", |store| Box::pin(every_edit_is_in_the_history_with_who_and_when(store))),
        ("recently_used", |store| Box::pin(the_recently_used_are_each_persons_own(store))),
    ];
    let count = scenarios.len();
    let limit = Arc::new(tokio::sync::Semaphore::new(CONCURRENT_SCENARIOS));
    let tasks: Vec<_> = scenarios
        .into_iter()
        .map(|(name, scenario)| {
            let (store, limit) = (store.clone(), limit.clone());
            (name, tokio::spawn(async move {
                let _permit = limit.acquire_owned().await.unwrap();
                let started = std::time::Instant::now();
                scenario(store).await;
                eprintln!("scenario {name}: passed in {} ms", started.elapsed().as_millis());
            }))
        })
        .collect();
    let mut failed = Vec::new();
    for (name, task) in tasks {
        if let Err(error) = task.await {
            let message = error.try_into_panic().ok().and_then(|panic| {
                panic.downcast_ref::<String>().cloned().or_else(|| panic.downcast_ref::<&str>().map(|text| text.to_string()))
            });
            failed.push(format!("{name}: {}", message.unwrap_or_else(|| "cancelled".into())));
        }
    }
    eprintln!("sync corner cases: {count} scenarios ({} failed) in {} ms", failed.len(), started.elapsed().as_millis());
    // A write that one database took and another did not is a divergence, even when the op reported ok.
    let told = std::iter::from_fn(|| told_problems.try_recv().ok()).filter_map(|announced| match &announced.event.payload {
        Some(server_event::Payload::StoreError(problem)) => Some(problem.message.clone()),
        _ => None,
    });
    let partial_failures: Vec<String> = told.filter(|message| message.contains(" refused: ")).collect();
    for failure in &partial_failures {
        eprintln!("partial write failure: {failure}");
    }
    assert!(partial_failures.is_empty(), "{} writes failed on one database only", partial_failures.len());
    assert!(failed.is_empty(), "failed scenarios:\n{}", failed.join("\n"));
}

// ── Cells: the later edit wins ────────────────────────────────────────────────

async fn later_edit_of_a_cell_wins_when_the_earlier_arrives_last(store: Arc<dyn DataStore>) {
    let mut h = Scenario::new(store.clone(), "later_edit_of_a_cell_wins_when_the_earlier_arrives_last", &["plan"]).await;
    let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
    let offline_edit = phone.op(60_000, h.rename("plan", "Phone (offline, a minute ago)"));
    assert!(h.applied(laptop.op(10_000, h.rename("plan", "Laptop"))).await);

    // The phone comes back online: its older edit does not overwrite the newer one…
    assert!(!h.applied(offline_edit).await, "older edit reported as not applied");
    assert_eq!(h.row("plan").await["full_name"], "Laptop");
    // …and every screen (the phone's, which shows its own value) is told the value that won.
    assert_eq!(h.last_cell_event("plan", "full_name").as_deref(), Some("\"Laptop\""));
}

async fn later_edit_of_a_cell_wins_when_it_arrives_last(store: Arc<dyn DataStore>) {
    let h = Scenario::new(store.clone(), "later_edit_of_a_cell_wins_when_it_arrives_last", &["plan"]).await;
    let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
    let offline_edit = phone.op(5_000, h.cell("plan", "notes", serde_json::json!("phone, later")));
    assert!(h.applied(laptop.op(30_000, h.cell("plan", "notes", serde_json::json!("laptop, earlier")))).await);
    assert!(h.applied(offline_edit).await);
    assert_eq!(h.row("plan").await["notes"], "phone, later");
}

async fn edits_of_different_cells_never_conflict(store: Arc<dyn DataStore>) {
    let h = Scenario::new(store.clone(), "edits_of_different_cells_never_conflict", &["plan"]).await;
    let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
    let offline_edit = phone.op(60_000, h.cell("plan", "notes", serde_json::json!("from the phone")));
    assert!(h.applied(laptop.op(1_000, h.rename("plan", "Renamed on the laptop"))).await);
    assert!(h.applied(offline_edit).await, "an older edit of another cell still applies");
    let row = h.row("plan").await;
    assert_eq!((row["full_name"].as_str(), row["notes"].as_str()), (Some("Renamed on the laptop"), Some("from the phone")));
}

async fn an_op_delivered_twice_changes_nothing_more(store: Arc<dyn DataStore>) {
    let mut h = Scenario::new(store.clone(), "an_op_delivered_twice_changes_nothing_more", &["plan", "parent"]).await;
    let mut laptop = Device::new("laptop");
    let edit = laptop.op(1_000, h.rename("plan", "Once"));
    assert!(h.applied(edit.clone()).await);
    h.applied(edit.clone()).await; // a resend (its answer was lost)
    assert_eq!(h.row("plan").await["full_name"], "Once");
    assert_eq!(h.announced_operations(), vec![(edit.operation_id, 0)], "announced once, under the operation's id");

    let placing = laptop.op(500, h.move_into("plan", "", "parent"));
    assert!(h.applied(placing.clone()).await);
    h.applied(placing).await;
    assert_eq!(h.children("parent").await, vec!["plan"], "not listed twice");

    // Resent after someone brought the node back: the deletion is not done a second time.
    let deletion = laptop.op(0, h.delete("plan"));
    assert!(h.applied(deletion.clone()).await);
    h.store.restore_row(&h.table, &h.id("plan")).await.unwrap();
    h.applied(deletion).await;
    h.row("plan").await;
}

async fn a_clock_running_far_ahead_does_not_win_forever(store: Arc<dyn DataStore>) {
    let h = Scenario::new(store.clone(), "a_clock_running_far_ahead_does_not_win_forever", &["plan"]).await;
    let mut fast = Device::new("fast");
    let mut laptop = Device::new("laptop");
    let a_day_ahead = ClientOp { hlc: sync_model::hlc::format(now_ms() + 86_400_000, 0, "fast"), ..fast.op(0, h.rename("plan", "Fast clock")) };
    assert!(h.applied(a_day_ahead).await);
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    assert!(h.applied(laptop.op(0, h.rename("plan", "Edited after it"))).await, "the far-future stamp was taken as the server's now");
    assert_eq!(h.row("plan").await["full_name"], "Edited after it");
}

// ── Refusals: told at once, never retried for minutes ─────────────────────────

async fn edit_of_a_node_deleted_elsewhere_is_refused_at_once(store: Arc<dyn DataStore>) {
    let h = Scenario::new(store.clone(), "edit_of_a_node_deleted_elsewhere_is_refused_at_once", &["plan"]).await;
    let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
    let offline_edit = phone.op(60_000, h.rename("plan", "Edited offline"));
    let delete = laptop.op(10_000, h.delete("plan"));
    assert!(h.applied(delete).await);
    let result = h.send(offline_edit).await;
    assert!(!result.ok, "refused (kept on the phone with Retry / Discard), not retried as a server failure");
    assert!(result.error.contains("deleted"), "says why: {}", result.error);
}

async fn a_value_that_is_not_json_is_refused_at_once(store: Arc<dyn DataStore>) {
    let h = Scenario::new(store.clone(), "a_value_that_is_not_json_is_refused_at_once", &["plan"]).await;
    let op = ClientOp {
        payload: Some(Payload::PatchCell(PatchCellOp { table_id: h.table.clone(), row_id: h.id("plan"), col_id: "notes".into(), value_json: "{oops".into(), base_json: String::new() })),
        ..Device::new("laptop").op(0, h.rename("plan", ""))
    };
    let result = h.send(op).await;
    assert!(!result.ok && result.error.contains("JSON"), "{}", result.error);
}

// ── Moves ─────────────────────────────────────────────────────────────────────

/// B moved into A on one device while, offline, A was moved into C on another: both moves stand: C › A › B.
async fn moves_of_different_nodes_both_stand(store: Arc<dyn DataStore>) {
    for phone_first in [false, true] {
        let h = Scenario::new(store.clone(), "moves_of_different_nodes_both_stand", &["a", "b", "c"]).await;
        let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
        let offline_move = phone.op(60_000, h.move_into("a", "", "c"));
        let online_move = laptop.op(10_000, h.move_into("b", "", "a"));
        if phone_first {
            assert!(h.applied(offline_move).await);
            assert!(h.applied(online_move).await);
        } else {
            assert!(h.applied(online_move).await);
            assert!(h.applied(offline_move).await);
        }
        assert_eq!(h.children("c").await, vec!["a"], "phone_first={phone_first}");
        assert_eq!(h.children("a").await, vec!["b"], "phone_first={phone_first}");
        assert!(h.children("b").await.is_empty());
        assert_eq!(h.parents("c", &["a", "b", "c"]).await, Vec::<String>::new(), "C stays at the top: path C › A › B");
    }
}

/// One node moved to different places on two devices: it ends up in one place, the later move's.
async fn concurrent_moves_of_one_node_later_wins(store: Arc<dyn DataStore>) {
    let nodes = ["p", "x", "b", "c"];
    for later_arrives_last in [false, true] {
        let h = Scenario::new(store.clone(), "concurrent_moves_of_one_node_later_wins", &nodes).await;
        assert!(h.applied(Device::new("setup").op(120_000, h.place_into("x", "p"))).await);
        let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
        let earlier = phone.op(60_000, h.move_into("x", "p", "c"));
        let later = laptop.op(10_000, h.move_into("x", "p", "b"));
        if later_arrives_last {
            assert!(h.applied(earlier).await);
            assert!(h.applied(later).await, "the later move takes it from where the earlier put it");
        } else {
            assert!(h.applied(later).await);
            assert!(!h.applied(earlier).await, "the earlier move, arriving last, is not applied");
        }
        assert_eq!(h.parents("x", &nodes).await, vec!["b"], "later_arrives_last={later_arrives_last}");
    }
}

/// The later move wins even when the earlier one's node moved on again meanwhile (its entry remembers
/// every parent it came from).
async fn concurrent_move_finds_the_node_after_it_moved_on(store: Arc<dyn DataStore>) {
    let nodes = ["p", "x", "b", "c", "d"];
    let h = Scenario::new(store.clone(), "concurrent_move_finds_the_node_after_it_moved_on", &nodes).await;
    assert!(h.applied(Device::new("setup").op(120_000, h.place_into("x", "p"))).await);
    let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
    assert!(h.applied(laptop.op(90_000, h.move_into("x", "p", "b"))).await);
    let offline_move = phone.op(60_000, h.move_into("x", "p", "c"));
    assert!(h.applied(laptop.op(30_000, h.move_into("x", "b", "d"))).await);
    // The phone's move (60 s ago) is older than the laptop's last (30 s ago): x stays in d.
    assert!(!h.applied(offline_move).await);
    assert_eq!(h.parents("x", &nodes).await, vec!["d"]);
    // A move newer than all of them takes it from d.
    assert!(h.applied(phone.op(0, h.move_into("x", "p", "c"))).await);
    assert_eq!(h.parents("x", &nodes).await, vec!["c"]);
}

/// B into A on one device, A into B on another: the second would detach both from the tree, so it is
/// refused and nothing disappears.
async fn a_move_into_its_own_subtree_is_refused(store: Arc<dyn DataStore>) {
    let nodes = ["a", "b"];
    let h = Scenario::new(store.clone(), "a_move_into_its_own_subtree_is_refused", &nodes).await;
    let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
    let offline_move = phone.op(60_000, h.move_into("a", "", "b"));
    assert!(h.applied(laptop.op(10_000, h.move_into("b", "", "a"))).await);
    let result = h.send(offline_move).await;
    assert!(!result.ok && result.error.contains("inside"), "{}", result.error);
    assert_eq!(h.children("a").await, vec!["b"]);
    assert!(h.children("b").await.is_empty(), "a is not under b");
    assert!(h.parents("a", &nodes).await.is_empty(), "a still at the top, reachable");

    // Placing (paste) into its own subtree is refused too, and into itself.
    assert!(!h.send(laptop.op(0, h.place_into("a", "b"))).await.ok);
    assert!(!h.send(laptop.op(0, h.place_into("a", "a"))).await.ok);
}

async fn a_move_into_a_node_deleted_elsewhere_is_refused_and_the_node_stays(store: Arc<dyn DataStore>) {
    let nodes = ["p", "x", "c"];
    let h = Scenario::new(store.clone(), "a_move_into_a_node_deleted_elsewhere_is_refused_and_the_node_stays", &nodes).await;
    assert!(h.applied(Device::new("setup").op(120_000, h.place_into("x", "p"))).await);
    let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
    let offline_move = phone.op(60_000, h.move_into("x", "p", "c"));
    assert!(h.applied(laptop.op(10_000, h.delete("c"))).await);
    let result = h.send(offline_move).await;
    assert!(!result.ok && result.error.contains("deleted"), "{}", result.error);
    assert_eq!(h.children("p").await, vec!["x"], "x stays where it was, not hidden under a deleted node");
}

// ── Parents are only ever added ───────────────────────────────────────────────

async fn adding_a_parent_keeps_the_others(store: Arc<dyn DataStore>) {
    let nodes = ["p1", "p2", "x", "y"];
    let h = Scenario::new(store.clone(), "adding_a_parent_keeps_the_others", &nodes).await;
    let mut laptop = Device::new("laptop");
    assert!(h.applied(laptop.op(3_000, h.place_into("x", "p1"))).await);
    assert!(h.applied(laptop.op(2_000, h.place_into("x", "p2"))).await);
    assert_eq!(h.parents("x", &nodes).await, vec!["p1", "p2"], "a second parent, the first kept");

    // A whole children list sent as a cell (e.g. picked in a cell) adds, never drops what is there.
    assert!(h.applied(laptop.op(1_000, h.cell("p1", CHILDREN, serde_json::json!(["y"])))).await);
    assert_eq!(h.children("p1").await, vec!["x", "y"]);

    // Moving x out of p2 leaves its place in p1 alone.
    assert!(h.applied(laptop.op(0, h.move_into("x", "p2", "y"))).await);
    assert_eq!(h.parents("x", &nodes).await, vec!["p1", "y"]);
}

// ── Text cells: concurrent edits merge ────────────────────────────────────────

/// The phone, offline, added to a note while the laptop edited its start: both edits are in the note,
/// whichever reaches the server first, and every screen is told the merged text.
async fn two_edits_of_one_note_are_both_kept(store: Arc<dyn DataStore>) {
    for phone_first in [false, true] {
        let mut h = Scenario::new(store.clone(), "two_edits_of_one_note_are_both_kept", &["plan"]).await;
        let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
        assert!(h.applied(laptop.op(120_000, h.cell("plan", "notes", serde_json::json!("Buy milk")))).await);
        let offline = phone.op(60_000, h.edit_text("plan", "notes", "Buy milk", "Buy milk and eggs"));
        let online = laptop.op(10_000, h.edit_text("plan", "notes", "Buy milk", "Today: buy milk"));
        let (first, second) = if phone_first { (offline, online) } else { (online, offline) };
        assert!(h.applied(first).await);
        assert!(h.applied(second).await, "merged counts as applied");
        assert_eq!(h.row("plan").await["notes"], "Today: buy milk and eggs", "phone_first={phone_first}");
        assert_eq!(h.last_cell_event("plan", "notes").as_deref(), Some("\"Today: buy milk and eggs\""));
    }
}

async fn the_same_words_changed_on_two_devices_later_wins(store: Arc<dyn DataStore>) {
    for later_arrives_last in [false, true] {
        let h = Scenario::new(store.clone(), "the_same_words_changed_on_two_devices_later_wins", &["pet"]).await;
        let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
        assert!(h.applied(laptop.op(120_000, h.cell("pet", "notes", serde_json::json!("my cat sleeps")))).await);
        let earlier = phone.op(60_000, h.edit_text("pet", "notes", "my cat sleeps", "my dog sleeps"));
        let later = laptop.op(10_000, h.edit_text("pet", "notes", "my cat sleeps", "my bird sleeps"));
        let (first, second) = if later_arrives_last { (earlier, later) } else { (later, earlier) };
        h.applied(first).await;
        h.applied(second).await;
        assert_eq!(h.row("pet").await["notes"], "my bird sleeps", "later_arrives_last={later_arrives_last}");
    }
}

/// The values a node is created with are the creating device's edits: every database stores that device's clock.
async fn a_created_nodes_values_carry_the_devices_clock(store: Arc<dyn DataStore>) {
    let h = Scenario::new(store, "a_created_nodes_values_carry_the_devices_clock", &[]).await;
    let mut phone = Device::new("phone");
    let values_json = serde_json::json!({ "full_name": "Book", "price": 5 }).to_string();
    let create = phone.op(60_000, Payload::CreateRow(CreateRowOp { table_id: h.table.clone(), row_id: h.id("book"), values_json, ..Default::default() }));
    let hlc = create.hlc.clone();
    assert!(h.applied(create).await);
    for database in DATABASES.get().expect("databases set before the scenarios") {
        let states = database.row_sync_states(&h.table, &[h.id("book")]).await.unwrap();
        assert_eq!(states[&h.id("book")].cell_clocks.get("price"), Some(&hlc));
    }
}

/// The phone, offline, and the laptop both changed a price that was 5. Whichever arrives first, the later edit is
/// shown and both stay on the cell until someone chooses; an edit that knew the price it replaced is no conflict.
async fn a_conflict_keeps_both_values_until_someone_chooses(store: Arc<dyn DataStore>) {
    use serde_json::json;
    for phone_first in [false, true] {
        let mut h = Scenario::new(store.clone(), "a_conflict_keeps_both_values_until_someone_chooses", &["book"]).await;
        let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
        assert!(h.applied(laptop.op(120_000, h.cell("book", "price", json!(5)))).await);
        assert!(h.applied(laptop.op(100_000, h.edit_from("book", "price", json!(5), json!(5.5)))).await);
        assert!(h.row("book").await["price__conflict"].is_null(), "an edit of what was there is no conflict");

        let offline = phone.op(60_000, h.edit_from("book", "price", json!(5.5), json!(6)));
        let online = laptop.op(10_000, h.edit_from("book", "price", json!(5.5), json!(7)));
        let (first, second) = if phone_first { (offline, online) } else { (online, offline) };
        assert!(h.applied(first).await);
        assert!(h.applied(second).await);
        let row = h.row("book").await;
        assert_eq!(row["price"], json!(7), "phone_first={phone_first}");
        let values: Vec<_> = row["price__conflict"].as_array().expect("both values kept").iter().map(|value| value["value"].clone()).collect();
        assert_eq!(values, [json!(6), json!(7)], "phone_first={phone_first}");
        assert!(h.last_cell_event("book", "price__conflict").is_some_and(|event| event.contains("\"value\":6")), "every screen is told");

        // Someone picks the phone's price: the cell shows it and the mark is gone.
        assert!(h.applied(laptop.op(1_000, h.edit_from("book", "price", json!(7), json!(6)))).await);
        assert!(h.applied(laptop.op(1_000, h.cell("book", "price__conflict", json!(null)))).await);
        let row = h.row("book").await;
        assert_eq!((&row["price"], row["price__conflict"].is_null()), (&json!(6), true));
    }
}

async fn concurrent_renames_of_different_words_merge(store: Arc<dyn DataStore>) {
    let h = Scenario::new(store.clone(), "concurrent_renames_of_different_words_merge", &["report"]).await;
    let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
    assert!(h.applied(laptop.op(120_000, h.rename("report", "Quarterly report"))).await);
    let offline = phone.op(60_000, h.edit_text("report", "full_name", "Quarterly report", "Quarterly report (draft)"));
    assert!(h.applied(laptop.op(10_000, h.edit_text("report", "full_name", "Quarterly report", "Q3 report"))).await);
    assert!(h.applied(offline).await);
    assert_eq!(h.row("report").await["full_name"], "Q3 report (draft)");
}

// ── Databases that diverged ───────────────────────────────────────────────────

/// Edits that reached one database only (the other was unreachable) are repaired on the next read, cell by
/// cell: different cells edited in each both stay, the later edit of one cell wins (even when the other
/// database's row changed last), and a delete one database missed is carried over.
async fn databases_that_diverged_converge_on_the_next_read(store: Arc<dyn DataStore>) {
    let databases = DATABASES.get().expect("databases set before the scenarios");
    let [first, second] = &databases[..] else {
        eprintln!("diverged databases: needs two databases, skipped");
        return;
    };
    let h = Scenario::new(store, "databases_that_diverged_converge_on_the_next_read", &["task", "gone"]).await;
    let (task, gone) = (h.id("task"), h.id("gone"));
    let (mut phone, mut laptop) = (Device::new("phone"), Device::new("laptop"));
    let write = |database: &Arc<dyn DatabaseStore>, column: &str, value: &str, hlc: String| {
        let (database, table, task, column, value) = (database.clone(), h.table.clone(), task.clone(), column.to_string(), value.to_string());
        async move {
            let written = database.patch_cell_at(&table, &task, &column, serde_json::json!(value), None, &hlc).await.unwrap();
            assert_eq!(written, super::CellWrite::Written, "{column} written");
        }
    };
    // The phone edited the note offline a minute ago (its clock then), and renamed the node now.
    let offline_note_clock = phone.clock.tick(now_ms() - 60_000);
    let rename_clock = phone.clock.tick(now_ms());
    // The laptop's edits reach the second database only; then the phone's the first only, the offline note
    // last, so the first database's row is the one changed last although its note is the earlier edit.
    write(second, "status", "done", laptop.clock.tick(now_ms())).await;
    write(second, "note", "laptop note (later)", laptop.clock.tick(now_ms())).await;
    write(first, "full_name", "Renamed on the phone", rename_clock).await;
    write(first, "note", "phone note (offline, earlier)", offline_note_clock).await;
    second.delete_row(&h.table, &gone).await.unwrap();

    // A read through both databases compares them and repairs in the background.
    let _ = fetch_row(h.store.as_ref(), &h.table, &task).await;
    let started = std::time::Instant::now();
    let expected = [("full_name", "Renamed on the phone"), ("status", "done"), ("note", "laptop note (later)")];
    loop {
        let mut converged = true;
        for database in [first, second] {
            let row = fetch_row(database.as_ref(), &h.table, &task).await.expect("task listed");
            converged &= expected.iter().all(|(column, value)| row[*column] == serde_json::json!(value));
            converged &= fetch_row(database.as_ref(), &h.table, &gone).await.is_none();
        }
        if converged {
            eprintln!("[diverged] converged in {} ms", started.elapsed().as_millis());
            break;
        }
        if started.elapsed() > std::time::Duration::from_secs(60) {
            let rows = [fetch_row(first.as_ref(), &h.table, &task).await, fetch_row(second.as_ref(), &h.table, &task).await];
            panic!("databases did not converge in 60 s: {rows:?}");
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
}

// ── History ───────────────────────────────────────────────────────────────────

/// Every edit is stored with who made it and what it touched: a cell's, a node's, a table's and a person's
/// history list them, newest first.
async fn every_edit_is_in_the_history_with_who_and_when(store: Arc<dyn DataStore>) {
    let h = Scenario::new(store, "every_edit_is_in_the_history_with_who_and_when", &["plan", "step"]).await;
    let (ana, bo) = (h.id("ana"), h.id("bo"));
    let mut laptop = Device::new("laptop");
    h.applied_as(&ana, laptop.op(0, h.rename("plan", "Plan B"))).await;
    h.applied_as(&ana, laptop.op(0, h.cell("plan", "status", serde_json::json!("doing")))).await;
    h.applied_as(&bo, laptop.op(0, h.cell("plan", "status", serde_json::json!("done")))).await;
    h.applied_as(&bo, laptop.op(0, h.move_into("step", "", "plan"))).await;

    let cell = h.history(Some("plan"), Some("status"), None).await;
    let edits: Vec<_> = cell.entries.iter().map(|entry| (entry.who.clone(), entry.payload["value"].clone())).collect();
    assert_eq!(edits, vec![(Some(bo.clone()), serde_json::json!("done")), (Some(ana.clone()), serde_json::json!("doing"))], "the cell's edits, newest first");

    let node = h.history(Some("plan"), None, None).await;
    let ops: Vec<&str> = node.entries.iter().map(|entry| entry.op.as_str()).collect();
    assert_eq!(&ops[..4], ["many_to_many.move", "row.patch", "row.patch", "row.patch"], "the node's edits (with the move into it)");
    assert_eq!(node.nodes.get(&h.id("plan")).map(|plan| plan.full_name.as_str()), Some("Plan B"), "the nodes touched, as they are now");

    let moved = h.history(Some("step"), None, None).await;
    assert_eq!(moved.entries.first().map(|entry| entry.op.as_str()), Some("many_to_many.move"), "a move is in the moved node's history");

    let by_bo = h.history(None, None, Some("bo")).await;
    assert_eq!(by_bo.entries.len(), 2, "one person's edits in the table");
    let table = h.history(None, None, None).await;
    assert!(table.entries.len() >= 4, "the table's edits");
    assert!(table.entries.windows(2).all(|pair| pair[0].when >= pair[1].when), "newest first");
}

/// The recently used nodes are what each person opened or edited, once each, named as they are now; not what others
/// or an import did, and not a node deleted since.
async fn the_recently_used_are_each_persons_own(store: Arc<dyn DataStore>) {
    let h = Scenario::new(store, "the_recently_used_are_each_persons_own", &["plan", "step", "idea"]).await;
    let (ana, bo) = (h.id("ana"), h.id("bo"));
    let mut laptop = Device::new("laptop");
    h.applied_as(&ana, laptop.op(0, h.rename("plan", "Plan B"))).await;
    h.applied_as(&ana, laptop.op(0, h.open("step"))).await;
    h.applied_as(&ana, laptop.op(0, h.cell("plan", "status", serde_json::json!("doing")))).await;
    h.applied_as(&bo, laptop.op(0, h.open("idea"))).await;
    let import = [serde_json::json!({"id": h.id("idea"), "full_name": "Idea, imported"})];
    h.store.upsert_rows_batch(&h.table, &import).await.expect("imported");

    let shown = |nodes: &[super::RecentNode]| nodes.iter().map(|node| (h.name_of(&node.used.row_id), node.node.full_name.clone())).collect::<Vec<_>>();
    let describe_table = PatchCellOp { table_id: "tables".into(), row_id: h.table.clone(), col_id: "description".into(), value_json: "\"Plans\"".into(), base_json: String::new() };
    h.applied_as(&ana, laptop.op(0, Payload::PatchCell(describe_table))).await;
    let of_ana = h.recently_used("ana", false).await;
    assert_eq!(shown(&of_ana)[0], ("plan".to_string(), "Plan B".to_string()), "used last, by its name now");
    assert_eq!(of_ana.iter().map(|node| h.name_of(&node.used.row_id)).collect::<Vec<_>>(), ["plan", "step"], "each once, the latest first");
    assert!(of_ana.iter().all(|node| node.used.table_id == h.table), "in the table it was used in");
    assert_eq!(h.recently_used("ana", true).await, of_ana, "in any table: the same, not the table that was described");
    assert_eq!(h.recently_used("bo", false).await.len(), 1, "what was opened is used too");
    assert!(h.recently_used("cy", true).await.is_empty(), "someone who used nothing");

    h.applied_as(&bo, laptop.op(0, h.delete("step"))).await;
    assert_eq!(h.recently_used("ana", false).await.len(), 1, "a node deleted since is not listed");
}
