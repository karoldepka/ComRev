//! All tables together: who was given which, and what each passes on.
//!
//! A table is a view of classes, and it may show classes someone else made. What it gives of their items is what
//! whoever put the class there may give, worked out from the grants as they are now. So a view of someone else's
//! items opens them to nobody else, and taking a person's access away closes the views they made with it too.
//!
//! Every class has a home: the table with its id, or the class itself where there is none (`/t/<class id>` shows it
//! all the same). Who was given the home was given the class with all its items.

use std::collections::{HashMap, HashSet};

use super::classes::reached;
use crate::nesting::NestingRules;
use super::{email_principal, user_id_of, Access, AccessLevel, ClassTree, GrantedTable, Links, COMMON_CLASSES, PUBLIC_PRINCIPAL};

/// What a table passes on, by class.
pub type PassedOn = HashMap<String, Access>;

/// One table as it is stored, or a class that has none.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SharedTable {
    /// The classes whose items it shows, and those it shows below them.
    pub class_ids: Vec<String>,
    pub child_class_ids: Vec<String>,
    /// Who put each class there (missing: someone signed out). The class it is the home of needs nobody.
    pub class_givers: HashMap<String, String>,
    /// What each principal was given of it (or of its class).
    pub grants: HashMap<String, Access>,
    pub deleted: bool,
    /// In the list of tables, not just a class.
    pub registered: bool,
}

impl SharedTable {
    fn all_class_ids(&self) -> HashSet<&str> {
        self.class_ids.iter().chain(&self.child_class_ids).map(String::as_str).collect()
    }

    fn shows(&self, class_id: &str) -> bool {
        self.class_ids.iter().chain(&self.child_class_ids).any(|shown| shown == class_id)
    }
}

/// Every table with its grants, and the classes they show.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Sharing {
    tables: HashMap<String, SharedTable>,
    /// The tables above each table (a grant holds for those under it too).
    above: HashMap<String, Vec<String>>,
    pub classes: ClassTree,
    /// What may be under what.
    pub nesting: NestingRules,
    /// The emails of people who put classes into tables, by user id: they may have been given access by email.
    emails: HashMap<String, String>,
    passes_on: HashMap<String, PassedOn>,
}

/// A class put into a table that is not its home, with what whoever put it there has of the tables giving it.
struct Gift<'a> {
    table_id: &'a str,
    class_id: &'a str,
    sources: Vec<(&'a str, Access)>,
}

impl Sharing {
    /// `tables`: the home of every class too; `above`: the tables above each table in the tree of tables.
    pub fn new(tables: HashMap<String, SharedTable>, above: HashMap<String, Vec<String>>, classes: ClassTree, emails: HashMap<String, String>) -> Self {
        let mut sharing = Self { tables, above, classes, nesting: NestingRules::default(), emails, passes_on: HashMap::new() };
        sharing.passes_on = sharing.work_out();
        sharing
    }

    /// The same, with what its classes say about what may be under what.
    pub fn with_nesting(mut self, nesting: NestingRules) -> Self {
        self.nesting = nesting;
        self
    }

    /// Whether there is a table or a class with this id.
    pub fn is_class(&self, id: &str) -> bool {
        self.tables.contains_key(id)
    }

    pub fn is_registered(&self, table_id: &str) -> bool {
        self.tables.get(table_id).is_some_and(|table| table.registered)
    }

    pub fn table(&self, table_id: &str) -> Option<&SharedTable> {
        self.tables.get(table_id)
    }

    /// A table and those above it: a grant on one of them holds for it.
    pub fn with_those_above_it(&self, table_id: &str) -> Vec<String> {
        let mut ids: Vec<String> = reached([table_id], &self.above).into_iter().map(str::to_string).collect();
        ids.sort();
        ids
    }

    /// Everything `principals` were given, by grants on tables and on those above them. What is only open to anyone with
    /// the link is left out unless `links` has the one to it, or to a table above it.
    pub fn given_to(&self, principals: &[String], links: &Links) -> HashMap<String, GrantedTable> {
        self.tables
            .iter()
            .map(|(table_id, table)| (table_id, table, self.table_access(table_id, principals)))
            .filter(|(_, _, access)| access.level() >= AccessLevel::View)
            .map(|(table_id, table, access)| (table_id.clone(), self.granted_table(table_id, table, access, principals)))
            .filter(|(table_id, table)| !table.is_by_link() || self.with_those_above_it(table_id).iter().any(|id| links.open(id)))
            .collect()
    }

    fn granted_table(&self, table_id: &str, table: &SharedTable, access: Access, principals: &[String]) -> GrantedTable {
        let personal: Vec<String> = principals.iter().filter(|principal| *principal != PUBLIC_PRINCIPAL).cloned().collect();
        GrantedTable {
            access,
            class_ids: table.class_ids.clone(),
            child_class_ids: table.child_class_ids.clone(),
            passes_on: self.passes_on.get(table_id).cloned().unwrap_or_default(),
            deleted: table.deleted,
            registered: table.registered,
            owned: self.is_owned(table_id),
            only_public: self.table_access(table_id, &personal).level() < AccessLevel::View,
        }
    }

    /// Whether the items of a class have an owner through a table: its home, or another that passes on ownership.
    pub fn has_owner_of_items(&self, class_id: &str) -> bool {
        self.tables.iter().any(|(table_id, table)| {
            table.shows(class_id) && self.passed_on(table_id, class_id).level() == AccessLevel::Owner && self.is_owned(table_id)
        })
    }

    /// The homes of these classes that show their items.
    pub fn homes_showing<'a>(&'a self, class_ids: &'a HashSet<String>) -> impl Iterator<Item = &'a String> {
        class_ids.iter().filter(|class_id| self.tables.get(*class_id).is_some_and(|home| !home.deleted && home.shows(class_id)))
    }

    /// The classes whose items may be made below a node of `effective_classes`: its own, and those a table shows
    /// below it. Only a table by someone who may let others change both the node and what goes below it counts.
    pub fn classes_below(&self, effective_classes: &[String]) -> HashSet<&str> {
        let mut below: HashSet<&str> = HashSet::new();
        for (table_id, table) in self.tables.iter().filter(|(_, table)| !table.deleted) {
            let for_editing = |class_id: &str| self.passed_on(table_id, class_id).level() >= AccessLevel::Edit;
            if table.class_ids.iter().any(|class_id| effective_classes.contains(class_id) && for_editing(class_id)) {
                below.extend(table.all_class_ids().into_iter().filter(|class_id| for_editing(class_id)));
            }
        }
        below
    }

    fn passed_on(&self, table_id: &str, class_id: &str) -> Access {
        passed_on(&self.passes_on, table_id, class_id)
    }

    // ── Grants ────────────────────────────────────────────────────────────────

    fn is_owned(&self, table_id: &str) -> bool {
        self.with_those_above(table_id).any(|table| table.grants.values().any(|access| access.level() == AccessLevel::Owner))
    }

    fn with_those_above(&self, table_id: &str) -> impl Iterator<Item = &SharedTable> {
        self.with_those_above_it(table_id).into_iter().filter_map(|id| self.tables.get(&id))
    }

    /// While nobody owns a table, its editors stand in for an owner: they may let others edit it.
    fn table_access(&self, table_id: &str, principals: &[String]) -> Access {
        let given = self.with_those_above(table_id).flat_map(|table| principals.iter().filter_map(|principal| table.grants.get(principal).copied())).max();
        match given.unwrap_or_default() {
            access if access.level() == AccessLevel::Edit && !self.is_owned(table_id) => Access::new(AccessLevel::Edit, AccessLevel::Edit),
            access => access,
        }
    }

    // ── What tables pass on ───────────────────────────────────────────────────

    /// From the homes of the classes, which pass on everything, to the tables others made with them: raised until
    /// nothing changes, so two views of the same class never hold each other open.
    fn work_out(&self) -> HashMap<String, PassedOn> {
        let gifts = self.gifts();
        let mut passes_on = self.homes();
        loop {
            let mut risen = false;
            for gift in &gifts {
                let giver_has = gift.sources.iter().map(|(table_id, access)| passed_on(&passes_on, table_id, gift.class_id).min(*access)).max();
                let may_give = giver_has.unwrap_or_default().may_give();
                if may_give > passed_on(&passes_on, gift.table_id, gift.class_id) {
                    passes_on.entry(gift.table_id.to_string()).or_default().insert(gift.class_id.to_string(), may_give);
                    risen = true;
                }
            }
            if !risen {
                return passes_on;
            }
        }
    }

    /// Items of a class everyone uses belong to who made them: its home opens nobody else's, whoever has it.
    fn homes(&self) -> HashMap<String, PassedOn> {
        self.tables
            .keys()
            .filter(|table_id| !COMMON_CLASSES.contains(&table_id.as_str()))
            .map(|table_id| (table_id.clone(), PassedOn::from([(table_id.clone(), Access::OWNER)])))
            .collect()
    }

    fn gifts(&self) -> Vec<Gift<'_>> {
        let mut gifts = Vec::new();
        for (table_id, table) in &self.tables {
            for class_id in table.all_class_ids().into_iter().filter(|class_id| *class_id != table_id.as_str()) {
                let giver = self.principals_of_giver(table.class_givers.get(class_id).map_or(PUBLIC_PRINCIPAL, String::as_str));
                gifts.push(Gift { table_id, class_id, sources: self.sources(class_id, &giver) });
            }
        }
        gifts
    }

    /// The tables by which `principals` have the items of a class, with their access to each. The home of a class
    /// counts for those who may manage it even while it shows other classes only.
    fn sources(&self, class_id: &str, principals: &[String]) -> Vec<(&str, Access)> {
        let with_access = self.tables.iter().filter(|(table_id, table)| table.shows(class_id) || table_id.as_str() == class_id);
        with_access
            .filter_map(|(table_id, table)| {
                let access = self.table_access(table_id, principals);
                let managed = may_manage(access, self.is_owned(table_id));
                let open = managed || (access.level() >= AccessLevel::View && !table.deleted && table.shows(class_id));
                open.then_some((table_id.as_str(), access))
            })
            .collect()
    }

    fn principals_of_giver(&self, giver: &str) -> Vec<String> {
        let email = user_id_of(giver).and_then(|user_id| self.emails.get(user_id)).map(|email| email_principal(email));
        let mut principals = vec![PUBLIC_PRINCIPAL.to_string()];
        principals.extend((giver != PUBLIC_PRINCIPAL).then(|| giver.to_string()));
        principals.extend(email);
        principals
    }
}

fn passed_on(passes_on: &HashMap<String, PassedOn>, table_id: &str, class_id: &str) -> Access {
    passes_on.get(table_id).and_then(|classes| classes.get(class_id)).copied().unwrap_or_default()
}

/// Whether someone with this access may change what a table shows, put it under another table, or delete it: admins,
/// and while nobody owns it, its editors.
pub(super) fn may_manage(access: Access, owned: bool) -> bool {
    access.level() >= AccessLevel::Admin || (!owned && access.level() >= AccessLevel::Edit)
}

#[cfg(test)]
mod tests {
    use super::super::test_helpers::*;
    use super::*;
    use AccessLevel::{Admin, Edit, Owner, View};

    fn gives(sharing: &Sharing, principal: &str, table_id: &str, class_id: &str) -> AccessLevel {
        let given = sharing.given_to(&[PUBLIC_PRINCIPAL.to_string(), principal.to_string()], &Links::Any);
        given.get(table_id).map_or(AccessLevel::None, |table| table.gives(class_id).level())
    }

    #[test]
    fn a_table_passes_on_its_own_class_and_what_its_maker_may_give() {
        let sharing = sharing(&[
            ("tasks", shared_table(&["tasks"], &[("user:ana", Owner), ("user:bob", Admin), ("user:cid", View)])),
            // Bob, who may let others edit tasks, made a view of them for Dan; Cid, who may only look, one for Eve.
            ("bobs", given_by("user:bob", shared_table(&["tasks"], &[("user:bob", Owner), ("user:dan", Admin)]))),
            ("cids", given_by("user:cid", shared_table(&["tasks", "cids"], &[("user:cid", Owner), ("user:eve", Edit)]))),
        ]);
        assert_eq!(gives(&sharing, "user:ana", "tasks", "tasks"), Owner);
        assert_eq!(gives(&sharing, "user:dan", "bobs", "tasks"), Edit, "an admin gives edit access at most");
        assert_eq!(gives(&sharing, "user:cid", "cids", "tasks"), AccessLevel::None, "their view gives them nothing new");
        assert_eq!(gives(&sharing, "user:eve", "cids", "tasks"), AccessLevel::None);
        assert_eq!(gives(&sharing, "user:eve", "cids", "cids"), Edit, "but their own class it does");
    }

    #[test]
    fn views_of_views_never_hold_each_other_open() {
        let view = |giver: &str, others: AccessLevel| given_by(giver, shared_table(&["tasks"], &[("user:bob", others), ("user:cid", others), (giver, Owner)]));
        let with = |bobs_level: AccessLevel| {
            sharing(&[
                ("tasks", shared_table(&["tasks"], &[("user:ana", Owner), ("user:bob", bobs_level)])),
                ("bobs", view("user:bob", Admin)),
                ("cids", view("user:cid", Admin)),
            ])
        };
        let open = with(Admin);
        assert_eq!(gives(&open, "user:cid", "bobs", "tasks"), Edit);
        assert_eq!(gives(&open, "user:cid", "cids", "tasks"), Edit, "Bob let Cid share it");
        let closed = with(AccessLevel::None);
        for (person, table_id) in [("user:bob", "bobs"), ("user:bob", "cids"), ("user:cid", "bobs"), ("user:cid", "cids")] {
            assert_eq!(gives(&closed, person, table_id, "tasks"), AccessLevel::None, "{person} by {table_id}: closed with Bob's access");
        }
    }

    #[test]
    fn a_maker_known_by_email_keeps_what_was_given_to_that_address() {
        let mut tables = tables_by_id(&[
            ("tasks", shared_table(&["tasks"], &[("user:ana", Owner), ("email:bob@example.com", Admin)])),
            ("bobs", given_by("user:bob", shared_table(&["tasks"], &[("user:bob", Owner)]))),
        ]);
        let with_email = |tables: HashMap<String, SharedTable>| Sharing::new(tables, HashMap::new(), ClassTree::default(), [("bob".to_string(), "Bob@example.com".to_string())].into());
        assert_eq!(gives(&with_email(tables.clone()), "user:bob", "bobs", "tasks"), Edit);
        tables.get_mut("tasks").unwrap().grants.remove("email:bob@example.com");
        assert_eq!(gives(&with_email(tables), "user:bob", "bobs", "tasks"), AccessLevel::None);
    }

    #[test]
    fn while_nobody_owns_a_table_its_editors_stand_in_for_an_owner() {
        let sharing = sharing(&[("tasks", shared_table(&["tasks"], &[("public", Edit)])), ("view", shared_table(&["tasks"], &[("public", Edit)]))]);
        let anyone = sharing.given_to(&[PUBLIC_PRINCIPAL.to_string()], &Links::Any);
        assert!(anyone["tasks"].may_manage() && !anyone["tasks"].owned);
        assert_eq!(anyone["view"].gives("tasks").level(), Edit, "a view made signed out shows all of it");
        assert_eq!(anyone["tasks"].access, Access::new(Edit, Edit));
    }

    #[test]
    fn items_of_a_class_everyone_uses_belong_to_who_made_them() {
        let of = |principal: &str, level: AccessLevel| {
            let sharing = sharing(&[("board", shared_table(&["board"], &[(principal, level)])), ("mine", shared_table(&["board"], &[("public", Edit)]))]);
            (gives(&sharing, principal, "board", "board"), gives(&sharing, "public", "mine", "board"))
        };
        let nothing = (AccessLevel::None, AccessLevel::None);
        assert_eq!(of("public", Edit), nothing, "nor while nobody owns its table: a new private table would be open by its class");
        assert_eq!(of("user:ana", Owner), nothing);
    }

    #[test]
    fn a_grant_holds_for_the_tables_under_it() {
        let tables = tables_by_id(&[
            ("work", shared_table(&["work"], &[("user:ana", Owner), ("user:bob", View)])),
            ("tasks", shared_table(&["tasks"], &[("public", View)])),
        ]);
        let above = [("tasks".to_string(), texts(&["work"])), ("work".to_string(), texts(&["tasks"]))].into();
        let sharing = Sharing::new(tables, above, ClassTree::default(), HashMap::new());
        assert_eq!(gives(&sharing, "user:ana", "tasks", "tasks"), Owner);
        let bob = sharing.given_to(&texts(&["public", "user:bob"]), &Links::Any);
        assert!(!bob["tasks"].only_public && bob["tasks"].owned);
        assert_eq!(sharing.with_those_above_it("tasks"), texts(&["tasks", "work"]), "each once, though they are in a circle");
        assert_eq!(sharing.with_those_above_it("unknown"), texts(&["unknown"]));
        assert!(sharing.given_to(&texts(&["public"]), &Links::Any)["tasks"].only_public);
    }

    #[test]
    fn a_table_open_by_its_link_is_given_only_with_the_link() {
        let tables = tables_by_id(&[
            ("work", shared_table(&["work"], &[("user:ana", Owner), ("public", View)])),
            ("tasks", shared_table(&["tasks"], &[])),
            ("everyones", shared_table(&["everyones"], &[("public", Edit)])),
        ]);
        let sharing = Sharing::new(tables, [("tasks".to_string(), texts(&["work"]))].into(), ClassTree::default(), HashMap::new());
        let given = |principal: &str, links: &Links| {
            let mut ids: Vec<String> = sharing.given_to(&texts(&["public", principal]), links).into_keys().collect();
            ids.sort();
            ids
        };
        assert_eq!(given("user:bob", &Links::default()), texts(&["everyones"]), "nobody owns it: it is everyone's");
        assert_eq!(given("user:bob", &Links::to(["work"])), texts(&["everyones", "tasks", "work"]), "with what is under it");
        assert_eq!(given("user:bob", &Links::to(["tasks"])), texts(&["everyones", "tasks"]));
        assert_eq!(given("user:bob", &Links::Any), texts(&["everyones", "tasks", "work"]));
        assert_eq!(given("user:ana", &Links::default()), texts(&["everyones", "tasks", "work"]), "her own need no link");
    }

    #[test]
    fn a_deleted_table_stays_open_to_who_may_restore_it_only() {
        let gone = SharedTable { deleted: true, ..shared_table(&["tasks"], &[("user:ana", Owner), ("user:bob", Edit)]) };
        let sharing = sharing(&[("tasks", gone), ("view", given_by("user:ana", shared_table(&["tasks"], &[("user:cid", View)])))]);
        assert_eq!(gives(&sharing, "user:cid", "view", "tasks"), View, "its owner's other view still shows them");
        assert_eq!(gives(&sharing, "user:ana", "tasks", "tasks"), Owner);
        assert_eq!(gives(&sharing, "user:bob", "tasks", "tasks"), AccessLevel::None);
        assert_eq!(sharing.homes_showing(&HashSet::from(["tasks".to_string()])).count(), 0);
    }

    #[test]
    fn a_class_its_own_table_no_longer_shows_can_be_put_back_by_the_owner_only() {
        let mut tasks = shared_table(&["notes"], &[("user:ana", Owner)]);
        tasks.grants.insert("user:bob".into(), Access::new(Edit, Edit));
        let sharing = sharing(&[
            ("tasks", tasks),
            ("anas", given_by("user:ana", shared_table(&["tasks"], &[("user:ana", Owner)]))),
            ("bobs", given_by("user:bob", shared_table(&["tasks"], &[("user:bob", Owner)]))),
        ]);
        assert_eq!(gives(&sharing, "user:ana", "anas", "tasks"), Owner);
        assert_eq!(gives(&sharing, "user:bob", "bobs", "tasks"), AccessLevel::None, "hidden from who may not manage the table");
    }

    #[test]
    fn below_a_node_go_its_own_classes_and_those_its_tables_show_there() {
        let mut plan = shared_table(&["milestone"], &[("user:ana", Owner)]);
        plan.child_class_ids = texts(&["task", "secret"]);
        plan.class_givers = [("task".to_string(), "user:ana".to_string()), ("secret".to_string(), "user:ana".to_string())].into();
        // Eve may only look at milestones: what she shows below them in a view of her own is not for others to make.
        let mut eves = given_by("user:eve", shared_table(&["milestone"], &[("user:eve", Owner)]));
        eves.child_class_ids = texts(&["secret"]);
        let sharing = sharing(&[
            ("milestone", plan),
            ("task", shared_table(&["task"], &[("user:ana", Owner)])),
            ("secret", shared_table(&["secret"], &[("user:eve", Owner)])),
            ("eves", eves),
        ]);
        assert_eq!(sharing.classes_below(&texts(&["milestone"])), HashSet::from(["milestone", "task"]));
        assert!(sharing.is_class("secret") && sharing.is_registered("secret") && !sharing.is_class("new"));
    }
}
