//! The operations this device has seen, kept on it for good: its own from when the server accepts them (until then
//! they are in the queue), others' as they arrive. So a history opens at once, for anything, also offline.
//!
//! An operation goes in here first and out of the queue second: after a crash in between it is sent again, which
//! changes nothing, and kept again under the same id. It is here once and never missing.
//!
//! All users of this browser share the one store, as they share nodes: an operation is in it once, with the users the
//! server has shown it to (`seen_by`), and only they are shown it here. A private note's text follows the same rule as
//! on the server (`history::redacted`).

use std::cell::RefCell;
use std::rc::Rc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use structable_logger as logger;

use crate::device_store::{Database, DeviceStore, BY_NODE, BY_TIME, NODES, OPERATIONS};
use crate::history::{is_redacted, redacted, HistoryEntry, HistoryQuery, HistoryScope, UsedNode, UsesQuery};
use crate::within;

/// Some browsers never answer (e.g. web views in apps): sending the changes that wait must not hang on this.
const DEADLINE_MS: u32 = 5_000;
/// Operations written in one go: few enough for a slow device to be done well before the deadline.
const WRITTEN_AT_ONCE: usize = 100;
/// Uses of nodes read in one go, and how many times at most: someone typing long in one cell uses one node all the while.
const USES_READ_AT_ONCE: usize = 200;
const USES_READS: usize = 10;
/// After a failure the storage is left alone this long: trying at every change would delay each by the deadline.
const TRY_AGAIN_MS: f64 = 60_000.0;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    MadeHere,
    #[default]
    Received,
}

/// An operation as logged, and how this device came to have it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct KeptOperation {
    #[serde(flatten)]
    pub entry: HistoryEntry,
    #[serde(default)]
    pub who_email: Option<String>,
    #[serde(default)]
    pub origin: Origin,
    /// When the user made it, by the device's clock (see hlc.rs); None: not told.
    #[serde(default)]
    pub hlc: Option<String>,
    /// Milliseconds since Unix epoch.
    #[serde(default)]
    pub when_received: u64,
    /// Ids of the users who made it or were shown it by the server (`SIGNED_OUT`: someone not signed in, so anyone may).
    #[serde(default)]
    pub seen_by: Vec<String>,
}

/// Stands for a reader who is not signed in.
const SIGNED_OUT: &str = "signed_out";

fn reader_name(user_id: Option<&str>) -> &str {
    user_id.unwrap_or(SIGNED_OUT)
}

impl KeptOperation {
    /// An operation made in this browser by who is signed in.
    pub fn made_here(entry: HistoryEntry, hlc: &str, now: u64) -> Self {
        let seen_by = vec![reader_name(entry.who.as_deref()).to_string()];
        Self { entry, who_email: None, origin: Origin::MadeHere, hlc: Some(hlc.to_string()), when_received: now, seen_by }
    }

    fn is_for(&self, reader: Option<&str>) -> bool {
        self.seen_by.iter().any(|name| name == SIGNED_OUT || Some(name.as_str()) == reader)
    }

    /// Without `reader`, who may not see it any more; None: there is nobody left to keep it for. What anyone may see they
    /// could see too, so it is not that any more either.
    fn closed_to(self, reader: Option<&str>) -> Option<Self> {
        let is_closed = |name: &String| name == SIGNED_OUT || name == reader_name(reader);
        let seen_by: Vec<String> = self.seen_by.iter().filter(|name| !is_closed(name)).cloned().collect();
        (!seen_by.is_empty()).then_some(Self { seen_by, ..self })
    }

    /// As `reader` may see it.
    fn shown_to(self, reader: Option<&str>) -> Self {
        Self { entry: redacted(self.entry, reader), ..self }
    }

    fn id(&self) -> &str {
        &self.entry.id
    }

    /// The one operation from the two copies of it that met: what the server logged counts (its time, who it was made
    /// as), how it came to this device stays.
    fn merged(stored: Option<Self>, arrived: &Self) -> Self {
        let Some(stored) = stored else { return arrived.clone() };
        let (logged, other) = if arrived.origin == Origin::Received { (arrived, &stored) } else { (&stored, arrived) };
        let made_here = [&stored, arrived].into_iter().any(|copy| copy.origin == Origin::MadeHere);
        let mut entry = logged.entry.clone();
        // The other copy was read by someone allowed to see the note's text: it is not lost to them.
        if is_redacted(&entry) {
            entry.payload = other.entry.payload.clone();
        }
        let mut seen_by = stored.seen_by.clone();
        seen_by.extend(arrived.seen_by.iter().filter(|name| !stored.seen_by.contains(name)).cloned());
        Self {
            entry,
            seen_by,
            who_email: logged.who_email.clone().or_else(|| other.who_email.clone()),
            origin: if made_here { Origin::MadeHere } else { Origin::Received },
            hlc: logged.hlc.clone().or_else(|| other.hlc.clone()),
            when_received: stored.when_received,
        }
    }
}

/// A node as the server last named it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct KeptNode {
    id: String,
    #[serde(flatten)]
    summary: serde_json::Map<String, Value>,
}

/// One page of a history, as the server answers it (`GET /history`) and as this device does.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Page {
    /// Newest first.
    entries: Vec<KeptOperation>,
    /// The nodes they touch, by id.
    nodes: serde_json::Map<String, Value>,
    /// `before` of the next (older) page; None: this is the oldest.
    next_before: Option<String>,
}

/// A node used lately, with what this device knows of it (its name, its classes), if anything.
#[derive(Debug, Serialize)]
pub struct KnownUse {
    #[serde(flatten)]
    used: UsedNode,
    #[serde(flatten)]
    summary: serde_json::Map<String, Value>,
}

/// The database, opened when first needed.
#[derive(Default)]
enum Opening {
    #[default]
    NotOpened,
    Open(Rc<DeviceStore>),
    /// It could not be opened, or stopped answering, at this time (milliseconds since Unix epoch).
    Failed { at: f64 },
}

/// The operations kept on this device.
#[derive(Clone, Default)]
pub struct KeptOperations(Rc<RefCell<Opening>>);

impl KeptOperations {
    /// An error: why there is no store.
    async fn store(&self) -> Result<Rc<DeviceStore>, String> {
        match &*self.0.borrow() {
            Opening::Open(store) => return Ok(Rc::clone(store)),
            Opening::Failed { at } if js_sys::Date::now() - at < TRY_AGAIN_MS => {
                return Err("the browser's storage did not answer a moment ago".into());
            }
            Opening::Failed { .. } | Opening::NotOpened => {}
        }
        let store = DeviceStore::open(Database::Operations).await.map(Rc::new);
        *self.0.borrow_mut() = match &store {
            Ok(store) => Opening::Open(Rc::clone(store)),
            Err(_) => Opening::Failed { at: js_sys::Date::now() },
        };
        store
    }

    /// Keeps these operations (those already here are brought up to date).
    pub async fn keep(&self, operations: &[KeptOperation]) -> Result<(), String> {
        let store = self.store().await?;
        for batch in operations.chunks(WRITTEN_AT_ONCE) {
            let storing = store.merge_all(OPERATIONS, batch, KeptOperation::id, KeptOperation::merged);
            within(DEADLINE_MS, "keep operations", storing).await.unwrap_or_else(|| {
                *self.0.borrow_mut() = Opening::Failed { at: js_sys::Date::now() };
                Err("the browser's storage does not answer".into())
            })?;
        }
        Ok(())
    }

    /// Keeps what a page of the server's history told `reader`.
    pub async fn keep_page(&self, page: Page, reader: Option<&str>, now: u64) -> Result<(), String> {
        let seen_by = vec![reader_name(reader).to_string()];
        let received: Vec<KeptOperation> = page
            .entries
            .into_iter()
            .map(|operation| KeptOperation { origin: Origin::Received, when_received: now, seen_by: seen_by.clone(), ..operation })
            .collect();
        self.keep(&received).await?;
        let nodes: Vec<KeptNode> = page
            .nodes
            .into_iter()
            .filter_map(|(id, summary)| Some(KeptNode { id, summary: summary.as_object()?.clone() }))
            .collect();
        self.store().await?.put_all(NODES, &nodes).await
    }

    /// One page of a history for `reader`, from what is kept here. Edits made elsewhere that never reached this device are not in it.
    pub async fn page(&self, query: &HistoryQuery, reader: Option<&str>) -> Result<Page, String> {
        let store = self.store().await?;
        let wanted = |operation: &KeptOperation| operation.is_for(reader) && query.matches(&operation.entry);
        let found = match query.scope() {
            HistoryScope::Cell { row_id, .. } | HistoryScope::Node(row_id) => {
                newest_page(query, store.load_indexed(OPERATIONS, BY_NODE, row_id).await?, wanted)
            }
            HistoryScope::Tables(_) | HistoryScope::Everything => {
                let limit = query.page_size() as usize;
                store.load_last(OPERATIONS, BY_TIME, query.before.as_deref(), limit, wanted).await?
            }
        };
        let entries: Vec<KeptOperation> = found.into_iter().map(|operation| operation.shown_to(reader)).collect();
        let nodes: Vec<KeptNode> = store.load_each(NODES, &touched_nodes(&entries)).await?;
        Ok(Page {
            next_before: next_before(query, &entries),
            nodes: nodes.into_iter().map(|node| (node.id, Value::Object(node.summary))).collect(),
            entries,
        })
    }

    /// The nodes used last, the latest first, from what is kept here and `waiting` (uses not sent yet).
    pub async fn recently_used(&self, query: &UsesQuery, waiting: Vec<UsedNode>, reader: Option<&str>) -> Result<Vec<KnownUse>, String> {
        let store = self.store().await?;
        let wanted = |operation: &KeptOperation| operation.is_for(reader) && query.use_in(&operation.entry).is_some();
        let mut uses = waiting;
        let mut before: Option<String> = None;
        for _ in 0..USES_READS {
            let read = store.load_last(OPERATIONS, BY_TIME, before.as_deref(), USES_READ_AT_ONCE, wanted).await?;
            uses.extend(read.iter().filter_map(|operation| query.use_in(&operation.entry)));
            if read.len() < USES_READ_AT_ONCE || query.latest(uses.iter().cloned()).len() >= query.limit {
                break;
            }
            before = read.last().map(|operation| operation.entry.when.clone());
        }
        let used = query.latest(uses);
        let ids: Vec<String> = used.iter().map(|node| node.row_id.clone()).collect();
        let known: Vec<KeptNode> = store.load_each(NODES, &ids).await?;
        Ok(used.into_iter().map(|used| KnownUse { summary: summary_of(&known, &used.row_id), used }).collect())
    }

    /// `reader` may not open a table any more: what others did in it is not kept for them, nor how its nodes were called.
    /// What they did there themselves stays theirs.
    pub async fn forget_table(&self, table_id: &str, reader: Option<&str>) -> Result<(), String> {
        let store = self.store().await?;
        let kept: Vec<KeptOperation> = store.load_all(OPERATIONS).await?;
        let of_table: Vec<KeptOperation> =
            kept.into_iter().filter(|operation| operation.entry.table_id.as_deref() == Some(table_id) && operation.is_for(reader)).collect();
        let is_own = |operation: &KeptOperation| reader.is_some() && operation.entry.who.as_deref() == reader;
        let others: Vec<String> = of_table.iter().filter(|operation| !is_own(operation)).map(|operation| operation.id().to_owned()).collect();
        store.revise_all(OPERATIONS, &others, |operation: KeptOperation| operation.closed_to(reader)).await?;
        store.revise_all(NODES, &touched_nodes(&of_table), |_: KeptNode| None).await
    }

    /// Forgets everything kept (after the whole database was emptied).
    pub async fn clear(&self) -> Result<(), String> {
        let store = self.store().await?;
        store.clear(OPERATIONS).await?;
        store.clear(NODES).await
    }
}

/// The query's page of the wanted `operations` (in any order).
fn newest_page(query: &HistoryQuery, operations: Vec<KeptOperation>, wanted: impl Fn(&KeptOperation) -> bool) -> Vec<KeptOperation> {
    let mut matching: Vec<KeptOperation> = operations.into_iter().filter(wanted).collect();
    matching.sort_by(|a, b| (&b.entry.when, &b.entry.id).cmp(&(&a.entry.when, &a.entry.id)));
    matching.truncate(query.page_size() as usize);
    matching
}

fn summary_of(known: &[KeptNode], id: &str) -> serde_json::Map<String, Value> {
    known.iter().find(|node| node.id == id).map(|node| node.summary.clone()).unwrap_or_default()
}

fn next_before(query: &HistoryQuery, page: &[KeptOperation]) -> Option<String> {
    (page.len() as i64 >= query.page_size()).then(|| page.last().map(|operation| operation.entry.when.clone())).flatten()
}

fn touched_nodes(operations: &[KeptOperation]) -> Vec<String> {
    let mut ids: Vec<String> = operations.iter().flat_map(|operation| operation.entry.node_ids.iter().cloned()).collect();
    ids.sort();
    ids.dedup();
    ids
}

/// Keeps an operation the server accepted. The change itself is safe there, so a failure never stops the sending: it
/// is logged, and answered, so that the user can be told once.
pub async fn keep_sent(operations: &KeptOperations, operation: KeptOperation) -> Result<(), String> {
    let id = operation.entry.id.clone();
    if id.is_empty() {
        logger::warn("sync_core", "an operation without an id was sent: not kept on this device");
        return Ok(());
    }
    operations.keep(&[operation]).await.inspect_err(|error| {
        logger::error("sync_core", &format!("could not keep a sent operation on this device: operation_id={id} error={error}"));
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn entry(second: u32, who: Option<&str>) -> HistoryEntry {
        HistoryEntry {
            id: format!("e{second}"),
            op: "row.patch".into(),
            when: format!("2026-12-17T10:00:{second:02}.000000Z"),
            who: who.map(str::to_owned),
            row_id: Some("n1".into()),
            node_ids: vec!["n1".into(), "n2".into()],
            ..Default::default()
        }
    }

    fn received(second: u32, who: Option<&str>) -> KeptOperation {
        KeptOperation { entry: entry(second, who), who_email: Some("ana@example.com".into()), when_received: 9, ..Default::default() }
    }

    #[test]
    fn the_server_s_copy_counts_whichever_came_first() {
        let own = KeptOperation::made_here(entry(1, None), "clock", 5);
        let logged = received(1, Some("ana"));
        let after = KeptOperation::merged(Some(own.clone()), &logged);
        assert_eq!((after.entry.who.as_deref(), after.who_email.as_deref()), (Some("ana"), Some("ana@example.com")));
        assert_eq!((after.origin, after.hlc.as_deref(), after.when_received), (Origin::MadeHere, Some("clock"), 5));
        // Sent a second time after a crash: the server's answer is not replaced by this device's own idea of it.
        assert_eq!(KeptOperation::merged(Some(after.clone()), &received(1, Some("ana"))), after);
        let before = KeptOperation::merged(Some(logged), &own);
        assert_eq!((before.entry.who.as_deref(), before.origin, before.hlc.as_deref()), (Some("ana"), Origin::MadeHere, Some("clock")));
    }

    #[test]
    fn a_page_holds_the_newest_and_says_where_the_next_begins() {
        let query = HistoryQuery { row_id: Some("n1".into()), limit: 2, ..Default::default() };
        let page_of = |query: &HistoryQuery| {
            newest_page(query, vec![received(1, None), received(3, None), received(2, None)], |operation| query.matches(&operation.entry))
        };
        let page = page_of(&query);
        assert_eq!(page.iter().map(|operation| operation.id()).collect::<Vec<_>>(), ["e3", "e2"]);
        let before = next_before(&query, &page);
        assert_eq!(before.as_deref(), Some("2026-12-17T10:00:02.000000Z"));
        let older = page_of(&HistoryQuery { before, ..query.clone() });
        assert_eq!(older.len(), 1);
        assert_eq!(next_before(&query, &older), None);
        assert_eq!(touched_nodes(&page), ["n1", "n2"]);
    }

    #[test]
    fn users_of_one_browser_share_what_both_were_shown_and_nothing_else() {
        let shown_to = |user: &str| KeptOperation { seen_by: vec![user.into()], ..received(1, Some("ana")) };
        let of_ana = shown_to("ana");
        assert!(of_ana.is_for(Some("ana")) && !of_ana.is_for(Some("bo")) && !of_ana.is_for(None));
        let shared = KeptOperation::merged(Some(of_ana), &shown_to("bo"));
        assert_eq!(shared.seen_by, ["ana", "bo"], "kept once, for both");
        assert!(shown_to(SIGNED_OUT).is_for(Some("bo")), "what anyone may see");
    }

    #[test]
    fn what_is_closed_to_one_reader_stays_for_the_others() {
        let seen_by = |names: &[&str]| KeptOperation { seen_by: names.iter().map(|name| name.to_string()).collect(), ..Default::default() };
        let left = |operation: KeptOperation, reader: Option<&str>| operation.closed_to(reader).map(|left| left.seen_by);
        assert_eq!(left(seen_by(&["ana", "bo"]), Some("bo")), Some(vec!["ana".to_string()]));
        assert_eq!(left(seen_by(&["bo"]), Some("bo")), None, "nobody is left to keep it for");
        assert_eq!(left(seen_by(&["ana", SIGNED_OUT]), Some("bo")), Some(vec!["ana".to_string()]), "nor may just anyone see it");
        assert_eq!(left(seen_by(&[SIGNED_OUT]), None), None);
    }

    #[test]
    fn a_private_note_s_text_is_neither_shown_to_nor_lost_by_another_reader() {
        let note = |body: &str, reader: &str| KeptOperation {
            entry: HistoryEntry { op: "remark.upsert".into(), payload: json!({"body": body, "is_private": true}), ..entry(1, Some("ana")) },
            seen_by: vec![reader.into()],
            ..Default::default()
        };
        let both = KeptOperation::merged(Some(note("secret", "ana")), &note("(private)", "bo"));
        assert_eq!(both.clone().shown_to(Some("ana")).entry.payload["body"], "secret");
        assert_eq!(both.shown_to(Some("bo")).entry.payload["body"], "(private)");
    }

    #[test]
    fn a_use_is_written_with_the_name_known_here_or_without_one() {
        let used = |id: &str| UsedNode { row_id: id.into(), table_id: "t1".into(), when: "2026-12-22T10:00:00.000000Z".into(), deleted: false };
        let summary = json!({"full_name": "Milk", "classes": ["task"]}).as_object().unwrap().clone();
        let known = [KeptNode { id: "n1".into(), summary }];
        let written = |id: &str| serde_json::to_value(KnownUse { summary: summary_of(&known, id), used: used(id) }).unwrap();
        assert_eq!(written("n1"), json!({"row_id": "n1", "table_id": "t1", "when": "2026-12-22T10:00:00.000000Z", "full_name": "Milk", "classes": ["task"]}));
        assert_eq!(written("n2"), json!({"row_id": "n2", "table_id": "t1", "when": "2026-12-22T10:00:00.000000Z"}));
    }

    #[test]
    fn a_page_of_the_server_s_history_can_be_read() {
        let page: Page = serde_json::from_value(json!({
            "entries": [{
                "id": "e1", "op": "row.patch", "when": "2026-12-17T10:00:01.000000Z", "who": "ana", "who_email": "ana@example.com",
                "device_id": null, "table_id": "t1", "row_id": "n1", "column_id": "note", "node_ids": ["n1"], "payload": {"value": 5}
            }],
            "nodes": {"n1": {"full_name": "Milk", "classes": ["task"]}},
            "next_before": null
        }))
        .unwrap();
        assert_eq!(page.entries[0].entry.payload["value"], 5);
        assert_eq!(page.entries[0].who_email.as_deref(), Some("ana@example.com"));
        assert_eq!(page.nodes["n1"]["full_name"], "Milk");
    }
}
