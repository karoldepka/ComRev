//! Sharing on a real database: what grants give there, and that a page of rows holds the very nodes that the access
//! rules (sync_model::access) name one by one. What each kind of reader is told is tested in `reading/tests.rs`.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Value};
use sync_model::access::{user_principal, Access, AccessLevel, Accesses, Granted, Links, TABLES_REGISTRY};
use sync_model::permissions::Asked;
use AccessLevel::{Comment, Edit, Owner, View};

use super::access::Readable;
use super::test_databases::{make_test_store, TestStore};
use super::PARENT_CHILD;
use crate::app_state::AppState;
use crate::auth::{with_actor, Actor};
use crate::ownership::SetupCode;
use crate::types::RowQuery;

/// A change made at this second.
fn clock(second: usize) -> String {
    format!("{:013}-00000-test", second * 1_000)
}

fn texts(list: &[&str]) -> Vec<String> {
    list.iter().map(|text| text.to_string()).collect()
}

/// Rows as a repair writes them: at once, and with any tree, also one that edits would refuse.
async fn write_nodes(database: &TestStore, table_id: &str, nodes: impl IntoIterator<Item = (String, Vec<String>, Vec<String>)>) {
    let now = chrono::Utc::now().to_rfc3339();
    let row = |(id, classes, children): (String, Vec<String>, Vec<String>)| {
        json!({ "id": id, "full_name": id, "classes": classes, PARENT_CHILD: children, "when_created": now, "when_last_modified": now })
    };
    let rows: Vec<Value> = nodes.into_iter().map(row).collect();
    database.database.reconcile_rows_batch(table_id, &rows).await.unwrap();
}

/// The nodes a table shows: all of them, or those `granted` lets its reader see.
async fn ids_shown(database: &TestStore, table_id: &str, granted: Option<&Granted>) -> BTreeSet<String> {
    let only = granted.map(|granted| Arc::new(Readable::Nodes(granted.reach(View))));
    let page = database.list_data_rows(table_id, &RowQuery { page: 1, per_page: 200, only, ..Default::default() }).await.expect("a page");
    let ids: BTreeSet<String> = page.data.iter().map(|row| row["id"].as_str().expect("an id").to_string()).collect();
    assert_eq!(page.total as usize, ids.len(), "the total counts only what is shown");
    ids
}

/// What `principals` may do with a node.
async fn level_on(database: &TestStore, principals: &[&str], node_id: &str) -> AccessLevel {
    let granted = database.granted(&texts(principals), &Links::Any).await.unwrap();
    let places = database.places(&Asked { node_ids: vec![node_id.to_string()], ..Default::default() }).await.unwrap();
    Accesses::new(&granted, &places).node(node_id).level()
}

async fn readable(database: &TestStore, table_id: &str, principals: &[&str]) -> Vec<String> {
    let granted = database.granted(&texts(principals), &Links::Any).await.unwrap();
    ids_shown(database, table_id, Some(&granted)).await.into_iter().collect()
}

#[tokio::test]
async fn integration_sharing_a_node_shares_everything_under_it() {
    let store = make_test_store().await;
    let plan = "shared_plan";
    store.create_table(plan, "Plan").await.unwrap();
    for id in ["root", "child", "grandchild", "sibling"] {
        store.create_row(plan, id, Some(id), None).await.unwrap();
    }
    store.place_many_to_many_item(plan, "root", PARENT_CHILD, "child", "", "").await.unwrap();
    store.place_many_to_many_item(plan, "child", PARENT_CHILD, "grandchild", "", "").await.unwrap();
    let ana = ["public", "user:ana", "email:ana@example.com"];
    let bob = ["public", "user:bob"];
    let lists_plan = |principals: &[&str]| {
        let (store, principals) = (&store, texts(principals));
        async move { store.granted(&principals, &Links::Any).await.unwrap().lists_table(plan) }
    };
    assert!(readable(&store, plan, &ana).await.is_empty(), "nobody was given it: closed to everyone");
    assert!(!lists_plan(&ana).await);

    // By email, in the table it is looked at in: the node and everything under it, not its sibling.
    store.set_node_grant(plan, "root", "email:ana@example.com", View.into(), &clock(1)).await.unwrap();
    assert_eq!(readable(&store, plan, &ana).await, ["child", "grandchild", "root"]);
    assert_eq!((level_on(&store, &ana, "grandchild").await, level_on(&store, &ana, "sibling").await), (View, AccessLevel::None));
    assert!(lists_plan(&ana).await && !lists_plan(&bob).await);
    assert!(readable(&store, plan, &bob).await.is_empty());

    // A child added later is shared too, one moved out no longer.
    store.create_row(plan, "later", Some("Later"), None).await.unwrap();
    store.place_many_to_many_item(plan, "child", PARENT_CHILD, "later", "", "").await.unwrap();
    store.remove_many_to_many_item(plan, "child", PARENT_CHILD, "grandchild").await.unwrap();
    assert_eq!(readable(&store, plan, &ana).await, ["child", "later", "root"]);

    // The best grant above a node counts.
    store.set_node_grant("nodes", "child", "user:ana", Edit.into(), &clock(2)).await.unwrap();
    assert_eq!((level_on(&store, &ana, "later").await, level_on(&store, &ana, "root").await), (Edit, View));
    let grants = store.grants_on(&texts(&["root", "child", "later"])).await.unwrap();
    let mut found: Vec<_> = grants.iter().map(|grant| (grant.row_id.as_str(), grant.principal.as_str(), grant.level)).collect();
    found.sort();
    assert_eq!(found, [("child", "user:ana", Edit), ("root", "email:ana@example.com", View)]);

    // The whole table, to everyone, and back.
    store.set_node_grant(TABLES_REGISTRY, plan, "public", Edit.into(), &clock(3)).await.unwrap();
    assert_eq!((readable(&store, plan, &bob).await.len(), level_on(&store, &bob, "sibling").await), (5, Edit));
    store.set_node_grant(TABLES_REGISTRY, plan, "public", Access::NONE, &clock(4)).await.unwrap();
    assert!(readable(&store, plan, &bob).await.is_empty());
}

/// Edits can't make a cycle (they are refused), but two databases repaired from each other might.
#[tokio::test]
async fn integration_sharing_ends_on_cycles_and_follows_every_parent() {
    let store = make_test_store().await;
    let table = "shared_cycle";
    store.create_table(table, "Cycle").await.unwrap();
    // a → b → a, and c → b.
    write_nodes(&store, table, [("a", "b"), ("b", "a"), ("c", "b")].map(|(id, child)| (id.into(), texts(&[table]), texts(&[child])))).await;
    store.set_node_grant("nodes", "c", "user:ana", Comment.into(), &clock(1)).await.unwrap();
    assert_eq!(readable(&store, table, &["user:ana"]).await, ["a", "b", "c"]);
    assert_eq!(level_on(&store, &["user:ana"], "a").await, Comment);
}

#[tokio::test]
async fn integration_one_shared_node_of_a_large_table_is_read_fast() {
    let store = make_test_store().await;
    let table = "shared_large";
    store.create_table(table, "Large").await.unwrap();
    // A chain of 100 nested nodes under n0, and thousands nobody shared.
    let child = |index: usize| if index < 99 { vec![format!("n{}", index + 1)] } else { vec![] };
    let started = Instant::now();
    write_nodes(&store, table, (0..5_000).map(|index| (format!("n{index}"), texts(&[table]), child(index)))).await;
    let written = started.elapsed();
    store.set_node_grant("nodes", "n0", "user:ana", View.into(), &clock(1)).await.unwrap();

    let started = Instant::now();
    assert_eq!(readable(&store, table, &["public", "user:ana"]).await.len(), 100);
    let listed = started.elapsed();
    let started = Instant::now();
    assert_eq!(level_on(&store, &["user:ana"], "n99").await, View);
    eprintln!("sharing: 5000 rows written in {written:?}, the 100 shared ones listed in {listed:?}, access to the deepest in {:?}", started.elapsed());
}

// ── The query and the rules agree ─────────────────────────────────────────────

/// Numbers by chance, the same at every run.
struct Dice(u64);

impl Dice {
    fn below(&mut self, count: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % count as u64) as usize
    }

    fn one_of<Thing: Copy>(&mut self, things: &[Thing]) -> Thing {
        things[self.below(things.len())]
    }
}

const NODES: usize = 60;
const TABLES: [&str; 4] = ["goal", "task", "bug", "plan"];
const PEOPLE: [&str; 3] = ["public", "user:ana", "user:bob"];

/// Goals, tasks and bugs (a bug is a task), and a plan that shows goals with the tasks below them.
async fn make_tables(store: &TestStore) {
    for id in ["goal", "task", "bug"] {
        store.create_row_class("classes", id, id, None).await.unwrap();
        store.create_table(id, id).await.unwrap();
    }
    store.set_many_to_many_assignments("classes", "bug", "superclasses", &texts(&["task"])).await.unwrap();
    store.create_table("plan", "Plan").await.unwrap();
    // Cleo owns both classes and puts them into the plan, so it may pass them on.
    let cleo = Actor { user_id: "cleo".into(), email: None };
    for (second, table_id) in TABLES.into_iter().enumerate() {
        store.set_node_grant(TABLES_REGISTRY, table_id, &user_principal("cleo"), Owner.into(), &clock(second)).await.unwrap();
    }
    for (setting, class_id) in [("class_ids", "goal"), ("child_class_ids", "task")] {
        with_actor(Some(cleo.clone()), store.patch_row_value(TABLES_REGISTRY, "plan", setting, json!([class_id]))).await.unwrap();
    }
}

/// Some nodes have two parents, some no class, and some trees are deep.
fn random_nodes(dice: &mut Dice) -> Vec<(String, Vec<String>, Vec<String>)> {
    let mut children: Vec<Vec<String>> = vec![vec![]; NODES];
    for child in 1..NODES {
        for _ in 0..dice.below(3) {
            let (parent, child_id) = (dice.below(child), format!("n{child}"));
            if !children[parent].contains(&child_id) {
                children[parent].push(child_id);
            }
        }
    }
    let classes: [&[&str]; 5] = [&["goal"], &["task"], &["bug"], &["goal", "bug"], &[]];
    children.into_iter().enumerate().map(|(index, children)| (format!("n{index}"), texts(dice.one_of(&classes)), children)).collect()
}

/// A page is filtered by SQL, a single node is judged by `Granted::node_accesses`: whatever is shared, whoever reads,
/// both have to name the same nodes.
#[tokio::test]
async fn integration_a_page_shows_exactly_the_nodes_the_rules_allow() {
    let store = make_test_store().await;
    make_tables(&store).await;
    let mut dice = Dice(0x5EED);
    let nodes = random_nodes(&mut dice);
    let node_ids: Vec<String> = nodes.iter().map(|(id, ..)| id.clone()).collect();
    write_nodes(&store, "task", nodes).await;
    let places = store.places(&Asked { node_ids, ..Default::default() }).await.unwrap();
    let mut shown = Vec::new();
    for table_id in TABLES {
        shown.push((table_id, ids_shown(&store, table_id, None).await));
    }

    let (mut some_hidden, mut some_shown) = (0, 0);
    for round in 0..40 {
        let level = dice.one_of(&[View, Edit, AccessLevel::None]);
        let node_id = format!("n{}", dice.below(NODES));
        let (list, id) = if dice.below(3) == 0 { (TABLES_REGISTRY, dice.one_of(&TABLES)) } else { ("nodes", node_id.as_str()) };
        store.set_node_grant(list, id, dice.one_of(&PEOPLE), level.into(), &clock(100 + round)).await.unwrap();
        for person in PEOPLE {
            let granted = store.granted(&texts(&["public", person]), &Links::Any).await.unwrap();
            let accesses = granted.node_accesses(&places.nodes);
            let allowed = |id: &&String| accesses.get(*id).is_some_and(|access| access.level() >= View);
            for (table_id, all) in &shown {
                let by_rules: BTreeSet<String> = all.iter().filter(allowed).cloned().collect();
                some_hidden += usize::from(by_rules.len() < all.len());
                some_shown += usize::from(!by_rules.is_empty());
                assert_eq!(ids_shown(&store, table_id, Some(&granted)).await, by_rules, "round {round}: what {person} sees of {table_id}");
            }
        }
    }
    assert!(some_hidden > 50 && some_shown > 50, "the test tries both: {some_hidden} pages with something hidden, {some_shown} with something shown");
}

// ── What nobody owns ──────────────────────────────────────────────────────────

fn person(user_id: &str) -> Option<Actor> {
    Some(Actor { user_id: user_id.into(), email: None })
}

/// The level each of the principals was given on a table or node itself.
async fn given_on(database: &TestStore, id: &str) -> Vec<(String, AccessLevel)> {
    let grants = database.grants_on(&texts(&[id])).await.unwrap();
    let mut given: Vec<_> = grants.into_iter().filter(|grant| grant.level > AccessLevel::None).map(|grant| (grant.principal, grant.level)).collect();
    given.sort();
    given
}

#[tokio::test]
async fn integration_whoever_opens_the_setup_link_owns_what_nobody_owned() {
    let store = make_test_store().await;
    let is = |principal: &str, level: AccessLevel| (principal.to_string(), level);
    for table_id in ["task", "mixed", "recipes", "bobs"] {
        store.create_table(table_id, table_id).await.unwrap();
    }
    store.patch_row_value(TABLES_REGISTRY, "mixed", "class_ids", json!(["mixed", "task"])).await.unwrap();
    write_nodes(&store, "task", [("milk".into(), texts(&["task"]), vec![]), ("loose".into(), vec![], vec![])]).await;
    // Made before there were accounts: everyone's.
    for (list, id) in [(TABLES_REGISTRY, "task"), (TABLES_REGISTRY, "mixed"), (TABLES_REGISTRY, "recipes"), (TABLES_REGISTRY, TABLES_REGISTRY), ("nodes", "loose")] {
        store.set_node_grant(list, id, "public", Edit.into(), &clock(1)).await.unwrap();
    }
    with_actor(person("bob"), async {
        store.set_node_grant(TABLES_REGISTRY, "bobs", "user:bob", Owner.into(), &clock(2)).await.unwrap();
        store.set_node_grant(TABLES_REGISTRY, "bobs", "public", View.into(), &clock(3)).await.unwrap();
    })
    .await;
    let code = SetupCode::of(&[("test".to_string(), "postgres://test".to_string())]);
    let state = AppState::new(store.inner.clone(), Default::default()).with_setup_code(code.clone());
    let take = |actor: Option<Actor>, code: String| {
        let state = &state;
        with_actor(actor, async move { state.take_over(&code, texts(&["recipes"])).await })
    };

    assert!(take(None, code.text()).await.is_err(), "nobody can own it signed out");
    assert!(take(person("ana"), "wrong".into()).await.is_err());
    assert_eq!(given_on(&store, "task").await, [is("public", Edit)], "nothing was taken over by those");
    let owned = take(person("ana"), code.text()).await.unwrap();
    assert!(owned >= 5, "three tables, the registry and the loose node: {owned}");
    assert!(take(person("eve"), code.text()).await.is_err(), "the link works once");

    assert_eq!(given_on(&store, "task").await, [is("user:ana", Owner)], "closed to everyone else");
    assert_eq!(given_on(&store, "loose").await, [is("user:ana", Owner)]);
    assert_eq!(given_on(&store, "recipes").await, [is("public", Edit), is("user:ana", Owner)], "stays open");
    assert_eq!(given_on(&store, "bobs").await, [is("public", View), is("user:bob", Owner)], "Bob's stays as it was");
    let visitor = |links: Links| {
        let store = &store;
        async move { store.granted(&texts(&["public"]), &links).await.unwrap() }
    };
    assert!(!visitor(Links::default()).await.sees_table("recipes") && visitor(Links::to(["recipes"])).await.sees_table("recipes"), "to who has its link");
    // The class the table shows besides its own: Ana answers for it now, so sharing the table gives its items.
    with_actor(person("ana"), store.set_node_grant(TABLES_REGISTRY, "mixed", "user:cid", View.into(), &clock(9_999_999_999))).await.unwrap();
    assert_eq!(readable(&store, "mixed", &["public", "user:cid"]).await, ["milk"]);
}
