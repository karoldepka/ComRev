//! Which events may change what a table's sheet shows. Better one time too often than a change that never shows.

use std::collections::HashSet;

use sync_model::access::{COLUMNS_SCOPE, TABLES_REGISTRY};
use sync_model::proto::{server_event::Payload, RemarkEvent, RemarkTarget, ServerEvent};

use crate::store::{CLASSES_FIELD, PARENT_CHILD};

/// What decides which nodes a table shows, whatever node it is on.
const PLACING_FIELDS: [&str; 4] = [CLASSES_FIELD, PARENT_CHILD, "superclasses", "part_of"];

/// What is in the sheet of a table since it was written last.
#[derive(Debug, Default)]
pub struct Shown {
    /// The ids of every node it shows or names, and of the remarks on them: a change of another one is none of the sheet.
    pub ids: HashSet<String>,
    /// It is to have the notes and comments.
    pub has_notes: bool,
}

/// `shown`: of table `table_id` (None: it was not written yet).
pub fn may_change(event: &ServerEvent, table_id: &str, shown: Option<&Shown>) -> bool {
    let is_shown = |id: &str| shown.is_none_or(|shown| shown.ids.contains(id));
    let of_cell = |list: &str, row_id: &str, field_id: &str| match list {
        TABLES_REGISTRY => row_id == table_id || PLACING_FIELDS.contains(&field_id),
        COLUMNS_SCOPE => true,
        _ => PLACING_FIELDS.contains(&field_id) || is_shown(row_id),
    };
    match &event.payload {
        Some(Payload::CellValue(cell)) => of_cell(&cell.table_id, &cell.row_id, &cell.col_id),
        Some(Payload::MatrixCell(cell)) => of_cell(&cell.table_id, &cell.row_id, &cell.col_id),
        Some(Payload::ManyToMany(list)) => list.data.as_ref().is_some_and(|list| of_cell(&list.table_id, &list.row_id, &list.field_id)),
        Some(Payload::RowDeleted(row)) if row.table_id != TABLES_REGISTRY => is_shown(&row.row_id),
        // (Of a deleted one only the id is told.)
        Some(Payload::Remark(RemarkEvent { data: Some(remark), .. })) => {
            let is_about = |target: &RemarkTarget| if target.row_id.is_empty() { target.table_id.is_empty() || target.table_id == table_id } else { is_shown(&target.row_id) };
            shown.is_none_or(|shown| shown.has_notes) && (is_shown(&remark.id) || remark.targets.iter().any(is_about))
        }
        // A new node may be in any table (by its class), and what was shared or hidden may be anything.
        Some(Payload::RowCreated(_) | Payload::RowDeleted(_) | Payload::CustomCol(_) | Payload::RowClass(_)) => true,
        Some(Payload::NodeGrant(_) | Payload::HiddenRow(_) | Payload::Resync(_)) => true,
        _ => false,
    }
}

/// The table whose own entry this is about: it may have got a sheet, or lost it.
pub fn table_set_up(event: &ServerEvent) -> Option<&str> {
    match &event.payload {
        Some(Payload::CellValue(cell)) if cell.table_id == TABLES_REGISTRY => Some(&cell.row_id),
        Some(Payload::RowCreated(row)) if row.table_id == TABLES_REGISTRY => Some(&row.row_id),
        Some(Payload::RowDeleted(row)) if row.table_id == TABLES_REGISTRY => Some(&row.row_id),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sync_model::proto::*;

    fn event(payload: Payload) -> ServerEvent {
        ServerEvent { payload: Some(payload), ..Default::default() }
    }

    fn cell(table_id: &str, row_id: &str, col_id: &str) -> ServerEvent {
        event(Payload::CellValue(CellValueEvent { table_id: table_id.into(), row_id: row_id.into(), col_id: col_id.into(), ..Default::default() }))
    }

    #[test]
    fn a_change_of_what_the_sheet_does_not_show_is_none_of_it() {
        let shown = Shown { ids: ["milk", "ana"].map(String::from).into(), has_notes: false };
        let changes = |event: &ServerEvent| may_change(event, "tasks", Some(&shown));
        assert!(changes(&cell("tasks", "milk", "due")) && changes(&cell("people", "ana", "full_name")), "a node it shows, one it names");
        assert!(!changes(&cell("diary", "monday", "full_name")));
        assert!(changes(&cell("diary", "monday", "classes")) && changes(&cell("diary", "monday", "parent_child")), "it may come into the table");
        assert!(may_change(&cell("diary", "monday", "full_name"), "tasks", None), "not known yet");
        assert!(changes(&cell("tables", "tasks", "class_ids")) && !changes(&cell("tables", "diary", "full_name")) && changes(&cell("columns", "due", "full_name")));
        let deleted = |table_id: &str, row_id: &str| event(Payload::RowDeleted(RowDeletedEvent { table_id: table_id.into(), row_id: row_id.into() }));
        assert!(changes(&deleted("tasks", "milk")) && !changes(&deleted("diary", "monday")));
        assert!(changes(&event(Payload::RowCreated(RowCreatedEvent::default()))) && changes(&event(Payload::Resync(Resync::default()))));
        for quiet in [Payload::Heartbeat(Heartbeat {}), Payload::Presence(Presence::default()), Payload::Flag(FlagEvent::default()), Payload::StoreError(StoreErrorEvent::default())] {
            assert!(!changes(&event(quiet.clone())), "{quiet:?}");
        }
    }

    #[test]
    fn a_remark_matters_where_notes_are_wanted_and_it_is_or_was_about_what_is_shown() {
        let remark = |id: &str, targets: &[(&str, &str)]| {
            let targets = targets.iter().map(|(table_id, row_id)| RemarkTarget { table_id: table_id.to_string(), row_id: row_id.to_string(), ..Default::default() }).collect();
            event(Payload::Remark(RemarkEvent { data: Some(Remark { id: id.into(), targets, ..Default::default() }), ..Default::default() }))
        };
        let shown = |has_notes: bool| Shown { ids: ["milk", "known"].map(String::from).into(), has_notes };
        let changes = |event: &ServerEvent| may_change(event, "tasks", Some(&shown(true)));
        assert!(changes(&remark("new", &[("tasks", "milk")])) && changes(&remark("new", &[("tasks", "")])), "on a node, on a header");
        assert!(changes(&remark("known", &[])) && changes(&remark("known", &[("diary", "monday")])), "deleted, moved elsewhere");
        assert!(!changes(&remark("new", &[("diary", "monday"), ("diary", "")])));
        assert!(!may_change(&remark("new", &[("tasks", "milk")]), "tasks", Some(&shown(false))));
    }

    #[test]
    fn a_table_that_gets_or_loses_its_sheet_is_looked_at() {
        assert_eq!(table_set_up(&cell("tables", "tasks", "google_sheet")), Some("tasks"));
        assert_eq!(table_set_up(&cell("tasks", "milk", "due")), None);
    }
}
