//! Every read, asked by its owner, an invited viewer, a stranger and someone signed out: on a real database, with
//! everything made and shared by the operations the app sends.

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::{json, Value};
use sync_model::access::{AccessLevel, TABLES_REGISTRY};
use sync_model::proto::{
    client_op::Payload, AddHiddenColumnOp, AddHiddenRowOp, ClientOp, CreateCustomColOp, CreateRowOp, DeleteRowOp, PatchCellOp, RemarkTarget, SetNodeGrantOp, TouchRowOp, UpsertFlagOp, UpsertRemarkOp,
};
use sync_model::service::{with_links, Announcer, Refused};

use super::sharing::ToldGrant;
use super::*;
use crate::app_state::AppState;
use crate::auth::{with_actor, Actor};
use crate::store::test_databases::{make_test_store, TestStore};
use crate::types::RowQuery;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Reader {
    /// Made everything.
    Ana,
    /// Invited by email.
    Bob,
    /// Has an account, and was given nothing.
    Eve,
    SignedOut,
}
use Reader::{Ana, Bob, Eve, SignedOut};

impl Reader {
    fn actor(self) -> Option<Actor> {
        let (user_id, email) = match self {
            Ana => ("ana", "ana@example.com"),
            Bob => ("bob", "bob@example.com"),
            Eve => ("eve", "eve@example.com"),
            SignedOut => return None,
        };
        Some(Actor { user_id: user_id.into(), email: Some(email.into()) })
    }
}

/// The app with tasks (one under another, with a column, a flag, notes and a comment) and a diary, all of them Ana's.
pub struct App {
    pub state: AppState,
    pub announcer: Announcer,
    operations: AtomicU32,
    /// Its schema goes with it.
    pub store: TestStore,
}

impl App {
    pub async fn new() -> Self {
        let (store, announcer) = (make_test_store().await, Announcer::default());
        let app = Self { state: AppState::new(Arc::clone(&store.inner), announcer.clone()), announcer, operations: AtomicU32::new(0), store };
        for (id, name) in [("tasks", "Tasks"), ("diary", "Diary")] {
            app.make(TABLES_REGISTRY, id, json!({ "full_name": name }), "").await;
        }
        app.apply(Payload::CreateCustomCol(CreateCustomColOp { id: "due".into(), title: "Due".into(), table_id: "tasks".into(), types: texts(&["text"]), ..Default::default() })).await;
        app.make("tasks", "milk", json!({ "full_name": "Buy milk", "due": "soon" }), "").await;
        app.make("tasks", "shop", json!({ "full_name": "Find a shop" }), "milk").await;
        app.make("tasks", "bread", json!({ "full_name": "Bake bread" }), "").await;
        app.make("diary", "monday", json!({ "full_name": "Monday" }), "").await;
        for row_id in ["milk", "monday"] {
            app.apply(Payload::UpsertFlag(UpsertFlagOp { id: format!("flag_{row_id}"), key: format!("{row_id}:full_name"), color: "red".into() })).await;
            app.remark(&format!("note_{row_id}"), "note", row_id, &[]).await;
            let table_id = if row_id == "milk" { "tasks" } else { "diary" };
            app.apply(Payload::TouchRow(TouchRowOp { table_id: table_id.into(), row_id: row_id.into(), when: chrono::Utc::now().to_rfc3339() })).await;
        }
        app.remark("comment_milk", "comment", "milk", &[]).await;
        app.remark("private_milk", "note", "milk", &["ana"]).await;
        app.apply(Payload::AddHiddenCol(AddHiddenColumnOp { id: "hidden_due".into(), column_id: "due".into() })).await;
        app
    }

    /// As a page sends it, from a device of the reader's.
    pub async fn apply_as(&self, reader: Reader, payload: Payload) -> anyhow::Result<Vec<u8>> {
        let count = self.operations.fetch_add(1, Ordering::Relaxed);
        let hlc = format!("{:013}-{count:05}-{reader:?}", chrono::Utc::now().timestamp_millis());
        let operation = ClientOp { operation_id: format!("operation_{count}"), hlc, payload: Some(payload), ..Default::default() };
        self.state.sync_service().apply(reader.actor(), operation).await
    }

    pub async fn apply(&self, payload: Payload) {
        self.apply_as(Ana, payload.clone()).await.unwrap_or_else(|error| panic!("{payload:?}: {error:#}"));
    }

    pub async fn make(&self, table_id: &str, row_id: &str, values: Value, parent_id: &str) {
        let op = CreateRowOp { table_id: table_id.into(), row_id: row_id.into(), values_json: values.to_string(), parent_id: parent_id.into(), ..Default::default() };
        self.apply(Payload::CreateRow(op)).await;
    }

    async fn remark(&self, id: &str, kind: &str, row_id: &str, for_only: &[&str]) {
        let targets = vec![RemarkTarget { row_id: row_id.into(), column_id: "full_name".into(), ..Default::default() }];
        let op = UpsertRemarkOp { id: id.into(), body: "Why?".into(), kind: kind.into(), targets, user_ids_can_read: texts(for_only) };
        self.apply(Payload::UpsertRemark(op)).await;
    }

    /// Ana gives `principal` a level ('': takes it away).
    pub async fn share(&self, table_id: &str, row_id: &str, principal: &str, level: &str) {
        let op = SetNodeGrantOp { table_id: table_id.into(), row_id: row_id.into(), principal: principal.into(), level: level.into(), ..Default::default() };
        self.apply(Payload::SetNodeGrant(op)).await;
    }

    async fn reading(&self, reader: Reader) -> Reading {
        self.reading_with(reader, &[]).await
    }

    /// For someone who has links to these tables and nodes.
    async fn reading_with(&self, reader: Reader, links: &[&str]) -> Reading {
        with_links(Links::to(links.iter().copied()), with_actor(reader.actor(), self.state.reading())).await.unwrap()
    }
}

fn texts(list: &[&str]) -> Vec<String> {
    list.iter().map(|text| text.to_string()).collect()
}

fn page() -> RowQuery {
    RowQuery { page: 1, per_page: 50, ..Default::default() }
}

fn sorted(ids: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut ids: Vec<String> = ids.into_iter().collect();
    ids.sort();
    ids
}

fn ids_of(rows: &[Value]) -> Vec<String> {
    sorted(rows.iter().map(|row| row["id"].as_str().expect("an id").to_string()))
}

/// Refused for want of access, which is no error of the server.
fn is_refused<Answer>(answer: anyhow::Result<Answer>) -> bool {
    match answer {
        Ok(_) => false,
        Err(error) => error.downcast_ref::<Refused>().map(|_| true).unwrap_or_else(|| panic!("failed instead: {error:#}")),
    }
}

/// The ids in every list the app reads, as this reader gets them.
async fn everything(reading: &Reading) -> Value {
    let rows = |table_id: &'static str| async move { ids_of(&reading.rows(table_id, page()).await.unwrap().data) };
    let edits = |table_id: &str| HistoryOf { table_id: Some(table_id.into()), ..Default::default() };
    json!({
        "tables": reading.tables().await.unwrap().iter().map(|listed| listed.table.id.clone()).filter(|id| id != "classes").collect::<Vec<_>>(),
        "tasks": rows("tasks").await,
        "diary": rows("diary").await,
        "opens": [reading.table("tasks").await.unwrap().is_some(), reading.table("diary").await.unwrap().is_some()],
        "due": reading.columns("tasks").await.unwrap().iter().any(|column| column.id == "due"),
        "who_created": reading.columns("tasks").await.unwrap().iter().any(|column| column.id == "who_created"),
        "flags": sorted(reading.flags().await.unwrap().into_iter().map(|flag| flag.id)),
        "remarks": sorted(reading.remarks().await.unwrap().into_iter().map(|remark| remark.id)),
        "history": [!is_refused(reading.history(edits("tasks")).await), !is_refused(reading.history(edits("diary")).await)],
        "used": sorted(reading.recently_used(None, 20).await.unwrap().into_iter().map(|node| node.used.row_id)),
        "classes": sorted(reading.row_classes(CLASS_OF_CLASSES).await.unwrap().into_iter().map(|class| class.id)
            .filter(|id| ["tasks", "diary"].contains(&id.as_str()))),
        "hidden_cols": sorted(reading.hidden(HiddenKind::Columns).await.unwrap().into_iter().map(|hidden| hidden.item_id)),
        "who_has_access": [
            !is_refused(reading.who_has_access("tasks", None).await),
            !is_refused(reading.who_has_access("diary", None).await),
        ],
    })
}

/// What someone gets who was given nothing.
fn nothing() -> Value {
    json!({
        "tables": [], "tasks": [], "diary": [], "opens": [false, false], "due": false, "who_created": false,
        "flags": [], "remarks": [], "history": [false, false], "used": [], "classes": [], "hidden_cols": [],
        "who_has_access": [false, false],
    })
}

/// What someone gets who may look at the tasks: the notes, but no comments, no history, and not who made what.
fn tasks_to_look_at() -> Value {
    let mut seen = nothing();
    seen["tasks"] = json!(["bread", "milk", "shop"]);
    seen["opens"] = json!([true, false]);
    seen["due"] = json!(true);
    seen["flags"] = json!(["flag_milk"]);
    seen["remarks"] = json!(["note_milk"]);
    seen["classes"] = json!(["tasks"]);
    seen["who_has_access"] = json!([true, false]);
    seen
}

#[tokio::test]
async fn integration_every_read_gives_each_reader_only_what_is_theirs() {
    let app = App::new().await;
    for stranger in [Bob, Eve, SignedOut] {
        assert_eq!(everything(&app.reading(stranger).await).await, nothing(), "{stranger:?} was given nothing yet");
    }
    app.share(TABLES_REGISTRY, "tasks", "email:bob@example.com", "view").await;

    let all = everything(&app.reading(Ana).await).await;
    assert_eq!((&all["tables"], &all["tasks"], &all["diary"]), (&json!(["tasks", "diary"]), &json!(["bread", "milk", "shop"]), &json!(["monday"])));
    assert_eq!((&all["due"], &all["who_created"], &all["history"]), (&json!(true), &json!(true), &json!([true, true])));
    assert_eq!((&all["flags"], &all["used"]), (&json!(["flag_milk", "flag_monday"]), &json!(["bread", "milk", "monday", "shop"])));
    assert_eq!(all["remarks"], json!(["comment_milk", "note_milk", "note_monday", "private_milk"]));
    assert_eq!((&all["classes"], &all["hidden_cols"], &all["who_has_access"]), (&json!(["diary", "tasks"]), &json!(["due"]), &json!([true, true])));

    let mut invited = tasks_to_look_at();
    invited["tables"] = json!(["tasks"]);
    assert_eq!(everything(&app.reading(Bob).await).await, invited);
    for stranger in [Eve, SignedOut] {
        assert_eq!(everything(&app.reading(stranger).await).await, nothing(), "{stranger:?} was given nothing");
    }

    app.share(TABLES_REGISTRY, "tasks", "email:bob@example.com", "").await;
    assert_eq!(everything(&app.reading(Bob).await).await, nothing(), "taken away, it is gone at once");
}

/// It opens by its link, for everyone alike, and is in nobody else's list.
#[tokio::test]
async fn integration_a_public_table_opens_for_everyone_who_has_its_link() {
    let app = App::new().await;
    app.share(TABLES_REGISTRY, "tasks", "public", "view").await;
    for reader in [Bob, Eve, SignedOut] {
        assert_eq!(everything(&app.reading(reader).await).await, nothing(), "{reader:?} has no link");
        let named = with_actor(reader.actor(), app.state.reading_of(&["tasks"])).await.unwrap();
        assert_eq!(named.rows("tasks", page()).await.unwrap().total, 3, "who names the table has its link");

        let reading = app.reading_with(reader, &["tasks"]).await;
        assert_eq!(everything(&reading).await, tasks_to_look_at(), "{reader:?}");
        let opened = reading.table("tasks").await.unwrap().expect("it opens");
        assert_eq!((opened.listed.levels.my_level, opened.listed.levels.public_level), (AccessLevel::View, AccessLevel::View));
        assert_eq!(opened.listed.table.who_created, None, "who made it is not told");
    }
    let owned = app.reading(Ana).await.table("tasks").await.unwrap().expect("it opens");
    assert_eq!((owned.listed.levels.my_level, owned.listed.levels.public_level), (AccessLevel::Owner, AccessLevel::View));
    assert_eq!(owned.listed.table.who_created.as_deref(), Some("ana"));
}

/// A table made signed out is everyone's: they are told they manage it, as its editors. One with an owner, only its admins do.
#[tokio::test]
async fn integration_who_manages_a_table_or_class_is_told_so() {
    let app = App::new().await;
    let made = CreateRowOp { table_id: TABLES_REGISTRY.into(), row_id: "open".into(), values_json: json!({ "full_name": "Open" }).to_string(), ..Default::default() };
    app.apply_as(SignedOut, Payload::CreateRow(made)).await.unwrap();
    app.share(TABLES_REGISTRY, "tasks", "email:bob@example.com", "edit").await;
    app.share(TABLES_REGISTRY, "tasks", "user:eve", "admin").await;

    for (reader, of_open, of_tasks) in [(Ana, true, true), (Eve, true, true), (Bob, true, false), (SignedOut, true, false)] {
        let reading = app.reading(reader).await;
        let listed = reading.tables().await.unwrap();
        let in_list = |id: &str| listed.iter().any(|told| told.table.id == id && told.levels.may_manage);
        assert_eq!((in_list("open"), in_list("tasks")), (of_open, of_tasks), "{reader:?}, in the list of tables");
        for list in [TABLES_REGISTRY, CLASS_OF_CLASSES] {
            let rows = reading.rows(list, page()).await.unwrap().data;
            let in_rows = |id: &str| rows.iter().any(|row| row["id"] == id && row["may_manage"] == true);
            assert_eq!((in_rows("open"), in_rows("tasks")), (of_open, of_tasks), "{reader:?}, in the rows of {list}");
        }
        let may_delete = |id: &'static str| app.apply_as(reader, Payload::DeleteRow(DeleteRowOp { table_id: TABLES_REGISTRY.into(), row_id: id.into() }));
        if !of_tasks {
            assert!(is_refused(may_delete("tasks").await), "{reader:?}: as told");
        }
    }
    app.apply_as(Bob, Payload::DeleteRow(DeleteRowOp { table_id: TABLES_REGISTRY.into(), row_id: "open".into() })).await.unwrap();
}

/// Nobody below Edit is told who made or changed an item, not even by looking for it.
#[tokio::test]
async fn integration_a_viewer_is_not_told_who_made_what() {
    let app = App::new().await;
    app.share(TABLES_REGISTRY, "tasks", "public", "view").await;
    let told = |rows: &[Value]| {
        let fields = ["who_created", "who_last_modified", "user_ids_can_read"];
        fields.into_iter().filter(|field| rows.iter().any(|row| row.get(field).is_some_and(|value| !value.is_null()))).collect::<Vec<_>>()
    };
    let (ana, visitor) = (app.reading(Ana).await, app.reading_with(SignedOut, &["tasks"]).await);
    let of_owner = ana.rows("tasks", page()).await.unwrap();
    assert!(told(&of_owner.data).contains(&"who_created"));
    let of_visitor = visitor.rows("tasks", page()).await.unwrap();
    assert_eq!((of_visitor.my_level, of_visitor.total), (Some(AccessLevel::View), 3));
    assert!(told(&of_visitor.data).is_empty(), "{:?}", of_visitor.data);

    let by_maker = RowQuery { value_filters: vec![("who_created".into(), texts(&["ana"]))], ..page() };
    let sorted_by_maker = RowQuery { sort: Some("full_name:asc,who_created:asc".into()), ..page() };
    for query in [by_maker, sorted_by_maker] {
        assert_eq!(ana.rows("tasks", query.clone()).await.unwrap().total, 3);
        assert!(is_refused(visitor.rows("tasks", query).await));
    }
}

#[tokio::test]
async fn integration_a_single_shared_node_opens_with_what_is_under_it_only() {
    let app = App::new().await;
    app.share("tasks", "milk", "user:eve", "view").await;
    let mut shared = tasks_to_look_at();
    shared["tables"] = json!(["tasks"]);
    shared["tasks"] = json!(["milk", "shop"]);
    shared["who_has_access"] = json!([false, false]); // the node, not the table
    assert_eq!(everything(&app.reading(Eve).await).await, shared);
    assert_eq!(everything(&app.reading(Bob).await).await, nothing());
}

/// A node opened to anyone with its link shows nowhere without it, and puts no table into anyone's list.
#[tokio::test]
async fn integration_a_public_node_opens_only_for_who_has_its_link() {
    let app = App::new().await;
    app.share("tasks", "milk", "public", "view").await;
    app.share("diary", "monday", "public", "view").await;
    let mut opened = tasks_to_look_at();
    opened["tasks"] = json!(["milk", "shop"]);
    opened["who_has_access"] = json!([false, false]); // the node, not the table
    for reader in [Eve, SignedOut] {
        assert_eq!(everything(&app.reading(reader).await).await, nothing(), "{reader:?} has no link");
        assert_eq!(everything(&app.reading_with(reader, &["milk", "nowhere"]).await).await, opened, "{reader:?}");
        assert_eq!(everything(&app.reading_with(reader, &["bread", "tasks"]).await).await, nothing(), "links to what is not public open nothing");
    }
    app.share("tasks", "milk", "user:eve", "view").await;
    assert_eq!(ids_of(&app.reading(Eve).await.rows("tasks", page()).await.unwrap().data), ["milk", "shop"], "given to her, she needs no link");
}

/// Deleted items are for those who may restore them.
#[tokio::test]
async fn integration_only_editors_look_into_the_recycle_bin() {
    let app = App::new().await;
    app.share(TABLES_REGISTRY, "tasks", "email:bob@example.com", "view").await;
    app.apply(Payload::DeleteRow(DeleteRowOp { table_id: "tasks".into(), row_id: "bread".into() })).await;
    let deleted = |reader: Reader| {
        let app = &app;
        async move { ids_of(&app.reading(reader).await.rows("tasks", RowQuery { deleted_only: true, ..page() }).await.unwrap().data) }
    };
    assert_eq!((deleted(Ana).await, deleted(Bob).await), (texts(&["bread"]), vec![]));
    app.share(TABLES_REGISTRY, "tasks", "email:bob@example.com", "edit").await;
    assert_eq!(deleted(Bob).await, ["bread"]);
}

/// Who has access is told to who manages it; everyone else learns their own level, and what they were given.
#[tokio::test]
async fn integration_only_who_manages_a_table_sees_everyone_who_has_it() {
    let app = App::new().await;
    app.share(TABLES_REGISTRY, "tasks", "email:bob@example.com", "view").await;
    app.share("tasks", "milk", "user:eve", "comment").await;
    let told = |reader: Reader, row_id: Option<&'static str>| {
        let app = &app;
        async move {
            let told = app.reading(reader).await.who_has_access("tasks", row_id).await?;
            let grants = told.grants.iter().map(|told| (told.grant.principal.clone(), told.grant.level, told.inherited));
            anyhow::Ok((told.my_level, grants.collect::<BTreeSet<_>>().into_iter().collect::<Vec<_>>()))
        }
    };
    let ana = ("user:ana".to_string(), AccessLevel::Owner);
    let bob = ("email:bob@example.com".to_string(), AccessLevel::View);
    let eve = ("user:eve".to_string(), AccessLevel::Comment);
    let as_told = |(principal, level): &(String, AccessLevel), inherited: bool| (principal.clone(), *level, inherited);

    assert_eq!(told(Ana, None).await.unwrap(), (AccessLevel::Owner, vec![as_told(&bob, false), as_told(&ana, false)]));
    assert_eq!(told(Ana, Some("milk")).await.unwrap(), (AccessLevel::Owner, vec![as_told(&bob, true), as_told(&ana, true), as_told(&eve, false)]));
    assert_eq!(told(Bob, None).await.unwrap(), (AccessLevel::View, vec![as_told(&bob, false)]));
    assert_eq!(told(Eve, Some("shop")).await.unwrap(), (AccessLevel::Comment, vec![as_told(&eve, true)]));
    assert!(is_refused(told(Eve, Some("bread")).await) && is_refused(told(SignedOut, None).await));
}

/// Who manages it is told who invited whom; a guest learns nobody's address but their own, a stranger with the link none.
#[tokio::test]
async fn integration_only_who_manages_a_table_is_told_who_gave_access() {
    let app = App::new().await;
    for reader in [Ana, Bob] {
        let person = reader.actor().unwrap();
        app.store.upsert_user(&person.user_id, person.email.as_deref()).await.unwrap();
    }
    for principal in ["email:bob@example.com", "user:bob", "public"] {
        app.share(TABLES_REGISTRY, "tasks", principal, "view").await;
    }
    let addresses = |reader: Reader| {
        let app = &app;
        async move {
            let told = app.reading_with(reader, &["tasks"]).await.who_has_access("tasks", None).await.unwrap();
            let of_grant = |told: &ToldGrant| (told.grant.principal.clone(), told.email.clone(), told.given_by_email.clone());
            told.grants.iter().map(of_grant).collect::<BTreeSet<_>>().into_iter().collect::<Vec<_>>()
        }
    };
    let told = |principal: &str, email: Option<&str>, given_by: Option<&str>| (principal.to_string(), email.map(str::to_string), given_by.map(str::to_string));
    let (ana, bob) = (Some("ana@example.com"), Some("bob@example.com"));

    let to_ana = addresses(Ana).await;
    assert!(to_ana.contains(&told("user:bob", bob, ana)) && to_ana.contains(&told("email:bob@example.com", None, ana)), "{to_ana:?}");
    assert_eq!(addresses(Bob).await, [told("email:bob@example.com", None, None), told("user:bob", bob, None)]);
    for stranger in [Eve, SignedOut] {
        assert_eq!(addresses(stranger).await, [], "{stranger:?}");
    }
}

/// A viewer's changes are refused, and nothing of them is left behind.
#[tokio::test]
async fn integration_who_may_only_look_changes_nothing() {
    let app = App::new().await;
    app.share(TABLES_REGISTRY, "tasks", "public", "view").await;
    let remove = Payload::DeleteRow(DeleteRowOp { table_id: "tasks".into(), row_id: "bread".into() });
    let add = Payload::CreateRow(CreateRowOp { table_id: "tasks".into(), row_id: "mine".into(), values_json: r#"{"full_name":"Mine"}"#.into(), ..Default::default() });
    let open_up = Payload::SetNodeGrant(SetNodeGrantOp { table_id: TABLES_REGISTRY.into(), row_id: "tasks".into(), principal: "public".into(), level: "edit".into(), ..Default::default() });
    for reader in [Eve, SignedOut] {
        for payload in [&remove, &add, &open_up] {
            assert!(is_refused(app.apply_as(reader, payload.clone()).await), "{reader:?}: {payload:?}");
        }
    }
    assert_eq!(everything(&app.reading_with(Eve, &["tasks"]).await).await, tasks_to_look_at());
}

/// A column of another view of the same items is not read through this one: not its values, not by searching or
/// filtering for them, and not by a flag or a remark on such a cell. Who may edit the whole table sees it as before.
#[tokio::test]
async fn integration_an_unreadable_column_is_not_told_in_rows_search_flags_or_remarks() {
    let app = App::new().await;
    // Another view of the tasks, with a column of its own; the tasks table also shows the diary's items.
    app.make(TABLES_REGISTRY, "plan", json!({ "full_name": "Plan", "class_ids": ["tasks"] }), "").await;
    let column = CreateCustomColOp { id: "plan_secret".into(), title: "Plan secret".into(), table_id: "plan".into(), types: texts(&["text"]), ..Default::default() };
    app.apply(Payload::CreateCustomCol(column)).await;
    let patch = PatchCellOp { table_id: "tasks".into(), row_id: "milk".into(), col_id: "plan_secret".into(), value_json: json!("hiddenword").to_string(), ..Default::default() };
    app.apply(Payload::PatchCell(patch)).await;
    let shows = PatchCellOp { table_id: TABLES_REGISTRY.into(), row_id: "tasks".into(), col_id: "class_ids".into(), value_json: json!(["tasks", "diary"]).to_string(), ..Default::default() };
    app.apply(Payload::PatchCell(shows)).await;
    app.apply(Payload::UpsertFlag(UpsertFlagOp { id: "flag_secret".into(), key: "milk:plan_secret".into(), color: "red".into() })).await;
    let target = RemarkTarget { row_id: "milk".into(), column_id: "plan_secret".into(), table_id: "tasks".into(), ..Default::default() };
    let remark = UpsertRemarkOp { id: "note_secret".into(), body: "Why?".into(), kind: "note".into(), targets: vec![target], ..Default::default() };
    app.apply(Payload::UpsertRemark(remark)).await;
    app.remark("for_eve", "note", "milk", &["eve", "ana"]).await;

    app.share(TABLES_REGISTRY, "tasks", "email:bob@example.com", "view").await;
    app.share("tasks", "milk", "user:eve", "view").await;
    for reader in [Bob, Eve] {
        let reading = app.reading(reader).await;
        let rows = reading.rows("tasks", page()).await.unwrap();
        let milk = rows.data.iter().find(|row| row["id"] == "milk").expect("the row is read");
        assert_eq!(milk["due"], json!("soon"), "{reader:?} reads the columns of the tasks");
        assert!(milk.get("plan_secret").is_none(), "{reader:?} is not told the other view's column: {milk}");
        let searched = RowQuery { q: Some("hiddenword".into()), ..page() };
        assert_eq!(reading.rows("tasks", searched).await.unwrap().total, 0, "{reader:?} does not find it by searching");
        let searched = RowQuery { q: Some("soon".into()), ..page() };
        assert_eq!(ids_of(&reading.rows("tasks", searched).await.unwrap().data), ["milk"], "{reader:?} still searches what they read");
        for query in [
            RowQuery { value_filters: vec![("plan_secret".into(), texts(&["hiddenword"]))], ..page() },
            RowQuery { sort: Some("plan_secret:asc".into()), ..page() },
            RowQuery { select: Some(texts(&["full_name", "plan_secret"])), ..page() },
        ] {
            assert!(is_refused(reading.rows("tasks", query).await), "{reader:?}");
        }
        assert!(!reading.flags().await.unwrap().iter().any(|flag| flag.id == "flag_secret"), "{reader:?}");
        assert!(!reading.remarks().await.unwrap().iter().any(|remark| remark.id == "note_secret"), "{reader:?}");
    }

    // Nor can Eve filter by the class she may not see (Bob may: the tasks table shows him its items too).
    let by_class = RowQuery { value_filters: vec![("classes".into(), texts(&["diary"]))], ..page() };
    assert!(is_refused(app.reading(Eve).await.rows("tasks", by_class).await));

    // The table does not name the class Eve may not see; its owner is told both.
    let opened = app.reading(Eve).await.table("tasks").await.unwrap().expect("it opens");
    assert_eq!(opened.listed.table.class_ids, Some(texts(&["tasks"])));
    let owned = app.reading(Ana).await.table("tasks").await.unwrap().expect("it opens");
    assert_eq!(owned.listed.table.class_ids, Some(texts(&["tasks", "diary"])));
    let ana_rows = app.reading(Ana).await.rows("tasks", page()).await.unwrap();
    let milk = ana_rows.data.iter().find(|row| row["id"] == "milk").unwrap();
    assert_eq!(milk["plan_secret"], json!("hiddenword"), "who may edit the whole table sees everything as before");

    // Who else may read a remark is not told below Edit, not even to who is named on it.
    let eve_remark = app.reading(Eve).await.remarks().await.unwrap().into_iter().find(|remark| remark.id == "for_eve").expect("named on it");
    assert!(eve_remark.user_ids_can_read.is_empty(), "{eve_remark:?}");
    let ana_remark = app.reading(Ana).await.remarks().await.unwrap().into_iter().find(|remark| remark.id == "for_eve").unwrap();
    assert_eq!(ana_remark.user_ids_can_read, texts(&["eve", "ana"]));

    // What Eve hid of what she may not see is not in her list; what she hid of the rest is.
    for (id, row_id) in [("hidden_shop", "shop"), ("hidden_monday", "monday")] {
        let hide = Payload::AddHiddenRow(AddHiddenRowOp { id: id.into(), row_id: row_id.into() });
        app.apply_as(Eve, hide).await.unwrap();
    }
    let hidden = app.reading(Eve).await.hidden(HiddenKind::Rows).await.unwrap();
    assert_eq!(hidden.iter().map(|hidden| hidden.item_id.clone()).collect::<Vec<_>>(), ["shop"]);
}
