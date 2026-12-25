//! What happened, and who hears of it: every event goes out with its audience, and each listener is told what they
//! may see of it.

use std::sync::Arc;

use tokio::sync::broadcast;

use super::events::{remark_event, store_error_event};
use crate::access::{AccessLevel, Accesses, Granted, Places, COLUMNS_SCOPE};
use crate::permissions::{is_told_of_grant, manages, readable_remark, subjects_of_remark, without_people, Subject};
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
                let access = subject.access(&Accesses::new(hearer.granted, places)).level();
                return (access >= *level).then(|| as_told_with(access, &self.event));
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

/// Who made a row is told only to those who may edit it.
fn as_told_with(access: AccessLevel, event: &ServerEvent) -> ServerEvent {
    let mut event = event.clone();
    if let (Some(Payload::RowCreated(created)), true) = (&mut event.payload, access < AccessLevel::Edit) {
        // Not readable as JSON: told without the row, which the page then reads by itself.
        let mut row = serde_json::from_str(&created.row_json).unwrap_or(serde_json::Value::Null);
        without_people(&mut row);
        created.row_json = row.to_string();
    }
    event
}

/// What an event is about, and the access it takes to hear of it. Remarks and grants have rules of their own.
fn subject_of(payload: &Payload) -> Option<(Subject, AccessLevel)> {
    use AccessLevel::{Comment, View};
    Some(match payload {
        Payload::Flag(event) => (Subject::of_flag(&event.data.as_ref()?.key), View),
        Payload::CustomCol(event) => (Subject::Column(event.data.as_ref()?.id.clone()), View),
        Payload::RowClass(event) => (Subject::Class(event.data.as_ref()?.id.clone()), View),
        Payload::ManyToMany(event) => (subject_of_list(event.data.as_ref()?), View),
        Payload::CellValue(event) => (Subject::of_row(&event.table_id, &event.row_id), View),
        Payload::MatrixCell(event) => (Subject::of_row(&event.table_id, &event.row_id), View),
        Payload::RowCreated(event) => (Subject::of_row(&event.table_id, &event.row_id), View),
        Payload::RowDeleted(event) => (Subject::of_row(&event.table_id, &event.row_id), View),
        Payload::Presence(presence) => (Subject::of_row(&presence.table_id, &presence.row_id), Comment),
        _ => return None,
    })
}

/// Columns are listed under a group of columns, or under the class or table they belong to.
fn subject_of_list(list: &ManyToManyValue) -> Subject {
    match list.table_id.as_str() {
        COLUMNS_SCOPE => Subject::ColumnParent(list.row_id.clone()),
        table_id => Subject::of_row(table_id, &list.row_id),
    }
}

/// Everything these events are about: what has to be looked up to tell who hears of them.
pub(super) fn subjects_of_events(events: &[ServerEvent]) -> Vec<Subject> {
    let subjects = |event: &ServerEvent| match event.payload.as_ref() {
        Some(Payload::Remark(RemarkEvent { data: Some(remark), .. })) => subjects_of_remark(remark),
        Some(Payload::NodeGrant(grant)) => vec![Subject::of_grant(&grant.table_id, &grant.row_id)],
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
