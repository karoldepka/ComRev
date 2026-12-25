//! Who may add, change and read remarks (notes and comments).

use super::{Need, Subject};
use crate::access::{AccessLevel, Accesses};
use crate::proto::{Remark, RemarkTarget, UpsertRemarkOp};

const COMMENT: &str = "comment";

/// Whether `person` wrote the remark (nobody knows who wrote one signed out).
pub fn is_author(remark: &Remark, person: Option<&str>) -> bool {
    person.is_some_and(|user_id| remark.who_created == user_id)
}

/// What a remark is about: a cell (its row and its column), a row, a column where a table shows it, or a whole table.
fn subject_of(target: &RemarkTarget) -> Subject {
    match (target.row_id.as_str(), target.column_id.as_str()) {
        ("", "") => Subject::Table(target.table_id.clone()),
        ("", column_id) => Subject::Header { table_id: target.table_id.clone(), column_id: column_id.to_string() },
        (row_id, column_id) => Subject::of_cell(&target.table_id, row_id, column_id),
    }
}

/// A comment needs comment access to what it is about, a note the right to add notes; one that only its author reads
/// needs no more than reading. Someone else's remark is changed with edit access to all it is about.
pub(super) fn needs_to_write(op: &UpsertRemarkOp, person: Option<&str>, stored: Option<&Remark>) -> Result<Vec<Need>, String> {
    if op.targets.is_empty() {
        return Err("a remark needs something it is about".to_string());
    }
    let only_for_them = person.is_some_and(|user_id| op.user_ids_can_read.iter().all(|reader| reader == user_id) && !op.user_ids_can_read.is_empty());
    let level = match stored {
        Some(stored) if !is_author(stored, person) => AccessLevel::Edit,
        _ if only_for_them => AccessLevel::View,
        _ if op.kind == COMMENT => AccessLevel::Comment,
        _ => AccessLevel::Note,
    };
    let others_targets = stored.filter(|stored| !is_author(stored, person)).into_iter().flat_map(|stored| &stored.targets);
    Ok(op.targets.iter().chain(others_targets).map(|target| Need::Level(subject_of(target), level)).collect())
}

pub(super) fn needs_to_delete(person: Option<&str>, stored: Option<&Remark>) -> Vec<Need> {
    match stored {
        Some(stored) if !is_author(stored, person) => stored.targets.iter().map(|target| Need::Level(subject_of(target), AccessLevel::Edit)).collect(),
        _ => vec![], // their own, or gone already
    }
}

/// A remark as `person` may read it (None: not at all): a note with view access to something it is about, a comment
/// with comment access, one for some people only by them. It tells them no targets they may not see, and who wrote
/// it only those who may edit there.
pub fn readable_remark(remark: Remark, person: Option<&str>, accesses: &Accesses) -> Option<Remark> {
    if is_author(&remark, person) {
        return Some(remark);
    }
    let for_everyone = remark.user_ids_can_read.is_empty() && !remark.is_private;
    if !for_everyone && !person.is_some_and(|user_id| remark.user_ids_can_read.iter().any(|reader| reader == user_id)) {
        return None;
    }
    let needed = if remark.kind == COMMENT { AccessLevel::Comment } else { AccessLevel::View };
    let level_on = |target: &RemarkTarget| subject_of(target).access(accesses).level();
    let targets: Vec<RemarkTarget> = remark.targets.iter().filter(|target| level_on(target) >= needed).cloned().collect();
    let best = targets.iter().map(level_on).max()?;
    let of_editors = |text: String| if best >= AccessLevel::Edit { text } else { String::new() };
    // Who else may read it is a list of readers: below Edit nobody is told it (docs/auth.md §3), not even who is
    // named on it themselves. Its author keeps it (above).
    let user_ids_can_read = if best >= AccessLevel::Edit { remark.user_ids_can_read.clone() } else { Vec::new() };
    Some(Remark { targets, who_created: of_editors(remark.who_created), user_ids_can_read, ..remark })
}

/// What has to be looked up to tell who may read these remarks.
pub fn subjects_of_remark(remark: &Remark) -> Vec<Subject> {
    remark.targets.iter().map(subject_of).collect()
}

/// `op` with what its remark is about but this person may not see: they changed the rest, not that.
pub fn keeping_hidden_targets(op: UpsertRemarkOp, stored: Option<&Remark>, accesses: &Accesses) -> UpsertRemarkOp {
    let hidden = stored.into_iter().flat_map(|stored| &stored.targets).filter(|target| {
        subject_of(target).access(accesses).level() < AccessLevel::View
            && !op.targets.iter().any(|sent| sent.row_id == target.row_id && sent.column_id == target.column_id)
    });
    let targets = op.targets.iter().chain(hidden).cloned().collect();
    UpsertRemarkOp { targets, ..op }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::test_helpers::*;
    use crate::access::{Granted, Places, TABLES_REGISTRY};
    use crate::permissions::refusal_of;
    use AccessLevel::{Comment, Edit, Note, View};

    fn target(row_id: &str, column_id: &str) -> RemarkTarget {
        RemarkTarget { row_id: row_id.into(), column_id: column_id.into(), table_id: "tasks".into(), quote: String::new() }
    }

    fn remark(kind: &str, who_created: &str, targets: &[RemarkTarget]) -> Remark {
        Remark { id: "r1".into(), kind: kind.into(), who_created: who_created.into(), targets: targets.to_vec(), ..Default::default() }
    }

    fn write(kind: &str, targets: &[RemarkTarget]) -> UpsertRemarkOp {
        UpsertRemarkOp { id: "r1".into(), kind: kind.into(), targets: targets.to_vec(), ..Default::default() }
    }

    /// t1 is a task, other a note; `due` is a column of tasks, `secret` one of notes, `full_name` one every table has.
    fn places_of_remarks() -> Places {
        Places {
            nodes: places(&[("t1", &["task"], &[]), ("other", &["note"], &[])]),
            column_owners: [("due", "task"), ("secret", "note"), ("full_name", TABLES_REGISTRY)]
                .map(|(id, owner)| (id.to_string(), texts(&[owner])))
                .into(),
            ..Default::default()
        }
    }

    fn with_tasks(level: AccessLevel) -> Granted {
        granted(&[("tasks", table(level, &["task"]))], &[])
    }

    fn may_write(level: AccessLevel, person: Option<&str>, op: &UpsertRemarkOp, stored: Option<&Remark>) -> bool {
        let (granted, places) = (with_tasks(level), places_of_remarks());
        let needs = needs_to_write(op, person, stored).unwrap();
        refusal_of(&needs, &Accesses::new(&granted, &places), person.is_some()).is_none()
    }

    #[test]
    fn comments_need_less_than_notes_and_notes_for_oneself_least() {
        let on_cell = [target("t1", "due")];
        assert!(!may_write(View, Some("ana"), &write("comment", &on_cell), None));
        assert!(may_write(Comment, Some("ana"), &write("comment", &on_cell), None));
        assert!(!may_write(Comment, Some("ana"), &write("note", &on_cell), None));
        assert!(may_write(Note, Some("ana"), &write("note", &on_cell), None));
        let for_ana = UpsertRemarkOp { user_ids_can_read: texts(&["ana"]), ..write("note", &on_cell) };
        assert!(may_write(View, Some("ana"), &for_ana, None));
        assert!(!may_write(View, Some("bob"), &for_ana, None), "for someone else to read");
        assert!(!may_write(Edit, Some("ana"), &write("note", &[target("t1", "due"), target("other", "")]), None), "on everything it is about");
        assert!(needs_to_write(&write("note", &[]), Some("ana"), None).is_err());
    }

    #[test]
    fn headers_go_with_their_column_or_with_the_table_that_shows_them() {
        assert!(may_write(Note, Some("ana"), &write("note", &[target("", "due")]), None));
        assert!(may_write(Note, Some("ana"), &write("note", &[target("", "full_name")]), None), "a column every table has");
        assert!(!may_write(View, Some("ana"), &write("note", &[target("", "full_name")]), None));
        assert!(may_write(Note, Some("ana"), &write("note", &[target("", "")]), None), "the whole table");
    }

    #[test]
    fn a_remark_is_changed_by_its_author_or_with_edit_access() {
        let stored = remark("comment", "ana", &[target("t1", "due")]);
        let changed = write("comment", &[target("t1", "due")]);
        assert!(may_write(Comment, Some("ana"), &changed, Some(&stored)));
        assert!(!may_write(Note, Some("bob"), &changed, Some(&stored)));
        assert!(may_write(Edit, Some("bob"), &changed, Some(&stored)));
        let of_nobody = Remark { who_created: String::new(), ..stored.clone() };
        assert!(!may_write(Note, None, &changed, Some(&of_nobody)), "written signed out: by anyone");
        let elsewhere_too = remark("comment", "ana", &[target("t1", "due"), target("other", "")]);
        assert!(!may_write(Edit, Some("bob"), &changed, Some(&elsewhere_too)), "it is also about what Bob may not edit");
        assert_eq!(needs_to_delete(Some("ana"), Some(&stored)), vec![]);
        assert_eq!(needs_to_delete(Some("bob"), Some(&stored)).len(), 1);
        assert_eq!(needs_to_delete(Some("bob"), None), vec![], "gone already");
    }

    #[test]
    fn remarks_are_read_with_the_access_they_need_and_without_what_is_hidden() {
        let places = places_of_remarks();
        let read = |level: AccessLevel, person: Option<&str>, remark: &Remark| {
            readable_remark(remark.clone(), person, &Accesses::new(&with_tasks(level), &places))
        };
        let note = remark("note", "ana", &[target("t1", "due"), target("other", "")]);
        let seen = read(View, None, &note).unwrap();
        assert_eq!((seen.targets, seen.who_created.as_str()), (vec![target("t1", "due")], ""));
        assert_eq!(read(Edit, Some("bob"), &note).unwrap().who_created, "ana");
        assert_eq!(read(AccessLevel::None, Some("bob"), &note), None);
        assert_eq!(read(AccessLevel::None, Some("ana"), &note), Some(note.clone()), "their own");
        let comment = Remark { kind: "comment".into(), ..note.clone() };
        assert!(read(View, None, &comment).is_none() && read(Comment, None, &comment).is_some());
        let for_bob = Remark { user_ids_can_read: texts(&["bob"]), ..note.clone() };
        assert!(read(View, Some("bob"), &for_bob).is_some() && read(Edit, Some("cid"), &for_bob).is_none() && read(View, None, &for_bob).is_none());
        let private = Remark { is_private: true, ..note };
        assert!(read(Edit, Some("bob"), &private).is_none() && read(View, Some("ana"), &private).is_some());
    }

    #[test]
    fn a_cell_remark_needs_its_row_and_its_column() {
        // Editing the task is not enough for a cell in a column of notes, which they may not read.
        assert!(!may_write(Edit, Some("bob"), &write("note", &[target("t1", "secret")]), None));
        assert!(may_write(Edit, Some("bob"), &write("note", &[target("t1", "due")]), None));
        assert!(may_write(Note, Some("bob"), &write("note", &[target("t1", "full_name")]), None), "a column every table has goes with the row");
        let places = places_of_remarks();
        let read = |remark: &Remark| readable_remark(remark.clone(), Some("bob"), &Accesses::new(&with_tasks(Edit), &places));
        assert!(read(&remark("note", "ana", &[target("t1", "secret")])).is_none(), "nor is such a remark read");
        let both = remark("note", "ana", &[target("t1", "secret"), target("t1", "due")]);
        assert_eq!(read(&both).unwrap().targets, vec![target("t1", "due")], "only the target they may see is told");
        // A flag on the same cell goes by the same rule; its header by the column alone.
        let editor = with_tasks(Edit);
        let accesses = Accesses::new(&editor, &places);
        assert_eq!(Subject::of_flag("t1:secret").access(&accesses).level(), AccessLevel::None);
        assert_eq!(Subject::of_flag("t1:due").access(&accesses).level(), Edit);
        assert_eq!(Subject::of_flag("header:secret").access(&accesses).level(), AccessLevel::None);
    }

    #[test]
    fn who_else_may_read_a_remark_is_told_only_to_editors_and_its_author() {
        let places = places_of_remarks();
        let for_bob = Remark { user_ids_can_read: texts(&["bob", "cid"]), ..remark("note", "ana", &[target("t1", "due")]) };
        let read = |level: AccessLevel, person: &str| {
            readable_remark(for_bob.clone(), Some(person), &Accesses::new(&with_tasks(level), &places)).unwrap().user_ids_can_read
        };
        assert_eq!(read(View, "bob"), Vec::<String>::new(), "named on it, but below Edit");
        assert_eq!(read(Edit, "bob"), texts(&["bob", "cid"]));
        assert_eq!(read(View, "ana"), texts(&["bob", "cid"]), "its author");
    }

    #[test]
    fn what_someone_may_not_see_stays_what_the_remark_is_about() {
        let places = places_of_remarks();
        let ana = with_tasks(Note);
        let stored = remark("note", "ana", &[target("t1", "due"), target("t1", ""), target("other", "")]);
        let op = keeping_hidden_targets(write("note", &[target("t1", "due")]), Some(&stored), &Accesses::new(&ana, &places));
        assert_eq!(op.targets, vec![target("t1", "due"), target("other", "")], "taken off the row, still on what is hidden from her");
    }
}
