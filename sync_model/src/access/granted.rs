//! What someone's grants add up to: which tables, nodes and classes they may see or change, and how far.
//!
//! A node is reached in two ways, and the best one counts:
//! 1. by a grant on it, or on a node above it in the tree;
//! 2. through a table they were given that shows it: as an item of the table's classes, or below one of those. The
//!    table gives no more than it passes on (see `tables`).
//!
//! No database here: the server loads `Sharing`, the grants on nodes (who) and `Places` (where), and asks `Accesses`.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use super::tables::{may_manage, PassedOn};
use super::{Access, AccessLevel, Links, NodeAccesses, NodePlace, NodePlaces, Sharing, COMMON_CLASSES, TABLES_REGISTRY};

type Children<'a> = HashMap<&'a str, Vec<&'a str>>;

/// A table someone was given, by a grant on it or on a table above it. (Or a class that has no table.)
#[derive(Clone, Debug, Default, PartialEq)]
pub struct GrantedTable {
    pub access: Access,
    /// The classes whose items it shows, and those it shows below them.
    pub class_ids: Vec<String>,
    pub child_class_ids: Vec<String>,
    /// The most it gives of the items of a class (missing: nothing).
    pub passes_on: PassedOn,
    pub deleted: bool,
    /// In the list of tables, not just a class.
    pub registered: bool,
    /// Someone is its owner. While nobody is, its editors stand in for one.
    pub owned: bool,
    /// Open to anyone with the link, not given to this person.
    pub only_public: bool,
}

impl GrantedTable {
    /// Whether they may change what it shows, put it under another table, or delete it.
    pub fn may_manage(&self) -> bool {
        may_manage(self.access, self.owned)
    }

    /// Whether they have it only by its link. (While nobody owns it, a table open to everyone is everyone's.)
    pub fn is_by_link(&self) -> bool {
        self.only_public && self.owned
    }

    /// Whether it can be opened. A deleted one only by whoever may restore it.
    pub fn is_open(&self) -> bool {
        self.access.level() >= AccessLevel::View && (!self.deleted || self.may_manage())
    }

    /// What it gives of the items of a class.
    pub fn gives(&self, class_id: &str) -> Access {
        match self.passes_on.get(class_id) {
            Some(passed_on) if self.is_open() => self.access.min(*passed_on),
            _ => Access::NONE,
        }
    }

    /// Those of its classes whose items it gives at this level.
    fn given_class_ids(&self, class_ids: &[String], level: AccessLevel) -> BTreeSet<String> {
        class_ids.iter().filter(|class_id| self.gives(class_id).level() >= level).cloned().collect()
    }

    /// Whether everything it shows may be read (or changed…) through it, whatever its classes.
    fn gives_all_it_shows(&self, level: AccessLevel) -> bool {
        self.is_open() && self.class_ids.iter().chain(&self.child_class_ids).all(|class_id| self.gives(class_id).level() >= level)
    }

    /// Whether nothing changed in what they may see and do by it. (That it was deleted or restored is told by itself.)
    fn gives_the_same_as(&self, other: &GrantedTable) -> bool {
        (self.access, &self.class_ids, &self.child_class_ids, &self.passes_on) == (other.access, &other.class_ids, &other.child_class_ids, &other.passes_on)
    }

    /// What it gives of a node as an item of one of `class_ids`.
    fn gives_item(&self, class_ids: &[String], place: &NodePlace) -> Access {
        class_ids.iter().filter(|class_id| place.effective_classes.contains(class_id)).map(|class_id| self.gives(class_id)).max().unwrap_or_default()
    }

    /// The nodes among `places` it shows, with what it gives of each. A child of no class goes with the node above it.
    fn shown<'a>(&self, places: &'a NodePlaces, children: &Children<'a>) -> HashMap<&'a str, Access> {
        let items = places.iter().map(|(node_id, place)| (node_id.as_str(), self.gives_item(&self.class_ids, place)));
        spread_down(items, children, |child_id, above| match places.get(child_id) {
            Some(child) if child.classless => above,
            Some(child) => self.gives_item(&self.child_class_ids, child),
            None => Access::NONE,
        })
    }
}

/// What someone was given of single nodes.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct GivenNodes {
    /// Each holds for everything under its node too.
    pub access: HashMap<String, Access>,
    /// Those of them they have only by a link.
    pub by_link: HashSet<String>,
    /// The classes, with what they inherit from, of these nodes and of everything under them.
    pub class_ids: HashSet<String>,
    /// Those of the classes that only nodes they have by a link have.
    pub class_ids_by_link: HashSet<String>,
}

/// Everything one person (or anyone with the link) was given.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Granted {
    pub tables: HashMap<String, GrantedTable>,
    /// Grants on nodes; each holds for everything under its node too.
    pub nodes: HashMap<String, Access>,
    /// Those of these nodes they have only by a link.
    pub nodes_by_link: HashSet<String>,
    /// The homes of the classes of those nodes, when they were not given to them: opened, they list only those nodes.
    pub tables_of_nodes: HashSet<String>,
    /// Those of them that show only nodes they have by a link.
    pub tables_of_nodes_by_link: HashSet<String>,
    /// Classes whose name and icon they need for what they may see.
    pub known_class_ids: HashSet<String>,
    pub sharing: Arc<Sharing>,
}

/// The nodes someone may read (or change…), for a query. A child of no class goes with the node above it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Reach {
    /// Every item of these classes.
    pub item_class_ids: Vec<String>,
    /// Items of the second classes, only below items of the first.
    pub below: Vec<(Vec<String>, Vec<String>)>,
    /// These nodes and everything under them.
    pub root_ids: Vec<String>,
    /// Class nodes, without what is under them.
    pub class_node_ids: Vec<String>,
}

impl Reach {
    pub fn is_empty(&self) -> bool {
        self.item_class_ids.is_empty() && self.below.is_empty() && self.root_ids.is_empty() && self.class_node_ids.is_empty()
    }
}

impl Granted {
    /// `principals`: everyone the person counts as; `links`: those they have; `nodes`: what both give of nodes.
    pub fn new(sharing: Arc<Sharing>, principals: &[String], links: &Links, nodes: GivenNodes) -> Self {
        let tables = sharing.given_to(principals, links);
        let homes_of = |class_ids: &HashSet<String>| -> HashSet<String> {
            sharing.homes_showing(class_ids).filter(|table_id| !tables.contains_key(*table_id)).cloned().collect()
        };
        let (tables_of_nodes, tables_of_nodes_by_link) = (homes_of(&nodes.class_ids), homes_of(&nodes.class_ids_by_link));
        let GivenNodes { access, by_link, class_ids, .. } = nodes;
        let mut granted =
            Self { tables, nodes: access, nodes_by_link: by_link, tables_of_nodes, tables_of_nodes_by_link, known_class_ids: HashSet::new(), sharing };
        let given = granted.classes_given(AccessLevel::View);
        let mut known_class_ids: HashSet<String> = granted.sharing.classes.family(given).into_iter().map(str::to_string).collect();
        known_class_ids.extend(class_ids);
        granted.known_class_ids = known_class_ids;
        granted
    }

    pub fn table_access(&self, table_id: &str) -> Access {
        self.tables.get(table_id).map_or(Access::NONE, |table| table.access)
    }

    /// Whether they may change what a table shows, put it under another table, or delete it.
    pub fn may_manage(&self, table_id: &str) -> bool {
        self.tables.get(table_id).is_some_and(GrantedTable::may_manage)
    }

    /// Whether they may open a table: they were given it, or a node it shows. (Everyone makes boards and classes, and
    /// everyone has a list of tables: of their own.)
    pub fn sees_table(&self, table_id: &str) -> bool {
        self.tables.get(table_id).is_some_and(GrantedTable::is_open)
            || self.tables_of_nodes.contains(table_id)
            || COMMON_CLASSES.contains(&table_id)
            || table_id == TABLES_REGISTRY
    }

    /// What they may do with a table they may open (none: they may not). Who was not given it, only nodes it shows, may
    /// look at those.
    pub fn opened_table(&self, table_id: &str) -> Access {
        if !self.sees_table(table_id) {
            return Access::NONE;
        }
        self.table_access(table_id).max(AccessLevel::View.into())
    }

    /// Whether the table is in their list of tables. One that is only open to anyone with the link is opened by its
    /// link, not listed (while nobody owns it, it is everyone's).
    pub fn lists_table(&self, table_id: &str) -> bool {
        match self.tables.get(table_id) {
            Some(table) => table.registered && table.is_open() && !table.is_by_link(),
            None => self.tables_of_nodes.contains(table_id) && !self.tables_of_nodes_by_link.contains(table_id) && self.sharing.is_registered(table_id),
        }
    }

    /// Whether they have this table or node only by the link to it.
    pub fn is_by_link(&self, id: &str) -> bool {
        self.nodes_by_link.contains(id) || self.tables.get(id).is_some_and(GrantedTable::is_by_link)
    }

    /// Whether they have this level on anything at all.
    pub fn has_somewhere(&self, level: AccessLevel) -> bool {
        self.tables.values().map(|table| table.access).chain(self.nodes.values().copied()).any(|access| access.level() >= level)
    }

    /// Whether they have this level on everything a table shows, so its rows need no check one by one.
    pub fn has_whole_table(&self, table_id: &str, level: AccessLevel) -> bool {
        self.tables.get(table_id).is_some_and(|table| table.gives_all_it_shows(level))
    }

    /// Whether some rows of the table may be more, or less, open to them than the table itself.
    pub fn rows_may_differ(&self, table_id: &str) -> bool {
        let access = self.table_access(table_id);
        !self.has_whole_table(table_id, access.level().max(AccessLevel::View))
            || self.nodes.values().any(|node| *node > access)
            || self.tables.values().any(|table| table.is_open() && table.access > access)
    }

    /// The nodes they have this level on, for a query.
    pub fn reach(&self, level: AccessLevel) -> Reach {
        let item_class_ids: BTreeSet<String> = self.tables.values().flat_map(|table| table.given_class_ids(&table.class_ids, level)).collect();
        let below: BTreeSet<(Vec<String>, Vec<String>)> = self
            .tables
            .values()
            .map(|table| (table.given_class_ids(&table.class_ids, level), &table.given_class_ids(&table.child_class_ids, level) - &item_class_ids))
            .filter(|(above, children)| !above.is_empty() && !children.is_empty())
            .map(|(above, children)| (above.into_iter().collect(), children.into_iter().collect()))
            .collect();
        let root_ids = self.nodes.iter().filter(|(_, access)| access.level() >= level).map(|(id, _)| id.clone());
        Reach {
            item_class_ids: item_class_ids.into_iter().collect(),
            below: below.into_iter().collect(),
            root_ids: sorted(root_ids),
            class_node_ids: self.classes_at(level),
        }
    }

    /// Whether what they had `before` is less, more or gone now, so that what they see on screen may be wrong. Not when
    /// only new things came: those are told as they are made. Nor when something opened to everyone: they can see it
    /// when they look for it. (But when it opened to a link they have: they are looking at it.)
    pub fn changed_since(&self, before: &Granted) -> bool {
        let table_changed = |(id, table): (&String, &GrantedTable)| self.tables.get(id).is_none_or(|now| !now.gives_the_same_as(table));
        let node_changed = |(id, access): (&String, &Access)| self.nodes.get(id) != Some(access);
        let is_theirs = |table: &GrantedTable| !table.only_public || table.is_by_link();
        let came = |(id, table): (&String, &GrantedTable)| is_theirs(table) && !before.tables.contains_key(id) && before.sharing.is_class(id);
        let opened = |id: &String| !before.nodes.contains_key(id);
        before.tables.iter().any(table_changed)
            || before.nodes.iter().any(node_changed)
            || self.tables.iter().any(came)
            || self.nodes_by_link.iter().any(opened)
    }

    // ── Classes ───────────────────────────────────────────────────────────────

    /// What they may do with a class: whoever may change its items, or was given its home, may change the class too,
    /// and a class goes with those it inherits from. The classes of what they see are readable.
    pub fn class_access(&self, class_id: &str) -> Access {
        let known = if self.known_class_ids.contains(class_id) { Access::from(AccessLevel::View) } else { Access::NONE };
        let home = self.tables.get(class_id).filter(|home| home.is_open()).map_or(Access::NONE, |home| home.access);
        let lineage = self.sharing.classes.lineage(class_id);
        let given = self.tables.values().flat_map(|table| lineage.iter().map(|above| table.gives(above)));
        given.fold(known.max(home), Access::max)
    }

    /// The classes whose items some table gives them at this level.
    fn classes_given(&self, level: AccessLevel) -> HashSet<&str> {
        let given = self.tables.values().flat_map(|table| table.passes_on.keys().filter(move |class_id| table.gives(class_id).level() >= level));
        given.map(String::as_str).collect()
    }

    /// The classes with `class_access` at this level.
    fn classes_at(&self, level: AccessLevel) -> Vec<String> {
        let homes = self.tables.iter().filter(|(_, table)| table.is_open() && table.access.level() >= level).map(|(id, _)| id.clone());
        let given = self.sharing.classes.with_subclasses(self.classes_given(level)).into_iter().map(str::to_string);
        let known = self.known_class_ids.iter().filter(|_| level <= AccessLevel::View).cloned();
        sorted(homes.chain(given).chain(known))
    }

    // ── Nodes ─────────────────────────────────────────────────────────────────

    /// What they may do with each node in `places`.
    pub fn node_accesses(&self, places: &NodePlaces) -> NodeAccesses {
        let children = children_of(places);
        let granted = places.keys().filter_map(|node_id| Some((node_id.as_str(), *self.nodes.get(node_id)?)));
        let mut accesses = NodeAccesses::new();
        raise(&mut accesses, spread_down(granted, &children, |_, above| above));
        for table in self.tables.values() {
            raise(&mut accesses, table.shown(places, &children));
        }
        let classes = places.keys().filter(|node_id| self.sharing.is_class(node_id));
        raise(&mut accesses, classes.map(|class_id| (class_id.as_str(), self.class_access(class_id))));
        accesses
    }
}

fn sorted(ids: impl Iterator<Item = String>) -> Vec<String> {
    ids.collect::<BTreeSet<_>>().into_iter().collect()
}

fn raise<'a>(accesses: &mut NodeAccesses, more: impl IntoIterator<Item = (&'a str, Access)>) {
    for (node_id, access) in more {
        match accesses.get_mut(node_id) {
            Some(known) => *known = access.max(*known),
            None => {
                accesses.insert(node_id.to_string(), access);
            }
        }
    }
}

fn children_of(places: &NodePlaces) -> Children<'_> {
    let mut children = Children::new();
    for (node_id, place) in places {
        for parent_id in &place.parent_ids {
            children.entry(parent_id.as_str()).or_default().push(node_id.as_str());
        }
    }
    children
}

/// From some nodes down the tree: every child gets what `pass` makes of the access above it, the best over all its
/// parents. Ends on cycles too, as an access only ever rises.
fn spread_down<'a>(
    start: impl IntoIterator<Item = (&'a str, Access)>,
    children: &Children<'a>,
    pass: impl Fn(&'a str, Access) -> Access,
) -> HashMap<&'a str, Access> {
    let mut reached: HashMap<&'a str, Access> = HashMap::new();
    let mut waiting: Vec<(&'a str, Access)> = start.into_iter().collect();
    while let Some((node_id, access)) = waiting.pop() {
        if access <= reached.get(node_id).copied().unwrap_or_default() {
            continue;
        }
        reached.insert(node_id, access);
        let below = children.get(node_id).into_iter().flatten();
        waiting.extend(below.map(|child_id| (*child_id, pass(child_id, access))));
    }
    reached
}

#[cfg(test)]
mod tests {
    use super::super::test_helpers::*;
    use super::*;
    use AccessLevel::{Admin, Comment, Edit, Owner, View};

    #[test]
    fn a_shared_node_shares_everything_under_it() {
        let places = places(&[("root", &["task"], &[]), ("child", &["task"], &["root"]), ("grandchild", &["note"], &["child"]), ("sibling", &["task"], &[])]);
        let ana = granted(&[], &[("root", View), ("child", Edit)]);
        assert_eq!(level_of(&ana, &places, "root"), View);
        assert_eq!(level_of(&ana, &places, "grandchild"), Edit, "the best of the grants above it, whatever its class");
        assert_eq!(level_of(&ana, &places, "sibling"), AccessLevel::None);
        assert_eq!(level_of(&Granted::default(), &places, "root"), AccessLevel::None);
    }

    #[test]
    fn a_table_gives_its_items_and_the_children_it_shows() {
        let places = places(&[
            ("milestone", &["milestone"], &[]),
            ("task", &["task", "work"], &["milestone"]),
            ("plain", &[], &["task"]),
            ("invoice", &["invoice"], &["milestone"]),
            ("loose_task", &["task", "work"], &[]),
        ]);
        let mut plan = table(Edit, &["milestone"]);
        plan.child_class_ids = texts(&["work"]);
        plan.passes_on.insert("work".into(), Access::OWNER);
        let ana = granted(&[("plan", plan)], &[]);
        assert_eq!(level_of(&ana, &places, "milestone"), Edit);
        assert_eq!(level_of(&ana, &places, "task"), Edit, "a subclass of the classes shown below");
        assert_eq!(level_of(&ana, &places, "plain"), Edit, "no class of its own: goes with the node above it");
        assert_eq!(level_of(&ana, &places, "invoice"), AccessLevel::None, "not shown by the table");
        assert_eq!(level_of(&ana, &places, "loose_task"), AccessLevel::None, "only shown below milestones");
    }

    #[test]
    fn a_view_gives_no_more_than_it_passes_on() {
        let places = places(&[("task", &["task"], &[]), ("part", &[], &["task"])]);
        let mut view = table(Owner, &["task"]);
        view.passes_on = [("task".to_string(), Access::from(Comment))].into();
        assert_eq!(level_of(&granted(&[("view", view.clone())], &[]), &places, "task"), Comment);
        assert_eq!(level_of(&granted(&[("view", view.clone())], &[]), &places, "part"), Comment);
        view.passes_on.clear();
        let own_view_of_others = granted(&[("view", view.clone())], &[]);
        assert_eq!(level_of(&own_view_of_others, &places, "task"), AccessLevel::None);
        assert!(!own_view_of_others.has_whole_table("view", View) && own_view_of_others.rows_may_differ("view"));
        // Together with a table that was shared: the better one counts.
        assert_eq!(level_of(&granted(&[("view", view), ("tasks", table(View, &["task"]))], &[]), &places, "task"), View);
    }

    #[test]
    fn a_deleted_table_gives_its_items_only_to_who_may_restore_it() {
        let places = places(&[("task", &["task"], &[])]);
        let gone = |level| granted(&[("tasks", GrantedTable { deleted: true, ..table(level, &["task"]) })], &[]);
        assert_eq!(level_of(&gone(Edit), &places, "task"), AccessLevel::None);
        assert!(!gone(Edit).sees_table("tasks") && !gone(Edit).lists_table("tasks"));
        assert_eq!(level_of(&gone(Admin), &places, "task"), Admin, "deleting a view takes nobody's own items away");
        assert_eq!(gone(Edit).table_access("tasks").level(), Edit);
    }

    #[test]
    fn cycles_and_several_parents_end_with_the_best_access() {
        // a and b are each other's children; c is above b.
        let places = places(&[("a", &["task"], &["b"]), ("b", &["task"], &["a", "c"]), ("c", &["task"], &[])]);
        let ana = granted(&[], &[("c", Comment), ("a", View)]);
        for node_id in ["a", "b", "c"] {
            assert_eq!(level_of(&ana, &places, node_id), Comment, "{node_id}");
        }
    }

    #[test]
    fn who_may_change_the_items_of_a_class_may_change_the_class() {
        let places = places(&[("task", &["classes"], &[]), ("work", &["classes"], &[])]);
        let given = |table_id: &str, level| with_classes(granted(&[(table_id, table(level, &[table_id]))], &[]), &["task", "work"], &[("task", "work")]);
        assert_eq!(level_of(&given("work", Edit), &places, "work"), Edit);
        assert_eq!(level_of(&given("work", Edit), &places, "task"), Edit, "a subclass");
        assert_eq!(level_of(&given("task", Edit), &places, "work"), AccessLevel::None, "not what it inherits from");
        let viewer = Granted { known_class_ids: ["task".to_string(), "work".to_string()].into(), ..given("task", View) };
        assert_eq!(level_of(&viewer, &places, "work"), View, "the classes of what they see are readable");
        assert_eq!(viewer.reach(View).class_node_ids, texts(&["task", "work"]));
        assert_eq!(given("work", Edit).reach(Edit).class_node_ids, texts(&["task", "work"]));
        assert_eq!(viewer.reach(Edit).class_node_ids, Vec::<String>::new());
    }

    #[test]
    fn a_class_everyone_uses_is_changed_by_who_was_given_its_table_but_its_subclasses_are_not() {
        let mut boards = table(Edit, &["board"]);
        boards.passes_on.clear();
        let editor = with_classes(granted(&[("board", boards)], &[]), &["board", "my_board"], &[("my_board", "board")]);
        assert_eq!(editor.class_access("board").level(), Edit);
        assert_eq!(editor.class_access("my_board"), Access::NONE);
    }

    #[test]
    fn a_person_is_given_tables_nodes_and_the_classes_they_need_to_read_them() {
        let shared = Sharing::new(
            tables_by_id(&[
                ("task", shared_table(&["task"], &[("user:ana", Owner), ("user:bob", View)])),
                ("bug", SharedTable { registered: false, ..shared_table(&["bug"], &[]) }),
                ("invoice", shared_table(&["invoice"], &[("user:eve", Owner)])),
                ("letter", SharedTable { registered: false, ..shared_table(&["letter"], &[]) }),
                ("letters_and_more", shared_table(&["letter"], &[("user:eve", Owner)])),
            ]),
            HashMap::new(),
            class_tree(&[("bug", "task"), ("task", "dated")]),
            HashMap::new(),
        );
        let nodes = GivenNodes {
            access: [("one_invoice".to_string(), Access::from(Edit))].into(),
            class_ids: ["invoice", "letter"].map(str::to_string).into(),
            ..Default::default()
        };
        let shared = Arc::new(shared);
        let bob = Granted::new(Arc::clone(&shared), &principals_of(Some("bob"), None), &Links::default(), nodes.clone());
        assert_eq!(bob.known_class_ids, ["task", "bug", "dated", "invoice", "letter"].map(str::to_string).into());
        assert_eq!(bob.tables_of_nodes, ["invoice", "letter"].map(str::to_string).into(), "the homes of the classes, not other people's views");
        assert!(bob.lists_table("task") && bob.lists_table("invoice") && bob.sees_table("letter"));
        assert!(!bob.lists_table("letter"), "a class without a table");
        assert!(!bob.sees_table("letters_and_more"));
        assert_eq!((bob.opened_table("letter").level(), bob.opened_table("letters_and_more")), (View, Access::NONE));

        let by_link = GivenNodes { by_link: ["one_invoice".to_string()].into(), class_ids_by_link: ["invoice".to_string()].into(), ..nodes };
        let with_link = Granted::new(shared, &principals_of(Some("bob"), None), &Links::to(["one_invoice"]), by_link);
        assert!(with_link.sees_table("invoice") && !with_link.lists_table("invoice"), "a link puts nothing into their list of tables");
        assert!(with_link.is_by_link("one_invoice") && !with_link.is_by_link("task"));
    }

    #[test]
    fn who_has_a_link_hears_that_it_opened_or_closed() {
        let shared = |public: AccessLevel| {
            Arc::new(sharing(&[("tasks", shared_table(&["tasks"], &[("user:ana", Owner), ("public", public)])), ("notes", shared_table(&["notes"], &[("public", public)]))]))
        };
        let anyone = |public: AccessLevel, links: &[&str], nodes: &[&str]| {
            let access = nodes.iter().map(|id| (id.to_string(), Access::from(View))).collect();
            let by_link = nodes.iter().map(|id| id.to_string()).collect();
            Granted::new(shared(public), &principals_of(None, None), &Links::to(links.iter().copied()), GivenNodes { access, by_link, ..Default::default() })
        };
        let changed = |links: &[&str], before: AccessLevel, now: AccessLevel| anyone(now, links, &[]).changed_since(&anyone(before, links, &[]));
        assert!(changed(&["tasks"], AccessLevel::None, View) && changed(&["tasks"], View, AccessLevel::None));
        assert!(anyone(View, &["n1"], &["n1"]).changed_since(&anyone(View, &["n1"], &[])), "a node opened");
        assert!(anyone(View, &["n1"], &[]).changed_since(&anyone(View, &["n1"], &["n1"])), "and closed");
        assert!(!changed(&[], AccessLevel::None, View), "nobody else is told, nor that what nobody owns opened to everyone");
    }

    #[test]
    fn public_tables_with_an_owner_are_opened_by_link_only() {
        let public = GrantedTable { only_public: true, ..table(View, &["task"]) };
        let everyones = GrantedTable { owned: false, access: Edit.into(), ..public.clone() };
        let anyone = granted(&[("public", public), ("everyones", everyones), ("given", table(View, &["note"]))], &[]);
        assert!(anyone.sees_table("public") && !anyone.lists_table("public"));
        assert!(anyone.lists_table("everyones") && anyone.lists_table("given"));
        assert!(!anyone.sees_table("private") && !anyone.lists_table("private"));
        assert!(anyone.may_manage("everyones") && !anyone.may_manage("given") && !anyone.may_manage("private"));
        assert!(anyone.sees_table("board") && !anyone.lists_table("board"), "everyone may make boards");
    }

    #[test]
    fn a_query_gets_the_classes_and_nodes_of_a_level() {
        let mut plan = table(Edit, &["milestone"]);
        plan.child_class_ids = texts(&["task", "note", "secret"]);
        plan.passes_on.insert("task".into(), Access::from(View));
        plan.passes_on.insert("note".into(), Access::from(View));
        let ana = granted(&[("plan", plan), ("notes", table(View, &["note"]))], &[("n1", View), ("n2", Edit)]);
        assert_eq!(
            Reach { class_node_ids: vec![], ..ana.reach(View) },
            Reach {
                item_class_ids: texts(&["milestone", "note"]),
                below: vec![(texts(&["milestone"]), texts(&["task"]))],
                root_ids: texts(&["n1", "n2"]),
                class_node_ids: vec![],
            },
            "notes are given anyway, tasks only below milestones, the secret ones not at all"
        );
        let to_edit = ana.reach(Edit);
        assert_eq!((to_edit.item_class_ids, to_edit.below, to_edit.root_ids), (texts(&["milestone"]), vec![], texts(&["n2"])));
        assert!(Granted::default().reach(View).is_empty());
    }

    #[test]
    fn rows_need_no_check_one_by_one_when_the_table_gives_them_all_alike() {
        let owner = granted(&[("tasks", table(Owner, &["task"])), ("notes", table(Owner, &["note"]))], &[]);
        assert!(owner.has_whole_table("tasks", Owner) && !owner.rows_may_differ("tasks"));
        let visitor = granted(&[("tasks", table(View, &["task"]))], &[]);
        assert!(visitor.has_whole_table("tasks", View) && !visitor.has_whole_table("tasks", Edit) && !visitor.rows_may_differ("tasks"));
        assert!(granted(&[("tasks", table(View, &["task"]))], &[("t1", Edit)]).rows_may_differ("tasks"), "one of them may be open for editing");
        assert!(visitor.has_somewhere(View) && !visitor.has_somewhere(Edit));
    }
}
