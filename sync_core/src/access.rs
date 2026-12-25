//! Sharing: who may do what with a node. Shared by the server (enforcement) and the browser (which
//! controls to offer). A grant gives a principal a level on a node and everything under it.

/// Ordered access levels: each includes everything below it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum AccessLevel {
    None,
    View,
    /// Can add notes (remarks that need no answer), not comments.
    Note,
    /// Can add notes and comments (remarks that ask for an answer or action).
    Comment,
    Edit,
    /// Can change who has access (except owners).
    Admin,
    Owner,
}

impl AccessLevel {
    pub const GRANTABLE: [AccessLevel; 6] = [
        AccessLevel::View,
        AccessLevel::Note,
        AccessLevel::Comment,
        AccessLevel::Edit,
        AccessLevel::Admin,
        AccessLevel::Owner,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            AccessLevel::None => "none",
            AccessLevel::View => "view",
            AccessLevel::Note => "note",
            AccessLevel::Comment => "comment",
            AccessLevel::Edit => "edit",
            AccessLevel::Admin => "admin",
            AccessLevel::Owner => "owner",
        }
    }

    pub fn parse(text: &str) -> Option<AccessLevel> {
        Self::GRANTABLE
            .into_iter()
            .chain([AccessLevel::None])
            .find(|level| level.as_str() == text)
    }

    /// Same numbering as the SQL function `access_rank` (none = 0 … owner = 6).
    pub fn rank(self) -> i32 {
        self as i32
    }

    pub fn from_rank(rank: i32) -> AccessLevel {
        Self::GRANTABLE
            .into_iter()
            .find(|level| level.rank() == rank)
            .unwrap_or(AccessLevel::None)
    }
}

impl serde::Serialize for AccessLevel {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl std::fmt::Display for AccessLevel {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Anyone, signed in or not.
pub const PUBLIC_PRINCIPAL: &str = "public";

/// For now everyone may see and edit everything: grants are still kept (the Share dialog works), but no access
/// check refuses anything below edit. Set to false to enforce sharing again.
pub const EVERYONE_EDITS_EVERYTHING: bool = true;

/// Tables the app makes on the device and never stores (the columns setup of table X is `__columns__:X`).
pub const VIRTUAL_TABLE_PREFIX: &str = "__columns__:";

pub fn user_principal(user_id: &str) -> String {
    format!("user:{user_id}")
}

/// A person known only by email (invited, or not signed in yet); matched case-insensitively.
pub fn email_principal(email: &str) -> String {
    format!("email:{}", email.trim().to_lowercase())
}

/// Every principal a request acts as: the user, their email, and the public.
pub fn principals_of(
    user_id: Option<&str>,
    email: Option<&str>,
) -> Vec<String> {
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
        Some(("email", address)) => {
            address.contains('@') && address == address.trim().to_lowercase()
        }
        _ => false,
    }
}

/// Why `actor_level` may not set `principal`'s grant from `current` to `wanted` (None = allowed).
/// Admins manage grants below owner; only owners add or remove owners.
pub fn grant_change_refusal(
    actor_level: AccessLevel,
    current: AccessLevel,
    wanted: AccessLevel,
) -> Option<String> {
    if actor_level < AccessLevel::Admin {
        return Some(format!("changing who has access needs admin access (you have {actor_level})"));
    }
    if (current == AccessLevel::Owner || wanted == AccessLevel::Owner)
        && actor_level < AccessLevel::Owner
    {
        return Some("only an owner can add or remove owners".to_string());
    }
    None
}

/// A person may revoke their own non-owner grant without Admin access.
pub fn may_revoke_own_grant(
    principals: &[String],
    target: &str,
    current: AccessLevel,
    wanted: AccessLevel,
) -> bool {
    wanted == AccessLevel::None
        && current < AccessLevel::Owner
        && principals.iter().any(|principal| principal == target)
}

/// A link grant is always bounded to editing; it must never confer sharing or ownership.
pub fn public_grant_refusal(
    principal: &str,
    wanted: AccessLevel,
) -> Option<String> {
    (principal == PUBLIC_PRINCIPAL && wanted > AccessLevel::Edit).then(|| {
        "anyone with the link may be granted edit access at most".to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_round_trip_and_order() {
        for level in AccessLevel::GRANTABLE {
            assert_eq!(AccessLevel::parse(level.as_str()), Some(level));
            assert_eq!(AccessLevel::from_rank(level.rank()), level);
        }
        assert!(
            AccessLevel::View < AccessLevel::Note
                && AccessLevel::Note < AccessLevel::Comment
                && AccessLevel::Admin < AccessLevel::Owner
        );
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
    fn only_owners_touch_owner_grants() {
        use AccessLevel::*;
        assert!(grant_change_refusal(Edit, None, View).is_some());
        assert!(grant_change_refusal(Admin, None, Edit).is_none());
        assert!(grant_change_refusal(Admin, None, Owner).is_some());
        assert!(grant_change_refusal(Admin, Owner, None).is_some());
        assert!(grant_change_refusal(Owner, Owner, None).is_none());
    }

    #[test]
    fn anyone_can_revoke_only_their_own_non_owner_grant() {
        let me = vec![
            "public".to_string(),
            "user:ana".to_string(),
            "email:ana@example.com".to_string(),
        ];
        assert!(may_revoke_own_grant(
            &me,
            "user:ana",
            AccessLevel::View,
            AccessLevel::None
        ));
        assert!(may_revoke_own_grant(
            &me,
            "email:ana@example.com",
            AccessLevel::Edit,
            AccessLevel::None
        ));
        assert!(!may_revoke_own_grant(
            &me,
            "user:bob",
            AccessLevel::View,
            AccessLevel::None
        ));
        assert!(!may_revoke_own_grant(
            &me,
            "user:ana",
            AccessLevel::View,
            AccessLevel::Edit
        ));
        assert!(!may_revoke_own_grant(
            &me,
            "user:ana",
            AccessLevel::Owner,
            AccessLevel::None
        ));
    }

    #[test]
    fn link_grants_never_include_sharing_or_ownership() {
        assert_eq!(
            public_grant_refusal(PUBLIC_PRINCIPAL, AccessLevel::View),
            None
        );
        assert_eq!(
            public_grant_refusal(PUBLIC_PRINCIPAL, AccessLevel::Edit),
            None
        );
        assert!(public_grant_refusal(PUBLIC_PRINCIPAL, AccessLevel::Admin)
            .is_some());
        assert!(public_grant_refusal(PUBLIC_PRINCIPAL, AccessLevel::Owner)
            .is_some());
        assert_eq!(public_grant_refusal("user:ana", AccessLevel::Owner), None);
    }
}
