//! Doing the log again, tried on a database in memory.

use std::collections::HashSet;

use chrono::Utc;
use serde_json::json;
use sync_model::service::Announcer;

use super::*;
use crate::ownership::TakeOver;
use crate::remark::RemarkTarget;
use crate::store::fake_database::{at, entry, Call, Entry, FakeDatabase, Health, Outcome};
use crate::store::{names_of_writes, DataStore, MultiStore, RowSyncState, SharingStore};

async fn replayed(entries: Vec<Entry>, health: Health) -> Arc<FakeDatabase> {
    let database = FakeDatabase::new(health);
    database.kept().log = entries;
    replay_pending("fake", &(Arc::clone(&database) as Arc<dyn DatabaseStore>), Duration::ZERO).await;
    database
}

fn calls(database: &FakeDatabase) -> Vec<String> {
    database.take_calls().into_iter().map(|call| call.what).collect()
}

fn texts(texts: &[&str]) -> Vec<String> {
    texts.iter().map(|text| text.to_string()).collect()
}

/// Every write there is, once.
async fn write_everything(store: &MultiStore) {
    let _ = store.upsert_flag("f1", "t1:due", "red").await;
    let _ = store.delete_flag("t1:done").await;
    let targets = vec![RemarkTarget { row_id: "t1".into(), column_id: "due".into(), ..Default::default() }];
    let remark = Remark { id: "r1".into(), body: "<p>Why?</p>".into(), kind: "comment".into(), resolved_at: Some(Utc::now()), targets, ..Default::default() };
    let _ = store.upsert_remark(&remark).await;
    let _ = store.delete_remark("r2").await;
    let _ = store.create_row_class("classes", "bug", "Bug", Some("#f80")).await;
    let _ = store.delete_row_class("classes", "old").await;
    let _ = store.add_many_to_many_assignments("tasks", "t1", "people", &texts(&["ana", "bob"])).await;
    let _ = store.remove_many_to_many_assignments("tasks", "t1", "tags", &texts(&["x"])).await;
    let _ = store.set_many_to_many_assignments("tasks", "t2", "tags", &texts(&["y"])).await;
    let _ = store.place_many_to_many_item("tasks", "t1", "parent_child", "t3", "t2", "t4").await;
    let _ = store.remove_many_to_many_item("tasks", "t1", "parent_child", "t5").await;
    let change = json!({
        "table_id": "nodes", "field_id": "parent_child", "item_id": "t6", "from_row_id": "t1", "to_row_id": "t2",
        "after_id": "", "before_id": "", "hlc": "1796640074140-00000-I3S5qbFf",
    });
    let _ = store.move_relation_item(&serde_json::from_value(change).unwrap()).await;
    for kind in [HiddenKind::Rows, HiddenKind::Columns] {
        let _ = store.hide(kind, &Hidden { id: "h1".into(), item_id: "t1".into(), who_created: "ana".into() }).await;
        let _ = store.show(kind, "t2", "ana").await;
    }
    let column = CustomColumnInput { title: Some("Due".into()), types: Some(texts(&["date"])), ..Default::default() };
    let _ = store.upsert_custom_column("tasks", "due", &column).await;
    let _ = store.delete_custom_column("done").await;
    let _ = store.make_row(&NewRow { table_id: "tasks".into(), row_id: "t7".into(), full_name: Some("Milk".into()), ..Default::default() }).await;
    let _ = store.finish_row("tasks", "t1", "1796640074140-00000-I3S5qbFf").await;
    let _ = store.delete_row("tasks", "t8").await;
    let _ = store.restore_row("tasks", "t9").await;
    let _ = store.place_row("tasks", "t1", "t2", "").await;
    let _ = store.touch_row("tasks", "t1", "2026-12-24T10:00:00Z").await;
    let _ = store.patch_cell_at("tasks", "t1", "full_name", json!("Oat milk"), Some(&json!("Milk")), "1796640074140-00001-I3S5qbFf").await;
    let _ = store.patch_row_value("tasks", "t1", "due", json!(null)).await;
    let _ = store.set_matrix_cell("tasks", "t1", "scores", "u1", json!(5)).await;
    let _ = store.upsert_rows_batch("tasks", &[json!({ "id": "t10", "stars": 5 })]).await;
    let _ = store.upsert_user("ana", Some("ana@example.com")).await;
    let taking = TakeOver { user_id: "ana".into(), open_ids: texts(&["tasks"]), hlc: "1796640074140-00003-I3S5qbFf".into() };
    let _ = store.take_over_unowned(&taking).await;
    let _ = store.set_node_grant("tables", "tasks", "public", Access::new(AccessLevel::Edit, AccessLevel::View), "1796640074140-00002-I3S5qbFf").await;
}

#[tokio::test]
async fn every_write_can_be_done_again_as_it_was_by_who_did_it() {
    let database = FakeDatabase::new(Health::OnlyLogs);
    let store = MultiStore::new_named(vec![Arc::clone(&database) as Arc<dyn DatabaseStore>], texts(&["fake"]), Announcer::default());
    let ana = Actor { user_id: "ana".into(), email: None };
    with_actor(Some(ana), write_everything(&store)).await;
    let before: Vec<Call> = database.take_calls();

    let logged: HashSet<String> = database.logged().into_iter().map(|(operation, _)| operation).collect();
    let not_tried: Vec<&str> = names_of_writes().into_iter().filter(|name| !logged.contains(*name)).collect();
    assert!(not_tried.is_empty(), "write these too: {not_tried:?}");

    database.becomes(Health::Works);
    store.recover_pending().await;
    let again = database.take_calls();
    // One by one: that shows which one differs.
    for (before, again) in before.iter().zip(&again) {
        assert_eq!(again, before);
        assert_eq!(again.person.as_deref(), Some("ana"));
    }
    assert_eq!(again.len(), before.len());
    assert!(database.logged().iter().all(|(_, outcome)| *outcome == Outcome::Applied));
}

#[tokio::test]
async fn what_was_changed_since_is_given_up() {
    let flag = |color: &str| json!({ "id": "f1", "key": "t1:due", "color": color });
    let blue = Entry { outcome: Outcome::Applied, ..entry("op_2", "flag.upsert", flag("blue"), 2) };
    let elsewhere = entry("op_3", "flag.upsert", json!({ "id": "f2", "key": "t2:due", "color": "red" }), 1);
    let database = replayed(vec![entry("op_1", "flag.upsert", flag("red"), 1), blue, elsewhere], Health::Works).await;
    assert_eq!(calls(&database), [r#"upsert_flag ("f2", "t2:due", "red")"#]);
    let given_up = Outcome::Skipped("a later change of the same thing is stored".into());
    let outcomes: Vec<Outcome> = database.logged().into_iter().map(|(_, outcome)| outcome).collect();
    assert_eq!(outcomes, [given_up, Outcome::Applied, Outcome::Applied]);
}

#[tokio::test]
async fn what_the_database_refuses_is_given_up_with_the_reason() {
    let database = replayed(vec![entry("op_1", "flag.delete", json!({ "key": "a" }), 1)], Health::Refuses).await;
    assert_eq!(database.logged()[0].1, Outcome::Skipped("this database refuses delete_flag".into()));
}

#[tokio::test]
async fn what_fails_for_now_is_left_for_the_next_time() {
    let entries = (1..=5).map(|n| entry(&format!("op_{n}"), "flag.delete", json!({ "key": n.to_string() }), n)).collect();
    let database = replayed(entries, Health::OnlyLogs).await;
    assert_eq!(calls(&database).len(), FAILURES_IN_A_ROW, "a database that does not answer is not asked for ever");
    let store = Arc::clone(&database) as Arc<dyn DatabaseStore>;
    assert_eq!(replay_pending("fake", &store, Duration::ZERO).await, Replayed::NotEverything);
    assert!(database.logged().iter().all(|(_, outcome)| *outcome == Outcome::Pending));
}

#[tokio::test]
async fn what_was_logged_just_now_may_still_be_under_way() {
    let database = FakeDatabase::new(Health::Works);
    let deleted = |id: &str, second| entry(id, "flag.delete", json!({ "key": id }), second);
    database.kept().log = vec![deleted("before", 1), deleted("now", Utc::now().timestamp())];
    let store = Arc::clone(&database) as Arc<dyn DatabaseStore>;
    assert_eq!(replay_pending("fake", &store, Duration::from_secs(60)).await, Replayed::Everything);
    assert_eq!(calls(&database), [r#"delete_flag "before""#]);
    assert_eq!(replay_pending("fake", &store, Duration::from_secs(60)).await, Replayed::Nothing);
}

#[tokio::test]
async fn an_import_leaves_out_the_rows_that_were_changed_since() {
    let database = FakeDatabase::new(Health::Works);
    let changed_at = |second| RowSyncState { when_last_modified: Some(at(second)), ..Default::default() };
    database.kept().row_states = [("before".to_string(), changed_at(4)), ("7".to_string(), changed_at(9))].into();
    let rows = json!([{ "id": "before", "stars": 1 }, { "github_id": 7, "stars": 2 }, { "id": "new", "stars": 3 }]);
    database.kept().log.push(entry("op_1", "rows.batch_upsert", json!({ "table_id": "repos", "rows": rows }), 5));
    replay_pending("fake", &(Arc::clone(&database) as Arc<dyn DatabaseStore>), Duration::ZERO).await;
    let imported = calls(&database).join("\n");
    assert!(imported.contains("before") && imported.contains("new") && !imported.contains("github_id"), "{imported}");
}

#[tokio::test]
async fn an_entry_that_cannot_be_read_is_given_up() {
    let entries = vec![entry("op_1", "table.create", json!({ "id": "plan" }), 1), entry("op_2", "row.touch", json!({ "table_id": "tasks", "row_id": "t1" }), 1)];
    let database = replayed(entries, Health::Works).await;
    let reasons: Vec<Outcome> = database.logged().into_iter().map(|(_, outcome)| outcome).collect();
    let skipped = |reason: &str| Outcome::Skipped(reason.into());
    assert_eq!(reasons, [skipped("this server knows no operation 'table.create'"), skipped("its log entry has no 'when'")]);
    assert!(calls(&database).is_empty());
}

/// As versions before this one logged them.
#[tokio::test]
async fn entries_of_older_versions_can_be_read() {
    let entries = vec![
        entry("op_1", "row.create", json!({ "table_id": "tasks", "row_id": "t1", "title": "Milk", "who_created": null }), 1),
        entry("op_2", "hidden_column.add", json!({ "id": "h1", "column_id": "due" }), 1),
        entry("op_3", "node_grant.set", json!({ "table_id": "tables", "row_id": "tasks", "principal": "public", "level": null }), 1),
        entry("op_4", "row.patch", json!({ "table_id": "tasks", "row_id": "t1", "col_id": "due", "value": "x" }), 1),
    ];
    let database = replayed(entries, Health::Works).await;
    assert!(database.logged().iter().all(|(_, outcome)| *outcome == Outcome::Applied), "{:?}", database.logged());
    let calls = calls(&database);
    assert!(calls[1].contains(r#"item_id: "due", who_created: """#), "hidden for everyone signed out: {}", calls[1]);
    assert!(calls[2].contains("None"), "taken away: {}", calls[2]);
    assert!(calls[3].contains("0000000001000-00000-"), "its clock is when it was logged: {}", calls[3]);
}
