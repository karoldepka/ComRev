//! What was done, as far as its reader may know of it: the edits of what they may edit, and their own. And the nodes they
//! used last.

use std::collections::{BTreeSet, HashMap};

use anyhow::Result;
use serde::Serialize;
use sync_model::access::{Access, AccessLevel, COLUMNS_SCOPE, TABLES_REGISTRY};
use sync_model::history::{redacted, HistoryEntry, HistoryQuery, UsesQuery};
use sync_model::permissions::{asked, may_read_edit, refusal_of, subjects_of_edit, Need, Subject};
use sync_model::service::refused;

use super::Reading;
use crate::store::{HistoryPage, NodeSummary, RecentNode};

/// Edits in one answer (more when the last page read for it has more).
const PAGE_SIZE: i64 = 100;
/// Pages looked through for one answer: many edits may be ones its reader may not know of.
const MOST_PAGES_READ: usize = 5;

/// Which edits someone asks for: those of a table, of one row of it, or (with a column too) of one cell; without a table
/// those everywhere.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HistoryOf {
    pub table_id: Option<String>,
    pub row_id: Option<String>,
    pub column_id: Option<String>,
    /// Only this person's.
    pub who: Option<String>,
    /// Only older ones than this time (`History::next_before`).
    pub before: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ReadEdit {
    #[serde(flatten)]
    pub entry: HistoryEntry,
    pub who_email: Option<String>,
}

#[derive(Debug, Default, Serialize)]
pub struct History {
    pub entries: Vec<ReadEdit>,
    /// The nodes the entries touch, as they are now. (Of those the reader may not see they have only the id.)
    pub nodes: HashMap<String, NodeSummary>,
    /// Pass it as `before` for older edits; None: there are none.
    pub next_before: Option<String>,
}

impl Reading {
    /// The edits asked for, newest first.
    pub async fn history(&self, of: HistoryOf) -> Result<History> {
        // Their own edits they may read whatever they have access to now.
        let only_own = self.person.is_some() && of.who == self.person;
        let table_ids = match &of.table_id {
            _ if only_own && of.table_id.is_none() => None,
            None => Some(self.table_ids_they_edit()),
            Some(table_id) => {
                if !only_own {
                    self.needs_to_edit(table_id, of.row_id.as_deref()).await?;
                }
                Some(vec![table_id.clone()])
            }
        };
        let column_id = of.row_id.as_ref().and(of.column_id);
        self.read_edits(HistoryQuery { table_ids, row_id: of.row_id, column_id, who: of.who, before: of.before, limit: PAGE_SIZE }).await
    }

    /// Refuses whoever may not edit this table, or this row of it.
    pub async fn needs_to_edit(&self, table_id: &str, row_id: Option<&str>) -> Result<()> {
        let subject = row_id.map_or_else(|| Subject::Table(table_id.to_string()), |row_id| Subject::of_row(table_id, row_id));
        let needs = [Need::Level(subject, AccessLevel::Edit)];
        let places = self.store.places(&asked(&needs, &[])).await?;
        match refusal_of(&needs, &self.accesses(&places), self.person.is_some()) {
            Some(reason) => Err(refused(reason)),
            None => Ok(()),
        }
    }

    /// The tables they may edit, those with a node they may edit, and where tables and columns themselves are set up.
    fn table_ids_they_edit(&self) -> Vec<String> {
        let edits = |access: &Access| access.level() >= AccessLevel::Edit;
        let granted = &self.granted;
        let whole = granted.tables.iter().filter(|(_, table)| edits(&table.access)).map(|(table_id, _)| table_id.as_str());
        let in_part = granted.tables_of_nodes.iter().filter(|_| granted.nodes.values().any(edits)).map(String::as_str);
        let registries = [TABLES_REGISTRY, COLUMNS_SCOPE].into_iter().filter(|_| granted.has_somewhere(AccessLevel::Edit));
        let table_ids: BTreeSet<&str> = whole.chain(in_part).chain(registries).collect();
        table_ids.into_iter().map(str::to_string).collect()
    }

    async fn read_edits(&self, mut query: HistoryQuery) -> Result<History> {
        let mut history = History::default();
        for _ in 0..MOST_PAGES_READ {
            let page = self.store.edit_history(&query).await?;
            history.next_before = query.next_before(&page.entries);
            self.add_readable(&mut history, page).await?;
            if history.entries.len() as i64 >= PAGE_SIZE || history.next_before.is_none() {
                break;
            }
            query.before = history.next_before.clone();
        }
        self.add_emails(&mut history).await?;
        Ok(history)
    }

    async fn add_readable(&self, history: &mut History, page: HistoryPage) -> Result<()> {
        let touched = page.nodes.keys().map(|node_id| Subject::Row(node_id.clone()));
        let subjects: Vec<Subject> = page.entries.iter().flat_map(subjects_of_edit).chain(touched).collect();
        let places = self.places(&subjects).await?;
        let accesses = self.accesses(&places);
        let person = self.person.as_deref();
        let readable = page.entries.into_iter().filter(|entry| may_read_edit(entry, person, &self.principals, &accesses));
        history.entries.extend(readable.map(|entry| ReadEdit { entry: redacted(entry, person), who_email: None }));
        history.nodes.extend(page.nodes.into_iter().filter(|(node_id, _)| accesses.row(node_id).level() >= AccessLevel::View));
        Ok(())
    }

    async fn add_emails(&self, history: &mut History) -> Result<()> {
        let who: BTreeSet<String> = history.entries.iter().filter_map(|edit| edit.entry.who.clone()).collect();
        let emails = self.store.user_emails(&who.into_iter().collect::<Vec<_>>()).await?;
        for edit in &mut history.entries {
            edit.who_email = edit.entry.who.as_ref().and_then(|user_id| emails.get(user_id).cloned());
        }
        Ok(())
    }

    /// The nodes they opened or edited last, the latest first: those they may still see. Signed out, one list is
    /// everyone's: it tells what others looked at only to who may edit it.
    pub async fn recently_used(&self, table_id: Option<String>, limit: usize) -> Result<Vec<RecentNode>> {
        let used = self.store.recently_used(&UsesQuery { who: self.person.clone(), table_id, limit }).await?;
        let level = if self.person.is_some() { AccessLevel::View } else { AccessLevel::Edit };
        self.with_level(used, level, |node| Subject::Node(node.used.row_id.clone())).await
    }
}
