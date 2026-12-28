//! Who was given what, as the databases keep it. Everything about tables and classes is read whole (there is little of
//! it), put together from all databases, and made into the `Sharing` the access rules work with (sync_model::access).

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use anyhow::Result;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sync_model::access::{Access, AccessLevel, ClassTree, Granted, Links, Places, Reach, SharedTable, Sharing, PUBLIC_PRINCIPAL, TABLES_REGISTRY};
use sync_model::nesting::NestingRules;
use sync_model::permissions::{Asked, StoredGrant};

use super::access_memory::AccessMemory;
use crate::ownership::TakeOver;

/// What a store knows of sharing.
#[async_trait]
pub trait SharingStore: Send + Sync {
    /// Every table and class with who was given it.
    async fn sharing_state(&self) -> Result<SharingState>;
    /// What these principals were given of single nodes, also what was taken away again. Classes are among them, though
    /// what is given of those is in the sharing state: a database that lacks a node cannot tell whether it is one.
    async fn node_grants_of(&self, principals: &[String]) -> Result<Vec<Grant>>;
    /// The classes, inherited ones too, of these nodes and of everything under them.
    async fn classes_under(&self, node_ids: &[String]) -> Result<HashSet<String>>;
    /// Where these nodes and columns belong, deleted ones too.
    async fn stored_places(&self, asked: &Asked) -> Result<Places>;
    /// The grants on the tables and nodes with these ids.
    async fn grants_on(&self, ids: &[String]) -> Result<Vec<Grant>>;
    /// Gives `principal` this access (none: takes it away), as a change made at `hlc`: a later one that is stored
    /// already stands (see `clock_of_changed_grant`). Returns the grant as it is stored now.
    async fn set_node_grant(&self, table_id: &str, row_id: &str, principal: &str, wanted: Access, hlc: &str) -> Result<Grant>;

    /// Makes someone the owner of everything that has none (see crate::ownership). Returns how much that is.
    async fn take_over_unowned(&self, taking: &TakeOver) -> Result<u64>;

    /// Everything `principals` were given, and whoever has these links. (The server's store remembers it.)
    async fn granted(&self, principals: &[String], links: &Links) -> Result<Arc<Granted>> {
        AccessMemory::default().granted(self, principals, links).await
    }

    /// `stored_places`. (The server's store remembers them.)
    async fn places(&self, asked: &Asked) -> Result<Places> {
        self.stored_places(asked).await
    }
}

/// What of a list its reader may see.
#[derive(Debug, Clone, PartialEq)]
pub enum Readable {
    Nodes(Reach),
    /// These, of the list of tables.
    Tables(Vec<String>),
}

/// A grant as it is stored: the latest change of what `principal` was given on one table or node. One taken away stays,
/// with level none.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Grant {
    /// `tables` for a whole table; a node (or a class) has `nodes`.
    pub table_id: String,
    pub row_id: String,
    pub principal: String,
    pub level: AccessLevel,
    pub share_up_to: AccessLevel,
    /// When it was changed, by the clock of the device it was changed on (see sync_model::hlc).
    pub hlc: String,
    pub who_created: Option<String>,
    pub when_created: DateTime<Utc>,
    pub who_last_modified: Option<String>,
    pub when_last_modified: DateTime<Utc>,
}

impl Grant {
    pub fn access(&self) -> Access {
        Access::new(self.level, self.share_up_to)
    }

    /// Who gave it as it is now ('' or None: someone signed out, or not known).
    pub fn given_by(&self) -> Option<&str> {
        self.who_last_modified.as_deref().or(self.who_created.as_deref())
    }

    /// Whether it opens something only to who has its link: to anyone, by someone who is known. (What was made signed out
    /// is everyone's.)
    pub fn is_by_link(&self) -> bool {
        self.principal == PUBLIC_PRINCIPAL && self.given_by().is_some_and(|giver| !giver.is_empty())
    }

    fn key(&self) -> (String, String, String) {
        (self.table_id.clone(), self.row_id.clone(), self.principal.clone())
    }

    fn is_later_than(&self, other: &Grant) -> bool {
        (&self.hlc, self.when_last_modified) > (&other.hlc, other.when_last_modified)
    }
}

impl From<&Grant> for StoredGrant {
    fn from(grant: &Grant) -> Self {
        StoredGrant {
            table_id: grant.table_id.clone(),
            row_id: grant.row_id.clone(),
            principal: grant.principal.clone(),
            access: grant.access(),
            given_by: grant.given_by().map(str::to_string),
        }
    }
}

/// What databases answered, put together: each of them may have missed a change.
pub trait Combined: Sized {
    /// What two databases know together. Of what both have, the later state counts (also of a grant that was taken away:
    /// one of them may not know it yet).
    fn merged_with(self, other: Self) -> Self;
    /// The grants `database` lacks, or holds as they were before.
    fn grants_missing_in(&self, database: &Self) -> Vec<Grant>;
    /// Whether everyone has the same access by it.
    fn gives_the_same(&self, other: &Self) -> bool;
}

impl Combined for Vec<Grant> {
    fn merged_with(self, other: Self) -> Self {
        latest(self, other, Grant::key, Grant::is_later_than)
    }

    fn grants_missing_in(&self, database: &Self) -> Vec<Grant> {
        let known: HashMap<_, _> = database.iter().map(|grant| (grant.key(), grant)).collect();
        self.iter().filter(|grant| known.get(&grant.key()).is_none_or(|known| grant.is_later_than(known))).cloned().collect()
    }

    fn gives_the_same(&self, other: &Self) -> bool {
        best_by_id(self) == best_by_id(other)
    }
}

/// What the grants add up to on each table or node, by its id: the best access counts.
pub fn best_by_id<'a>(grants: impl IntoIterator<Item = &'a Grant>) -> HashMap<String, Access> {
    let mut best: HashMap<String, Access> = HashMap::new();
    for grant in grants.into_iter().filter(|grant| grant.level > AccessLevel::None) {
        let known = best.entry(grant.row_id.clone()).or_default();
        *known = grant.access().max(*known);
    }
    best
}

/// A table's entry in the registry of tables.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct TableState {
    pub id: String,
    /// None: the class with its id.
    pub class_ids: Option<Vec<String>>,
    /// None: the same classes.
    pub child_class_ids: Option<Vec<String>>,
    /// Who put each class there.
    pub class_givers: HashMap<String, String>,
    /// The tables under it.
    pub parent_child: Vec<String>,
    pub deleted: bool,
    pub when_changed: Option<DateTime<Utc>>,
}

impl TableState {
    fn into_shared(self) -> SharedTable {
        let class_ids = self.class_ids.unwrap_or_else(|| vec![self.id]);
        SharedTable {
            child_class_ids: self.child_class_ids.unwrap_or_else(|| class_ids.clone()),
            class_ids,
            class_givers: self.class_givers,
            deleted: self.deleted,
            registered: true,
            ..Default::default()
        }
    }
}

/// A node that is a class.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct ClassState {
    pub id: String,
    pub deleted: bool,
    /// What may be under its items, and what they may be under (sync_model::nesting; none: anything).
    pub allow_sub_items_class_ids: Vec<String>,
    pub allow_parents_of_class_ids: Vec<String>,
}

impl ClassState {
    fn into_shared(self) -> SharedTable {
        SharedTable { class_ids: vec![self.id.clone()], child_class_ids: vec![self.id], deleted: self.deleted, ..Default::default() }
    }
}

/// Every table and class with who was given it.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct SharingState {
    pub tables: Vec<TableState>,
    pub classes: Vec<ClassState>,
    /// (subclass, superclass)
    pub class_links: Vec<(String, String)>,
    /// Those on tables and on classes.
    pub grants: Vec<Grant>,
    /// The emails of people who put classes into tables, by user id.
    pub emails: HashMap<String, String>,
}

impl Combined for SharingState {
    /// (Which class inherits from which is taken from the first, as everything small is.)
    fn merged_with(self, other: Self) -> Self {
        Self {
            tables: latest(self.tables, other.tables, |table| table.id.clone(), |new, known| new.when_changed > known.when_changed),
            classes: latest(self.classes, other.classes, |class| class.id.clone(), |_, _| false),
            class_links: self.class_links,
            grants: self.grants.merged_with(other.grants),
            emails: other.emails.into_iter().chain(self.emails).collect(),
        }
    }

    fn grants_missing_in(&self, database: &Self) -> Vec<Grant> {
        self.grants.grants_missing_in(&database.grants)
    }

    /// (Nobody misses a deleted class that one of them never heard of.)
    fn gives_the_same(&self, other: &Self) -> bool {
        self.without_deleted_classes_unknown_to(other).into_sharing() == other.without_deleted_classes_unknown_to(self).into_sharing()
    }
}

impl SharingState {
    fn without_deleted_classes_unknown_to(&self, other: &Self) -> Self {
        let known: HashSet<&String> = other.classes.iter().map(|class| &class.id).collect();
        let mut state = self.clone();
        state.classes.retain(|class| !class.deleted || known.contains(&class.id));
        state
    }

    pub fn into_sharing(self) -> Sharing {
        let mut above: HashMap<String, Vec<String>> = HashMap::new();
        for table in &self.tables {
            for child_id in &table.parent_child {
                above.entry(child_id.clone()).or_default().push(table.id.clone());
            }
        }
        // In whatever order a database lists them.
        above.values_mut().for_each(|table_ids| table_ids.sort());
        let nesting = rules_of(&self.classes);
        let classes = self.classes.into_iter().map(|class| (class.id.clone(), class.into_shared()));
        // A table is the home of the class with its id. The registry of tables is no class, but it has grants.
        let tables = self.tables.into_iter().map(|table| (table.id.clone(), table.into_shared()));
        let registry = (TABLES_REGISTRY.to_string(), SharedTable::default());
        let mut known: HashMap<String, SharedTable> = classes.chain(tables).chain([registry]).collect();
        // A table and its class have one id: who was given either was given both.
        for grant in self.grants.iter().filter(|grant| grant.level > AccessLevel::None) {
            if let Some(table) = known.get_mut(&grant.row_id) {
                let access = table.grants.entry(grant.principal.clone()).or_default();
                *access = grant.access().max(*access);
            }
        }
        Sharing::new(known, above, ClassTree::new(self.class_links), self.emails).with_nesting(nesting)
    }
}

/// What the classes there are say about what may be under what.
fn rules_of(classes: &[ClassState]) -> NestingRules {
    let said = |allowed: fn(&ClassState) -> &Vec<String>| {
        let there = classes.iter().filter(|class| !class.deleted && !allowed(class).is_empty());
        there.map(|class| (class.id.clone(), allowed(class).clone())).collect()
    };
    NestingRules { sub_items: said(|class| &class.allow_sub_items_class_ids), parents: said(|class| &class.allow_parents_of_class_ids) }
}

fn latest<Record, Key: Ord>(
    known: Vec<Record>,
    more: Vec<Record>,
    key_of: impl Fn(&Record) -> Key,
    is_later: impl Fn(&Record, &Record) -> bool,
) -> Vec<Record> {
    let mut by_key: BTreeMap<Key, Record> = known.into_iter().map(|record| (key_of(&record), record)).collect();
    for record in more {
        match by_key.entry(key_of(&record)) {
            Entry::Vacant(place) => {
                place.insert(record);
            }
            Entry::Occupied(mut place) if is_later(&record, place.get()) => {
                place.insert(record);
            }
            Entry::Occupied(_) => {}
        }
    }
    by_key.into_values().collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use sync_model::access::{principals_of, Granted};
    use AccessLevel::{Edit, None as Nothing, Owner, View};

    pub(crate) fn grant(table_id: &str, row_id: &str, principal: &str, level: AccessLevel, hlc: &str) -> Grant {
        Grant {
            table_id: table_id.into(),
            row_id: row_id.into(),
            principal: principal.into(),
            level,
            share_up_to: Nothing,
            hlc: hlc.into(),
            who_created: Some("ana".into()),
            when_created: DateTime::UNIX_EPOCH,
            who_last_modified: None,
            when_last_modified: DateTime::UNIX_EPOCH,
        }
    }

    pub(crate) fn table(id: &str) -> TableState {
        TableState { id: id.into(), ..Default::default() }
    }

    fn granted_to(state: SharingState, user_id: &str) -> Granted {
        Granted::new(state.into_sharing().into(), &principals_of(Some(user_id), Option::None), &Links::Any, Default::default())
    }

    #[test]
    fn a_table_shows_the_class_with_its_id_unless_it_says_otherwise() {
        let plan = TableState { class_ids: Some(vec!["task".into()]), ..table("plan") };
        let state = SharingState {
            tables: vec![table("tasks"), plan],
            classes: ["tasks", "task", "lone"].map(|id| ClassState { id: id.into(), ..Default::default() }).into(),
            ..Default::default()
        };
        let sharing = state.into_sharing();
        assert_eq!(sharing.table("tasks").unwrap().class_ids, ["tasks"]);
        assert_eq!(sharing.table("plan").unwrap().child_class_ids, ["task"], "the same classes below, unless it says otherwise");
        assert_eq!((sharing.is_registered("plan"), sharing.is_registered("lone")), (true, false));
        assert!(sharing.is_class("lone"), "a class without a table is shared by itself");
        assert_eq!(sharing.table(TABLES_REGISTRY).unwrap().class_ids, Vec::<String>::new());
    }

    #[test]
    fn classes_say_what_may_be_under_what_until_they_are_deleted() {
        let class = |id: &str, deleted: bool| ClassState { id: id.into(), deleted, allow_sub_items_class_ids: vec!["task".into()], ..Default::default() };
        let state = SharingState { classes: vec![class("milestone", false), class("gone", true)], ..Default::default() };
        let nesting = state.into_sharing().nesting;
        assert_eq!((nesting.sub_items.keys().map(String::as_str).collect::<Vec<_>>(), nesting.parents.len()), (vec!["milestone"], 0));
    }

    #[test]
    fn who_was_given_a_table_or_its_class_was_given_both() {
        let grants = vec![grant("tables", "tasks", "user:ana", View, "1"), grant("nodes", "tasks", "user:ana", Edit, "1")];
        let state = SharingState { tables: vec![table("tasks")], grants, ..Default::default() };
        assert_eq!(granted_to(state, "ana").table_access("tasks").level(), Edit);
    }

    #[test]
    fn a_grant_holds_for_the_tables_under_its_table() {
        let tables = vec![TableState { parent_child: vec!["tasks".into()], ..table("area") }, table("tasks")];
        let state = SharingState { tables, grants: vec![grant("tables", "area", "user:ana", View, "1")], ..Default::default() };
        assert_eq!(granted_to(state, "ana").table_access("tasks").level(), View);
    }

    #[test]
    fn a_database_that_missed_a_change_does_not_undo_it() {
        let given = grant("tables", "tasks", "user:bob", Edit, "1");
        let taken_away = Grant { level: Nothing, ..grant("tables", "tasks", "user:bob", Edit, "2") };
        let state = |grant: &Grant| SharingState { tables: vec![table("tasks")], grants: vec![grant.clone()], ..Default::default() };
        for (first, second) in [(&given, &taken_away), (&taken_away, &given)] {
            let together = state(first).merged_with(state(second));
            assert_eq!(together.grants, [taken_away.clone()], "it stays taken away, whoever answers first");
            assert_eq!(together.grants_missing_in(&state(&given)), [taken_away.clone()], "and the other one is told");
            assert_eq!(together.grants_missing_in(&state(&taken_away)), []);
            assert_eq!(granted_to(together, "bob").table_access("tasks"), Access::NONE);
        }
    }

    #[test]
    fn answers_are_the_same_when_everyone_has_the_same_access_by_them() {
        let state = |tables: Vec<TableState>, grants: Vec<Grant>| SharingState { tables, grants, ..Default::default() };
        let area = |children: &[&str]| TableState { parent_child: children.iter().map(|id| id.to_string()).collect(), ..table("area") };
        let given = grant("tables", "tasks", "user:bob", Edit, "1");
        let first = state(vec![area(&["tasks"]), table("tasks")], vec![given.clone()]);
        let taken_away_elsewhere = grant("tables", "tasks", "user:eve", Nothing, "3");
        let changed_later = TableState { when_changed: DateTime::from_timestamp(5, 0), ..table("tasks") };
        assert!(first.gives_the_same(&state(vec![changed_later, area(&["tasks"])], vec![given.clone(), taken_away_elsewhere])));
        assert!(!first.gives_the_same(&state(vec![area(&["tasks"]), table("tasks")], vec![Grant { level: View, ..given.clone() }])));
        assert!(!first.gives_the_same(&state(vec![area(&[]), table("tasks")], vec![given.clone()])));
        assert!(vec![given.clone()].gives_the_same(&vec![Grant { hlc: "2".into(), ..given }]));
    }

    #[test]
    fn a_deleted_class_that_only_one_database_knows_makes_no_difference() {
        let state = |id: &str, deleted: bool| SharingState {
            classes: vec![ClassState { id: id.into(), deleted, ..Default::default() }],
            grants: vec![grant("nodes", id, "public", Edit, "1")],
            ..Default::default()
        };
        let nothing = SharingState::default();
        assert!(state("gone", true).gives_the_same(&nothing) && nothing.gives_the_same(&state("gone", true)));
        assert!(!state("task", false).gives_the_same(&nothing), "one that is there is missed");
        assert!(!state("task", false).gives_the_same(&state("task", true)), "one of them does not know that it was deleted");
    }

    #[test]
    fn of_a_table_the_later_state_counts() {
        let at = |seconds| DateTime::from_timestamp(seconds, 0);
        let before = SharingState { tables: vec![TableState { when_changed: at(1), ..table("plan") }], ..Default::default() };
        let after = TableState { when_changed: at(2), class_ids: Some(vec!["task".into()]), ..table("plan") };
        let changed = SharingState { tables: vec![after.clone()], ..Default::default() };
        assert_eq!(before.clone().merged_with(changed.clone()).tables, [after.clone()]);
        assert_eq!(changed.merged_with(before).tables, [after]);
    }

    #[test]
    fn the_best_of_the_grants_counts_and_one_taken_away_gives_nothing() {
        let grants = [
            grant("nodes", "n1", "public", View, "1"),
            grant("nodes", "n1", "user:ana", Owner, "1"),
            grant("nodes", "n2", "user:ana", Nothing, "1"),
        ];
        assert_eq!(best_by_id(&grants), HashMap::from([("n1".to_string(), Access::OWNER)]));
    }

    #[test]
    fn a_grant_reads_as_postgres_writes_it() {
        let stored = r#"{"table_id":"tables","row_id":"t","principal":"public","level":"edit","share_up_to":"none","hlc":"","who_created":null,
            "when_created":"2026-12-24T03:04:05.123456+00:00","who_last_modified":"","when_last_modified":"2026-12-24T03:04:05+00:00","modify_count":0}"#;
        let grant: Grant = serde_json::from_str(stored).unwrap();
        assert_eq!((grant.access().level(), grant.given_by()), (Edit, Some("")));
    }
}
