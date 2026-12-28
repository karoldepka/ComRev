//! What the server remembers of who may do what. Every operation, every event for every open page and every heartbeat
//! asks for it, so the databases are asked only for what is not known yet, or changed (see `access_changes`).
//!
//! It is right as long as this server is the only one that writes to its databases; in case another did, everything is
//! read again now and then (`forget_if_old`).

#[cfg(test)]
mod tests;

use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use anyhow::Result;
use sync_model::access::{principals_of, AccessLevel, GivenNodes, Granted, Links, NodePlace, Places, Sharing, TABLES_REGISTRY};
use sync_model::permissions::Asked;

use super::access::{best_by_id, Grant, SharingStore};
use super::access_changes::AccessChange;

/// Read again after this long. Asked for only when something happens: an open page must not wake the databases.
const GOOD_FOR: Duration = Duration::from_secs(5 * 60);
/// How often something is read when it keeps changing meanwhile. (The last answer is given, but not kept.)
const TRIES: usize = 3;
const MOST_PEOPLE: usize = 1_000;
const MOST_NODES: usize = 200_000;
/// So many people's grants are read at the same moment.
const READERS: usize = 16;

/// Whose access is asked for: everyone they count as, sorted, and the links they have.
type Asker = (Vec<String>, Links);

#[derive(Default)]
pub struct AccessMemory {
    known: Mutex<Known>,
    /// Many pages ask for the same at the same moment: one of them reads it, the others wait for that.
    reading_sharing: tokio::sync::Mutex<()>,
    reading_people: [tokio::sync::Mutex<()>; READERS],
}

impl AccessMemory {
    /// Everything `principals` were given, and whoever has these links.
    pub async fn granted<S: SharingStore + ?Sized>(&self, store: &S, principals: &[String], links: &Links) -> Result<Arc<Granted>> {
        let principals: Vec<String> = principals.iter().collect::<BTreeSet<_>>().into_iter().cloned().collect();
        let links = self.links_that_open(store, links).await?;
        self.granted_to(store, (principals, links)).await
    }

    /// Only those of the links that open something: whatever else a request shows, it is remembered as the same one.
    async fn links_that_open<S: SharingStore + ?Sized>(&self, store: &S, links: &Links) -> Result<Links> {
        match links {
            Links::To(ids) if !ids.is_empty() => {
                let public = self.granted_to(store, (principals_of(None, None), Links::Any)).await?;
                Ok(Links::to(ids.iter().filter(|id| public.is_by_link(id)).cloned()))
            }
            links => Ok(links.clone()),
        }
    }

    async fn granted_to<S: SharingStore + ?Sized>(&self, store: &S, asker: Asker) -> Result<Arc<Granted>> {
        if let Some(granted) = self.known().granted_to(&asker) {
            return Ok(granted);
        }
        let _reading = self.reading_people[reader_of(&asker)].lock().await;
        for _ in 1..TRIES {
            if let Some(granted) = self.known().granted_to(&asker) {
                return Ok(granted);
            }
            let (before, mark) = self.known().person(&asker);
            let person = self.read_person(store, &asker, before).await?;
            let granted = Arc::clone(&person.granted);
            if self.known().keep_person(asker.clone(), person, mark) {
                return Ok(granted);
            }
        }
        Ok(self.read_person(store, &asker, None).await?.granted)
    }

    /// Where nodes and columns belong, with everything above them.
    pub async fn places<S: SharingStore + ?Sized>(&self, store: &S, asked: &Asked) -> Result<Places> {
        for _ in 1..TRIES {
            let (places, missing, mark) = self.known().places(asked);
            if missing.is_empty() {
                return Ok(places);
            }
            let answer = store.stored_places(&missing).await?;
            if let Some(places) = self.known().keep_places(asked, &missing, answer, mark) {
                return Ok(places);
            }
        }
        store.stored_places(asked).await
    }

    /// To be told after every write, whether it worked or not.
    pub fn forget(&self, change: AccessChange) {
        self.known().forget(change);
    }

    pub fn forget_if_old(&self) {
        self.known().forget_if_older_than(GOOD_FOR);
    }

    async fn read_person<S: SharingStore + ?Sized>(&self, store: &S, asker: &Asker, before: Option<Person>) -> Result<Person> {
        if let Some(before) = before {
            return self.read_what_changed(store, asker, before).await;
        }
        let (sharing, grants) = tokio::try_join!(self.sharing(store), store.node_grants_of(&asker.0))?;
        let grants: Vec<Grant> = grants.into_iter().filter(|grant| !sharing.is_class(&grant.row_id)).collect();
        let nodes = with_classes(store, nodes_given(&grants, &asker.1)).await?;
        Ok(Person::new(sharing, asker, nodes))
    }

    /// The same person after some nodes changed: that matters to them only when it was under a node of theirs.
    async fn read_what_changed<S: SharingStore + ?Sized>(&self, store: &S, asker: &Asker, person: Person) -> Result<Person> {
        let node_ids: BTreeSet<String> = person.changed.iter().cloned().collect();
        let places = self.places(store, &Asked { node_ids: node_ids.into_iter().collect(), ..Default::default() }).await?;
        if person.may_have_lost || everything_in(&places).any(|id| person.nodes.access.contains_key(id)) {
            let nodes = with_classes(store, person.nodes.clone()).await?;
            if nodes != person.nodes {
                return Ok(Person::new(Arc::clone(&person.granted.sharing), asker, nodes));
            }
        }
        Ok(Person { changed: HashSet::new(), may_have_lost: false, ..person })
    }

    async fn sharing<S: SharingStore + ?Sized>(&self, store: &S) -> Result<Arc<Sharing>> {
        let _reading = self.reading_sharing.lock().await;
        let (known, mark) = self.known().sharing();
        if let Some(sharing) = known {
            return Ok(sharing);
        }
        let started = Instant::now();
        let sharing = Arc::new(store.sharing_state().await?.into_sharing());
        tracing::info!("access: read what is shared with whom in {}ms", started.elapsed().as_millis());
        self.known().keep_sharing(&sharing, mark);
        Ok(sharing)
    }

    fn known(&self) -> MutexGuard<'_, Known> {
        // Poisoned only if a thread panicked while holding it. Nothing in there is half-written then: maps are filled
        // entry by entry.
        self.known.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn reader_of(asker: &Asker) -> usize {
    let mut hasher = DefaultHasher::new();
    asker.hash(&mut hasher);
    hasher.finish() as usize % READERS
}

/// What the grants give of nodes to who has these links. (Without the classes.)
fn nodes_given(grants: &[Grant], links: &Links) -> GivenNodes {
    let given = grants.iter().filter(|grant| grant.level > AccessLevel::None);
    let without_link: HashSet<&str> = given.filter(|grant| !grant.is_by_link()).map(|grant| grant.row_id.as_str()).collect();
    let access = best_by_id(grants.iter().filter(|grant| without_link.contains(grant.row_id.as_str()) || links.open(&grant.row_id)));
    let by_link = access.keys().filter(|id| !without_link.contains(id.as_str())).cloned().collect();
    GivenNodes { access, by_link, ..Default::default() }
}

/// The nodes with the classes of what is under them, as those are now.
async fn with_classes<S: SharingStore + ?Sized>(store: &S, nodes: GivenNodes) -> Result<GivenNodes> {
    let (by_link, others): (Vec<String>, Vec<String>) = nodes.access.keys().cloned().partition(|id| nodes.by_link.contains(id));
    let (class_ids_by_link, class_ids) = tokio::try_join!(classes_under(store, &by_link), classes_under(store, &others))?;
    let only_by_link = &class_ids_by_link - &class_ids;
    Ok(GivenNodes { class_ids: &class_ids | &class_ids_by_link, class_ids_by_link: only_by_link, ..nodes })
}

async fn classes_under<S: SharingStore + ?Sized>(store: &S, node_ids: &[String]) -> Result<HashSet<String>> {
    if node_ids.is_empty() { Ok(HashSet::new()) } else { store.classes_under(node_ids).await }
}

/// The ids of the nodes in `places`: those that were looked up and everything above them.
fn everything_in(places: &Places) -> impl Iterator<Item = &String> {
    places.nodes.keys().chain(places.parents_of_new.keys())
}

// ── What is known ─────────────────────────────────────────────────────────────

/// What one person was given, as it was read.
#[derive(Clone)]
struct Person {
    granted: Arc<Granted>,
    nodes: GivenNodes,
    /// Nodes that changed since.
    changed: HashSet<String>,
    /// One of those was under a node of theirs before it changed, or it is not known whether it was.
    may_have_lost: bool,
}

impl Person {
    fn new(sharing: Arc<Sharing>, (principals, links): &Asker, nodes: GivenNodes) -> Self {
        let granted = Arc::new(Granted::new(sharing, principals, links, nodes.clone()));
        Self { granted, nodes, changed: HashSet::new(), may_have_lost: false }
    }
}

enum KnownNode {
    Stored(NodePlace),
    /// There is no such node, but these name it as a child already.
    NotYet { parent_ids: Vec<String> },
}

#[derive(Default)]
struct Known {
    sharing: Option<Arc<Sharing>>,
    people: HashMap<Asker, Person>,
    nodes: HashMap<String, KnownNode>,
    /// The classes and tables of each column (None: there is no such column).
    column_owners: HashMap<String, Option<Vec<String>>>,
    forgotten: Forgotten,
    since: Option<Instant>,
}

impl Known {
    fn granted_to(&self, asker: &Asker) -> Option<Arc<Granted>> {
        self.people.get(asker).filter(|person| person.changed.is_empty()).map(|person| Arc::clone(&person.granted))
    }

    fn person(&self, asker: &Asker) -> (Option<Person>, Mark) {
        (self.people.get(asker).cloned(), self.forgotten.mark())
    }

    fn sharing(&self) -> (Option<Arc<Sharing>>, Mark) {
        (self.sharing.clone(), self.forgotten.mark())
    }

    /// The places asked for as far as they are known, and what is not.
    fn places(&self, asked: &Asked) -> (Places, Asked, Mark) {
        let mut places = Places::default();
        let mut missing = Asked { new_class_ids: asked.new_class_ids.clone(), ..Default::default() };
        let mut to_look_up: Vec<String> = asked.all_node_ids().cloned().collect();
        for column_id in &asked.column_ids {
            match self.column_owners.get(column_id) {
                Some(Some(owner_ids)) => {
                    // They are classes, and those are nodes too.
                    to_look_up.extend(owner_ids.iter().filter(|id| *id != TABLES_REGISTRY).cloned());
                    places.column_owners.insert(column_id.clone(), owner_ids.clone());
                }
                Some(None) => {}
                None => missing.column_ids.push(column_id.clone()),
            }
        }
        let mut looked_up = HashSet::new();
        while let Some(node_id) = to_look_up.pop() {
            if !looked_up.insert(node_id.clone()) {
                continue;
            }
            match self.nodes.get(&node_id) {
                Some(KnownNode::Stored(place)) => {
                    to_look_up.extend(place.parent_ids.iter().cloned());
                    places.nodes.insert(node_id, place.clone());
                }
                Some(KnownNode::NotYet { parent_ids }) if parent_ids.is_empty() => {}
                Some(KnownNode::NotYet { parent_ids }) => {
                    to_look_up.extend(parent_ids.iter().cloned());
                    places.parents_of_new.insert(node_id, parent_ids.clone());
                }
                None if asked.new_node_ids.contains(&node_id) => missing.new_node_ids.push(node_id),
                None => missing.node_ids.push(node_id),
            }
        }
        missing.node_ids.sort();
        missing.new_node_ids.sort();
        (places, missing, self.forgotten.mark())
    }

    // ── Keeping what was read ─────────────────────────────────────────────────

    fn keep_sharing(&mut self, sharing: &Arc<Sharing>, mark: Mark) {
        if self.forgotten.since(mark).is_some() {
            self.sharing = Some(Arc::clone(sharing));
            self.since.get_or_insert_with(Instant::now);
        }
    }

    /// Whether it could be kept: not when what it is told from changed while it was read.
    fn keep_person(&mut self, asker: Asker, person: Person, mark: Mark) -> bool {
        let Some(changed) = self.forgotten.since(mark) else { return false };
        if self.people.len() >= MOST_PEOPLE {
            self.people.clear();
        }
        let changed = if person.granted.nodes.is_empty() { HashSet::new() } else { changed };
        let may_have_lost = !changed.is_empty();
        self.people.insert(asker, Person { changed, may_have_lost, ..person });
        self.since.get_or_insert_with(Instant::now);
        true
    }

    /// Everything asked for, now that `answer` told what was `missing` (None: something of it changed meanwhile).
    fn keep_places(&mut self, asked: &Asked, missing: &Asked, answer: Places, mark: Mark) -> Option<Places> {
        let changed = self.forgotten.since(mark)?;
        if missing.all_node_ids().chain(everything_in(&answer)).any(|id| changed.contains(id)) {
            return None;
        }
        if self.nodes.len() + answer.nodes.len() > MOST_NODES {
            self.nodes.clear();
        }
        for node_id in missing.all_node_ids() {
            self.nodes.insert(node_id.clone(), KnownNode::NotYet { parent_ids: Vec::new() });
        }
        for column_id in &missing.column_ids {
            self.column_owners.insert(column_id.clone(), None);
        }
        let not_yet = answer.parents_of_new.into_iter().map(|(id, parent_ids)| (id, KnownNode::NotYet { parent_ids }));
        self.nodes.extend(not_yet);
        self.nodes.extend(answer.nodes.into_iter().map(|(id, place)| (id, KnownNode::Stored(place))));
        self.column_owners.extend(answer.column_owners.into_iter().map(|(id, owner_ids)| (id, Some(owner_ids))));
        self.since.get_or_insert_with(Instant::now);

        // Whether something is used as a class is not remembered.
        let (places, missing, _) = self.places(&Asked { new_class_ids: Vec::new(), ..asked.clone() });
        missing.is_empty().then_some(Places { used_class_ids: answer.used_class_ids, ..places })
    }

    // ── Forgetting ────────────────────────────────────────────────────────────

    fn forget(&mut self, change: AccessChange) {
        match change {
            AccessChange::Nothing => {}
            AccessChange::Nodes(node_ids) if node_ids.iter().any(|id| self.may_be_class(id)) => self.forget_everything(),
            AccessChange::Nodes(node_ids) => self.forget_nodes(node_ids),
            AccessChange::Grant { row_id, .. } if self.may_be_class(&row_id) => self.forget_sharing(),
            AccessChange::Grant { principal, .. } => self.forget_person(&principal),
            AccessChange::Columns => {
                self.column_owners.clear();
                self.forgotten.much();
            }
            AccessChange::Tables => self.forget_sharing(),
            AccessChange::Everything => self.forget_everything(),
        }
    }

    fn may_be_class(&self, id: &str) -> bool {
        self.sharing.as_ref().is_none_or(|sharing| sharing.is_class(id))
    }

    fn forget_nodes(&mut self, node_ids: Vec<String>) {
        let (were, unknown, _) = self.places(&Asked { node_ids: node_ids.clone(), ..Default::default() });
        let were: HashSet<&String> = everything_in(&were).collect();
        for person in self.people.values_mut().filter(|person| !person.granted.nodes.is_empty()) {
            let was_theirs = !unknown.node_ids.is_empty() || were.iter().any(|id| person.granted.nodes.contains_key(*id));
            person.may_have_lost |= was_theirs;
            person.changed.extend(node_ids.iter().cloned());
        }
        for node_id in &node_ids {
            self.nodes.remove(node_id);
        }
        self.forgotten.nodes(node_ids);
    }

    fn forget_person(&mut self, principal: &String) {
        self.people.retain(|(principals, _), _| !principals.contains(principal));
        self.forgotten.much();
    }

    fn forget_sharing(&mut self) {
        self.sharing = None;
        self.people.clear();
        self.forgotten.much();
    }

    fn forget_everything(&mut self) {
        self.nodes.clear();
        self.column_owners.clear();
        self.since = None;
        self.forget_sharing();
    }

    fn forget_if_older_than(&mut self, age: Duration) {
        if self.since.is_some_and(|since| since.elapsed() >= age) {
            self.forget_everything();
        }
    }
}

// ── What changed while something was read ─────────────────────────────────────

/// Nodes noted as changed; an answer that took longer than so many changes is read again.
const NOTED_CHANGES: usize = 10_000;

/// A moment, to ask later what changed since.
#[derive(Clone, Copy, PartialEq, PartialOrd)]
struct Mark(u64);

/// What was forgotten lately: an answer that was being read meanwhile may be out of date already.
#[derive(Default)]
struct Forgotten {
    /// So many changes there were.
    count: u64,
    /// The nodes of the latest of them.
    latest_nodes: VecDeque<String>,
    /// More than single nodes changed then.
    much_at: u64,
}

impl Forgotten {
    fn mark(&self) -> Mark {
        Mark(self.count)
    }

    fn nodes(&mut self, node_ids: Vec<String>) {
        self.count += node_ids.len() as u64;
        self.latest_nodes.extend(node_ids);
        let too_many = self.latest_nodes.len().saturating_sub(NOTED_CHANGES);
        self.latest_nodes.drain(..too_many);
    }

    fn much(&mut self) {
        self.count += 1;
        self.much_at = self.count;
        self.latest_nodes.clear();
    }

    /// The nodes that changed since (None: more did).
    fn since(&self, mark: Mark) -> Option<HashSet<String>> {
        let changes = (self.count - mark.0) as usize;
        if mark.0 < self.much_at || changes > self.latest_nodes.len() {
            return None;
        }
        Some(self.latest_nodes.iter().rev().take(changes).cloned().collect())
    }
}
