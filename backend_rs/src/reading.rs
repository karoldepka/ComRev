//! What people get to read. Every list the app shows is read here (the store itself is out of a request's reach), for the
//! current actor, and only what they may see of it. Who may see what is decided by `sync_model::access` and
//! `sync_model::permissions`; what they have to know for it is looked up here.

mod history;
mod rows;
mod sharing;
mod tables;
#[cfg(test)]
pub mod tests;

use std::sync::Arc;

use anyhow::Result;
use sync_model::access::{principals_of, AccessLevel, Accesses, Granted, Links, Places, CLASS_OF_CLASSES, COMMON_CLASSES, TABLES_REGISTRY};
use sync_model::permissions::{asked, is_for_editors, readable_remark, subjects_of_remark, unknown_or_hidden, with_hint, Subject};
use sync_model::proto;
use sync_model::service::{actor_principals, current_actor, refused, shown_links};

use crate::custom_column::CustomColumn;
use crate::flag::CellFlag;
use crate::hidden::{Hidden, HiddenKind};
use crate::remark::Remark;
use crate::row_class::RowClass;
use crate::store::DataStore;

pub use history::{History, HistoryOf};
pub use sharing::{grants_up_from, WhoHasAccess};
pub use tables::{ListedTable, OpenedTable};

pub struct Reading {
    store: Arc<dyn DataStore>,
    /// Who reads (None: someone signed out).
    person: Option<String>,
    /// Everyone they count as.
    principals: Vec<String>,
    granted: Arc<Granted>,
}

impl Reading {
    /// For the current actor, with the links the request shows.
    pub async fn new(store: Arc<dyn DataStore>) -> Result<Self> {
        Self::of(store, &[]).await
    }

    /// The same, asked about these tables and nodes: naming them shows the link to them.
    pub async fn of(store: Arc<dyn DataStore>, ids: &[&str]) -> Result<Self> {
        let actor = current_actor();
        let principals = actor_principals(actor.as_ref());
        let granted = store.granted(&principals, &shown_links().and_to(ids.iter().copied())).await?;
        Ok(Self { store, person: actor.map(|actor| actor.user_id), principals, granted })
    }

    // ── Refusing ──────────────────────────────────────────────────────────────

    /// Refuses whoever has less than this level on anything at all.
    pub fn needs_somewhere(&self, level: AccessLevel) -> Result<()> {
        if self.granted.has_somewhere(level) {
            return Ok(());
        }
        Err(self.refusal(format!("this needs {level} access to a table or an item, and you have none")))
    }

    fn needs_to_see(&self, table_id: &str) -> Result<()> {
        if self.granted.sees_table(table_id) { Ok(()) } else { Err(self.unknown_or_hidden("table")) }
    }

    /// The same for what is not theirs to see and for what is not there: which of the two is not told.
    pub fn unknown_or_hidden(&self, noun: &str) -> anyhow::Error {
        self.refusal(unknown_or_hidden(noun))
    }

    fn refusal(&self, reason: String) -> anyhow::Error {
        refused(with_hint(reason, self.person.is_some()))
    }

    // ── Asking ────────────────────────────────────────────────────────────────

    /// Where these things belong: what `accesses` works from.
    async fn places(&self, subjects: &[Subject]) -> Result<Places> {
        self.store.places(&asked(&[], subjects)).await
    }

    fn accesses<'a>(&'a self, places: &'a Places) -> Accesses<'a> {
        Accesses::new(&self.granted, places)
    }

    /// Those of `things` whose reader has this level on what they are about.
    async fn with_level<Thing>(&self, things: Vec<Thing>, level: AccessLevel, subject_of: impl Fn(&Thing) -> Subject) -> Result<Vec<Thing>> {
        let subjects: Vec<Subject> = things.iter().map(subject_of).collect();
        let places = self.places(&subjects).await?;
        let accesses = self.accesses(&places);
        let allowed = things.into_iter().zip(&subjects).filter(|(_, subject)| subject.access(&accesses).level() >= level);
        Ok(allowed.map(|(thing, _)| thing).collect())
    }

    /// What anyone with the link was given.
    async fn public(&self) -> Result<Arc<Granted>> {
        self.store.granted(&principals_of(None, None), &Links::Any).await
    }

    // ── Flags, remarks, hidden things ─────────────────────────────────────────

    pub async fn flags(&self) -> Result<Vec<CellFlag>> {
        let flags = self.store.list_flags().await?;
        self.with_level(flags, AccessLevel::View, |flag| Subject::of_flag(&flag.key)).await
    }

    /// Each tells only of those of its targets they may see.
    pub async fn remarks(&self) -> Result<Vec<proto::Remark>> {
        self.readable_of(self.store.list_remarks().await?).await
    }

    /// Those that are for some people only left out, also when they are one of them.
    pub async fn remarks_for_everyone(&self) -> Result<Vec<proto::Remark>> {
        let remarks = self.store.list_remarks().await?;
        self.readable_of(remarks.into_iter().filter(|remark| !remark.is_private && remark.user_ids_can_read.is_empty()).collect()).await
    }

    async fn readable_of(&self, remarks: Vec<Remark>) -> Result<Vec<proto::Remark>> {
        let remarks: Vec<proto::Remark> = remarks.into_iter().map(Into::into).collect();
        let subjects: Vec<Subject> = remarks.iter().flat_map(subjects_of_remark).collect();
        let places = self.places(&subjects).await?;
        let accesses = self.accesses(&places);
        Ok(remarks.into_iter().filter_map(|remark| readable_remark(remark, self.person.as_deref(), &accesses)).collect())
    }

    /// What they have hidden for themselves, of what they may still see: losing access to a row or column takes it
    /// out of this list too, so the list tells nobody of what is not theirs (docs/auth.md §4). The columns every
    /// table has, and those of a class everyone uses, are always theirs to hide. (Signed out, all share one list,
    /// and it is filtered by what anyone may see.)
    pub async fn hidden(&self, kind: HiddenKind) -> Result<Vec<Hidden>> {
        let hidden = self.store.list_hidden(kind, self.person.as_deref().unwrap_or_default()).await?;
        let subject_of = |hidden: &Hidden| match kind {
            HiddenKind::Rows => Subject::Row(hidden.item_id.clone()),
            HiddenKind::Columns => Subject::Column(hidden.item_id.clone()),
        };
        let subjects: Vec<Subject> = hidden.iter().map(subject_of).collect();
        let places = self.places(&subjects).await?;
        let accesses = self.accesses(&places);
        let shown = |hidden: &Hidden| {
            subject_of(hidden).access(&accesses).level() >= AccessLevel::View
                || (kind == HiddenKind::Columns && sync_model::permissions::column_readable(&hidden.item_id, &accesses))
        };
        Ok(hidden.into_iter().filter(shown).collect())
    }

    // ── Columns and classes ───────────────────────────────────────────────────

    /// The columns of a table they may open. Left out: those of a class they may not see, and, for who may edit nothing
    /// there, the ones that tell who made its items.
    pub async fn columns(&self, table_id: &str) -> Result<Vec<CustomColumn>> {
        if !self.granted.sees_table(table_id) {
            return Ok(Vec::new());
        }
        let tells_people = self.may_edit_in(table_id);
        let shown = |column: &CustomColumn| (tells_people || !is_for_editors(&column.id)) && self.sees_column(column);
        Ok(self.store.list_custom_columns(table_id).await?.into_iter().filter(shown).collect())
    }

    /// (In the list of tables everyone sees who made those they may edit.)
    fn may_edit_in(&self, table_id: &str) -> bool {
        match table_id {
            TABLES_REGISTRY => self.granted.has_somewhere(AccessLevel::Edit),
            _ => self.granted.table_access(table_id).level() >= AccessLevel::Edit,
        }
    }

    /// (One that is there without anybody making it belongs to nobody; one of a class everyone uses is everyone's.)
    pub(super) fn sees_column(&self, column: &CustomColumn) -> bool {
        let sees_owner = |id: &String| {
            COMMON_CLASSES.contains(&id.as_str())
                || self.granted.table_access(id).max(self.granted.class_access(id)).level() >= AccessLevel::View
        };
        column.owner_ids.is_empty() || column.owner_ids.iter().any(sees_owner)
    }

    /// Whether they may see this class: one everyone uses, or one they were given (or need for what they see).
    pub(super) fn sees_class(&self, class_id: &str) -> bool {
        COMMON_CLASSES.contains(&class_id) || self.granted.class_access(class_id).level() >= AccessLevel::View
    }

    /// The classes they may see, or (tables of the first versions) those of one table. A class of the first
    /// versions is no class node: it goes with its table, which they may open. A real class they may not see is
    /// left out, whichever table's list it was asked in.
    pub async fn row_classes(&self, table_id: &str) -> Result<Vec<RowClass>> {
        self.needs_to_see(table_id)?;
        let classes = self.store.list_row_classes(table_id).await?;
        let shown = |class: &RowClass| {
            self.sees_class(&class.id) || (table_id != CLASS_OF_CLASSES && !self.granted.sharing.is_class(&class.id))
        };
        Ok(classes.into_iter().filter(shown).collect())
    }
}
