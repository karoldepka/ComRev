//! The request being served: who sent it, which edit it is, and how it is refused.

use crate::access::{principals_of, Links};
use crate::proto::ClientOp;

// ── Refusals ──────────────────────────────────────────────────────────────────

/// A definite "no" to an op (not allowed, invalid): sending it again would get the same answer, so the client
/// keeps it as refused. Every other failure is taken as temporary and the op is sent again.
#[derive(Debug)]
pub struct Refused(pub String);

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Refused {}

pub fn refused(message: impl Into<String>) -> anyhow::Error {
    anyhow::Error::new(Refused(message.into()))
}

// ── Who is acting ─────────────────────────────────────────────────────────────

/// The signed-in user behind a request (verified by the server before it reaches the service).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Actor {
    pub user_id: String,
    pub email: Option<String>,
}

impl Actor {
    /// Everyone this person counts as in grants.
    pub fn principals(&self) -> Vec<String> {
        principals_of(Some(&self.user_id), self.email.as_deref())
    }
}

/// Every principal `actor` acts as (signed out: only the public).
pub fn actor_principals(actor: Option<&Actor>) -> Vec<String> {
    actor.map_or_else(|| principals_of(None, None), Actor::principals)
}

tokio::task_local! {
    static CURRENT_ACTOR: Option<Actor>;
}

/// The user the current request runs for (None when signed out, or outside a request).
pub fn current_actor() -> Option<Actor> {
    CURRENT_ACTOR.try_with(Clone::clone).ok().flatten()
}

/// Runs `work` as `actor` (see current_actor).
pub async fn with_actor<F: std::future::Future>(actor: Option<Actor>, work: F) -> F::Output {
    CURRENT_ACTOR.scope(actor, work).await
}

tokio::task_local! {
    static SHOWN_LINKS: Links;
}

/// The links the current request shows (see `Links`).
pub fn shown_links() -> Links {
    SHOWN_LINKS.try_with(Clone::clone).unwrap_or_default()
}

/// Runs `work` as a request that shows these links.
pub async fn with_links<F: std::future::Future>(links: Links, work: F) -> F::Output {
    SHOWN_LINKS.scope(links, work).await
}

/// One edit as its device made it: its writes are logged under ids made from its clock.
struct EditLog {
    /// The device clock of the edit, as sent.
    clock: String,
    base: String,
    writes: std::sync::atomic::AtomicU32,
}

tokio::task_local! {
    static CURRENT_EDIT: EditLog;
}

/// The operation's own id; for an op from an older build without one, its clock (as unique, but not random).
pub(super) fn operation_id_of(op: &ClientOp) -> String {
    if !op.operation_id.is_empty() {
        return op.operation_id.clone();
    }
    op.hlc.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect()
}

/// Runs `work` as one operation, which the device stamped `device_hlc`. Its id is the same when it is sent again
/// (a retry, another tab), so its writes are logged once (see next_edit_log_id).
pub async fn with_edit<F: std::future::Future>(operation_id: &str, device_hlc: &str, work: F) -> F::Output {
    if operation_id.is_empty() {
        return work.await;
    }
    let edit = EditLog { clock: device_hlc.to_string(), base: operation_id.to_string(), writes: std::sync::atomic::AtomicU32::new(0) };
    CURRENT_EDIT.scope(edit, work).await
}

/// The device clock of the edit being applied (empty outside one): events carry it, so a device holding a later
/// edit of the same cell does not show an older value coming back.
pub fn current_edit_clock() -> String {
    CURRENT_EDIT.try_with(|edit| edit.clock.clone()).unwrap_or_default()
}

/// The operations-log id of the current operation's next write (its first: the operation's id; then `__2`,
/// `__3`…); None outside an operation.
pub fn next_edit_log_id() -> Option<String> {
    CURRENT_EDIT
        .try_with(|edit| match edit.writes.fetch_add(1, std::sync::atomic::Ordering::Relaxed) {
            0 => edit.base.clone(),
            done => format!("{}__{}", edit.base, done + 1),
        })
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn current_actor_is_scoped_to_the_work() {
        assert_eq!(current_actor(), None);
        let ana = Actor { user_id: "u1".into(), email: Some("ana@example.com".into()) };
        let seen = with_actor(Some(ana.clone()), async { current_actor() }).await;
        assert_eq!(seen, Some(ana));
        assert_eq!(current_actor(), None, "outside the scope nobody is acting");
    }

    #[tokio::test]
    async fn an_edit_sent_again_is_logged_under_the_same_ids() {
        let ids = || with_edit("V1StGXR8Z5jdHi6BmyT3a", "1796640074140-00000-I3S5qbFf", async { (next_edit_log_id(), next_edit_log_id()) });
        let first = ids().await;
        assert_eq!(first, (Some("V1StGXR8Z5jdHi6BmyT3a".into()), Some("V1StGXR8Z5jdHi6BmyT3a__2".into())));
        assert_eq!(ids().await, first);
        assert_eq!(next_edit_log_id(), None);
        assert_eq!(with_edit("", "", async { next_edit_log_id() }).await, None);
    }
}
