//! Who may change who has access.

use crate::access::{
    grant_change_refusal, is_valid_principal, Access, AccessLevel, Accesses, GrantChange, NodePlace, PUBLIC_PRINCIPAL, TABLES_REGISTRY,
};
use super::Subject;
use crate::hlc;
use crate::proto::SetNodeGrantOp;

/// One grant as it is stored.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredGrant {
    /// `tables` for a whole table, else a node.
    pub table_id: String,
    pub row_id: String,
    pub principal: String,
    pub access: Access,
    /// The user who gave it ('' or None: someone signed out, or not known).
    pub given_by: Option<String>,
}

impl StoredGrant {
    fn is_the_one_of(&self, op: &SetNodeGrantOp) -> bool {
        self.principal == op.principal && self.row_id == op.row_id && (self.table_id == TABLES_REGISTRY) == (op.table_id == TABLES_REGISTRY)
    }
}

/// The access an operation gives (none: it takes the grant away).
pub fn wanted_access(op: &SetNodeGrantOp) -> Result<Access, String> {
    if op.level.is_empty() {
        return Ok(Access::NONE);
    }
    let level = |text: &str| AccessLevel::parse(text).ok_or_else(|| format!("there is no access level '{text}'"));
    let share_up_to = if op.share_up_to.is_empty() { AccessLevel::None } else { level(&op.share_up_to)? };
    match level(&op.level)? {
        AccessLevel::None => Err("no access is no level to give: take the access away instead".to_string()),
        given => Ok(Access::new(given, share_up_to)),
    }
}

/// Why this change of who has access is refused (None: it is allowed). `grants`: all grants on the table or node and
/// on everything above it; `principals`: everyone the person counts as.
pub fn grant_refusal(op: &SetNodeGrantOp, person: Option<&str>, principals: &[String], grants: &[StoredGrant], accesses: &Accesses) -> Option<String> {
    if !is_valid_principal(&op.principal) {
        return Some(format!("'{}' is not a person, nor everyone", op.principal));
    }
    let wanted = match wanted_access(op) {
        Ok(wanted) => wanted,
        Err(reason) => return Some(reason),
    };
    let (this, others): (Vec<&StoredGrant>, Vec<&StoredGrant>) = grants.iter().partition(|grant| grant.is_the_one_of(op));
    let this = this.first();
    let is_table = op.table_id == TABLES_REGISTRY;
    let change = GrantChange {
        principal: &op.principal,
        current: this.map_or(Access::NONE, |grant| grant.access),
        wanted,
        given_by_actor: person.is_some_and(|user_id| this.is_some_and(|grant| grant.given_by.as_deref() == Some(user_id))),
        own: op.principal != PUBLIC_PRINCIPAL && principals.contains(&op.principal),
        another_owner: others.iter().any(|grant| grant.access.level() == AccessLevel::Owner) || (!is_table && has_owner_by_table(&op.row_id, accesses)),
    };
    grant_change_refusal(Subject::of_grant(&op.table_id, &op.row_id).access(accesses), &change)
}

/// Whether a change of a grant to `wanted`, made at `hlc`, applies to the one stored as `current` at `stored_hlc`: the
/// clock to store it with (None: it does not). What takes access away always applies, so nobody keeps it because a
/// clock runs ahead somewhere. What gives more must have been done later than what is stored: a change made offline and
/// sent late brings nothing back.
pub fn clock_of_changed_grant(current: Access, stored_hlc: &str, wanted: Access, hlc: &str) -> Option<String> {
    if hlc > stored_hlc {
        return Some(hlc.to_string());
    }
    (wanted < current).then(|| hlc::just_after(stored_hlc))
}

/// Whether someone is told of a grant: who manages the table or node of all of them, others of their own and of those
/// they gave. That something was opened to everyone is not told to everyone: it is found by its link only.
pub fn is_told_of_grant(principal: &str, given_by: Option<&str>, person: Option<&str>, principals: &[String], manages: bool) -> bool {
    let own = principal != PUBLIC_PRINCIPAL && principals.iter().any(|known| known == principal);
    manages || own || person.is_some_and(|user_id| given_by == Some(user_id))
}

/// Whether a table shows the node (or one above it) that has an owner: the owner of its items too.
fn has_owner_by_table(node_id: &str, accesses: &Accesses) -> bool {
    let nodes = &accesses.places().nodes;
    let mut seen: Vec<&str> = Vec::new();
    let mut waiting = vec![node_id];
    while let Some((id, place)) = waiting.pop().and_then(|id| Some((id, nodes.get(id)?))) {
        if seen.contains(&id) {
            continue;
        }
        seen.push(id);
        if owned_by_table(place, accesses) {
            return true;
        }
        waiting.extend(place.parent_ids.iter().map(String::as_str));
    }
    false
}

fn owned_by_table(place: &NodePlace, accesses: &Accesses) -> bool {
    place.effective_classes.iter().any(|class_id| accesses.granted().sharing.has_owner_of_items(class_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::test_helpers::*;
    use crate::access::{principals_of, Granted, Places};
    use AccessLevel::{Admin, Comment, Edit, Owner, View};

    fn op(table_id: &str, row_id: &str, principal: &str, level: &str) -> SetNodeGrantOp {
        SetNodeGrantOp { table_id: table_id.into(), row_id: row_id.into(), principal: principal.into(), level: level.into(), ..Default::default() }
    }

    fn grant(table_id: &str, row_id: &str, principal: &str, level: AccessLevel, given_by: &str) -> StoredGrant {
        StoredGrant { table_id: table_id.into(), row_id: row_id.into(), principal: principal.into(), access: level.into(), given_by: Some(given_by.into()) }
    }

    /// Tasks belong to Ana; Bob is an admin and Cid may edit and share for viewing. `item` is a task.
    fn world(person: &str) -> (Granted, Places, Vec<StoredGrant>) {
        let mut tasks = shared_table(&["task"], &[("user:ana", Owner), ("user:bob", Admin)]);
        tasks.grants.insert("user:cid".into(), Access::new(Edit, View));
        tasks.class_givers = [("task".to_string(), "user:ana".to_string())].into();
        let tables = [("task", shared_table(&["task"], &[("user:ana", Owner)])), ("tasks", tasks)];
        let granted = Granted::new(Arc::new(sharing(&tables)), &principals_of(Some(person), None), HashMap::new(), Default::default());
        let places = Places { nodes: places(&[("item", &["task"], &[])]), ..Default::default() };
        let grants = vec![
            grant("tables", "tasks", "user:ana", Owner, "ana"),
            grant("tables", "tasks", "user:bob", Admin, "ana"),
            grant("tables", "tasks", "user:dan", View, "cid"),
        ];
        (granted, places, grants)
    }

    fn refusal(person: &str, op: SetNodeGrantOp) -> Option<String> {
        let (granted, places, grants) = world(person);
        let of_subject: Vec<StoredGrant> = grants.into_iter().filter(|grant| grant.row_id == op.row_id).collect();
        grant_refusal(&op, Some(person), &principals_of(Some(person), None), &of_subject, &Accesses::new(&granted, &places))
    }

    #[test]
    fn tables_are_shared_by_who_may() {
        assert_eq!(refusal("ana", op("tables", "tasks", "user:eve", "owner")), None);
        assert_eq!(refusal("bob", op("tables", "tasks", "public", "view")), None);
        assert!(refusal("bob", op("tables", "tasks", "user:eve", "admin")).is_some());
        assert_eq!(refusal("cid", op("tables", "tasks", "user:eve", "view")), None);
        assert!(refusal("cid", op("tables", "tasks", "user:eve", "edit")).is_some());
        assert_eq!(refusal("cid", op("tables", "tasks", "user:dan", "")), None, "Cid gave it");
        assert!(refusal("ana", op("tables", "tasks", "user:ana", "")).is_some(), "the last owner");
        assert!(refusal("eve", op("tables", "tasks", "user:eve", "view")).is_some());
    }

    #[test]
    fn an_item_of_an_owned_table_needs_no_owner_of_its_own() {
        let (granted, places, _) = world("ana");
        let only_owner = [grant("nodes", "item", "user:ana", Owner, "ana")];
        let leave = |places: &Places| grant_refusal(&op("nodes", "item", "user:ana", ""), Some("ana"), &principals_of(Some("ana"), None), &only_owner, &Accesses::new(&granted, places));
        assert_eq!(leave(&places), None);
        let of_nobodys_class = Places { nodes: super::super::super::access::test_helpers::places(&[("item", &["lost"], &[])]), ..Default::default() };
        assert!(leave(&of_nobodys_class).is_some());
    }

    #[test]
    fn grants_are_told_to_who_manages_gave_or_has_them() {
        let bob = principals_of(Some("bob"), Some("bob@example.com"));
        let told = |principal: &str, given_by: Option<&str>, manages: bool| is_told_of_grant(principal, given_by, Some("bob"), &bob, manages);
        assert!(told("user:bob", None, false) && told("email:bob@example.com", None, false) && told("user:eve", Some("bob"), false));
        assert!(!told("user:eve", Some("ana"), false) && !told("user:eve", None, false) && told("user:eve", None, true));
        assert!(!told(PUBLIC_PRINCIPAL, Some("ana"), false), "the link of something public is not sent around");
        assert!(!is_told_of_grant("user:eve", None, None, &principals_of(None, None), false));
    }

    #[test]
    fn access_is_taken_away_whenever_that_arrives_and_given_back_only_by_a_later_change() {
        let stamp = |ms: u64| hlc::format(ms, 0, "phone");
        let applies = |current: Access, stored: u64, wanted: Access, made: u64| clock_of_changed_grant(current, &stamp(stored), wanted, &stamp(made));
        assert_eq!(applies(Access::NONE, 100, Edit.into(), 200), Some(stamp(200)));
        assert_eq!(applies(Access::NONE, 200, Edit.into(), 100), None, "given offline before it was taken away");
        assert_eq!(applies(Edit.into(), 200, Edit.into(), 200), None, "sent again");
        let taken = applies(Edit.into(), 200, Access::NONE, 100).unwrap();
        assert!(taken > stamp(200), "given by a device whose clock runs ahead: {taken}");
        assert!(applies(Edit.into(), 200, View.into(), 100).is_some() && applies(View.into(), 200, Comment.into(), 100).is_none());
        assert_eq!(clock_of_changed_grant(Access::NONE, "", View.into(), &stamp(1)), Some(stamp(1)), "the first one");
    }

    #[test]
    fn what_makes_no_sense_is_refused() {
        assert!(refusal("ana", op("tables", "tasks", "group:x", "view")).is_some());
        assert!(refusal("ana", op("tables", "tasks", "user:eve", "root")).is_some());
        assert!(refusal("ana", op("tables", "tasks", "user:eve", "none")).is_some());
        assert_eq!(wanted_access(&SetNodeGrantOp { share_up_to: "view".into(), ..op("tables", "tasks", "user:eve", "edit") }), Ok(Access::new(Edit, View)));
    }
}
