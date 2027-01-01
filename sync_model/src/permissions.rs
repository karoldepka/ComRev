//! What each operation needs, and whether someone's access covers it. The server refuses what is not covered; the
//! browser can ask the same before it offers something.
//!
//! `needs_of` tells the needs of an operation, `asked` what has to be looked up about them (`Places`), and
//! `refusal_of` why they are not met, in words for the person who did it.

mod grants;
mod history;
mod makers;
mod remarks;
mod rows;

use crate::access::{Access, AccessLevel, Accesses, Sharing, CLASS_OF_CLASSES, COLUMNS_SCOPE, COMMON_CLASSES, TABLES_REGISTRY, VIRTUAL_TABLE_PREFIX};
use crate::proto::{client_op::Payload, CreateCustomColOp, CreateRowOp, MoveRelationItemOp, Remark};

pub use history::{may_read_edit, subjects_of_edit};
pub use grants::{clock_of_changed_grant, grant_refusal, is_told_of_grant, wanted_access, StoredGrant};
pub use makers::grants_of_maker;
pub use remarks::{is_author, keeping_hidden_targets, readable_remark, subjects_of_remark};
pub use rows::{as_it_is_made, class_ids_of_new_row, is_for_editors, new_row_values, without_google_sheet, without_people};

const PARENT_CHILD: &str = "parent_child";
const CLASSES_FIELD: &str = "classes";
/// Relations by which a class inherits from the classes they name.
const SUPERCLASS_FIELDS: [&str; 2] = ["superclasses", "part_of"];

/// The setting of a table that says in which Google Sheet it is kept (backend_rs/src/google_sheets.rs).
pub const GOOGLE_SHEET_FIELD: &str = "google_sheet";

/// What a table shows, and where else it is shown: changed only by those who manage it.
const MANAGED_TABLE_FIELDS: [&str; 3] = ["class_ids", "child_class_ids", GOOGLE_SHEET_FIELD];

/// Kept by the server: who made or changed something and when, and who may read it. Never written as a cell.
pub const KEPT_FIELDS: [&str; 12] = [
    "id", "table_id", "who_created", "when_created", "who_last_modified", "when_last_modified", "when_last_touched",
    "modify_count", "user_ids_can_read", "when_deleted", "cell_hlc", "effective_classes",
];

/// The thing an operation or a reader is about.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Subject {
    Table(String),
    Node(String),
    Class(String),
    Column(String),
    /// What columns sit under: a group of columns, or the class or table they belong to.
    ColumnParent(String),
    /// A column where a table shows it. The columns every table has go with the table.
    Header { table_id: String, column_id: String },
    /// A row of some list, whatever it is: a node, a table or a column.
    Row(String),
    /// One cell: its row and its column both count (docs/auth.md §3: a cell is readable only when its row and its
    /// column are). `table_id` is '' when only the row and column are known (a flag's key).
    Cell { table_id: String, row_id: String, column_id: String },
}

impl Subject {
    /// The row `row_id` of a table: another table, a column or a node.
    pub fn of_row(table_id: &str, row_id: &str) -> Subject {
        match table_id {
            TABLES_REGISTRY => Subject::Table(row_id.to_string()),
            COLUMNS_SCOPE => Subject::Column(row_id.to_string()),
            _ => Subject::Node(row_id.to_string()),
        }
    }

    /// What a grant is on: a table, or a node (with a class goes everything of that class).
    pub fn of_grant(table_id: &str, row_id: &str) -> Subject {
        match table_id {
            TABLES_REGISTRY => Subject::Table(row_id.to_string()),
            _ => Subject::Class(row_id.to_string()),
        }
    }

    /// What a flag is on, by its key: `header:<column id>` or `<row id>:<column id>`.
    pub fn of_flag(key: &str) -> Subject {
        match key.strip_prefix("header:") {
            Some(column_id) => Subject::Column(column_id.to_string()),
            None => match key.rsplit_once(':') {
                Some((row_id, column_id)) if !column_id.is_empty() => {
                    Subject::Cell { table_id: String::new(), row_id: row_id.to_string(), column_id: column_id.to_string() }
                }
                _ => Subject::Row(key.to_string()),
            },
        }
    }

    /// The cell of a row in a column of a table ('' table: only the row and column are known).
    pub fn of_cell(table_id: &str, row_id: &str, column_id: &str) -> Subject {
        match (table_id, column_id) {
            ("", "") => Subject::Row(row_id.to_string()),
            (_, "") => Subject::of_row(table_id, row_id),
            _ => Subject::Cell { table_id: table_id.to_string(), row_id: row_id.to_string(), column_id: column_id.to_string() },
        }
    }

    /// What someone may do with it.
    pub fn access(&self, accesses: &Accesses) -> Access {
        match self {
            Subject::Table(id) => accesses.table(id),
            Subject::Node(id) => accesses.node(id),
            Subject::Class(id) => accesses.class(id),
            Subject::Column(id) => accesses.column(id),
            Subject::ColumnParent(id) => accesses.column_parent(id),
            Subject::Header { table_id, column_id } if is_built_in(column_id, accesses) => accesses.table(table_id).max(accesses.column(column_id)),
            Subject::Header { column_id, .. } => accesses.column(column_id),
            Subject::Row(id) => accesses.row(id),
            Subject::Cell { table_id, row_id, column_id } => cell_access(table_id, row_id, column_id, accesses),
        }
    }

    /// Whether there is such a thing (deleted ones count).
    fn exists(&self, accesses: &Accesses) -> bool {
        let (places, sharing) = (accesses.places(), &accesses.granted().sharing);
        match self {
            Subject::Table(id) | Subject::Class(id) => sharing.is_class(id),
            Subject::Node(id) => places.nodes.contains_key(id),
            Subject::Column(id) | Subject::Header { column_id: id, .. } => places.column_owners.contains_key(id),
            Subject::ColumnParent(id) | Subject::Row(id) => {
                sharing.is_class(id) || places.nodes.contains_key(id) || places.column_owners.contains_key(id)
            }
            Subject::Cell { row_id, .. } => {
                sharing.is_class(row_id) || places.nodes.contains_key(row_id) || places.column_owners.contains_key(row_id)
            }
        }
    }

    fn noun(&self) -> &'static str {
        match self {
            Subject::Table(_) => "table",
            Subject::Class(_) => "class",
            // A cell is not named as one: which of its row and column is hidden is not told.
            Subject::Node(_) | Subject::Row(_) | Subject::Cell { .. } => "item",
            Subject::Column(_) | Subject::Header { .. } => "column",
            Subject::ColumnParent(_) => "class or table",
        }
    }

    fn ask(&self, asked: &mut Asked) {
        match self {
            Subject::Table(_) => {}
            Subject::Node(id) | Subject::Class(id) => asked.node_ids.push(id.clone()),
            Subject::Column(id) | Subject::Header { column_id: id, .. } => asked.column_ids.push(id.clone()),
            Subject::ColumnParent(id) | Subject::Row(id) => {
                asked.node_ids.push(id.clone());
                asked.column_ids.push(id.clone());
            }
            Subject::Cell { row_id, column_id, .. } => {
                asked.node_ids.push(row_id.clone());
                asked.column_ids.push(column_id.clone());
            }
        }
    }
}

/// What someone may do with one cell: what they may do with its row, when they may read its column at all, and
/// nothing when they may not. (The column only opens or closes the cell: the level — comment, note, edit — is the
/// row's, so who was given one row to edit may still add notes to its cells, whose column they can read but not
/// change.) The columns every table has, a table's own settings, a column nobody stored (a field kept from an
/// import, or one deleted since) and one of a class everyone uses go with the row: there is no column grant to
/// tell them apart by, which is the limit of what `Places` knows.
fn cell_access(table_id: &str, row_id: &str, column_id: &str, accesses: &Accesses) -> Access {
    let of_row = match table_id {
        "" => accesses.row(row_id),
        _ => Subject::of_row(table_id, row_id).access(accesses),
    };
    if [TABLES_REGISTRY, COLUMNS_SCOPE].contains(&table_id) || column_readable(column_id, accesses) {
        of_row
    } else {
        Access::NONE
    }
}

/// Whether a column may be read at all: it belongs to a class or table they may see, or to one everyone uses, or
/// it is one every table has, or nobody stored it (see `cell_access`).
pub fn column_readable(column_id: &str, accesses: &Accesses) -> bool {
    match accesses.places().column_owners.get(column_id) {
        None => true,
        Some(owners) if owners.iter().all(|owner| owner == TABLES_REGISTRY) => true,
        Some(owners) if owners.iter().any(|owner| COMMON_CLASSES.contains(&owner.as_str())) => true,
        Some(_) => accesses.column(column_id).level() >= AccessLevel::View,
    }
}

/// A column every table has, or one that is in none: it belongs to no class, only to the registry of tables.
fn is_built_in(column_id: &str, accesses: &Accesses) -> bool {
    accesses.places().column_owners.get(column_id).is_some_and(|owners| owners.iter().all(|owner| owner == TABLES_REGISTRY))
}

/// One thing an operation needs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Need {
    Level(Subject, AccessLevel),
    /// The same, unless there is no such thing yet (its id is taken otherwise).
    LevelIfMade(Subject, AccessLevel),
    /// To change what a table shows, to put it under another, or to delete it or a class.
    Manage(Subject),
    /// To make a table for a class that has none: it becomes the home of all its items.
    OwnClass(String),
    /// To delete or restore a node; a class needs more than its items do.
    Delete(String),
    /// To make an item of a class, or to put a node that is not in it yet into it.
    UseClass { class_id: String, item: Item },
    /// To put a column into the column tree of a class or table. One every table has, or that is in none, is there for
    /// everyone to put into theirs.
    PlaceColumn(String),
    /// To make a node a child of another, when it is not yet.
    Nest { item_id: String, parent_id: String },
    /// That an item of these classes may be under the nodes it is (or will be) under, by the rules of the classes.
    Fit { class_ids: Vec<String>, item: Item },
    /// To make a class inherit from another, when it does not yet.
    Inherit { class_id: String, superclass_id: String },
    /// To make a class (or a table, which has one) with this id.
    MakeClass(String),
}

/// The node a class is for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Item {
    New { id: String, parent_id: Option<String> },
    Stored(String),
}

impl Item {
    fn ask(&self, asked: &mut Asked) {
        match self {
            Item::New { id, parent_id } => {
                asked.new_node_ids.push(id.clone());
                asked.node_ids.extend(parent_id.clone());
            }
            Item::Stored(id) => asked.node_ids.push(id.clone()),
        }
    }
}

/// What has to be looked up to decide about some needs, or who may be told of something. Sorted, each id once: the
/// same questions are equal.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct Asked {
    pub node_ids: Vec<String>,
    /// Ids of nodes to be made, which are most likely not stored yet. (Not among the others.)
    pub new_node_ids: Vec<String>,
    pub column_ids: Vec<String>,
    /// Ids to be made classes: whether some nodes have them as one already.
    pub new_class_ids: Vec<String>,
}

impl Asked {
    pub fn is_empty(&self) -> bool {
        self.all_node_ids().next().is_none() && self.column_ids.is_empty() && self.new_class_ids.is_empty()
    }

    pub fn all_node_ids(&self) -> impl Iterator<Item = &String> {
        self.node_ids.iter().chain(&self.new_node_ids)
    }

    fn sorted(mut self) -> Asked {
        for ids in [&mut self.node_ids, &mut self.new_node_ids, &mut self.column_ids, &mut self.new_class_ids] {
            ids.sort();
            ids.dedup();
        }
        self.node_ids.retain(|id| self.new_node_ids.binary_search(id).is_err());
        self
    }
}

/// What has to be looked up to decide about `needs`, and to tell who may see `subjects`.
pub fn asked(needs: &[Need], subjects: &[Subject]) -> Asked {
    let mut asked = Asked::default();
    for subject in subjects {
        subject.ask(&mut asked);
    }
    for need in needs {
        match need {
            Need::Level(subject, _) | Need::LevelIfMade(subject, _) | Need::Manage(subject) => subject.ask(&mut asked),
            Need::Delete(id) | Need::OwnClass(id) => asked.node_ids.push(id.clone()),
            Need::PlaceColumn(id) => asked.column_ids.push(id.clone()),
            Need::UseClass { class_id, item } => {
                asked.node_ids.push(class_id.clone());
                item.ask(&mut asked);
            }
            Need::Fit { item, .. } => item.ask(&mut asked),
            Need::Nest { item_id: first, parent_id: second } | Need::Inherit { class_id: first, superclass_id: second } => {
                asked.node_ids.extend([first.clone(), second.clone()]);
            }
            Need::MakeClass(id) => {
                asked.node_ids.push(id.clone());
                asked.new_class_ids.push(id.clone());
            }
        }
    }
    asked.sorted()
}

/// Why these needs are not met, in words for the person (None: they are).
pub fn refusal_of(needs: &[Need], accesses: &Accesses, signed_in: bool) -> Option<String> {
    needs.iter().find_map(|need| need.refusal(accesses)).map(|reason| with_hint(reason, signed_in))
}

/// Why something is refused, for someone who may have access once they sign in.
pub fn with_hint(reason: String, signed_in: bool) -> String {
    if signed_in { reason } else { format!("{reason} (you are signed out: sign in if it was shared with you)") }
}

/// What someone hears of a thing they have no access to, whether there is one or not.
pub fn unknown_or_hidden(noun: &str) -> String {
    format!("this {noun} does not exist, or it is not shared with you")
}

impl Need {
    fn refusal(&self, accesses: &Accesses) -> Option<String> {
        match self {
            Need::Level(subject, level) => lacking(subject, *level, subject.access(accesses)),
            Need::LevelIfMade(subject, level) if subject.exists(accesses) => lacking(subject, *level, subject.access(accesses)),
            Need::LevelIfMade(..) => None,
            Need::Manage(subject) => not_managing(subject, accesses),
            Need::OwnClass(class_id) => not_owning(class_id, accesses),
            Need::Delete(node_id) if accesses.granted().sharing.is_class(node_id) => not_managing(&Subject::Class(node_id.clone()), accesses),
            Need::Delete(node_id) => Need::LevelIfMade(Subject::Node(node_id.clone()), AccessLevel::Edit).refusal(accesses),
            Need::UseClass { class_id, item } => class_refusal(class_id, item, accesses),
            Need::PlaceColumn(column_id) if is_built_in(column_id, accesses) => None,
            Need::PlaceColumn(column_id) => Need::Level(Subject::Column(column_id.clone()), AccessLevel::Edit).refusal(accesses),
            Need::Nest { item_id, parent_id } => nesting_refusal(item_id, parent_id, accesses),
            Need::Fit { class_ids, item } => misfit(class_ids, item, accesses),
            Need::Inherit { class_id, superclass_id } => inheritance_refusal(class_id, superclass_id, accesses),
            Need::MakeClass(id) => making_refusal(id, accesses),
        }
    }
}

fn lacking(subject: &Subject, needed: AccessLevel, has: Access) -> Option<String> {
    let noun = subject.noun();
    match has.level() {
        level if level >= needed => None,
        AccessLevel::None => Some(unknown_or_hidden(noun)),
        level => Some(format!("this needs {needed} access to the {noun}, and you have {level} access")),
    }
}

/// Whether they may change who has access to it, and see who has.
pub fn manages(subject: &Subject, accesses: &Accesses) -> bool {
    not_managing(subject, accesses).is_none()
}

fn not_managing(subject: &Subject, accesses: &Accesses) -> Option<String> {
    let id = match subject {
        Subject::Table(id) | Subject::Class(id) => id,
        _ => return lacking(subject, AccessLevel::Admin, subject.access(accesses)),
    };
    let has = subject.access(accesses);
    if accesses.granted().may_manage(id) || has.level() >= AccessLevel::Admin {
        return None;
    }
    lacking(subject, AccessLevel::Admin, has)
}

/// While nobody owns a class, whoever may manage it stands in for an owner.
fn not_owning(class_id: &str, accesses: &Accesses) -> Option<String> {
    if accesses.granted().tables.get(class_id).is_some_and(|home| !home.owned && home.may_manage()) {
        return None;
    }
    let class = Subject::Class(class_id.to_string());
    lacking(&class, AccessLevel::Owner, class.access(accesses))
}

fn class_refusal(class_id: &str, item: &Item, accesses: &Accesses) -> Option<String> {
    let parent_ids = match item {
        Item::New { id, parent_id } => accesses.parents_of_new(id, parent_id.as_deref()),
        Item::Stored(node_id) => match accesses.places().nodes.get(node_id) {
            Some(place) if place.effective_classes.iter().any(|known| known == class_id) => return None,
            Some(place) => place.parent_ids.clone(),
            None => Vec::new(),
        },
    };
    if accesses.may_use_class(class_id, &parent_ids) {
        return None;
    }
    let class = Subject::Class(class_id.to_string());
    lacking(&class, AccessLevel::Edit, class.access(accesses))
}

fn nesting_refusal(item_id: &str, parent_id: &str, accesses: &Accesses) -> Option<String> {
    // Not made yet (its own making is checked then), or a child already: only its place among them changes.
    if accesses.places().nodes.get(item_id).is_none_or(|item| item.parent_ids.iter().any(|above| above == parent_id)) {
        return None;
    }
    let sharing = &accesses.granted().sharing;
    if sharing.is_class(item_id) && sharing.is_class(parent_id) {
        return inheritance_refusal(item_id, parent_id, accesses);
    }
    let item = Subject::Node(item_id.to_string());
    lacking(&item, AccessLevel::Edit, item.access(accesses)).or_else(|| misplacing(classes_of(item_id, accesses), &[parent_id.to_string()], accesses))
}

/// The classes of a stored node, inherited ones too. (None: no such node.)
fn classes_of<'a>(node_id: &str, accesses: &'a Accesses) -> &'a [String] {
    accesses.places().nodes.get(node_id).map_or(&[], |place| &place.effective_classes)
}

/// Why an item of these classes may not be under these nodes, by the rules of the classes. The app says which class
/// allows what before it asks for such a change; here only their ids are known.
fn misplacing(class_ids: &[String], parent_ids: &[String], accesses: &Accesses) -> Option<String> {
    let sharing = &accesses.granted().sharing;
    let breaks_a_rule = |parent_id: &String| sharing.nesting.breach(&sharing.classes, classes_of(parent_id, accesses), class_ids).is_some();
    parent_ids.iter().any(breaks_a_rule).then(|| "the rules of the classes do not allow this item under that one".to_string())
}

/// The same for the place an item has, or gets. One that breaks a rule already may still change its classes.
fn misfit(class_ids: &[String], item: &Item, accesses: &Accesses) -> Option<String> {
    match item {
        Item::New { id, parent_id } => misplacing(class_ids, &accesses.parents_of_new(id, parent_id.as_deref()), accesses),
        Item::Stored(node_id) => {
            let parent_ids = accesses.places().nodes.get(node_id).map_or(&[][..], |place| &place.parent_ids);
            let fits_now = |parent_id: &&String| misplacing(classes_of(node_id, accesses), std::slice::from_ref(*parent_id), accesses).is_none();
            let kept: Vec<String> = parent_ids.iter().filter(fits_now).cloned().collect();
            misplacing(class_ids, &kept, accesses)
        }
    }
}

/// The items of a class are shown wherever those of its superclass are: to make it inherit is to share them.
fn inheritance_refusal(class_id: &str, superclass_id: &str, accesses: &Accesses) -> Option<String> {
    if accesses.granted().sharing.classes.lineage(class_id).contains(superclass_id) {
        return None;
    }
    let class = Subject::Class(class_id.to_string());
    let access = class.access(accesses);
    // A class just being made has no items to share.
    if class.exists(accesses) && access.may_give().level() < AccessLevel::Edit {
        return lacking(&class, AccessLevel::Edit, access)
            .or_else(|| Some("what inherits from a class is shared with everyone who has that class: only who may share this one can do it".to_string()));
    }
    if accesses.may_use_class(superclass_id, &[]) {
        return None;
    }
    let superclass = Subject::Class(superclass_id.to_string());
    lacking(&superclass, AccessLevel::Edit, superclass.access(accesses))
}

/// Whoever makes a class gets everything that has its id as a class (see `makers`): not where there is a table or a
/// class with it already, nor where some items have it as theirs (their class was deleted for good).
fn making_refusal(id: &str, accesses: &Accesses) -> Option<String> {
    if accesses.granted().sharing.is_class(id) {
        let class = Subject::Class(id.to_string());
        return lacking(&class, AccessLevel::Edit, class.access(accesses));
    }
    if accesses.places().used_class_ids.contains(id) {
        return Some("some items have a deleted class with this id: use a new id".to_string());
    }
    let stored = accesses.places().nodes.contains_key(id);
    (stored && accesses.node(id).may_give().level() < AccessLevel::Edit)
        .then(|| "an item is made a class by who may share it: ask an owner".to_string())
}

// ── What each operation needs ─────────────────────────────────────────────────

/// What applying `payload` needs, for someone with this user id (None: signed out). `stored_remark`: the remark a
/// remark operation is about, as it is stored. An error is a refusal whatever their access.
pub fn needs_of(payload: &Payload, sharing: &Sharing, person: Option<&str>, stored_remark: Option<&Remark>) -> Result<Vec<Need>, String> {
    use AccessLevel::{Edit, View};
    if table_of(payload).is_some_and(|table_id| table_id.starts_with(VIRTUAL_TABLE_PREFIX)) {
        return Err("not stored: the setup of columns is kept on this device only and cannot be saved".to_string());
    }
    Ok(match payload {
        Payload::UpsertFlag(op) => vec![Need::Level(Subject::of_flag(&op.key), Edit)],
        Payload::DeleteFlag(op) => vec![Need::Level(Subject::of_flag(&op.key), Edit)],
        Payload::UpsertRemark(op) => remarks::needs_to_write(op, person, stored_remark)?,
        Payload::DeleteRemark(_) => remarks::needs_to_delete(person, stored_remark),
        Payload::AddHiddenRow(op) => needs_to_hide(Subject::Row(op.row_id.clone()), person),
        Payload::RemoveHiddenRow(op) => needs_to_hide(Subject::Row(op.row_id.clone()), person),
        Payload::AddHiddenCol(op) => needs_to_hide(Subject::Column(op.column_id.clone()), person),
        Payload::RemoveHiddenCol(op) => needs_to_hide(Subject::Column(op.column_id.clone()), person),
        Payload::CreateCustomCol(op) => needs_to_make_column(op),
        Payload::DeleteCustomCol(op) => vec![Need::LevelIfMade(Subject::Column(op.id.clone()), Edit)],
        Payload::CreateRowClass(op) => {
            let mut needs = vec![Need::MakeClass(op.id.clone())];
            needs.extend((op.table_id != CLASS_OF_CLASSES).then(|| Need::Level(Subject::Table(op.table_id.clone()), Edit)));
            needs
        }
        Payload::DeleteRowClass(op) => match sharing.is_class(&op.id) {
            true => vec![Need::Manage(Subject::Class(op.id.clone()))],
            false => vec![],
        },
        Payload::CreateRow(op) => needs_to_make_row(op, sharing)?,
        Payload::DeleteRow(op) => vec![need_to_delete(&op.table_id, &op.row_id)],
        Payload::RestoreRow(op) => vec![need_to_delete(&op.table_id, &op.row_id)],
        // Opening something is no change of it: never refused, only not stamped for who may not edit it (`stamps`).
        Payload::TouchRow(_) => vec![],
        Payload::PlaceRow(op) if op.table_id == TABLES_REGISTRY => vec![Need::Manage(Subject::Table(op.row_id.clone()))],
        Payload::PlaceRow(op) => vec![Need::Level(Subject::of_row(&op.table_id, &op.row_id), Edit)],
        Payload::PatchCell(op) => {
            let value = serde_json::from_str(&op.value_json).map_err(|error| format!("the value is no JSON: {error}"))?;
            needs_to_write_cell(&op.table_id, &op.row_id, &op.col_id, &value)?
        }
        Payload::SetMatrixCell(op) => vec![Need::Level(Subject::of_row(&op.table_id, &op.row_id), Edit)],
        Payload::SetManyToMany(op) => needs_to_set_relation(&op.table_id, &op.row_id, &op.field_id, &op.item_ids),
        Payload::PlaceRelationItem(op) => needs_to_relate(&op.table_id, &op.row_id, &op.field_id, std::slice::from_ref(&op.item_id)),
        Payload::RemoveRelationItem(op) => needs_to_relate(&op.table_id, &op.row_id, &op.field_id, &[]),
        Payload::MoveRelationItem(op) => needs_to_move(op),
        // Whoever may see something may give up their own access to it: the rest is told by `grant_refusal`.
        Payload::SetNodeGrant(op) if op.table_id == COLUMNS_SCOPE => return Err("a column is shared with the table it belongs to".to_string()),
        Payload::SetNodeGrant(op) => vec![Need::Level(Subject::of_row(&op.table_id, &op.row_id), View)],
    })
}

/// The table (or registry) an operation names.
fn table_of(payload: &Payload) -> Option<&str> {
    Some(match payload {
        Payload::CreateCustomCol(op) => &op.table_id,
        Payload::CreateRowClass(op) => &op.table_id,
        Payload::DeleteRowClass(op) => &op.table_id,
        Payload::SetManyToMany(op) => &op.table_id,
        Payload::CreateRow(op) => &op.table_id,
        Payload::DeleteRow(op) => &op.table_id,
        Payload::RestoreRow(op) => &op.table_id,
        Payload::TouchRow(op) => &op.table_id,
        Payload::PlaceRow(op) => &op.table_id,
        Payload::PatchCell(op) => &op.table_id,
        Payload::SetMatrixCell(op) => &op.table_id,
        Payload::PlaceRelationItem(op) => &op.table_id,
        Payload::RemoveRelationItem(op) => &op.table_id,
        Payload::MoveRelationItem(op) => &op.table_id,
        Payload::SetNodeGrant(op) => &op.table_id,
        _ => return None,
    })
}

/// What writing these rows into a table at once needs (an import). An error is a refusal whatever their access: what
/// belongs to whoever makes it is made one by one.
pub fn needs_of_import(table_id: &str, row_ids: &[String], sharing: &Sharing) -> Result<Vec<Need>, String> {
    let class_id = rows::first_class_of(table_id, sharing);
    if [TABLES_REGISTRY, COLUMNS_SCOPE].contains(&table_id) || COMMON_CLASSES.contains(&class_id) {
        return Err(format!("what is in '{table_id}' is made one by one, not in an import"));
    }
    let needs_of_row = |row_id: &String| {
        [
            Need::LevelIfMade(Subject::Node(row_id.clone()), AccessLevel::Edit),
            Need::UseClass { class_id: class_id.to_string(), item: Item::Stored(row_id.clone()) },
        ]
    };
    let table = Need::Level(Subject::Table(table_id.to_string()), AccessLevel::Edit);
    Ok(std::iter::once(table).chain(row_ids.iter().flat_map(needs_of_row)).collect())
}

/// Everyone signed in hides things for themselves only; signed out there is one list for all.
fn needs_to_hide(subject: Subject, person: Option<&str>) -> Vec<Need> {
    if person.is_some() { vec![] } else { vec![Need::Level(subject, AccessLevel::Edit)] }
}

fn needs_to_make_column(op: &CreateCustomColOp) -> Vec<Need> {
    let above = std::iter::once(&op.table_id).chain(&op.parent_ids).filter(|id| !id.is_empty());
    let mut needs: Vec<Need> = above.map(|id| Need::Level(Subject::ColumnParent(id.clone()), AccessLevel::Edit)).collect();
    needs.push(Need::LevelIfMade(Subject::Column(op.id.clone()), AccessLevel::Edit));
    needs
}

fn need_to_delete(table_id: &str, row_id: &str) -> Need {
    match Subject::of_row(table_id, row_id) {
        Subject::Node(id) => Need::Delete(id),
        table @ Subject::Table(_) => Need::Manage(table),
        column => Need::Level(column, AccessLevel::Edit),
    }
}

fn needs_to_make_row(op: &CreateRowOp, sharing: &Sharing) -> Result<Vec<Need>, String> {
    if op.row_id.is_empty() {
        return Err("a new item needs an id".to_string());
    }
    if op.table_id == COLUMNS_SCOPE {
        return Err("a column is made in the table it belongs to".to_string());
    }
    let values = new_row_values(op)?;
    if op.table_id == TABLES_REGISTRY {
        return needs_to_make_table(op, &values, sharing);
    }
    let parent_id = Some(op.parent_id.clone()).filter(|id| !id.is_empty());
    let class_ids = class_ids_of_new_row(op, &values, sharing);
    let mut needs = vec![Need::LevelIfMade(Subject::Node(op.row_id.clone()), AccessLevel::Edit)];
    if class_ids.iter().any(|class_id| class_id == CLASS_OF_CLASSES) {
        needs.push(Need::MakeClass(op.row_id.clone()));
    }
    let item = Item::New { id: op.row_id.clone(), parent_id: parent_id.clone() };
    needs.extend(class_ids.iter().map(|class_id| Need::UseClass { class_id: class_id.clone(), item: item.clone() }));
    needs.push(Need::Fit { class_ids, item });
    needs.extend(parent_id.iter().map(|parent_id| Need::Level(Subject::Node(parent_id.clone()), AccessLevel::Edit)));
    for (field_id, value) in &values {
        needs.extend(needs_of_new_cell(&op.row_id, field_id, value));
    }
    Ok(needs)
}

/// A table that is there already (made before, then sent again) only gets the cells; one for a class made before
/// it takes its items over.
fn needs_to_make_table(op: &CreateRowOp, values: &serde_json::Map<String, serde_json::Value>, sharing: &Sharing) -> Result<Vec<Need>, String> {
    if op.row_id == TABLES_REGISTRY || op.row_id == COLUMNS_SCOPE {
        return Err(format!("'{}' is the app's own: use another id", op.row_id));
    }
    // Under another table it is open to everyone who has that one.
    let above = Some(&op.parent_id).filter(|id| !id.is_empty());
    let mut needs: Vec<Need> = above.map(|id| Need::Manage(Subject::Table(id.clone()))).into_iter().collect();
    if !sharing.is_registered(&op.row_id) {
        needs.push(if sharing.is_class(&op.row_id) { Need::OwnClass(op.row_id.clone()) } else { Need::MakeClass(op.row_id.clone()) });
        return Ok(needs);
    }
    needs.push(Need::Level(Subject::Table(op.row_id.clone()), AccessLevel::Edit));
    needs.extend(above.map(|_| Need::Manage(Subject::Table(op.row_id.clone()))));
    for (field_id, value) in values {
        needs.extend(needs_to_write_cell(TABLES_REGISTRY, &op.row_id, field_id, value)?);
    }
    Ok(needs)
}

/// A new node's relations to others count like those of a stored one; its other cells come with making it.
fn needs_of_new_cell(row_id: &str, field_id: &str, value: &serde_json::Value) -> Vec<Need> {
    let item_ids = ids_in(value);
    if SUPERCLASS_FIELDS.contains(&field_id) {
        return item_ids.into_iter().map(|superclass_id| Need::Inherit { class_id: row_id.to_string(), superclass_id }).collect();
    }
    if field_id == PARENT_CHILD {
        return item_ids.into_iter().map(|item_id| Need::Nest { item_id, parent_id: row_id.to_string() }).collect();
    }
    vec![]
}

fn needs_to_write_cell(table_id: &str, row_id: &str, field_id: &str, value: &serde_json::Value) -> Result<Vec<Need>, String> {
    if KEPT_FIELDS.contains(&field_id) {
        return Err(format!("{} is kept by the app itself and cannot be changed", field_id.replace('_', " ")));
    }
    let subject = Subject::of_row(table_id, row_id);
    if table_id == TABLES_REGISTRY && MANAGED_TABLE_FIELDS.contains(&field_id) {
        return Ok(vec![Need::Manage(subject)]);
    }
    if is_relation_with_rules(field_id) {
        return Ok(needs_to_set_relation(table_id, row_id, field_id, &ids_in(value)));
    }
    Ok(vec![Need::Level(subject, AccessLevel::Edit)])
}

/// Relations that change who sees something: classes, what a class inherits from, and the tree.
fn is_relation_with_rules(field_id: &str) -> bool {
    field_id == PARENT_CHILD || field_id == CLASSES_FIELD || SUPERCLASS_FIELDS.contains(&field_id)
}

/// To make `item_ids` the whole relation list `field_id` of a row.
fn needs_to_set_relation(table_id: &str, row_id: &str, field_id: &str, item_ids: &[String]) -> Vec<Need> {
    let mut needs = needs_to_relate(table_id, row_id, field_id, item_ids);
    if field_id == CLASSES_FIELD && ![TABLES_REGISTRY, COLUMNS_SCOPE].contains(&table_id) {
        needs.push(Need::Fit { class_ids: item_ids.to_vec(), item: Item::Stored(row_id.to_string()) });
    }
    needs
}

/// To put `item_ids` into the relation list `field_id` of a row (none: to take some out).
fn needs_to_relate(table_id: &str, row_id: &str, field_id: &str, item_ids: &[String]) -> Vec<Need> {
    if field_id == PARENT_CHILD {
        return needs_to_nest(table_id, row_id, item_ids);
    }
    let mut needs = vec![Need::Level(Subject::of_row(table_id, row_id), AccessLevel::Edit)];
    if [TABLES_REGISTRY, COLUMNS_SCOPE].contains(&table_id) {
        return needs;
    }
    if field_id == CLASSES_FIELD {
        needs.extend(item_ids.iter().map(|class_id| Need::UseClass { class_id: class_id.clone(), item: Item::Stored(row_id.to_string()) }));
        needs.extend(item_ids.iter().any(|class_id| class_id == CLASS_OF_CLASSES).then(|| Need::MakeClass(row_id.to_string())));
    } else if SUPERCLASS_FIELDS.contains(&field_id) {
        needs.extend(item_ids.iter().map(|superclass_id| Need::Inherit { class_id: row_id.to_string(), superclass_id: superclass_id.clone() }));
    }
    needs
}

fn needs_to_nest(table_id: &str, parent_id: &str, item_ids: &[String]) -> Vec<Need> {
    let mut needs = vec![need_of_parent(table_id, parent_id)];
    needs.extend(item_ids.iter().map(|item_id| match table_id {
        TABLES_REGISTRY => Need::Manage(Subject::Table(item_id.clone())),
        COLUMNS_SCOPE => Need::PlaceColumn(item_id.clone()),
        _ => Need::Nest { item_id: item_id.clone(), parent_id: parent_id.to_string() },
    }));
    needs
}

fn need_of_parent(table_id: &str, parent_id: &str) -> Need {
    match table_id {
        TABLES_REGISTRY => Need::Manage(Subject::Table(parent_id.to_string())),
        COLUMNS_SCOPE => Need::Level(Subject::ColumnParent(parent_id.to_string()), AccessLevel::Edit),
        _ => Need::Level(Subject::Node(parent_id.to_string()), AccessLevel::Edit),
    }
}

/// From one parent to another ('' = the top): moving changes who sees the item, so both and the item count.
fn needs_to_move(op: &MoveRelationItemOp) -> Vec<Need> {
    let item_ids = std::slice::from_ref(&op.item_id);
    if op.field_id != PARENT_CHILD {
        let mut needs = needs_to_relate(&op.table_id, &op.row_id, &op.field_id, item_ids);
        needs.push(Need::Level(Subject::of_row(&op.table_id, &op.from_row_id), AccessLevel::Edit));
        return needs;
    }
    let mut needs = if op.row_id.is_empty() { vec![] } else { needs_to_nest(&op.table_id, &op.row_id, item_ids) };
    if !op.from_row_id.is_empty() {
        needs.push(need_of_parent(&op.table_id, &op.from_row_id));
    }
    needs.push(match op.table_id.as_str() {
        TABLES_REGISTRY => Need::Manage(Subject::Table(op.item_id.clone())),
        COLUMNS_SCOPE => Need::PlaceColumn(op.item_id.clone()),
        _ => Need::Level(Subject::Node(op.item_id.clone()), AccessLevel::Edit),
    });
    needs
}

/// The ids in a relation cell: a list of them, or one.
fn ids_in(value: &serde_json::Value) -> Vec<String> {
    match value {
        serde_json::Value::Array(items) => items.iter().filter_map(|item| item.as_str().map(str::to_string)).collect(),
        serde_json::Value::String(id) if !id.is_empty() => vec![id.clone()],
        _ => vec![],
    }
}

#[cfg(test)]
mod tests;
