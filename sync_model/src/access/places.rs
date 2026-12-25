//! Where nodes and columns belong, and what one person may do with them (`Accesses`).

use std::collections::{HashMap, HashSet};

use super::{Access, AccessLevel, Granted};

/// Table id of the registry whose rows are the tables themselves. It is no class.
pub const TABLES_REGISTRY: &str = "tables";

/// Scope of the columns: ops on a column name it as a row of this table.
pub const COLUMNS_SCOPE: &str = "columns";

/// The class of the classes themselves: its items are the classes.
pub const CLASS_OF_CLASSES: &str = "classes";

/// Classes the app itself is made of: everyone makes items of them (a class with every new table, boards, the time
/// tracked on nodes), and each item belongs to who made it.
pub const COMMON_CLASSES: [&str; 4] = [CLASS_OF_CLASSES, "board", "board_item", "time_periods"];

/// Where a node is: what the tables that show it, and the nodes above it, are told from.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct NodePlace {
    /// Its classes, with everything they inherit from.
    pub effective_classes: Vec<String>,
    /// It has no class of its own.
    pub classless: bool,
    /// The nodes it is a child of.
    pub parent_ids: Vec<String>,
}

/// The places of some nodes and of everything above them.
pub type NodePlaces = HashMap<String, NodePlace>;

/// What someone may do with each node of some `NodePlaces` (missing: nothing).
pub type NodeAccesses = HashMap<String, Access>;

/// Where some nodes and columns belong.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Places {
    /// The nodes there are, of those looked up, and what is above them.
    pub nodes: NodePlaces,
    /// Ids looked up that are no node yet, but children of these already (a copied tree is made from the top down).
    pub parents_of_new: HashMap<String, Vec<String>>,
    /// Ids looked up that some nodes have as a class.
    pub used_class_ids: HashSet<String>,
    /// The classes and tables at the top of the column tree above each column.
    pub column_owners: HashMap<String, Vec<String>>,
}

impl Places {
    /// Both together: where things were before a change and after it (who saw them then, or sees them now).
    pub fn merged_with(mut self, other: Places) -> Places {
        for (node_id, place) in other.nodes {
            let known = self.nodes.entry(node_id).or_default();
            known.classless |= place.classless;
            add_missing(&mut known.effective_classes, place.effective_classes);
            add_missing(&mut known.parent_ids, place.parent_ids);
        }
        for (column_id, owners) in other.column_owners {
            add_missing(self.column_owners.entry(column_id).or_default(), owners);
        }
        self.used_class_ids.extend(other.used_class_ids);
        self.parents_of_new.extend(other.parents_of_new);
        self
    }
}

fn add_missing(known: &mut Vec<String>, more: Vec<String>) {
    for id in more {
        if !known.contains(&id) {
            known.push(id);
        }
    }
}

/// What one person may do with the nodes, classes and columns of some `Places`.
pub struct Accesses<'a> {
    granted: &'a Granted,
    places: &'a Places,
    nodes: NodeAccesses,
}

impl<'a> Accesses<'a> {
    pub fn new(granted: &'a Granted, places: &'a Places) -> Self {
        Self { granted, places, nodes: granted.node_accesses(&places.nodes) }
    }

    pub fn granted(&self) -> &'a Granted {
        self.granted
    }

    pub fn places(&self) -> &'a Places {
        self.places
    }

    pub fn table(&self, table_id: &str) -> Access {
        self.granted.table_access(table_id)
    }

    pub fn node(&self, node_id: &str) -> Access {
        self.nodes.get(node_id).copied().unwrap_or_default()
    }

    /// What they may do with a class: make items of it, change its name and columns.
    pub fn class(&self, class_id: &str) -> Access {
        self.node(class_id).max(self.granted.class_access(class_id))
    }

    /// Whether they may make an item of this class, or put a node into it, under these nodes: with edit access to the
    /// class, or where the node above takes such items.
    pub fn may_use_class(&self, class_id: &str, parent_ids: &[String]) -> bool {
        COMMON_CLASSES.contains(&class_id)
            || self.class(class_id).level() >= AccessLevel::Edit
            || parent_ids.iter().any(|parent_id| self.takes_below(parent_id, class_id))
    }

    fn takes_below(&self, parent_id: &str, class_id: &str) -> bool {
        let Some(parent) = self.places.nodes.get(parent_id).filter(|_| self.node(parent_id).level() >= AccessLevel::Edit) else {
            return false;
        };
        let taken_below = self.granted.sharing.classes_below(&parent.effective_classes);
        self.granted.sharing.classes.lineage(class_id).iter().any(|above| taken_below.contains(above))
    }

    /// The nodes a new one will be under: the one it is made under, and those that name it as a child already.
    pub fn parents_of_new(&self, node_id: &str, made_under: Option<&str>) -> Vec<String> {
        let waiting = self.places.parents_of_new.get(node_id).into_iter().flatten().cloned();
        made_under.into_iter().map(str::to_string).chain(waiting).collect()
    }

    /// What they would have on a new node, by its classes and by where it is put.
    pub fn new_node(&self, node_id: &str, class_ids: &[String], made_under: Option<&str>) -> Access {
        let classes = &self.granted.sharing.classes;
        let place = NodePlace {
            effective_classes: class_ids.iter().flat_map(|class_id| classes.lineage(class_id)).map(str::to_string).collect(),
            classless: class_ids.is_empty(),
            parent_ids: self.parents_of_new(node_id, made_under),
        };
        let mut nodes = self.places.nodes.clone();
        nodes.insert(node_id.to_string(), place);
        self.granted.node_accesses(&nodes).get(node_id).copied().unwrap_or_default()
    }

    /// A column belongs to classes and tables: whoever may do something with one of those may do it with the column.
    pub fn column(&self, column_id: &str) -> Access {
        let owners = self.places.column_owners.get(column_id).into_iter().flatten();
        owners.map(|owner_id| self.table_or_class(owner_id)).max().unwrap_or_default()
    }

    /// What columns sit under: a group of columns, or the class or table they belong to.
    pub fn column_parent(&self, id: &str) -> Access {
        if self.places.column_owners.contains_key(id) {
            return self.column(id);
        }
        self.table_or_class(id)
    }

    /// A row of some list, whatever it is: a node, a table or a column.
    pub fn row(&self, id: &str) -> Access {
        self.node(id).max(self.table(id)).max(self.column(id))
    }

    fn table_or_class(&self, id: &str) -> Access {
        let as_class = if id == TABLES_REGISTRY { Access::NONE } else { self.class(id) };
        self.table(id).max(as_class)
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_helpers::*;
    use super::*;
    use AccessLevel::{Comment, Edit, Owner, View};

    #[test]
    fn items_are_made_with_edit_access_to_their_class() {
        let places = Places::default();
        let may_use = |granted: &Granted, class_id: &str| Accesses::new(granted, &places).may_use_class(class_id, &[]);
        assert!(may_use(&granted(&[("tasks", table(Edit, &["task"]))], &[]), "task"));
        assert!(!may_use(&granted(&[("tasks", table(View, &["task"]))], &[]), "task"));
        assert!(!may_use(&Granted::default(), "task"));
        assert!(may_use(&granted(&[("task", table(Owner, &["other"]))], &[]), "task"), "their own class, though its table shows others");
        assert!(may_use(&Granted::default(), "board") && may_use(&Granted::default(), "time_periods"), "everyone's");
    }

    #[test]
    fn below_a_shared_node_go_the_items_its_tables_show_there() {
        let mut plan = shared_table(&["milestone"], &[("user:ana", Owner)]);
        plan.child_class_ids = texts(&["task"]);
        plan.class_givers = [("task".to_string(), "user:ana".to_string())].into();
        let tables = tables_by_id(&[("milestone", plan), ("task", shared_table(&["task"], &[("user:ana", Owner)]))]);
        let sharing = Sharing::new(tables, HashMap::new(), class_tree(&[("bug", "task")]), HashMap::new());
        let bob = |level| Granted { sharing: Arc::new(sharing.clone()), ..granted(&[], &[("m1", level)]) };
        let places = Places { nodes: places(&[("m1", &["milestone"], &[])]), ..Default::default() };
        let may_use = |granted: &Granted, class_id: &str| Accesses::new(granted, &places).may_use_class(class_id, &texts(&["m1"]));
        assert!(may_use(&bob(Edit), "task") && may_use(&bob(Edit), "bug") && may_use(&bob(Edit), "milestone"));
        assert!(!may_use(&bob(Edit), "invoice") && !may_use(&bob(View), "task"));
        assert!(!Accesses::new(&bob(Edit), &places).may_use_class("task", &[]), "but nowhere else");
    }

    #[test]
    fn a_new_node_is_reached_by_its_classes_or_by_where_it_is_put() {
        let places = Places {
            nodes: places(&[("shared", &["note"], &[])]),
            parents_of_new: [("copy".to_string(), texts(&["shared"]))].into(),
            ..Default::default()
        };
        let ana = with_classes(granted(&[("tasks", table(Edit, &["task"]))], &[("shared", Comment)]), &["bug"], &[("bug", "task")]);
        let accesses = Accesses::new(&ana, &places);
        assert_eq!(accesses.new_node("new", &texts(&["bug"]), None).level(), Edit);
        assert_eq!(accesses.new_node("new", &texts(&["note"]), Some("shared")).level(), Comment);
        assert_eq!(accesses.new_node("copy", &texts(&["note"]), None).level(), Comment, "its parent names it already");
        assert_eq!(accesses.new_node("new", &[], None), Access::NONE, "nobody would see it: it needs an owner");
    }

    #[test]
    fn owning_a_class_opens_its_items_unless_everyone_makes_them() {
        let places = Places { nodes: places(&[("a_task", &["task"], &[]), ("a_board", &["board"], &[])]), ..Default::default() };
        let homes = [("task", shared_table(&["task"], &[("user:ana", Owner)])), ("board", shared_table(&["board"], &[("user:ana", Owner)]))];
        let ana = Granted::new(Arc::new(sharing(&homes)), &principals_of(Some("ana"), None), &Links::Any, Default::default());
        let accesses = Accesses::new(&ana, &places);
        assert_eq!((accesses.class("task"), accesses.node("a_task")), (Access::OWNER, Access::OWNER));
        assert_eq!((accesses.class("board"), accesses.node("a_board")), (Access::OWNER, Access::NONE));
    }

    #[test]
    fn a_column_goes_with_the_classes_and_tables_it_belongs_to() {
        let places = Places {
            column_owners: [("due", vec!["task", "note"]), ("mine", vec!["my_view"]), ("built_in", vec!["tables"])]
                .into_iter()
                .map(|(id, owners)| (id.to_string(), texts(&owners)))
                .collect(),
            ..Default::default()
        };
        let ana = granted(&[("tasks", table(View, &["task"])), ("notes", table(Edit, &["note"]))], &[]);
        let accesses = Accesses::new(&ana, &places);
        assert_eq!(accesses.column("due").level(), Edit, "the best of its owners");
        assert_eq!(accesses.column("mine"), Access::NONE, "a view of someone else's");
        assert_eq!(accesses.column("built_in"), Access::NONE);
        assert_eq!(accesses.column("unknown"), Access::NONE);
        assert_eq!(accesses.column_parent("due").level(), Edit);
        assert_eq!(accesses.column_parent("task").level(), View);
        let owner = granted(&[("my_view", table(Owner, &["task"])), ("tables", table(Comment, &[]))], &[]);
        let accesses = Accesses::new(&owner, &places);
        assert_eq!(accesses.column("mine"), Access::OWNER);
        assert_eq!(accesses.column("built_in").level(), Comment);
        assert_eq!(accesses.row("mine"), Access::OWNER, "a row of the columns list");
    }

    #[test]
    fn places_before_and_after_a_move_are_taken_together() {
        let before = Places { nodes: places(&[("item", &["task"], &["old"]), ("old", &["task"], &[])]), ..Default::default() };
        let after = Places { nodes: places(&[("item", &["task"], &["new"]), ("new", &["note"], &[])]), ..Default::default() };
        let both = before.merged_with(after);
        for (grant, level) in [("old", View), ("new", Edit)] {
            let person = granted(&[], &[(grant, level)]);
            assert_eq!(Accesses::new(&person, &both).node("item").level(), level, "{grant}");
        }
    }
}
