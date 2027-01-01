//! What happened, and who hears of it: every event goes out with its audience, and each listener is told what they
//! may see of it.

use std::sync::Arc;

use tokio::sync::broadcast;

use super::events::{remark_event, store_error_event};
use crate::access::{AccessLevel, Accesses, Granted, Places, COLUMNS_SCOPE, COMMON_CLASSES, TABLES_REGISTRY};
use crate::conflict::VALUE_NOTE_SUFFIX;
use crate::permissions::{column_readable, is_told_of_grant, manages, readable_remark, subjects_of_remark, without_people, Subject, GOOGLE_SHEET_FIELD};
use crate::proto::{server_event::Payload, *};

/// How many events a listener may be behind before it has to read everything again.
const WAITING_EVENTS: usize = 512;

/// Tells the pages what happened. Its clones speak to the same listeners.
#[derive(Clone)]
pub struct Announcer {
    sender: broadcast::Sender<Arc<Announced>>,
}

impl Default for Announcer {
    fn default() -> Self {
        Self { sender: broadcast::channel(WAITING_EVENTS).0 }
    }
}

impl Announcer {
    pub fn announce(&self, event: ServerEvent, audience: Audience) {
        // Nobody listening is no failure.
        let _ = self.sender.send(Arc::new(Announced { event, audience }));
    }

    /// A problem of the server's own, for those who may do something with the data.
    pub fn announce_store_error(&self, method: &str, message: impl Into<String>) {
        self.announce(store_error_event(method, message), Audience::Editors);
    }

    /// The same about one table, for those who may edit it.
    pub fn announce_problem_of_table(&self, table_id: &str, method: &str, message: impl Into<String>) {
        let subject = Subject::Table(table_id.to_string());
        self.announce(store_error_event(method, message), Audience::With { subject, level: AccessLevel::Edit, places: Arc::default() });
    }

    pub fn listen(&self) -> broadcast::Receiver<Arc<Announced>> {
        self.sender.subscribe()
    }
}

/// An event on its way to the pages.
#[derive(Debug)]
pub struct Announced {
    pub event: ServerEvent,
    pub audience: Audience,
}

#[derive(Debug)]
pub enum Audience {
    Everyone,
    /// Whoever may edit something, whatever it is.
    Editors,
    /// One person, wherever they are signed in (None: everyone signed out).
    Person(Option<String>),
    /// Whoever sees something of this table.
    SeesTable(String),
    /// Whoever has this access to what it is about.
    With { subject: Subject, level: AccessLevel, places: Arc<Places> },
    /// Whoever may read the remark, or could before.
    Remark { before: Option<Remark>, places: Arc<Places> },
    /// Whoever manages who has access to it, who gave the grant, and whose it is.
    Grant { subject: Subject, principal: String, given_by: Option<String>, places: Arc<Places> },
}

/// Someone a page is open for, with what they were given.
pub struct Hearer<'a> {
    pub person: Option<&'a str>,
    pub principals: &'a [String],
    pub granted: &'a Granted,
}

impl Announced {
    /// The event as `hearer` is told it (None: not at all).
    pub fn told_to(&self, hearer: &Hearer) -> Option<ServerEvent> {
        let hears = match &self.audience {
            Audience::Everyone => true,
            Audience::Editors => hearer.granted.has_somewhere(AccessLevel::Edit),
            Audience::Person(person) => person.as_deref() == hearer.person,
            Audience::SeesTable(table_id) => hearer.granted.sees_table(table_id),
            Audience::With { subject, level, places } => {
                let accesses = Accesses::new(hearer.granted, places);
                let access = subject.access(&accesses).level();
                return (access >= *level).then(|| as_told_with(access, &accesses, &self.event));
            }
            Audience::Remark { before, places } => return self.remark_told_to(hearer, before.as_ref(), places),
            Audience::Grant { subject, principal, given_by, places } => {
                let manages = manages(subject, &Accesses::new(hearer.granted, places));
                is_told_of_grant(principal, given_by.as_deref(), hearer.person, hearer.principals, manages)
            }
        };
        hears.then(|| self.event.clone())
    }

    /// Who can't read a remark any more is told it is gone.
    fn remark_told_to(&self, hearer: &Hearer, before: Option<&Remark>, places: &Places) -> Option<ServerEvent> {
        let Some(Payload::Remark(RemarkEvent { kind, data: Some(now) })) = &self.event.payload else { return None };
        let accesses = Accesses::new(hearer.granted, places);
        let as_read = |remark: &Remark| readable_remark(remark.clone(), hearer.person, &accesses);
        let told = match (*kind == i32::from(EventKind::Upsert)).then(|| as_read(now)).flatten() {
            Some(remark) => remark_event(EventKind::Upsert, remark),
            None => {
                before.and_then(as_read)?;
                remark_event(EventKind::Delete, Remark { id: now.id.clone(), ..Default::default() })
            }
        };
        Some(ServerEvent { payload: told.payload, ..self.event.clone() })
    }
}

/// Who made a row is told only to those who may edit it, and a new row tells only the cells whose column its
/// hearer may read (and only the classes they may see): the same readable schema as a table answer
/// (docs/auth.md §4). A field nobody stored as a column stays: there is no column to tell it apart by.
fn as_told_with(access: AccessLevel, accesses: &Accesses, event: &ServerEvent) -> ServerEvent {
    let mut event = event.clone();
    if let Some(Payload::RowCreated(created)) = &mut event.payload {
        // Not readable as JSON: told without the row, which the page then reads by itself.
        let mut row = serde_json::from_str(&created.row_json).unwrap_or(serde_json::Value::Null);
        if access < AccessLevel::Edit {
            without_people(&mut row);
        }
        if created.table_id != TABLES_REGISTRY {
            without_unreadable_cells(&mut row, accesses);
        }
        created.row_json = row.to_string();
    }
    event
}

/// Takes out of a row the fields of columns its reader may not read (with what belongs to those cells), and the
/// classes they may not see. Only columns that are known here are taken out; `subjects_of_events` asks for them.
fn without_unreadable_cells(row: &mut serde_json::Value, accesses: &Accesses) {
    let Some(fields) = row.as_object_mut() else { return };
    let known_unreadable = |column_id: &str| {
        accesses.places().column_owners.contains_key(column_id) && !column_readable(column_id, accesses)
    };
    fields.retain(|field_id, _| {
        let column_id = [VALUE_NOTE_SUFFIX, "__formula", "__conflict"]
            .iter()
            .find_map(|suffix| field_id.strip_suffix(suffix))
            .unwrap_or(field_id);
        !known_unreadable(column_id)
    });
    for field_id in ["classes", "effective_classes"] {
        if let Some(classes) = fields.get_mut(field_id).and_then(serde_json::Value::as_array_mut) {
            classes.retain(|class| {
                class.as_str().is_some_and(|class_id| {
                    COMMON_CLASSES.contains(&class_id) || accesses.granted().class_access(class_id).level() >= AccessLevel::View
                })
            });
        }
    }
}

/// What an event is about, and the access it takes to hear of it. Remarks and grants have rules of their own.
fn subject_of(payload: &Payload) -> Option<(Subject, AccessLevel)> {
    use AccessLevel::{Comment, Edit, View};
    Some(match payload {
        Payload::Flag(event) => (Subject::of_flag(&event.data.as_ref()?.key), View),
        Payload::CustomCol(event) => (Subject::Column(event.data.as_ref()?.id.clone()), View),
        Payload::RowClass(event) => (Subject::Class(event.data.as_ref()?.id.clone()), View),
        Payload::ManyToMany(event) => (subject_of_list(event.data.as_ref()?), View),
        // (Nobody else is told where a table is kept besides here: `Reading::listed` leaves it out too.)
        Payload::CellValue(event) if event.table_id == TABLES_REGISTRY && event.col_id == GOOGLE_SHEET_FIELD => (Subject::Table(event.row_id.clone()), Edit),
        // A cell event is heard by who may read its row and its column.
        Payload::CellValue(event) => (Subject::of_cell(&event.table_id, &event.row_id, &event.col_id), View),
        Payload::MatrixCell(event) => (Subject::of_cell(&event.table_id, &event.row_id, &event.col_id), View),
        Payload::RowCreated(event) => (Subject::of_row(&event.table_id, &event.row_id), View),
        Payload::RowDeleted(event) => (Subject::of_row(&event.table_id, &event.row_id), View),
        Payload::Presence(presence) => (Subject::of_row(&presence.table_id, &presence.row_id), Comment),
        _ => return None,
    })
}

/// Columns are listed under a group of columns, or under the class or table they belong to. Any other list is a
/// cell of its row: its field is a column, and who may not read that column does not hear what is in the list.
fn subject_of_list(list: &ManyToManyValue) -> Subject {
    match list.table_id.as_str() {
        COLUMNS_SCOPE => Subject::ColumnParent(list.row_id.clone()),
        table_id => Subject::of_cell(table_id, &list.row_id, &list.field_id),
    }
}

/// Everything these events are about: what has to be looked up to tell who hears of them.
pub(super) fn subjects_of_events(events: &[ServerEvent]) -> Vec<Subject> {
    let subjects = |event: &ServerEvent| match event.payload.as_ref() {
        Some(Payload::Remark(RemarkEvent { data: Some(remark), .. })) => subjects_of_remark(remark),
        Some(Payload::NodeGrant(grant)) => vec![Subject::of_grant(&grant.table_id, &grant.row_id)],
        // A new row is told without the cells whose column its hearer may not read: ask where its fields belong.
        Some(Payload::RowCreated(created)) => {
            let row: serde_json::Value = serde_json::from_str(&created.row_json).unwrap_or_default();
            let columns = row.as_object().into_iter().flatten().map(|(field_id, _)| {
                let column_id = [VALUE_NOTE_SUFFIX, "__formula", "__conflict"]
                    .iter()
                    .find_map(|suffix| field_id.strip_suffix(suffix))
                    .unwrap_or(field_id);
                Subject::Column(column_id.to_string())
            });
            std::iter::once(Subject::of_row(&created.table_id, &created.row_id)).chain(columns).collect()
        }
        Some(payload) => subject_of(payload).into_iter().map(|(subject, _)| subject).collect(),
        None => vec![],
    };
    events.iter().flat_map(subjects).collect()
}

/// What tells the audiences of an operation's events.
pub(super) struct Circumstances<'a> {
    /// Who did it.
    pub person: Option<&'a str>,
    /// Where what it is about belongs, now and before.
    pub places: Arc<Places>,
    /// The remark it was about, as it was before.
    pub stored_remark: Option<&'a Remark>,
}

impl Circumstances<'_> {
    pub(super) fn audience_of(&self, event: &ServerEvent) -> Audience {
        let (person, places) = (self.person.map(str::to_string), Arc::clone(&self.places));
        match event.payload.as_ref() {
            Some(Payload::Remark(_)) => Audience::Remark { before: self.stored_remark.cloned(), places },
            Some(Payload::NodeGrant(grant)) => {
                let subject = Subject::of_grant(&grant.table_id, &grant.row_id);
                Audience::Grant { subject, principal: grant.principal.clone(), given_by: person, places }
            }
            // Hidden for themselves only.
            Some(Payload::HiddenRow(_) | Payload::HiddenCol(_)) => Audience::Person(person),
            Some(payload) => match subject_of(payload) {
                Some((subject, level)) => Audience::With { subject, level, places },
                None => Audience::Editors,
            },
            None => Audience::Editors,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::test_helpers::*;
    use serde_json::json;

    /// Bob may look at tasks; `secret` is a column of notes, which he may not read.
    fn bob_and_places() -> (Granted, Places) {
        let granted = granted(&[("tasks", table(AccessLevel::View, &["task"]))], &[]);
        let places = Places {
            nodes: places(&[("t1", &["task"], &[])]),
            column_owners: [("due", "task"), ("secret", "note")].map(|(id, owner)| (id.to_string(), texts(&[owner]))).into(),
            ..Default::default()
        };
        (granted, places)
    }

    #[test]
    fn a_new_row_is_told_without_the_cells_and_classes_its_hearer_may_not_read() {
        let (granted, places) = bob_and_places();
        let row = json!({ "id": "t1", "full_name": "Milk", "due": "soon", "secret": "hidden", "secret__value_note": "why",
                          "classes": ["task", "note"], "who_created": "ana" });
        let created = RowCreatedEvent { table_id: "tasks".into(), row_id: "t1".into(), row_json: row.to_string() };
        let event = ServerEvent { payload: Some(Payload::RowCreated(created)), ..Default::default() };
        let announced = Announced {
            event,
            audience: Audience::With { subject: Subject::Node("t1".into()), level: AccessLevel::View, places: Arc::new(places) },
        };
        let hearer = Hearer { person: Some("bob"), principals: &[], granted: &granted };
        let Some(Payload::RowCreated(told)) = announced.told_to(&hearer).unwrap().payload else { panic!("the row is told") };
        let told: serde_json::Value = serde_json::from_str(&told.row_json).unwrap();
        assert_eq!(told, json!({ "id": "t1", "full_name": "Milk", "due": "soon", "classes": ["task"] }));
    }

    #[test]
    fn a_cell_event_is_heard_only_by_who_may_read_its_column() {
        let (granted, places) = bob_and_places();
        let accesses = Accesses::new(&granted, &places);
        let heard = |col_id: &str| {
            let event = CellValueEvent { table_id: "tasks".into(), row_id: "t1".into(), col_id: col_id.into(), ..Default::default() };
            let (subject, level) = subject_of(&Payload::CellValue(event)).unwrap();
            subject.access(&accesses).level() >= level
        };
        assert!(heard("due") && heard("full_name") && !heard("secret"));
    }

    #[test]
    fn where_a_table_is_kept_is_told_to_its_editors() {
        let event = CellValueEvent { table_id: TABLES_REGISTRY.into(), row_id: "tasks".into(), col_id: GOOGLE_SHEET_FIELD.into(), ..Default::default() };
        let (subject, level) = subject_of(&Payload::CellValue(event)).unwrap();
        let hears = |level_had: AccessLevel| {
            let granted = granted(&[("tasks", table(level_had, &["task"]))], &[]);
            subject.access(&Accesses::new(&granted, &Places::default())).level() >= level
        };
        assert!(hears(AccessLevel::Edit) && !hears(AccessLevel::View));
    }
}
