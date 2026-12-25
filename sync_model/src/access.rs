//! Sharing: who may do what with a node. The same rules on the server (which enforces them) and in the browser
//! (which offers only what is allowed). A grant gives a principal an access on a table or a node and everything
//! under it. What a table passes on is in `tables`, what someone's grants add up to in `granted`, and what they give
//! on a node or a column in `places`.

mod classes;
mod granted;
mod links;
mod places;
mod tables;
#[cfg(test)]
pub(crate) mod test_helpers;

pub use classes::ClassTree;
pub use granted::{GivenNodes, Granted, GrantedTable, Reach};
pub use links::{Links, LINKS_HEADER};
pub use places::{Accesses, NodeAccesses, NodePlace, NodePlaces, Places, CLASS_OF_CLASSES, COLUMNS_SCOPE, COMMON_CLASSES, TABLES_REGISTRY};
pub use tables::{PassedOn, SharedTable, Sharing};

/// Ordered access levels: each includes everything below it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum AccessLevel {
    #[default]
    None,
    View,
    /// Can read and add comments (remarks that ask for an answer or action), not notes.
    Comment,
    /// Can add notes to cells too.
    Note,
    Edit,
    /// Can change who has access (except admins and owners).
    Admin,
    Owner,
}

impl AccessLevel {
    pub const GRANTABLE: [AccessLevel; 6] =
        [AccessLevel::View, AccessLevel::Comment, AccessLevel::Note, AccessLevel::Edit, AccessLevel::Admin, AccessLevel::Owner];

    pub fn as_str(self) -> &'static str {
        match self {
            AccessLevel::None => "none",
            AccessLevel::View => "view",
            AccessLevel::Comment => "comment",
            AccessLevel::Note => "note",
            AccessLevel::Edit => "edit",
            AccessLevel::Admin => "admin",
            AccessLevel::Owner => "owner",
        }
    }

    pub fn parse(text: &str) -> Option<AccessLevel> {
        Self::GRANTABLE.into_iter().chain([AccessLevel::None]).find(|level| level.as_str() == text)
    }

    /// From none = 0 to owner = 6.
    pub fn rank(self) -> i32 {
        self as i32
    }

    pub fn from_rank(rank: i32) -> AccessLevel {
        Self::GRANTABLE.into_iter().find(|level| level.rank() == rank).unwrap_or(AccessLevel::None)
    }
}

impl serde::Serialize for AccessLevel {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> serde::Deserialize<'de> for AccessLevel {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        AccessLevel::parse(&text).ok_or_else(|| serde::de::Error::custom(format!("unknown access level '{text}'")))
    }
}

impl std::fmt::Display for AccessLevel {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// What someone may do with a node: a level and, for an editor, up to which level they may share it with others.
/// Ordered: of two accesses to one node the greater counts (`max`), and one passed on is capped with `min` (the
/// smaller of two never holds more than the other, in the level or in the right to share).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, serde::Serialize, serde::Deserialize)]
#[serde(from = "AccessFields")]
pub struct Access {
    level: AccessLevel,
    /// Set for editors only as they were given it; admins and owners may share up to Edit anyway, others nothing.
    share_up_to: AccessLevel,
}

/// `Access` as it is stored: only `new` puts it together, so a right to share never comes without Edit.
#[derive(serde::Deserialize)]
struct AccessFields {
    level: AccessLevel,
    #[serde(default)]
    share_up_to: AccessLevel,
}

impl From<AccessFields> for Access {
    fn from(fields: AccessFields) -> Self {
        Access::new(fields.level, fields.share_up_to)
    }
}

impl From<AccessLevel> for Access {
    fn from(level: AccessLevel) -> Self {
        Access::new(level, AccessLevel::None)
    }
}

impl Access {
    pub const NONE: Access = Access { level: AccessLevel::None, share_up_to: AccessLevel::None };
    pub const OWNER: Access = Access { level: AccessLevel::Owner, share_up_to: AccessLevel::Edit };

    pub fn new(level: AccessLevel, share_up_to: AccessLevel) -> Access {
        let share_up_to = match level {
            AccessLevel::Admin | AccessLevel::Owner => AccessLevel::Edit,
            AccessLevel::Edit => share_up_to.min(AccessLevel::Edit),
            _ => AccessLevel::None,
        };
        Access { level, share_up_to }
    }

    pub fn level(self) -> AccessLevel {
        self.level
    }

    pub fn share_up_to(self) -> AccessLevel {
        self.share_up_to
    }

    /// The most they may give to others.
    pub fn may_give(self) -> Access {
        match self.level {
            AccessLevel::Owner => Access::OWNER,
            AccessLevel::Admin => Access::new(AccessLevel::Edit, AccessLevel::Edit),
            _ => Access::from(self.share_up_to),
        }
    }
}

/// Anyone, signed in or not.
pub const PUBLIC_PRINCIPAL: &str = "public";

/// Tables the app makes on the device and never stores (the columns setup of table X is `__columns__:X`).
pub const VIRTUAL_TABLE_PREFIX: &str = "__columns__:";

pub fn user_principal(user_id: &str) -> String {
    format!("user:{user_id}")
}

pub fn user_id_of(principal: &str) -> Option<&str> {
    principal.strip_prefix("user:")
}

/// A person known only by email (invited, or not signed in yet); matched case-insensitively.
pub fn email_principal(email: &str) -> String {
    format!("email:{}", email.trim().to_lowercase())
}

/// Every principal a request acts as: the user, their email, and the public.
pub fn principals_of(user_id: Option<&str>, email: Option<&str>) -> Vec<String> {
    let mut principals = vec![PUBLIC_PRINCIPAL.to_string()];
    if let Some(user_id) = user_id {
        principals.push(user_principal(user_id));
    }
    if let Some(email) = email.filter(|email| !email.trim().is_empty()) {
        principals.push(email_principal(email));
    }
    principals
}

/// Whether `principal` is one this system can store ("public", "user:<id>", "email:<address>").
pub fn is_valid_principal(principal: &str) -> bool {
    if principal == PUBLIC_PRINCIPAL {
        return true;
    }
    match principal.split_once(':') {
        Some(("user", id)) => !id.is_empty(),
        Some(("email", address)) => address.contains('@') && address == address.trim().to_lowercase(),
        _ => false,
    }
}

/// One grant about to change: from what `principal` has by it now to what it should give.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GrantChange<'a> {
    pub principal: &'a str,
    /// What the grant gives now (`Access::NONE`: there is none).
    pub current: Access,
    /// What it should give (`Access::NONE`: remove it).
    pub wanted: Access,
    /// Whoever changes it gave it in the first place.
    pub given_by_actor: bool,
    /// It is the access of whoever changes it.
    pub own: bool,
    /// The node has an owner besides this grant.
    pub another_owner: bool,
}

/// Why someone with `actor` access to a node may not make this change of its grants (None = allowed).
///
/// One rule: you give and take away only levels below your own; owners also make and remove owners. An editor who
/// may share takes away only what they gave. Everyone may give up their own access, except the last owner.
pub fn grant_change_refusal(actor: Access, change: &GrantChange) -> Option<String> {
    use AccessLevel::{Admin, Edit, Owner};
    let GrantChange { current, wanted, .. } = *change;
    if current == wanted {
        return None;
    }
    if current.level == Owner && wanted.level < Owner && !change.another_owner {
        return Some("this is the last owner: make someone else an owner first".to_string());
    }
    let only_less = wanted < current;
    if change.own && only_less {
        return None;
    }
    if change.principal == PUBLIC_PRINCIPAL {
        return public_change_refusal(actor, wanted);
    }
    match actor.level {
        Owner => None,
        Admin if current.level >= Admin => Some("only an owner can change the access of an admin or an owner".to_string()),
        Admin if wanted.level >= Admin => Some("only an owner can make someone an admin or an owner".to_string()),
        Admin => None,
        Edit if actor.share_up_to > AccessLevel::None => sharer_change_refusal(actor, change, only_less),
        level => Some(format!("changing who has access needs the right to share it (you have {level})")),
    }
}

/// "Anyone with the link" is opened and closed by admins and owners only, and never lets anyone share further.
fn public_change_refusal(actor: Access, wanted: Access) -> Option<String> {
    if actor.level < AccessLevel::Admin {
        return Some(format!("only an admin or an owner can change what anyone with the link may do (you have {})", actor.level));
    }
    if wanted.level > AccessLevel::Edit || wanted.share_up_to > AccessLevel::None {
        return Some("anyone with the link can get edit access at most, without the right to share".to_string());
    }
    None
}

/// An editor with the right to share: up to that level, and taking away only what they gave.
fn sharer_change_refusal(actor: Access, change: &GrantChange, only_less: bool) -> Option<String> {
    if only_less {
        return (!change.given_by_actor)
            .then(|| "only whoever gave this access, an admin or an owner can take it away".to_string());
    }
    let most = actor.may_give();
    if change.wanted.level > most.level {
        return Some(format!("you may share up to {} access", most.level));
    }
    (change.wanted.share_up_to > most.share_up_to).then(|| "only an admin or an owner can let others share".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use AccessLevel::{Admin, Comment, Edit, Note, Owner, View};

    #[test]
    fn levels_round_trip_and_order() {
        for level in AccessLevel::GRANTABLE {
            assert_eq!(AccessLevel::parse(level.as_str()), Some(level));
            assert_eq!(AccessLevel::from_rank(level.rank()), level);
        }
        assert!(AccessLevel::GRANTABLE.windows(2).all(|pair| pair[0] < pair[1]));
        assert!(Comment < Note, "adding notes comes above commenting");
        assert_eq!(AccessLevel::parse("root"), None);
    }

    #[test]
    fn principals_include_public_user_and_lowercased_email() {
        assert_eq!(principals_of(None, None), vec!["public"]);
        assert_eq!(
            principals_of(Some("u1"), Some(" Ana@Example.com ")),
            vec!["public", "user:u1", "email:ana@example.com"]
        );
        assert!(is_valid_principal("email:ana@example.com"));
        assert!(!is_valid_principal("email:Ana@example.com"));
        assert!(!is_valid_principal("group:x"));
    }

    #[test]
    fn only_editors_hold_a_right_to_share_of_their_own() {
        assert_eq!(Access::new(View, Edit), Access::from(View), "not without edit access");
        assert_eq!(Access::new(Edit, Owner).share_up_to(), Edit, "never above edit");
        assert_eq!(Access::from(Admin).share_up_to(), Edit);
        assert_eq!(Access::from(Owner), Access::OWNER);
        assert!(Access::new(Edit, View) > Access::from(Edit) && Access::from(Admin) > Access::new(Edit, Edit));
    }

    #[test]
    fn what_someone_may_give_is_below_their_own_level() {
        assert_eq!(Access::OWNER.may_give(), Access::OWNER);
        assert_eq!(Access::from(Admin).may_give(), Access::new(Edit, Edit));
        assert_eq!(Access::new(Edit, Comment).may_give(), Access::from(Comment));
        assert_eq!(Access::from(Edit).may_give(), Access::NONE);
        assert_eq!(Access::from(Note).may_give(), Access::NONE);
    }

    #[test]
    fn the_smaller_of_two_accesses_holds_no_more_than_the_other() {
        let levels = || AccessLevel::GRANTABLE.into_iter().chain([AccessLevel::None]);
        let all: Vec<Access> = levels().flat_map(|level| levels().map(move |share_up_to| Access::new(level, share_up_to))).collect();
        for (first, second) in all.iter().flat_map(|first| all.iter().map(move |second| (*first, *second))) {
            let smaller = first.min(second);
            for other in [first, second] {
                assert!(smaller.level() <= other.level() && smaller.share_up_to() <= other.share_up_to(), "{first:?} {second:?}");
            }
        }
    }

    #[test]
    fn an_access_is_stored_and_read_back() {
        let stored = serde_json::to_string(&Access::new(Edit, View)).unwrap();
        assert_eq!(stored, r#"{"level":"edit","share_up_to":"view"}"#);
        assert_eq!(serde_json::from_str::<Access>(&stored).unwrap(), Access::new(Edit, View));
        assert_eq!(serde_json::from_str::<Access>(r#"{"level":"view","share_up_to":"edit"}"#).unwrap(), Access::from(View));
        assert_eq!(serde_json::from_str::<Access>(r#"{"level":"owner"}"#).unwrap(), Access::OWNER);
        assert!(serde_json::from_str::<Access>(r#"{"level":"root"}"#).is_err());
    }

    // ── Changing grants ───────────────────────────────────────────────────────

    /// Ana's grant, changed by someone else who did not give it, on a node with another owner.
    fn change(current: impl Into<Access>, wanted: impl Into<Access>) -> GrantChange<'static> {
        GrantChange { principal: "user:ana", current: current.into(), wanted: wanted.into(), given_by_actor: false, own: false, another_owner: true }
    }

    fn allowed(actor: impl Into<Access>, change: GrantChange) -> bool {
        grant_change_refusal(actor.into(), &change).is_none()
    }

    #[test]
    fn without_a_right_to_share_nobody_is_let_in() {
        for level in [AccessLevel::None, View, Comment, Note, Edit] {
            assert!(!allowed(level, change(Access::NONE, View)), "{level}");
            assert!(!allowed(level, change(View, Access::NONE)), "{level}");
        }
    }

    #[test]
    fn an_editor_shares_up_to_their_right_and_takes_back_what_they_gave() {
        let sharer = Access::new(Edit, Comment);
        assert!(allowed(sharer, change(Access::NONE, Comment)));
        assert!(allowed(sharer, change(View, Comment)), "raising someone within the right");
        assert!(!allowed(sharer, change(Access::NONE, Note)));
        assert!(!allowed(sharer, change(View, Access::NONE)), "given by someone else");
        assert!(allowed(sharer, GrantChange { given_by_actor: true, ..change(Comment, View) }));
        assert!(allowed(sharer, GrantChange { given_by_actor: true, ..change(Comment, Access::NONE) }));
        let full = Access::new(Edit, Edit);
        assert!(allowed(full, change(Access::NONE, Edit)));
        assert!(!allowed(full, change(Access::NONE, Access::new(Edit, View))), "the right to share comes from admins and owners");
    }

    #[test]
    fn admins_manage_everything_below_admin() {
        assert!(allowed(Admin, change(Access::NONE, Access::new(Edit, Edit))));
        assert!(allowed(Admin, change(Access::new(Edit, Edit), Access::NONE)), "whoever gave it");
        assert!(!allowed(Admin, change(Access::NONE, Admin)));
        assert!(!allowed(Admin, change(Admin, View)), "one admin can't lock another out");
        assert!(!allowed(Admin, change(Owner, Access::NONE)));
    }

    #[test]
    fn owners_make_and_remove_admins_and_owners_but_never_the_last_owner() {
        assert!(allowed(Owner, change(Access::NONE, Owner)));
        assert!(allowed(Owner, change(Admin, Access::NONE)));
        assert!(allowed(Owner, change(Owner, Access::NONE)));
        let last = GrantChange { own: true, another_owner: false, ..change(Owner, Access::NONE) };
        assert!(!allowed(Owner, last.clone()));
        assert!(!allowed(Owner, GrantChange { wanted: Admin.into(), ..last.clone() }), "nor stepping down to admin");
        assert!(allowed(Owner, GrantChange { another_owner: true, ..last }));
    }

    #[test]
    fn everyone_may_give_up_their_own_access_but_not_raise_it() {
        for level in [View, Comment, Note, Edit, Admin] {
            assert!(allowed(level, GrantChange { own: true, ..change(level, Access::NONE) }), "{level}");
        }
        assert!(allowed(Admin, GrantChange { own: true, ..change(Admin, Edit) }));
        assert!(!allowed(Admin, GrantChange { own: true, ..change(Admin, Owner) }));
        assert!(!allowed(Edit, GrantChange { own: true, ..change(Edit, Access::new(Edit, View)) }));
    }

    #[test]
    fn anyone_with_the_link_is_opened_by_admins_and_owners_only() {
        let public = |current: Access, wanted: Access| GrantChange { principal: PUBLIC_PRINCIPAL, ..change(current, wanted) };
        assert!(!allowed(Access::new(Edit, Edit), public(Access::NONE, View.into())));
        assert!(!allowed(Access::new(Edit, Edit), GrantChange { given_by_actor: true, ..public(View.into(), Access::NONE) }));
        assert!(allowed(Admin, public(Access::NONE, Edit.into())));
        assert!(!allowed(Owner, public(Access::NONE, Admin.into())));
        assert!(!allowed(Owner, public(Access::NONE, Access::new(Edit, View))));
        assert!(allowed(Owner, public(Edit.into(), Access::NONE)));
    }
}
