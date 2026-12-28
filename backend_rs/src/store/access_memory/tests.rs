use std::sync::atomic::{AtomicUsize, Ordering};

use async_trait::async_trait;
use sync_model::access::{principals_of, Access, AccessLevel};

use super::*;
use crate::ownership::TakeOver;
use crate::store::access::tests::{grant, table};
use crate::store::access::{ClassState, Grant, SharingState};

type Happens = Box<dyn FnOnce(&FakeStore) + Send>;

/// Answers from memory, and writes down what it was asked.
#[derive(Default)]
struct FakeStore {
    state: Mutex<SharingState>,
    node_grants: Mutex<Vec<Grant>>,
    nodes: Mutex<HashMap<String, NodePlace>>,
    column_owners: HashMap<String, Vec<String>>,
    asked: Mutex<Vec<String>>,
    /// Happens while the next question is being answered.
    meanwhile: Mutex<Option<Happens>>,
    times_asked_for_sharing: AtomicUsize,
}

impl FakeStore {
    /// Two tables, each with the class of its id: tasks and people. Ana has the tasks, Bob the node n1.
    fn new() -> Self {
        let class = |id: &str| ClassState { id: id.into(), ..Default::default() };
        let state = SharingState {
            tables: vec![table("tasks"), table("people")],
            classes: vec![class("tasks"), class("people")],
            grants: vec![grant("tables", "tasks", "user:ana", AccessLevel::Owner, "1")],
            ..Default::default()
        };
        let column_owners = HashMap::from([("due".to_string(), vec!["tasks".to_string()])]);
        let store = Self { state: Mutex::new(state), column_owners, ..Default::default() };
        store.node_grants.lock().unwrap().push(grant("nodes", "n1", "user:bob", AccessLevel::View, "1"));
        store.put("tasks", "classes", &[]);
        store.put("people", "classes", &[]);
        store.put("n1", "tasks", &[]);
        store.put("n2", "tasks", &["n1"]);
        store.put("p1", "people", &[]);
        store
    }

    fn put(&self, id: &str, class_id: &str, parent_ids: &[&str]) {
        let parent_ids = parent_ids.iter().map(|id| id.to_string()).collect();
        self.nodes.lock().unwrap().insert(id.into(), NodePlace { effective_classes: vec![class_id.into()], classless: false, parent_ids });
    }

    fn is_asked(&self, question: String) {
        self.asked.lock().unwrap().push(question);
        let happens = self.meanwhile.lock().unwrap().take();
        if let Some(happens) = happens {
            happens(self);
        }
    }

    /// What it was asked since the last time this was looked at.
    fn questions(&self) -> Vec<String> {
        std::mem::take(&mut self.asked.lock().unwrap())
    }

    fn with_those_above(&self, node_ids: &[String]) -> HashMap<String, NodePlace> {
        let nodes = self.nodes.lock().unwrap();
        let mut found = HashMap::new();
        let mut to_look_up = node_ids.to_vec();
        while let Some(id) = to_look_up.pop() {
            if let Some(place) = nodes.get(&id).filter(|_| !found.contains_key(&id)) {
                to_look_up.extend(place.parent_ids.iter().cloned());
                found.insert(id, place.clone());
            }
        }
        found
    }
}

#[async_trait]
impl SharingStore for FakeStore {
    async fn sharing_state(&self) -> Result<SharingState> {
        self.times_asked_for_sharing.fetch_add(1, Ordering::SeqCst);
        let state = self.state.lock().unwrap().clone();
        self.is_asked("sharing".into());
        tokio::task::yield_now().await;
        Ok(state)
    }

    async fn node_grants_of(&self, principals: &[String]) -> Result<Vec<Grant>> {
        let grants = self.node_grants.lock().unwrap().iter().filter(|grant| principals.contains(&grant.principal)).cloned().collect();
        self.is_asked(format!("grants of {}", principals.join(",")));
        Ok(grants)
    }

    async fn classes_under(&self, node_ids: &[String]) -> Result<HashSet<String>> {
        let nodes = self.nodes.lock().unwrap().clone();
        let is_under = |id: &String| {
            let above = self.with_those_above(std::slice::from_ref(id));
            node_ids.iter().any(|node_id| above.contains_key(node_id))
        };
        let classes = nodes.iter().filter(|(id, _)| is_under(id)).flat_map(|(_, place)| place.effective_classes.clone()).collect();
        self.is_asked(format!("classes under {}", node_ids.join(",")));
        Ok(classes)
    }

    async fn stored_places(&self, asked: &Asked) -> Result<Places> {
        let column_owners: HashMap<String, Vec<String>> =
            asked.column_ids.iter().filter_map(|id| Some((id.clone(), self.column_owners.get(id)?.clone()))).collect();
        let node_ids: Vec<String> = asked.all_node_ids().chain(column_owners.values().flatten()).cloned().collect();
        let used_class_ids = asked.new_class_ids.iter().filter(|id| *id == "tasks").cloned().collect();
        let places = Places { nodes: self.with_those_above(&node_ids), column_owners, used_class_ids, ..Default::default() };
        let asked_for: Vec<&str> = asked.all_node_ids().chain(&asked.column_ids).map(String::as_str).collect();
        self.is_asked(format!("places of {}", asked_for.join(",")));
        Ok(places)
    }

    async fn grants_on(&self, _ids: &[String]) -> Result<Vec<Grant>> {
        unreachable!("not remembered")
    }

    async fn set_node_grant(&self, _: &str, _: &str, _: &str, _: Access, _: &str) -> Result<Grant> {
        unreachable!("the memory writes nothing")
    }

    async fn take_over_unowned(&self, _: &TakeOver) -> Result<u64> {
        unreachable!("the memory writes nothing")
    }
}

const NO_QUESTIONS: [&str; 0] = [];

fn nodes(ids: &[&str]) -> Asked {
    Asked { node_ids: ids.iter().map(|id| id.to_string()).collect(), ..Default::default() }
}

fn changed(ids: &[&str]) -> AccessChange {
    AccessChange::Nodes(ids.iter().map(|id| id.to_string()).collect())
}

struct Fixture {
    store: FakeStore,
    memory: AccessMemory,
}

impl Fixture {
    fn new() -> Self {
        Self { store: FakeStore::new(), memory: AccessMemory::default() }
    }

    async fn granted(&self, user_id: &str) -> Arc<Granted> {
        self.granted_with(user_id, &[]).await
    }

    async fn granted_with(&self, user_id: &str, links: &[&str]) -> Arc<Granted> {
        self.memory.granted(&self.store, &principals_of(Some(user_id), None), &Links::to(links.iter().copied())).await.unwrap()
    }

    async fn places(&self, asked: &Asked) -> Places {
        self.memory.places(&self.store, asked).await.unwrap()
    }

    fn meanwhile(&self, happens: impl FnOnce(&FakeStore) + Send + 'static) {
        *self.store.meanwhile.lock().unwrap() = Some(Box::new(happens));
    }
}

#[tokio::test]
async fn what_is_known_is_not_read_again() {
    let on = Fixture::new();
    let ana = on.granted("ana").await;
    assert_eq!(ana.table_access("tasks").level(), AccessLevel::Owner);
    let places = on.places(&nodes(&["n2"])).await;
    assert_eq!(places.nodes.len(), 2, "with the node above it");
    on.store.questions();
    assert!(Arc::ptr_eq(&on.granted("ana").await, &ana));
    assert_eq!(on.places(&nodes(&["n2"])).await, places);
    assert_eq!(on.places(&nodes(&["n1"])).await.nodes.len(), 1, "it came with the other one");
    assert_eq!(on.store.questions(), NO_QUESTIONS);
}

#[tokio::test]
async fn only_what_is_missing_is_read() {
    let on = Fixture::new();
    on.places(&nodes(&["n1"])).await;
    on.store.questions();
    assert_eq!(on.places(&nodes(&["n1", "p1", "nowhere"])).await.nodes.len(), 2);
    assert_eq!(on.store.questions(), ["places of nowhere,p1"]);
    assert_eq!(on.places(&nodes(&["nowhere"])).await, Places::default());
    assert_eq!(on.store.questions(), NO_QUESTIONS, "that there is no such node is known too");
}

#[tokio::test]
async fn columns_are_known_with_their_classes() {
    let on = Fixture::new();
    let column = |id: &str| Asked { column_ids: vec![id.to_string()], ..Default::default() };
    let places = on.places(&column("due")).await;
    assert_eq!(places.column_owners["due"], ["tasks"]);
    assert!(places.nodes.contains_key("tasks"), "the class is a node");
    assert_eq!(on.places(&column("nothing")).await, Places::default());
    on.store.questions();
    assert_eq!(on.places(&column("due")).await, places);
    assert_eq!(on.places(&column("nothing")).await, Places::default());
    assert_eq!(on.store.questions(), NO_QUESTIONS);
    on.memory.forget(AccessChange::Columns);
    on.places(&column("due")).await;
    assert_eq!(on.store.questions(), ["places of due"]);
}

#[tokio::test]
async fn whether_a_class_is_used_is_always_asked() {
    let on = Fixture::new();
    let asked = Asked { node_ids: vec!["tasks".into()], new_class_ids: vec!["tasks".into()], ..Default::default() };
    for _ in 0..2 {
        let places = on.places(&asked).await;
        assert_eq!(places.used_class_ids, HashSet::from(["tasks".to_string()]));
        assert!(places.nodes.contains_key("tasks"));
    }
    assert_eq!(on.store.questions(), ["places of tasks", "places of "]);
}

#[tokio::test]
async fn a_node_is_known_once_it_is_made_and_where_it_is_moved() {
    let on = Fixture::new();
    on.granted("ana").await;
    assert_eq!(on.places(&nodes(&["new"])).await, Places::default());
    on.store.put("new", "tasks", &["p1"]);
    on.memory.forget(changed(&["new"]));
    assert_eq!(on.places(&nodes(&["new"])).await.nodes["new"].parent_ids, ["p1"]);
    on.store.put("new", "tasks", &["n1"]);
    on.memory.forget(changed(&["new"]));
    assert_eq!(on.places(&nodes(&["new"])).await.nodes["new"].parent_ids, ["n1"]);
}

#[tokio::test]
async fn new_rows_in_a_table_cost_its_owner_no_question() {
    let on = Fixture::new();
    let ana = on.granted("ana").await;
    on.store.questions();
    on.store.put("n3", "tasks", &[]);
    on.memory.forget(changed(&["n3"]));
    assert!(Arc::ptr_eq(&on.granted("ana").await, &ana));
    assert_eq!(on.store.questions(), NO_QUESTIONS);
}

#[tokio::test]
async fn what_comes_under_someones_node_brings_the_table_of_its_class() {
    let on = Fixture::new();
    let before = on.granted("bob").await;
    assert_eq!((before.sees_table("tasks"), before.sees_table("people")), (true, false));

    on.store.put("p2", "people", &[]);
    on.memory.forget(changed(&["p2"]));
    assert!(Arc::ptr_eq(&on.granted("bob").await, &before), "elsewhere: nothing is new for them");

    on.store.put("p1", "people", &["n2"]);
    on.memory.forget(changed(&["p1"]));
    assert!(on.granted("bob").await.sees_table("people"));

    on.store.put("p1", "people", &[]);
    on.memory.forget(changed(&["p1"]));
    assert!(!on.granted("bob").await.sees_table("people"), "gone again");
    on.store.questions();
    on.granted("bob").await;
    assert_eq!(on.store.questions(), NO_QUESTIONS);
}

#[tokio::test]
async fn a_grant_on_a_node_concerns_only_who_it_was_given_to() {
    let on = Fixture::new();
    let ana = on.granted("ana").await;
    on.granted("bob").await;
    on.store.node_grants.lock().unwrap().push(grant("nodes", "p1", "user:bob", AccessLevel::Edit, "2"));
    on.memory.forget(AccessChange::Grant { row_id: "p1".into(), principal: "user:bob".into() });
    assert_eq!(on.granted("bob").await.nodes["p1"].level(), AccessLevel::Edit);
    assert!(Arc::ptr_eq(&on.granted("ana").await, &ana));
    assert_eq!(on.store.times_asked_for_sharing.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_grant_on_a_table_or_class_concerns_everyone() {
    let on = Fixture::new();
    assert!(!on.granted("bob").await.sees_table("people"));
    on.store.state.lock().unwrap().grants.push(grant("tables", "people", "user:bob", AccessLevel::View, "2"));
    on.memory.forget(AccessChange::Grant { row_id: "people".into(), principal: "user:bob".into() });
    assert!(on.granted("bob").await.sees_table("people"));
    on.store.state.lock().unwrap().grants.clear();
    on.memory.forget(AccessChange::Tables);
    assert!(!on.granted("bob").await.sees_table("people"));
}

#[tokio::test]
async fn a_grant_on_a_class_is_none_on_a_node() {
    let on = Fixture::new();
    on.store.node_grants.lock().unwrap().push(grant("nodes", "people", "user:bob", AccessLevel::View, "2"));
    assert_eq!(on.granted("bob").await.nodes.keys().collect::<Vec<_>>(), ["n1"], "the sharing state tells those of classes");
}

#[tokio::test]
async fn what_is_open_by_its_link_counts_only_for_who_shows_the_link() {
    let on = Fixture::new();
    on.store.node_grants.lock().unwrap().extend([
        grant("nodes", "p1", "public", AccessLevel::View, "1"),
        Grant { who_created: None, ..grant("nodes", "n2", "public", AccessLevel::Edit, "1") },
    ]);
    let ana = on.granted("ana").await;
    assert_eq!(ana.nodes.keys().collect::<Vec<_>>(), ["n2"], "made signed out, it is everyone's");
    assert!(!ana.sees_table("people"));

    let with_link = on.granted_with("ana", &["p1"]).await;
    assert_eq!((with_link.nodes["p1"].level(), with_link.is_by_link("p1"), with_link.is_by_link("n2")), (AccessLevel::View, true, false));
    assert!(with_link.sees_table("people") && !with_link.lists_table("people"));

    on.store.questions();
    assert!(Arc::ptr_eq(&on.granted_with("ana", &["n1", "nowhere"]).await, &ana), "links that open nothing make no difference");
    assert!(Arc::ptr_eq(&on.granted_with("ana", &["p1", "nowhere"]).await, &with_link));
    assert_eq!(on.store.questions(), NO_QUESTIONS);

    on.store.node_grants.lock().unwrap().retain(|grant| grant.row_id != "p1");
    on.memory.forget(AccessChange::Grant { row_id: "p1".into(), principal: "public".into() });
    assert!(!on.granted_with("ana", &["p1"]).await.sees_table("people"), "closed again");
}

#[tokio::test]
async fn who_was_given_a_node_themselves_needs_no_link_to_it() {
    let on = Fixture::new();
    on.store.node_grants.lock().unwrap().push(grant("nodes", "n1", "public", AccessLevel::Edit, "1"));
    let bob = on.granted("bob").await;
    assert_eq!((bob.nodes["n1"].level(), bob.is_by_link("n1")), (AccessLevel::Edit, false), "and has the best of both");
    assert!(on.granted("ana").await.nodes.is_empty());
}

#[tokio::test]
async fn when_a_class_changes_its_items_are_looked_up_again() {
    let on = Fixture::new();
    on.granted("ana").await;
    on.places(&nodes(&["n1"])).await;
    on.store.questions();
    on.memory.forget(changed(&["tasks"]));
    on.places(&nodes(&["n1"])).await;
    on.granted("ana").await;
    assert_eq!(on.store.questions(), ["places of n1", "sharing", "grants of public,user:ana"]);
}

#[tokio::test]
async fn an_answer_that_was_out_of_date_when_it_came_is_not_kept() {
    let on = Arc::new(Fixture::new());
    on.granted("ana").await;
    let during = Arc::clone(&on);
    on.meanwhile(move |store| {
        store.put("p1", "people", &["n1"]);
        during.memory.forget(changed(&["p1"]));
    });
    assert_eq!(on.places(&nodes(&["p1"])).await.nodes["p1"].parent_ids, ["n1"], "read again");

    let during = Arc::clone(&on);
    on.memory.forget(AccessChange::Tables);
    on.meanwhile(move |store| {
        store.state.lock().unwrap().grants.clear();
        during.memory.forget(AccessChange::Tables);
    });
    assert_eq!(on.granted("ana").await.table_access("tasks"), Access::NONE, "taken away while it was read");
}

#[tokio::test]
async fn a_change_elsewhere_does_not_disturb_what_is_being_read() {
    let on = Arc::new(Fixture::new());
    on.granted("ana").await;
    on.store.questions();
    let during = Arc::clone(&on);
    on.meanwhile(move |_| during.memory.forget(changed(&["n3"])));
    on.places(&nodes(&["p1"])).await;
    assert_eq!(on.store.questions(), ["places of p1"], "once");
}

#[tokio::test]
async fn pages_that_ask_at_the_same_moment_ask_the_databases_once() {
    let on = Fixture::new();
    let everyone = futures::future::join_all((0..50).map(|_| on.granted("ana"))).await;
    assert!(everyone.iter().all(|granted| Arc::ptr_eq(granted, &everyone[0])));
    let mut questions = on.store.questions();
    questions.sort();
    assert_eq!(questions, ["grants of public,user:ana", "sharing"]);
    on.granted("bob").await;
    assert_eq!(on.store.times_asked_for_sharing.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn everything_is_read_again_after_a_while() {
    let on = Fixture::new();
    on.granted("ana").await;
    on.places(&nodes(&["n1"])).await;
    on.store.questions();
    on.memory.forget_if_old();
    on.granted("ana").await;
    assert_eq!(on.store.questions(), NO_QUESTIONS, "not yet");
    on.memory.known().forget_if_older_than(Duration::ZERO);
    on.granted("ana").await;
    on.places(&nodes(&["n1"])).await;
    assert_eq!(on.store.questions().len(), 3);
}

#[test]
fn what_changed_since_is_told_as_long_as_it_is_noted() {
    let ids = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect::<HashSet<String>>();
    let mut forgotten = Forgotten::default();
    let start = forgotten.mark();
    forgotten.nodes(vec!["a".into(), "b".into()]);
    let later = forgotten.mark();
    forgotten.nodes(vec!["c".into()]);
    assert_eq!(forgotten.since(start), Some(ids(&["a", "b", "c"])));
    assert_eq!(forgotten.since(later), Some(ids(&["c"])));
    assert_eq!(forgotten.since(forgotten.mark()), Some(ids(&[])));
    forgotten.much();
    assert_eq!(forgotten.since(later), None);
    let after = forgotten.mark();
    forgotten.nodes((0..=NOTED_CHANGES).map(|number| number.to_string()).collect());
    assert_eq!(forgotten.since(after), None, "too many to tell");
}
