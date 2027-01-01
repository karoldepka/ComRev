//! Who may do what, told by operations as the app sends them.

use super::*;
use crate::access::test_helpers::*;
use crate::access::{principals_of, ClassTree, Granted, Places};
use crate::proto::*;
use AccessLevel::{Admin, Comment, Edit, Owner, View};

/// Ana's tasks (with bugs, a subclass) and milestones, whose view shows tasks below them. Bob may edit tasks, Cid
/// may only look at them; everyone may look at the milestones. The node `m1` is shared with Dan for editing.
struct World {
    sharing: Arc<Sharing>,
    places: Places,
}

fn world() -> World {
    let mut milestones = shared_table(&["milestone"], &[("user:ana", Owner), ("public", View)]);
    milestones.child_class_ids = texts(&["task"]);
    milestones.class_givers = [("task".to_string(), "user:ana".to_string())].into();
    let class = |id: &str| SharedTable { registered: false, ..shared_table(&[id], &[("user:ana", Owner)]) };
    let tables = tables_by_id(&[
        ("task", shared_table(&["task"], &[("user:ana", Owner), ("user:bob", Edit), ("user:cid", View), ("user:flo", Admin)])),
        ("milestone", milestones),
        ("bug", class("bug")),
        ("secret", class("secret")),
        ("bobs", shared_table(&["bobs"], &[("user:bob", Owner)])),
        ("everyones", shared_table(&["everyones"], &[("public", Edit)])),
    ]);
    let nodes = places(&[
        ("t1", &["task"], &["m1"]),
        ("t2", &["task"], &[]),
        ("b1", &["bug", "task"], &[]),
        ("m1", &["milestone"], &[]),
        ("s1", &["secret"], &[]),
        ("bobs1", &["bobs"], &[]),
        ("e1", &["everyones"], &[]),
        ("task", &["classes"], &[]),
        ("bug", &["classes"], &[]),
        ("bobs", &["classes"], &[]),
    ]);
    let column_owners = [("due", "task"), ("goal", "milestone"), ("full_name", TABLES_REGISTRY)].map(|(id, owner)| (id.to_string(), texts(&[owner])));
    World {
        sharing: Arc::new(Sharing::new(tables, HashMap::new(), class_tree(&[("bug", "task")]), HashMap::new())),
        places: Places { nodes, column_owners: column_owners.into(), used_class_ids: ["lost".to_string()].into(), ..Default::default() },
    }
}

/// The world, where only tasks may be under milestones.
fn world_with_a_rule() -> World {
    let mut world = world();
    Arc::make_mut(&mut world.sharing).nesting.sub_items = [("milestone".to_string(), texts(&["task"]))].into();
    world
}

impl World {
    fn granted(&self, person: Option<&str>) -> Granted {
        let access = if person == Some("dan") { [("m1".to_string(), Access::from(Edit))].into() } else { HashMap::new() };
        let nodes = GivenNodes { access, ..Default::default() };
        Granted::new(Arc::clone(&self.sharing), &principals_of(person, None), &Links::Any, nodes)
    }

    /// None: allowed.
    fn refusal(&self, person: Option<&str>, payload: Payload) -> Option<String> {
        let granted = self.granted(person);
        match needs_of(&payload, &self.sharing, person, None) {
            Ok(needs) => refusal_of(&needs, &Accesses::new(&granted, &self.places), person.is_some()),
            Err(reason) => Some(reason),
        }
    }

    fn allows(&self, person: &str, payload: Payload) -> bool {
        self.refusal(Some(person).filter(|person| !person.is_empty()), payload).is_none()
    }
}

/// Of these people, those who may do it ('' = signed out).
fn who_may(payload: Payload) -> Vec<&'static str> {
    let world = world();
    ["ana", "bob", "cid", "dan", "flo", ""].into_iter().filter(|person| world.allows(person, payload.clone())).collect()
}

fn patch(table_id: &str, row_id: &str, col_id: &str, value: serde_json::Value) -> Payload {
    Payload::PatchCell(PatchCellOp { table_id: table_id.into(), row_id: row_id.into(), col_id: col_id.into(), value_json: value.to_string(), ..Default::default() })
}

fn create(table_id: &str, row_id: &str, values: serde_json::Value, parent_id: &str) -> Payload {
    Payload::CreateRow(CreateRowOp { table_id: table_id.into(), row_id: row_id.into(), values_json: values.to_string(), parent_id: parent_id.into(), ..Default::default() })
}

fn relate(table_id: &str, row_id: &str, field_id: &str, item_ids: &[&str]) -> Payload {
    Payload::SetManyToMany(SetManyToManyOp { table_id: table_id.into(), row_id: row_id.into(), field_id: field_id.into(), item_ids: texts(item_ids) })
}

fn move_item(table_id: &str, item_id: &str, from: &str, to: &str) -> Payload {
    Payload::MoveRelationItem(MoveRelationItemOp { table_id: table_id.into(), row_id: to.into(), field_id: PARENT_CHILD.into(), item_id: item_id.into(), from_row_id: from.into(), ..Default::default() })
}

#[test]
fn cells_are_edited_by_who_may_edit_the_item_whatever_table_is_named() {
    assert_eq!(who_may(patch("task", "t2", "due", json("2027"))), ["ana", "bob", "flo"]);
    assert_eq!(who_may(patch("milestone", "t1", "due", json("2027"))), ["ana", "bob", "dan", "flo"], "Dan by the milestone above it");
    assert_eq!(who_may(patch("everyones", "t2", "due", json("2027"))), ["ana", "bob", "flo"], "naming another table opens nothing");
    assert_eq!(who_may(patch("everyones", "e1", "full_name", json("x"))), ["ana", "bob", "cid", "dan", "flo", ""]);
    assert_eq!(who_may(patch("task", "no_such_node", "due", json("2027"))), Vec::<&str>::new(), "a cell makes no node");
}

fn json(text: &str) -> serde_json::Value {
    serde_json::json!(text)
}

#[test]
fn refusals_say_what_is_missing_without_ids() {
    let world = world();
    assert_eq!(world.refusal(Some("cid"), patch("task", "t2", "due", json("x"))).unwrap(), "this needs edit access to the item, and you have view access");
    assert_eq!(world.refusal(Some("cid"), patch("secret", "s1", "due", json("x"))).unwrap(), "this item does not exist, or it is not shared with you");
    assert!(world.refusal(None, patch("task", "t2", "due", json("x"))).unwrap().ends_with("(you are signed out: sign in if it was shared with you)"));
    assert_eq!(world.refusal(Some("ana"), patch("task", "t2", "when_created", json("x"))).unwrap(), "when created is kept by the app itself and cannot be changed");
    assert!(world.refusal(Some("ana"), patch("__columns__:task", "due", "full_name", json("x"))).is_some());
}

#[test]
fn tables_are_changed_by_editors_and_what_they_show_by_admins() {
    assert_eq!(who_may(patch("tables", "task", "full_name", json("Tasks"))), ["ana", "bob", "flo"]);
    assert_eq!(who_may(patch("tables", "task", "class_ids", serde_json::json!(["task"]))), ["ana", "flo"]);
    assert_eq!(who_may(patch("tables", "task", GOOGLE_SHEET_FIELD, serde_json::Value::Null)), ["ana", "flo"], "what leaves the app is theirs to say");
    assert_eq!(who_may(patch("tables", "everyones", "class_ids", serde_json::json!(["everyones"]))).len(), 6, "nobody owns it: its editors stand in");
    let delete = |table_id: &str, row_id: &str| Payload::DeleteRow(DeleteRowOp { table_id: table_id.into(), row_id: row_id.into() });
    assert_eq!(who_may(delete("tables", "task")), ["ana", "flo"]);
    assert_eq!(who_may(delete("task", "t2")), ["ana", "bob", "flo"]);
    assert_eq!(who_may(delete("classes", "task")), ["ana", "flo"], "a class is more than one of its items");
    assert_eq!(who_may(delete("task", "gone_for_good")).len(), 6, "nothing to delete");
    assert_eq!(who_may(Payload::PlaceRow(PlaceRowOp { table_id: "tables".into(), row_id: "task".into(), ..Default::default() })), ["ana", "flo"]);
}

#[test]
fn items_are_made_where_their_class_may_be_used() {
    assert_eq!(who_may(create("task", "new", serde_json::json!({"full_name": "x"}), "")), ["ana", "bob", "flo"], "the table's class");
    assert_eq!(who_may(create("task", "new", serde_json::json!({"classes": ["bug"]}), "")), ["ana", "bob", "flo"], "a subclass goes with it");
    assert_eq!(who_may(create("milestone", "new", serde_json::json!({"classes": ["task"]}), "m1")), ["ana", "dan"], "below a node shared with Dan");
    assert_eq!(who_may(create("milestone", "new", serde_json::json!({"classes": ["secret"]}), "m1")), ["ana"]);
    assert_eq!(who_may(create("board", "new", serde_json::json!({"classes": ["board"]}), "")).len(), 6, "everyone makes boards");
    assert_eq!(who_may(create("no_such_table", "new", serde_json::json!({}), "")), Vec::<&str>::new());
    assert_eq!(who_may(create("task", "s1", serde_json::json!({"full_name": "x"}), "")), ["ana"], "an id that is taken is that item");
    assert!(world().refusal(Some("ana"), create("columns", "new", serde_json::json!({}), "")).is_some());
    assert!(world().refusal(Some("ana"), create("task", "", serde_json::json!({}), "")).is_some());
}

#[test]
fn a_copied_tree_is_made_from_the_top_down() {
    let mut world = world();
    let root = create("milestone", "copy", serde_json::json!({"classes": ["task"], "parent_child": ["copy_child"]}), "m1");
    assert!(world.allows("dan", root), "it names a child that is not made yet");
    assert!(!world.allows("dan", create("milestone", "copy", serde_json::json!({"classes": ["task"], "parent_child": ["t2"]}), "m1")), "nor one of others'");
    world.places.nodes.insert("copy".into(), NodePlaceOf(&["task"], &["m1"]).into());
    world.places.parents_of_new = [("copy_child".to_string(), texts(&["copy"]))].into();
    assert!(world.allows("dan", create("milestone", "copy_child", serde_json::json!({"classes": ["task"]}), "")));
}

struct NodePlaceOf<'a>(&'a [&'a str], &'a [&'a str]);

impl From<NodePlaceOf<'_>> for crate::access::NodePlace {
    fn from(place: NodePlaceOf) -> Self {
        crate::access::NodePlace { effective_classes: texts(place.0), classless: place.0.is_empty(), parent_ids: texts(place.1) }
    }
}

#[test]
fn a_node_is_put_into_classes_someone_may_use() {
    assert_eq!(who_may(relate("task", "t2", "classes", &["task", "bobs"])), ["bob"], "Bob's class, on an item he may edit");
    assert_eq!(who_may(patch("task", "t2", "classes", serde_json::json!(["task", "secret"]))), ["ana"]);
    assert_eq!(who_may(relate("task", "b1", "classes", &["bug", "task"])), ["ana", "bob", "flo"], "it is a task already");
    assert_eq!(who_may(relate("task", "t2", "classes", &["task", "classes"])), ["ana", "flo"], "made a class by who may share it");
    let mut world = world();
    world.places.used_class_ids.insert("t2".into());
    assert!(!world.allows("ana", relate("task", "t2", "classes", &["classes"])), "items have its id as a class already");
}

#[test]
fn moving_needs_the_item_and_both_places() {
    assert_eq!(who_may(move_item("milestone", "t1", "m1", "")), ["ana", "dan"], "Bob may edit the task, not the milestone");
    assert_eq!(who_may(move_item("milestone", "t2", "", "m1")), ["ana"]);
    let place = |item: &str, parent: &str| Payload::PlaceRelationItem(PlaceRelationItemOp { table_id: "milestone".into(), row_id: parent.into(), field_id: PARENT_CHILD.into(), item_id: item.into(), ..Default::default() });
    assert_eq!(who_may(place("t1", "m1")), ["ana", "dan"], "a child already: only its order");
    assert_eq!(who_may(move_item("tables", "task", "", "milestone")), ["ana"], "whoever has the table above gets this one too");
}

#[test]
fn a_class_inherits_by_who_may_share_it() {
    // Bugs shown in tasks: whoever has tasks gets the bugs.
    assert_eq!(who_may(relate("classes", "bobs", "superclasses", &["task"])), ["bob"]);
    assert_eq!(who_may(relate("classes", "bug", "superclasses", &["bobs"])), Vec::<&str>::new(), "nobody has both");
    assert_eq!(who_may(relate("classes", "bug", "part_of", &["task"])), ["ana", "bob", "flo"], "it inherits from it already");
    let nest = Payload::PlaceRelationItem(PlaceRelationItemOp { table_id: "classes".into(), row_id: "task".into(), field_id: PARENT_CHILD.into(), item_id: "bobs".into(), ..Default::default() });
    assert_eq!(who_may(nest), ["bob"], "nesting is inheriting");
    assert!(world().allows("bob", create("classes", "new", serde_json::json!({"classes": ["classes"], "superclasses": ["task"]}), "")));
    assert!(!world().allows("cid", create("classes", "new", serde_json::json!({"classes": ["classes"], "superclasses": ["task"]}), "")));
}

#[test]
fn classes_and_tables_are_made_by_anyone_with_ids_that_are_free() {
    let class = |id: &str| Payload::CreateRowClass(CreateRowClassOp { id: id.into(), table_id: "classes".into(), name: "X".into(), color: String::new() });
    assert_eq!(who_may(class("new")).len(), 6);
    assert_eq!(who_may(class("lost")), Vec::<&str>::new(), "items of a class deleted for good would come with it");
    assert_eq!(who_may(class("task")), ["ana", "bob", "flo"], "there already: its name and color");
    assert_eq!(who_may(create("tables", "new", serde_json::json!({"full_name": "x"}), "")).len(), 6);
    assert_eq!(who_may(create("tables", "secret", serde_json::json!({}), "")), ["ana"], "a table for a class takes its items over");
    assert_eq!(who_may(create("tables", "lost", serde_json::json!({}), "")), Vec::<&str>::new());
    assert_eq!(who_may(create("tables", "task", serde_json::json!({"full_name": "x"}), "")), ["ana", "bob", "flo"]);
    assert_eq!(who_may(create("tables", "task", serde_json::json!({"class_ids": ["task", "secret"]}), "")), ["ana", "flo"]);
    assert_eq!(who_may(create("tables", "tables", serde_json::json!({}), "")), Vec::<&str>::new());
    assert_eq!(who_may(create("tables", "new", serde_json::json!({}), "task")), ["ana", "flo"], "under a table: open to everyone who has that one");
    assert_eq!(who_may(create("classes", "task", serde_json::json!({"classes": ["classes"]}), "")), ["ana", "bob", "flo"], "the class of a table");
    let delete = |id: &str| Payload::DeleteRowClass(DeleteRowClassOp { id: id.into(), table_id: "classes".into() });
    assert_eq!(who_may(delete("task")), ["ana", "flo"]);
    assert_eq!(who_may(delete("gone")).len(), 6);
}

#[test]
fn columns_go_with_the_class_or_table_they_belong_to() {
    let make = |id: &str, table_id: &str, parent_ids: &[&str]| Payload::CreateCustomCol(CreateCustomColOp { id: id.into(), table_id: table_id.into(), parent_ids: texts(parent_ids), ..Default::default() });
    assert_eq!(who_may(make("new", "task", &[])), ["ana", "bob", "flo"]);
    assert_eq!(who_may(make("new", "task", &["milestone"])), ["ana"]);
    assert_eq!(who_may(make("goal", "bobs", &[])), Vec::<&str>::new(), "taken by a column of the milestones");
    assert_eq!(who_may(Payload::DeleteCustomCol(DeleteCustomColOp { id: "due".into() })), ["ana", "bob", "flo"]);
    assert_eq!(who_may(Payload::DeleteCustomCol(DeleteCustomColOp { id: "gone".into() })).len(), 6);
    assert_eq!(who_may(patch("columns", "due", "full_name", json("Due"))), ["ana", "bob", "flo"]);
    assert_eq!(who_may(move_item("columns", "due", "task", "milestone")), ["ana"]);
}

#[test]
fn columns_every_table_has_are_placed_by_who_may_edit_the_table() {
    let place = |column_id: &str, table_id: &str| {
        Payload::PlaceRelationItem(PlaceRelationItemOp { table_id: "columns".into(), row_id: table_id.into(), field_id: PARENT_CHILD.into(), item_id: column_id.into(), ..Default::default() })
    };
    assert_eq!(who_may(place("full_name", "task")), ["ana", "bob", "flo"]);
    assert_eq!(who_may(place("full_name", "bobs")), ["bob"]);
    assert_eq!(who_may(move_item("columns", "full_name", "", "bobs")), ["bob"]);
    assert_eq!(who_may(place("due", "bobs")), ["bob"], "shown in another table of who may edit it");
    assert_eq!(who_may(place("goal", "bobs")), Vec::<&str>::new());
    assert_eq!(who_may(place("unknown", "bobs")), Vec::<&str>::new());
    assert_eq!(who_may(patch("columns", "full_name", "full_name", json("Name"))), Vec::<&str>::new(), "it looks the same in every table");
}

#[test]
fn flags_and_hidden_things_need_edit_access_signed_out() {
    let flag = |key: &str| Payload::UpsertFlag(UpsertFlagOp { id: "f".into(), key: key.into(), color: "red".into() });
    assert_eq!(who_may(flag("t2:due")), ["ana", "bob", "flo"]);
    assert_eq!(who_may(flag("header:due")), ["ana", "bob", "flo"]);
    assert_eq!(who_may(flag("header:full_name")), Vec::<&str>::new(), "shown in every table");
    let hide = |row_id: &str| Payload::AddHiddenRow(AddHiddenRowOp { id: "h".into(), row_id: row_id.into() });
    assert_eq!(who_may(hide("t2")), ["ana", "bob", "cid", "dan", "flo"], "everyone for themselves");
    assert_eq!(who_may(hide("e1")).len(), 6);
}

#[test]
fn opening_is_never_refused_and_columns_are_shared_with_their_table() {
    let touch = |row_id: &str| Payload::TouchRow(TouchRowOp { table_id: "task".into(), row_id: row_id.into(), when: String::new() });
    assert_eq!(who_may(touch("t2")).len(), 6);
    let share = |table_id: &str, row_id: &str| Payload::SetNodeGrant(SetNodeGrantOp { table_id: table_id.into(), row_id: row_id.into(), principal: "public".into(), level: "view".into(), ..Default::default() });
    assert_eq!(who_may(share("columns", "due")), Vec::<&str>::new());
    assert_eq!(who_may(share("tables", "task")), ["ana", "bob", "cid", "flo"], "the rest is told by `grant_refusal`");
}

/// (table, id, who, level, right to share) of what `person` is given when they do it.
fn given_to_maker(person: &str, payload: Payload) -> Vec<(String, String, String, String, String)> {
    let world = world();
    let person = Some(person).filter(|person| !person.is_empty());
    let granted = world.granted(person);
    let needs = needs_of(&payload, &world.sharing, person, None).unwrap();
    let grants = grants_of_maker(&payload, &needs, person, &Accesses::new(&granted, &world.places));
    grants.into_iter().map(|grant| (grant.table_id, grant.row_id, grant.principal, grant.level, grant.share_up_to)).collect()
}

fn gift(table_id: &str, id: &str, principal: &str, level: &str, share_up_to: &str) -> Vec<(String, String, String, String, String)> {
    vec![(table_id.into(), id.into(), principal.into(), level.into(), share_up_to.into())]
}

#[test]
fn tables_and_classes_belong_to_who_makes_them() {
    let nothing = Vec::new();
    assert_eq!(given_to_maker("bob", create("tables", "new", serde_json::json!({}), "")), gift("tables", "new", "user:bob", "owner", ""));
    assert_eq!(given_to_maker("", create("tables", "new", serde_json::json!({}), "")), gift("tables", "new", "public", "edit", ""), "signed out: everyone's");
    assert_eq!(given_to_maker("bob", create("tables", "task", serde_json::json!({}), "")), nothing, "there already");
    assert_eq!(given_to_maker("ana", create("tables", "secret", serde_json::json!({}), "")), nothing, "a table for her own class");
    let class = Payload::CreateRowClass(CreateRowClassOp { id: "new".into(), table_id: "classes".into(), ..Default::default() });
    assert_eq!(given_to_maker("bob", class), gift("nodes", "new", "user:bob", "owner", ""));
    assert_eq!(given_to_maker("bob", create("classes", "new", serde_json::json!({"classes": ["classes"]}), "")), gift("nodes", "new", "user:bob", "owner", ""));
    assert_eq!(given_to_maker("flo", relate("task", "t2", "classes", &["task", "classes"])), gift("nodes", "t2", "user:flo", "admin", ""), "no more than she has of the item");
    assert_eq!(given_to_maker("", relate("everyones", "e1", "classes", &["classes"])), gift("nodes", "e1", "public", "edit", ""));
    assert_eq!(given_to_maker("bob", relate("everyones", "e1", "classes", &["classes"])), gift("nodes", "e1", "user:bob", "edit", "edit"));
}

#[test]
fn an_item_has_its_makers_grant_only_where_nothing_else_opens_it() {
    let nothing = Vec::new();
    assert_eq!(given_to_maker("bob", create("task", "new", serde_json::json!({}), "")), nothing, "he may edit all tasks");
    assert_eq!(given_to_maker("dan", create("milestone", "new", serde_json::json!({"classes": ["task"]}), "m1")), nothing, "below a node he may edit");
    assert_eq!(given_to_maker("cid", create("board", "new", serde_json::json!({"classes": ["board"]}), "")), gift("nodes", "new", "user:cid", "owner", ""));
    assert_eq!(given_to_maker("", create("board", "new", serde_json::json!({"classes": ["board"]}), "")), gift("nodes", "new", "public", "edit", ""));
    assert_eq!(given_to_maker("cid", create("board", "new", serde_json::json!({"classes": []}), "")), gift("nodes", "new", "user:cid", "owner", ""), "of no class, under nothing");
    assert_eq!(given_to_maker("cid", create("task", "t2", serde_json::json!({}), "")), nothing, "an item that is there is not taken over");
}

#[test]
fn an_import_needs_the_table_its_class_and_every_item_it_changes() {
    let world = world();
    let refusal = |person: &str, table_id: &str, row_ids: &[&str]| {
        let needs = needs_of_import(table_id, &texts(row_ids), &world.sharing)?;
        let granted = world.granted(Some(person));
        refusal_of(&needs, &Accesses::new(&granted, &world.places), true).map_or(Ok(()), Err)
    };
    assert_eq!(refusal("bob", "task", &["t1", "b1", "new"]), Ok(()));
    assert!(refusal("cid", "task", &["new"]).is_err(), "looking at tasks is not adding to them");
    assert!(refusal("bob", "task", &["new", "s1"]).is_err(), "an item of someone else's");
    assert_eq!(refusal("bob", "task", &["bobs1"]), Ok(()), "his own item becomes a task too");
    assert!(refusal("bob", "no_such_table", &["new"]).is_err());
    for table_id in ["tables", "columns", "classes", "board"] {
        assert!(refusal("ana", table_id, &["new"]).unwrap_err().contains("one by one"), "{table_id}");
    }
}

#[test]
fn what_is_asked_is_what_the_needs_are_about() {
    let needs = needs_of(&create("task", "new", serde_json::json!({"classes": ["task", "classes"]}), "m1"), &world().sharing, None, None).unwrap();
    let about = Asked { node_ids: texts(&["classes", "m1", "task"]), new_node_ids: texts(&["new"]), new_class_ids: texts(&["new"]), ..Default::default() };
    assert_eq!(asked(&needs, &[]), about, "what is to be made is most likely not stored: it is asked for apart");
    let needs = needs_of(&patch("columns", "due", "full_name", json("Due")), &world().sharing, None, None).unwrap();
    assert_eq!(asked(&needs, &[Subject::Node("t2".into()), Subject::Column("due".into())]), Asked { node_ids: texts(&["t2"]), column_ids: texts(&["due"]), ..Default::default() });
}

#[test]
fn comment_access_changes_no_cells() {
    let sharing = Arc::new(sharing(&[("task", shared_table(&["task"], &[("public", Comment), ("user:ana", Owner)]))]));
    let granted = Granted::new(Arc::clone(&sharing), &principals_of(None, None), &Links::Any, Default::default());
    let places = Places { nodes: places(&[("t1", &["task"], &[])]), ..Default::default() };
    let needs = needs_of(&patch("task", "t1", "due", json("x")), &sharing, None, None).unwrap();
    assert!(refusal_of(&needs, &Accesses::new(&granted, &places), false).unwrap().contains("you have comment access"));
    let _ = ClassTree::default();
}

#[test]
fn an_item_goes_only_where_the_rules_of_the_classes_allow_it() {
    let (free, ruled) = (world(), world_with_a_rule());
    let broken = |payload: Payload| {
        assert_eq!(free.refusal(Some("ana"), payload.clone()), None, "without the rule");
        ruled.refusal(Some("ana"), payload).is_some_and(|reason| reason.contains("rules of the classes"))
    };
    assert!(broken(relate("nodes", "m1", "parent_child", &["s1"])), "put there");
    assert!(!broken(relate("nodes", "m1", "parent_child", &["b1"])), "a subclass of what is allowed");
    assert!(!broken(relate("nodes", "m1", "parent_child", &["t1"])), "there already");
    assert!(!broken(relate("nodes", "t2", "parent_child", &["s1"])));
    assert!(broken(create("secret", "new", serde_json::json!({}), "m1")), "made there");
    assert!(!broken(create("task", "new", serde_json::json!({}), "m1")));
    assert!(!broken(create("secret", "new", serde_json::json!({ "classes": [] }), "m1")), "without a class it is held to nothing");
    assert!(!broken(create("secret", "new", serde_json::json!({}), "")), "at the top level");
    assert!(broken(patch("nodes", "t1", "classes", serde_json::json!(["secret"]))), "its class changed there");
    assert!(!broken(patch("nodes", "t1", "classes", serde_json::json!(["bug"]))));
    assert!(!broken(patch("nodes", "t2", "classes", serde_json::json!(["secret"]))));
}

#[test]
fn what_broke_a_rule_before_may_still_be_changed() {
    let mut world = world_with_a_rule();
    world.places.nodes.get_mut("s1").unwrap().parent_ids = texts(&["m1"]);
    assert_eq!(world.refusal(Some("ana"), patch("nodes", "s1", "classes", serde_json::json!(["secret", "classes_of_ana"]))).filter(|reason| reason.contains("rules")), None);
    assert_eq!(world.refusal(Some("ana"), relate("nodes", "m1", "parent_child", &["s1"])), None, "its place among the others");
}
