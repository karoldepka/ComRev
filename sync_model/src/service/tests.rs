//! The whole way of an operation, from who sends it to who hears of it, with a store in memory.

mod store;


use super::listen::Listener;
use super::*;
use crate::access::{AccessLevel, Links, TABLES_REGISTRY};
use store::{Page, Store};
use tokio_stream::StreamExt;

fn person(user_id: &str) -> Option<Actor> {
    (!user_id.is_empty()).then(|| Actor { user_id: user_id.into(), email: None })
}

fn operation(id: &str, payload: OpPayload) -> ClientOp {
    ClientOp { op_id: format!("op:{id}"), operation_id: id.into(), payload: Some(payload), ..Default::default() }
}

fn patch(row_id: &str) -> OpPayload {
    OpPayload::PatchCell(PatchCellOp { table_id: "task".into(), row_id: row_id.into(), col_id: "due".into(), value_json: "1".into(), ..Default::default() })
}

fn create(table_id: &str, row_id: &str, values: &str, parent_id: &str) -> OpPayload {
    OpPayload::CreateRow(CreateRowOp { table_id: table_id.into(), row_id: row_id.into(), values_json: values.into(), parent_id: parent_id.into(), ..Default::default() })
}

fn share(table_id: &str, row_id: &str, principal: &str, level: &str) -> OpPayload {
    OpPayload::SetNodeGrant(SetNodeGrantOp { table_id: table_id.into(), row_id: row_id.into(), principal: principal.into(), level: level.into(), ..Default::default() })
}

fn remark(kind: &str, body: &str, readers: &[&str]) -> OpPayload {
    OpPayload::UpsertRemark(UpsertRemarkOp {
        id: "r1".into(),
        kind: kind.into(),
        body: body.into(),
        targets: vec![RemarkTarget { row_id: "t1".into(), table_id: "task".into(), ..Default::default() }],
        user_ids_can_read: readers.iter().map(|reader| reader.to_string()).collect(),
    })
}

/// Ana's tasks: Bob may edit them, Cid comment on them, and anyone with the link look at them. `s1` is a secret of
/// Ana's. Each page is open for one of them.
struct Scene {
    store: Store,
    service: SyncService<Store>,
    operations: std::cell::Cell<u32>,
}

impl Scene {
    fn new() -> Self {
        let store = Store::default();
        store.add_table("task", &[("user:ana", AccessLevel::Owner), ("user:bob", AccessLevel::Edit), ("user:cid", AccessLevel::Comment), ("public", AccessLevel::View)]);
        store.add_table("secret", &[("user:ana", AccessLevel::Owner)]);
        for (id, class_id) in [("t1", "task"), ("t2", "task"), ("s1", "secret")] {
            store.add_node(id, &[class_id]);
        }
        Self { service: SyncService::new(store.clone()), store, operations: Default::default() }
    }

    /// Signed out ("") someone has it open by the link to Ana's tasks.
    async fn page(&self, user_id: &str) -> Page {
        self.page_with(user_id, if user_id.is_empty() { Links::to(["task"]) } else { Links::default() }).await
    }

    async fn page_with(&self, user_id: &str, links: Links) -> Page {
        let mut listener = Listener::new(Arc::clone(&self.service.backend), person(user_id).as_ref(), links, user_id.into());
        listener.look_again().await;
        Page::new(listener, self.store.announcer().listen())
    }

    async fn does(&self, user_id: &str, payload: OpPayload) -> anyhow::Result<Vec<u8>> {
        self.operations.set(self.operations.get() + 1);
        self.service.apply(person(user_id), operation(&format!("operation{}", self.operations.get()), payload)).await
    }
}

fn is_refused<T: std::fmt::Debug>(result: anyhow::Result<T>) -> bool {
    result.unwrap_err().downcast_ref::<Refused>().is_some()
}

// ── Applying ──────────────────────────────────────────────────────────────────

#[tokio::test]
async fn only_what_someone_may_do_is_applied() {
    let scene = Scene::new();
    assert!(scene.does("bob", patch("t1")).await.is_ok());
    assert!(is_refused(scene.does("cid", patch("t1")).await), "a definite no: kept as refused by the client, not sent again");
    assert!(is_refused(scene.does("bob", patch("s1")).await));
    assert!(is_refused(scene.does("bob", create("__columns__:task", "c", "{}", "")).await), "kept on the device only");
    assert_eq!(scene.store.done(), ["cell t1.due"]);
    scene.store.set_unreachable(true);
    assert!(!is_refused(scene.does("bob", patch("t1")).await), "a database that can't be reached may answer later");
}

#[tokio::test]
async fn what_the_store_refuses_for_good_is_told_as_refused() {
    let scene = Scene::new();
    scene.store.add_node("gone", &["task"]);
    let refusal = scene.does("bob", patch("gone")).await.unwrap_err();
    assert_eq!(refusal.downcast_ref::<Refused>().map(|refused| refused.0.as_str()), Some("it was deleted"));
}

#[tokio::test]
async fn an_operation_sent_again_gets_its_answer_again_but_only_who_sent_it() {
    let scene = Scene::new();
    let mut page = scene.page("ana").await;
    let send = |user_id: &str| scene.service.apply(person(user_id), operation("V1StGXR8Z5jdHi6BmyT3a", create("task", "new", "{}", "")));
    let answer = send("bob").await.unwrap();
    assert!(!answer.is_empty());
    assert_eq!(send("bob").await.unwrap(), answer);
    assert_eq!(scene.store.done(), ["create new"]);
    assert_eq!(page.hears().await, ["created new by"]);
    assert!(is_refused(send("cid").await), "the id of someone else's operation opens nothing");
}

/// How each operation of a request went; the last one may say that it is to be sent again.
async fn answers(scene: &Scene, user_id: &str, ops: Vec<ClientOp>) -> Vec<String> {
    let mut request = Request::new(ClientOps { ops });
    request.extensions_mut().insert(person(user_id).unwrap());
    let answers = scene.service.apply_ops(request).await.unwrap().into_inner();
    let told = answers.map(|answer| match answer {
        Ok(answer) => format!("{} {}", answer.op_id, if answer.ok { "done" } else { "refused" }),
        Err(status) => format!("again: {:?}", status.code()),
    });
    told.collect().await
}

#[tokio::test]
async fn several_operations_at_once_are_done_in_their_order_and_answered_one_by_one() {
    let scene = Scene::new();
    let [a, b, c] = ["a", "b", "c"].map(|letter| letter.repeat(21));
    let ops = || vec![operation(&a, create("task", "new", "{}", "")), operation(&b, patch("s1")), operation(&c, patch("new"))];
    let expected = [format!("op:{a} done"), format!("op:{b} refused"), format!("op:{c} done")];
    assert_eq!(answers(&scene, "bob", ops()).await, expected);
    assert_eq!(scene.store.done(), ["create new", "cell new.due"]);
    assert_eq!(answers(&scene, "bob", ops()).await, expected, "sent again: the same answers");
    assert!(scene.store.done().is_empty(), "…and nothing done twice");
}

#[tokio::test]
async fn one_that_cannot_be_done_now_holds_back_those_after_it() {
    let scene = Scene::new();
    scene.store.set_unreachable(true);
    let ops = || vec![operation("a", patch("t1")), operation("b", patch("t2"))];
    assert_eq!(answers(&scene, "bob", ops()).await, ["again: Aborted"]);
    scene.store.set_unreachable(false);
    assert_eq!(answers(&scene, "bob", ops()).await, ["op:a done", "op:b done"]);
}

#[tokio::test]
async fn an_operation_sent_twice_at_once_is_applied_once() {
    let scene = Scene::new();
    let send = || scene.service.apply(person("bob"), operation("V1StGXR8Z5jdHi6BmyT3a", patch("t1")));
    let (first, second) = tokio::join!(send(), send());
    assert_eq!(first.unwrap(), second.unwrap());
    assert_eq!(scene.store.done(), ["cell t1.due"]);
}

/// Begins `work`, whose sender then waits for it no longer; and gives what it left behind time to finish.
async fn abandon<Output>(work: impl std::future::Future<Output = Output>) {
    let mut work = Box::pin(work);
    let on_its_way = std::future::poll_fn(|context| std::task::Poll::Ready(work.as_mut().poll(context).is_pending())).await;
    assert!(on_its_way);
    drop(work);
    for _ in 0..100 {
        tokio::task::yield_now().await;
    }
}

#[tokio::test]
async fn an_operation_is_finished_when_nobody_waits_for_it_any_more() {
    let scene = Scene::new();
    let mut page = scene.page("ana").await;
    abandon(scene.does("bob", patch("t1"))).await;
    assert_eq!((scene.store.done(), page.hears().await), (vec!["cell t1.due".to_string()], vec!["cell t1.due".to_string()]));
}

#[tokio::test]
async fn what_someone_makes_is_theirs_before_it_is_there() {
    let scene = Scene::new();
    scene.does("bob", create(TABLES_REGISTRY, "plan", "{}", "")).await.unwrap();
    scene.does("", create(TABLES_REGISTRY, "guests", "{}", "")).await.unwrap();
    scene.does("bob", create("task", "new", "{}", "")).await.unwrap();
    assert_eq!(scene.store.done(), ["grant plan user:bob owner", "create plan", "grant guests public edit", "create guests", "create new"]);
    assert!(scene.does("bob", create(TABLES_REGISTRY, "task", "{}", "")).await.is_ok(), "there already");
    assert_eq!(scene.store.done(), ["create task"], "Ana's table is not given to Bob");
}

#[tokio::test]
async fn a_child_is_put_under_its_parent_before_it_is_made() {
    let scene = Scene::new();
    let mut page = scene.page("cid").await;
    scene.does("bob", create("task", "child", r#"{"full_name":"A","who_created":"eve"}"#, "t1")).await.unwrap();
    assert_eq!(scene.store.done(), ["place child under t1", "create child"]);
    assert_eq!(scene.store.values_of("child"), serde_json::json!({ "full_name": "A", "classes": ["task"] }));
    assert_eq!(page.hears().await, ["created child", "list t1.parent_child"]);
    assert!(is_refused(scene.does("cid", create("task", "other", "{}", "t1")).await));
}

#[tokio::test]
async fn opening_is_noted_only_for_who_may_edit() {
    let scene = Scene::new();
    let mut page = scene.page("ana").await;
    let touch = || OpPayload::TouchRow(TouchRowOp { table_id: "task".into(), row_id: "t1".into(), when: "2027-01-01T00:00:00Z".into() });
    assert_eq!(scene.does("", touch()).await.unwrap(), b"\"\"");
    assert_eq!((scene.store.done().len(), page.hears().await.len()), (0, 0));
    scene.does("bob", touch()).await.unwrap();
    assert_eq!((scene.store.done(), page.hears().await), (vec!["touch t1".to_string()], vec!["cell t1.when_last_touched".to_string()]));
}

#[tokio::test]
async fn operations_without_a_table_are_refused() {
    let scene = Scene::new();
    assert!(is_refused(scene.does("ana", OpPayload::PlaceRow(PlaceRowOp { row_id: "t1".into(), ..Default::default() })).await));
    assert!(is_refused(scene.service.apply(None, ClientOp { operation_id: "empty".into(), ..Default::default() }).await));
}

// ── Who hears ─────────────────────────────────────────────────────────────────

#[tokio::test]
async fn a_change_reaches_everyone_who_may_see_it() {
    let scene = Scene::new();
    let (mut ana, mut cid, mut guest) = (scene.page("ana").await, scene.page("cid").await, scene.page("").await);
    scene.does("bob", patch("t1")).await.unwrap();
    scene.does("ana", OpPayload::PatchCell(PatchCellOp { table_id: "secret".into(), row_id: "s1".into(), col_id: "due".into(), value_json: "1".into(), ..Default::default() })).await.unwrap();
    assert_eq!(ana.hears().await, ["cell t1.due", "cell s1.due"]);
    assert_eq!((cid.hears().await, guest.hears().await), (vec!["cell t1.due".to_string()], vec!["cell t1.due".to_string()]));
}

#[tokio::test]
async fn what_is_open_by_its_link_is_told_only_to_who_has_it() {
    let scene = Scene::new();
    let (mut with_link, mut without) = (scene.page("").await, scene.page_with("", Links::default()).await);
    let mut stranger = scene.page_with("dan", Links::to(["task", "secret"])).await;
    scene.does("ana", patch("t1")).await.unwrap();
    scene.does("ana", patch("s1")).await.unwrap();
    assert_eq!(with_link.hears().await, ["cell t1.due"]);
    assert_eq!(stranger.hears().await, ["cell t1.due"], "a link to what is not open to anyone opens nothing");
    assert!(without.hears().await.is_empty());
    scene.does("ana", share(TABLES_REGISTRY, "task", "public", "")).await.unwrap();
    assert_eq!(with_link.hears().await, ["resync"]);
    assert!(without.hears().await.is_empty(), "nor that it was closed");
}

#[tokio::test]
async fn who_made_a_row_is_told_only_to_its_editors() {
    let scene = Scene::new();
    let (mut ana, mut guest) = (scene.page("ana").await, scene.page("").await);
    scene.does("bob", create("task", "new", "{}", "")).await.unwrap();
    assert_eq!((ana.hears().await, guest.hears().await), (vec!["created new by".to_string()], vec!["created new".to_string()]));
}

#[tokio::test]
async fn what_leaves_someones_sight_changed_for_them_too() {
    let scene = Scene::new();
    let mut cid = scene.page("cid").await;
    let classes = |class_id: &str| OpPayload::SetManyToMany(SetManyToManyOp { table_id: "task".into(), row_id: "t1".into(), field_id: "classes".into(), item_ids: vec![class_id.into()] });
    scene.does("ana", classes("secret")).await.unwrap();
    assert_eq!(cid.hears().await, ["list t1.classes"], "it was a task until now");
    scene.does("ana", OpPayload::PatchCell(PatchCellOp { table_id: "secret".into(), row_id: "t1".into(), col_id: "due".into(), value_json: "1".into(), ..Default::default() })).await.unwrap();
    assert!(cid.hears().await.is_empty(), "now it is a secret");
    scene.does("ana", classes("task")).await.unwrap();
    assert_eq!(cid.hears().await, ["list t1.classes"]);
}

#[tokio::test]
async fn hidden_rows_are_everyones_own() {
    let scene = Scene::new();
    let (mut bob, mut bobs_phone, mut cid) = (scene.page("bob").await, scene.page("bob").await, scene.page("cid").await);
    scene.does("bob", OpPayload::AddHiddenRow(AddHiddenRowOp { id: "h".into(), row_id: "t1".into() })).await.unwrap();
    assert_eq!((bob.hears().await, bobs_phone.hears().await), (vec!["hidden row t1".to_string()], vec!["hidden row t1".to_string()]));
    assert!(cid.hears().await.is_empty());
}

#[tokio::test]
async fn a_remark_reaches_its_readers_and_goes_away_for_those_who_were() {
    let scene = Scene::new();
    let (mut bob, mut cid, mut guest) = (scene.page("bob").await, scene.page("cid").await, scene.page("").await);
    scene.does("ana", remark("note", "for all", &[])).await.unwrap();
    assert_eq!((bob.hears().await, guest.hears().await), (vec!["remark r1 'for all' by ana".to_string()], vec!["remark r1 'for all' by ".to_string()]));
    assert_eq!(cid.hears().await.len(), 1);
    scene.does("ana", remark("comment", "what now?", &[])).await.unwrap();
    assert_eq!((bob.hears().await.len(), cid.hears().await), (1, vec!["remark r1 'what now?' by ".to_string()]));
    assert_eq!(guest.hears().await, ["no remark r1"], "a comment now: guests read notes only");
    scene.does("ana", remark("comment", "only Bob", &["bob"])).await.unwrap();
    assert_eq!((bob.hears().await, cid.hears().await), (vec!["remark r1 'only Bob' by ana".to_string()], vec!["no remark r1".to_string()]));
    scene.does("ana", OpPayload::DeleteRemark(DeleteRemarkOp { id: "r1".into() })).await.unwrap();
    assert_eq!((bob.hears().await, cid.hears().await.len(), guest.hears().await.len()), (vec!["no remark r1".to_string()], 0, 0));
}

#[tokio::test]
async fn a_change_of_access_is_told_to_who_manages_it_and_whose_it_is() {
    let scene = Scene::new();
    let (mut ana, mut bob, mut cid, mut dan) = (scene.page("ana").await, scene.page("bob").await, scene.page("cid").await, scene.page("dan").await);
    scene.does("ana", share(TABLES_REGISTRY, "secret", "user:dan", "view")).await.unwrap();
    assert_eq!(ana.hears().await, ["access of user:dan to secret: view"]);
    assert_eq!(dan.hears().await, ["resync", "access of user:dan to secret: view"], "Dan sees what he did not before");
    assert_eq!((bob.hears().await.len(), cid.hears().await.len()), (0, 0));
    assert!(is_refused(scene.does("bob", share(TABLES_REGISTRY, "task", "user:eve", "view")).await), "editing is not sharing");
}

#[tokio::test]
async fn a_table_that_much_came_into_is_read_again_by_who_sees_it() {
    let scene = Scene::new();
    let (mut ana, mut cid, mut guest) = (scene.page("ana").await, scene.page("cid").await, scene.page("").await);
    scene.service.announce_changed_table("task");
    scene.service.announce_changed_table("secret");
    assert_eq!(ana.hears().await, ["resync task", "resync secret"]);
    assert_eq!((cid.hears().await, guest.hears().await), (vec!["resync task".to_string()], vec!["resync task".to_string()]));
}

#[tokio::test]
async fn whoever_loses_access_reads_everything_again() {
    let scene = Scene::new();
    let (mut cid, mut guest) = (scene.page("cid").await, scene.page("").await);
    scene.does("ana", share(TABLES_REGISTRY, "secret", "public", "view")).await.unwrap();
    assert!(guest.hears().await.is_empty(), "what is open to everyone is found by its link, not announced");
    scene.does("ana", share(TABLES_REGISTRY, "task", "public", "")).await.unwrap();
    assert_eq!(guest.hears().await, ["resync"]);
    assert!(cid.hears().await.is_empty(), "Cid has a grant of his own: nothing changed for him");
    scene.does("bob", patch("t1")).await.unwrap();
    assert!(guest.hears().await.is_empty());
}

fn presence(user_id: &str) -> Request<Presence> {
    let mut request = Request::new(Presence { session_id: "s".into(), table_id: "task".into(), row_id: "t1".into(), user_id: "forged".into(), ..Default::default() });
    if let Some(actor) = person(user_id) {
        request.extensions_mut().insert(actor);
    }
    request
}

#[tokio::test]
async fn a_page_that_closes_is_heard_to_leave() {
    let scene = Scene::new();
    let mut bob = scene.page("bob").await;
    abandon(scene.service.send_presence(presence("cid"))).await;
    assert_eq!(bob.hears().await, ["presence of cid on t1"]);
}

#[tokio::test]
async fn presence_is_for_those_who_take_part() {
    let scene = Scene::new();
    let (mut bob, mut guest) = (scene.page("bob").await, scene.page("").await);
    scene.service.send_presence(presence("cid")).await.unwrap();
    assert_eq!((bob.hears().await, guest.hears().await.len()), (vec!["presence of cid on t1".to_string()], 0));
    assert_eq!(scene.service.send_presence(presence("")).await.unwrap_err().code(), tonic::Code::PermissionDenied);
}

#[test]
fn presence_is_bounded_and_says_who_really_sent_it() {
    let sent = Presence { name: "x".repeat(200), selected_ids: vec![String::new(); 900], user_id: "forged".into(), ..Default::default() };
    let passed_on = bounded_presence(sent, "ana".into());
    assert_eq!((passed_on.user_id.as_str(), passed_on.name.len(), passed_on.selected_ids.len()), ("ana", 80, 500));
    let huge = Presence { elements_json: "x".repeat(300 * 1024), ..Default::default() };
    assert!(bounded_presence(huge, String::new()).elements_json.is_empty());
}

#[tokio::test]
async fn when_nobody_can_tell_who_may_hear_everyone_reads_again() {
    let scene = Scene::new();
    let mut cid = scene.page("cid").await;
    scene.store.lose_after_next_write();
    scene.does("bob", patch("t1")).await.unwrap();
    scene.store.set_unreachable(false);
    assert_eq!(cid.hears().await, ["resync"]);
}

#[tokio::test]
async fn a_page_catches_up_once_the_server_can_read_again_what_its_person_may_see() {
    let scene = Scene::new();
    let mut cid = scene.page("cid").await;
    scene.store.set_unreachable(true);
    scene.store.announcer().announce_store_error("list_flags", "no connection");
    assert!(cid.hears().await.is_empty(), "reading everything again would fail too");
    assert!(cid.looks_again().await.is_empty());
    scene.store.set_unreachable(false);
    assert_eq!(cid.looks_again().await, ["resync"]);
    assert!(cid.looks_again().await.is_empty(), "once");
}

// ── The stream ────────────────────────────────────────────────────────────────

/// Of a page signed out that has the link to Ana's tasks.
async fn stream_of(service: &SyncService<Store>) -> SubscribeStream {
    let mut request = Request::new(SubscribeRequest { client_id: "page".into() });
    request.metadata_mut().insert(crate::access::LINKS_HEADER, "task".parse().unwrap());
    service.subscribe(request).await.unwrap().into_inner()
}

#[tokio::test]
async fn a_page_hears_at_once_that_it_is_connected_and_then_what_happens() {
    let scene = Scene::new();
    let mut stream = stream_of(&scene.service).await;
    let first = stream.next().await.unwrap().unwrap();
    assert!(matches!(first.payload, Some(server_event::Payload::Heartbeat(_))));
    scene.does("bob", patch("t1")).await.unwrap();
    let second = stream.next().await.unwrap().unwrap();
    assert!(matches!(second.payload, Some(server_event::Payload::CellValue(_))));
    assert_eq!((second.operation_id.as_str(), second.operation_part), ("operation1", 0));
}

#[tokio::test]
async fn a_page_hears_that_it_is_connected_while_the_database_does_not_answer() {
    let scene = Scene::new();
    scene.store.set_silent();
    let mut stream = stream_of(&scene.service).await;
    let first = tokio::time::timeout(std::time::Duration::from_secs(5), stream.next()).await.expect("it is told at once");
    assert!(matches!(first.unwrap().unwrap().payload, Some(server_event::Payload::Heartbeat(_))));
}

#[tokio::test]
async fn a_page_that_missed_events_reads_everything_again() {
    let scene = Scene::new();
    let mut stream = stream_of(&scene.service).await;
    stream.next().await.unwrap().unwrap();
    // More than the channel holds, before the listener gets a turn.
    for _ in 0..600 {
        scene.store.announcer().announce_store_error("list_flags", "db error");
    }
    let next = stream.next().await.unwrap().unwrap();
    assert!(matches!(next.payload, Some(server_event::Payload::Resync(_))));
}
