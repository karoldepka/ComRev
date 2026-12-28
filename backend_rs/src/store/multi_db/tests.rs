//! Several databases as one, tried on databases in memory. (On real ones: `store::tests_integration`.)

use sync_model::access::{AccessLevel, Links, NodePlace, Places};
use sync_model::permissions::Asked;
use sync_model::proto::server_event::Payload;
use sync_model::service::{with_actor, with_edit, Actor};

use super::*;
use crate::store::access::tests::{grant, table};
use crate::store::access::{ClassState, SharingState, SharingStore};
use crate::store::access_changes::AccessChange;
use crate::store::fake_database::{entry, FakeDatabase, Health, Kept, Outcome};

fn as_one(databases: &[&Arc<FakeDatabase>]) -> MultiStore {
    MultiStore::new(databases.iter().map(|database| Arc::clone(database) as Arc<dyn DatabaseStore>).collect())
}

/// What is done in the background is waited for.
async fn eventually(is_so: impl Fn() -> bool) -> bool {
    for _ in 0..200 {
        if is_so() {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    false
}

/// Lets everything in the background come to its end.
async fn all_is_done() {
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
}

fn flag(key: &str) -> CellFlag {
    CellFlag { id: format!("flag_{key}"), key: key.into(), color: "blue".into() }
}

fn with_flags(keys: &[&str]) -> Arc<FakeDatabase> {
    FakeDatabase::with(Kept { flags: keys.iter().map(|key| flag(key)).collect(), ..Default::default() })
}

fn keys_in(database: &FakeDatabase) -> Vec<String> {
    let mut keys: Vec<String> = database.kept().flags.iter().map(|flag| flag.key.clone()).collect();
    keys.sort();
    keys
}

fn ids_logged(database: &FakeDatabase) -> Vec<String> {
    database.kept().log.iter().map(|entry| entry.operation.id.clone()).collect()
}

// ── Writes ────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn a_write_goes_to_every_database_and_is_logged_alike_in_all() {
    let databases = [(); 3].map(|()| FakeDatabase::new(Health::Works));
    let store = as_one(&databases.each_ref());
    store.upsert_flag("f1", "header:name", "blue").await.unwrap();
    for database in &databases {
        assert_eq!(keys_in(database), ["header:name"]);
        assert!(eventually(|| database.logged() == [("flag.upsert".to_string(), Outcome::Applied)]).await);
        assert_eq!(ids_logged(database), ids_logged(&databases[0]));
    }
}

#[tokio::test]
async fn a_write_that_one_database_took_has_worked() {
    for (first, second) in [(Health::Works, Health::Unreachable), (Health::Unreachable, Health::Works), (Health::Refuses, Health::Works)] {
        let store = as_one(&[&FakeDatabase::new(first), &FakeDatabase::new(second)]);
        assert!(store.upsert_flag("f1", "header:name", "blue").await.is_ok(), "{first:?}, {second:?}");
    }
}

/// The device gives a change up only when every database says "no".
#[tokio::test]
async fn when_no_database_took_it_one_that_may_take_it_later_counts() {
    let failure = |first, second| async move {
        let store = as_one(&[&FakeDatabase::new(first), &FakeDatabase::new(second)]);
        definite_reason(&store.upsert_flag("f1", "header:name", "blue").await.unwrap_err())
    };
    assert_eq!(failure(Health::Refuses, Health::Unreachable).await, None);
    assert_eq!(failure(Health::Unreachable, Health::Refuses).await, None);
    assert_eq!(failure(Health::Refuses, Health::Refuses).await.as_deref(), Some("this database refuses upsert_flag"));
}

#[tokio::test]
async fn what_one_database_refused_is_told_to_the_request_and_to_every_page() {
    let announcer = Announcer::default();
    let mut heard = announcer.listen();
    let databases = |health: [Health; 2]| health.map(|health| FakeDatabase::new(health) as Arc<dyn DatabaseStore>).to_vec();
    let names = || vec!["takes".to_string(), "refuses".to_string()];
    let store = MultiStore::new_named(databases([Health::Works, Health::Refuses]), names(), announcer.clone());
    let (written, noted) = write_errors::noted_during(store.delete_flag("header:name")).await;
    written.expect("one took it");
    let told = "flag.delete: store[refuses] refused: this database refuses delete_flag";
    assert_eq!(noted, [told]);
    let event = heard.try_recv().expect("an event").event.payload.clone();
    assert!(matches!(event, Some(Payload::StoreError(error)) if error.message == told && error.method == "flag.delete"));
    assert!(heard.try_recv().is_err(), "told once");

    let store = MultiStore::new_named(databases([Health::Refuses, Health::Refuses]), names(), announcer);
    let (written, noted) = write_errors::noted_during(store.delete_flag("header:name")).await;
    assert!(written.is_err() && noted.is_empty() && heard.try_recv().is_err(), "none took it: the answer says so");
}

#[tokio::test]
async fn each_database_logs_what_became_of_a_write_in_it() {
    let databases = [Health::Works, Health::OnlyLogs, Health::Refuses, Health::Unreachable].map(FakeDatabase::new);
    let store = as_one(&databases.each_ref());
    store.upsert_flag("f1", "header:name", "blue").await.unwrap();
    all_is_done().await;
    let outcomes = databases.map(|database| database.logged().into_iter().map(|(_, outcome)| outcome).collect::<Vec<_>>());
    let refused = Outcome::Skipped("this database refuses upsert_flag".into());
    assert_eq!(outcomes, [vec![Outcome::Applied], vec![Outcome::Pending], vec![refused], vec![]]);
}

#[tokio::test]
async fn a_change_that_is_sent_again_is_logged_once() {
    let database = FakeDatabase::new(Health::Works);
    let store = as_one(&[&database]);
    for _ in 0..2 {
        with_edit("op_1", "1796640074140-00000-I3S5qbFf", store.upsert_flag("f1", "header:name", "blue")).await.unwrap();
    }
    assert_eq!(ids_logged(&database), ["op_1"]);
}

#[tokio::test]
async fn a_new_row_has_one_maker_and_one_time_in_all_databases() {
    let databases = [(); 2].map(|()| FakeDatabase::new(Health::Works));
    let store = as_one(&databases.each_ref());
    let tomorrow = chrono::Utc::now() + chrono::Duration::days(1);
    let row = NewRow { table_id: "tasks".into(), row_id: "t1".into(), when_created: Some(tomorrow), ..Default::default() };
    with_actor(Some(Actor { user_id: "ana".into(), email: None }), store.make_row(&row)).await.unwrap();
    let made = databases.map(|database| database.kept().log[0].operation.payload.clone());
    assert_eq!(made[0], made[1]);
    let made: NewRow = serde_json::from_value(made[0].clone()).unwrap();
    assert_eq!(made.who_created.as_deref(), Some("ana"));
    assert!(made.when_created.unwrap() <= chrono::Utc::now(), "never in the future, whatever the device's clock says");
}

// ── Reads ─────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn the_first_answer_counts_and_each_database_gets_what_it_lacks() {
    let databases = [with_flags(&["a", "both"]), with_flags(&["b", "both"])];
    let store = as_one(&databases.each_ref());
    let given: Vec<String> = store.list_flags().await.unwrap().into_iter().map(|flag| flag.key).collect();
    assert_eq!(given, ["a", "both"]);
    for database in &databases {
        assert!(eventually(|| keys_in(database) == ["a", "b", "both"]).await, "{:?}", keys_in(database));
    }
}

#[tokio::test]
async fn what_was_removed_in_one_database_goes_from_the_other_too() {
    let made = || entry("op_1", "flag.upsert", json!({ "id": "f", "key": "a", "color": "blue" }), 1);
    let removed = entry("op_2", "flag.delete", json!({ "key": "a" }), 2);
    let has_it = with_flags(&["a"]);
    has_it.kept().log.push(made());
    let removed_it = with_flags(&[]);
    removed_it.kept().log.extend([made(), removed]);
    as_one(&[&has_it, &removed_it]).list_flags().await.unwrap();
    assert!(eventually(|| keys_in(&has_it).is_empty()).await);
    assert!(!removed_it.was_asked("upsert_flag"), "it does not come back");
}

#[tokio::test]
async fn a_read_falls_back_on_the_database_that_answers() {
    let unreachable = FakeDatabase::new(Health::Unreachable);
    let store = as_one(&[&unreachable, &with_flags(&["a"])]);
    let mut heard = store.announcer.listen();
    assert_eq!(store.list_flags().await.unwrap().len(), 1);
    assert!(matches!(&heard.try_recv().unwrap().event.payload, Some(Payload::StoreError(error)) if error.message.starts_with("list_flags: store[0] failed")));
    assert!(as_one(&[&unreachable, &unreachable]).list_flags().await.is_err());
}

/// "There is no such row" is an answer only when every database gave it.
#[tokio::test]
async fn one_row_is_looked_for_in_every_database() {
    let has_it = FakeDatabase::with(Kept { rows: vec![json!({ "id": "t1", "full_name": "Milk" })], ..Default::default() });
    let lacks_it = FakeDatabase::new(Health::Works);
    let unreachable = FakeDatabase::new(Health::Unreachable);
    let found = |databases: [&Arc<FakeDatabase>; 2]| {
        let store = as_one(&databases);
        async move { store.stored_row("tasks", "t1").await.map(|row| row.is_some()) }
    };
    assert!(found([&lacks_it, &has_it]).await.unwrap());
    assert!(found([&unreachable, &has_it]).await.unwrap());
    assert!(!found([&lacks_it, &lacks_it]).await.unwrap());
    assert!(found([&lacks_it, &unreachable]).await.is_err());
}

#[tokio::test]
async fn a_row_that_one_database_lacks_is_copied_into_it_and_told_of() {
    let milk = json!({ "id": "t1", "full_name": "Milk" });
    let has_it = FakeDatabase::with(Kept { rows: vec![milk.clone()], ..Default::default() });
    let lacks_it = FakeDatabase::new(Health::Works);
    let store = as_one(&[&has_it, &lacks_it]);
    let mut heard = store.announcer.listen();
    assert_eq!(store.list_data_rows("fake_tasks", &RowQuery::default()).await.unwrap().data, [milk.clone()]);
    assert!(eventually(|| lacks_it.kept().rows == [milk.clone()]).await);
    let told = std::iter::from_fn(|| heard.try_recv().ok()).filter_map(|event| match &event.event.payload {
        Some(Payload::StoreError(error)) => Some(error.message.clone()),
        _ => None,
    });
    let told: Vec<String> = told.collect();
    assert!(told.iter().any(|message| message.contains("1 row(s) in store[0] but missing from store[1]") && message.contains("Milk")), "{told:?}");
}

#[tokio::test]
async fn the_recycle_bin_is_not_compared() {
    let has_it = FakeDatabase::with(Kept { rows: vec![json!({ "id": "t1" })], ..Default::default() });
    let lacks_it = FakeDatabase::new(Health::Works);
    let query = RowQuery { deleted_only: true, ..Default::default() };
    assert_eq!(as_one(&[&has_it, &lacks_it]).list_data_rows("fake_bin", &query).await.unwrap().total, 1);
    all_is_done().await;
    assert!(lacks_it.take_calls().is_empty());
}

// ── Who may do what ───────────────────────────────────────────────────────────

const BOB: &str = "user:bob";

fn with_grant(level: AccessLevel, hlc: &str) -> Kept {
    let sharing = SharingState { tables: vec![table("tasks")], grants: vec![grant("tables", "tasks", BOB, level, hlc)], ..Default::default() };
    Kept { sharing, ..Default::default() }
}

async fn level_of_bob(store: &MultiStore) -> AccessLevel {
    store.granted(&[BOB.to_string()], &Links::Any).await.unwrap().table_access("tasks").level()
}

#[tokio::test]
async fn a_database_that_missed_a_revocation_does_not_undo_it_and_is_told() {
    let missed_it = FakeDatabase::with(with_grant(AccessLevel::Edit, "1"));
    let knows_it = FakeDatabase::with(with_grant(AccessLevel::None, "2"));
    assert_eq!(level_of_bob(&as_one(&[&missed_it, &knows_it])).await, AccessLevel::None);
    assert!(eventually(|| missed_it.was_asked("copy_grants")).await);
    assert!(!knows_it.was_asked("copy_grants"));
}

#[tokio::test(start_paused = true)]
async fn a_revocation_that_a_slow_database_tells_late_still_counts() {
    let missed_it = FakeDatabase::with(with_grant(AccessLevel::Edit, "1"));
    let slow = FakeDatabase::slow(with_grant(AccessLevel::None, "2"), std::time::Duration::from_secs(5));
    let store = as_one(&[&missed_it, &slow]);
    assert_eq!(level_of_bob(&store).await, AccessLevel::Edit, "nobody waits for it");
    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
    assert_eq!(missed_it.take_calls().iter().filter(|call| call.what.starts_with("copy_grants")).count(), 1);
    missed_it.kept().sharing = with_grant(AccessLevel::None, "2").sharing;
    assert_eq!(level_of_bob(&store).await, AccessLevel::None, "what was remembered is read again");
}

#[tokio::test(start_paused = true)]
async fn nobody_waits_because_of_a_deleted_class_that_one_database_never_had() {
    let mut known = with_grant(AccessLevel::View, "1");
    known.sharing.classes.push(ClassState { id: "gone".into(), deleted: true, ..Default::default() });
    known.sharing.grants.push(grant("nodes", "gone", "public", AccessLevel::Edit, "1"));
    let knows_it = FakeDatabase::slow(known, Duration::from_secs(1));
    let store = as_one(&[&FakeDatabase::with(with_grant(AccessLevel::View, "1")), &knows_it]);
    level_of_bob(&store).await;
    tokio::time::sleep(Duration::from_secs(5)).await;
    store.memory.forget(AccessChange::Everything);
    let asked = tokio::time::Instant::now();
    assert_eq!(level_of_bob(&store).await, AccessLevel::View);
    assert!(asked.elapsed() < Duration::from_secs(1), "they agree, so the slower one is not waited for: {:?}", asked.elapsed());
}

#[tokio::test]
async fn who_may_do_what_is_read_once_until_it_changes() {
    let database = FakeDatabase::with(with_grant(AccessLevel::View, "1"));
    let store = as_one(&[&database]);
    level_of_bob(&store).await;
    database.take_calls();
    store.patch_row_value("tasks", "t1", "full_name", json!("Milk")).await.unwrap();
    level_of_bob(&store).await;
    assert!(!database.was_asked("sharing_state"), "an edit of a cell changes nothing of it");
    store.set_node_grant("tables", "tasks", BOB, AccessLevel::None.into(), "2").await.unwrap();
    level_of_bob(&store).await;
    assert!(database.was_asked("sharing_state"));
}

#[tokio::test]
async fn where_a_node_is_may_be_known_to_one_database_only() {
    let place = NodePlace { effective_classes: vec!["tasks".into()], classless: false, parent_ids: vec![] };
    let places = Places { nodes: HashMap::from([("t1".to_string(), place)]), ..Default::default() };
    let knows_it = FakeDatabase::with(Kept { places, ..Default::default() });
    let lacks_it = FakeDatabase::new(Health::Works);
    let unreachable = FakeDatabase::new(Health::Unreachable);
    let asked = Asked { node_ids: vec!["t1".into()], ..Default::default() };
    let known = |databases: [&Arc<FakeDatabase>; 2]| {
        let (store, asked) = (as_one(&databases), asked.clone());
        async move { store.stored_places(&asked).await.map(|places| places.nodes.len()) }
    };
    assert_eq!(known([&lacks_it, &knows_it]).await.unwrap(), 1);
    assert_eq!(known([&unreachable, &knows_it]).await.unwrap(), 1);
    assert_eq!(known([&lacks_it, &lacks_it]).await.unwrap(), 0, "there is no such node");
    assert!(known([&lacks_it, &unreachable]).await.is_err(), "there may be one: nobody is refused because of it");
}

// ── After a crash ─────────────────────────────────────────────────────────────

#[tokio::test]
async fn each_database_does_only_its_own_missed_operations_again() {
    let missed_it = FakeDatabase::new(Health::Works);
    missed_it.kept().log.push(entry("op_1", "flag.upsert", json!({ "id": "f", "key": "a", "color": "blue" }), 1));
    let done_already = FakeDatabase::new(Health::Works);
    as_one(&[&missed_it, &done_already]).recover_pending().await;
    assert_eq!(keys_in(&missed_it), ["a"]);
    assert_eq!(missed_it.logged(), [("flag.upsert".to_string(), Outcome::Applied)]);
    assert!(done_already.take_calls().is_empty());
}

#[tokio::test]
async fn what_a_database_failed_to_take_is_done_again_while_the_server_runs() {
    let (failing, other) = (FakeDatabase::new(Health::OnlyLogs), FakeDatabase::new(Health::Works));
    let store = as_one(&[&failing, &other]);
    store.upsert_flag("f", "a", "blue").await.unwrap();
    failing.becomes(Health::Works);
    store.catch_up().await;
    assert!(keys_in(&failing).is_empty(), "it may still be under way");

    // It fails once more, then it works.
    failing.becomes(Health::OnlyLogs);
    store.catch_up_after(Duration::ZERO).await;
    failing.becomes(Health::Works);
    store.catch_up_after(Duration::ZERO).await;
    assert_eq!(keys_in(&failing), ["a"]);
    assert_eq!(failing.logged(), [("flag.upsert".to_string(), Outcome::Applied)]);
}

#[tokio::test]
async fn a_database_that_failed_at_nothing_is_not_asked_what_it_missed() {
    let database = FakeDatabase::new(Health::Works);
    let store = as_one(&[&database]);
    database.kept().log.push(entry("op_1", "flag.upsert", json!({ "id": "f", "key": "a", "color": "blue" }), 1));
    store.catch_up_after(Duration::ZERO).await;
    assert_eq!(database.logged(), [("flag.upsert".to_string(), Outcome::Pending)], "it was not even looked for");
}
