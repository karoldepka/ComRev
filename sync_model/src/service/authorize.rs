//! Whether someone may apply an operation, and what goes with it.

use std::sync::Arc;

use super::request::{actor_principals, refused, Actor};
use super::SyncBackend;
use crate::access::{AccessLevel, Accesses, Links, Places};
use crate::permissions::{as_it_is_made, asked, grant_refusal, grants_of_maker, keeping_hidden_targets, needs_of, refusal_of, subjects_of_remark, Subject};
use crate::proto::{client_op::Payload, Remark, SetNodeGrantOp};

/// An operation someone may apply.
pub(super) struct Permit {
    /// What to apply. Nothing: it changes nothing for this person, who gets `answer`.
    pub payload: Option<Payload>,
    pub answer: Vec<u8>,
    /// What they are given of what they make, set before it is made: cut short in between, nothing is left that
    /// nobody can open.
    pub maker_grants: Vec<SetNodeGrantOp>,
    /// Where what it is about belongs, before it is applied.
    pub places: Arc<Places>,
    /// The remark it is about, as it is stored.
    pub stored_remark: Option<Remark>,
}

/// Refuses, with the reason, what `actor` may not do.
pub(super) async fn authorize<B: SyncBackend + ?Sized>(backend: &B, payload: Payload, actor: Option<&Actor>) -> anyhow::Result<Permit> {
    let person = actor.map(|actor| actor.user_id.as_str());
    let principals = actor_principals(actor);
    let stored_remark = match remark_id(&payload) {
        Some(id) => backend.stored_remark(id).await?,
        None => None,
    };
    let granted = backend.granted(&principals, &Links::Any).await?;
    let needs = needs_of(&payload, &granted.sharing, person, stored_remark.as_ref()).map_err(refused)?;
    let places = backend.places(&asked(&needs, &also_about(&payload, stored_remark.as_ref()))).await?;
    let accesses = Accesses::new(&granted, &places);
    if let Some(reason) = refusal_of(&needs, &accesses, person.is_some()) {
        return Err(refused(reason));
    }
    if let Payload::SetNodeGrant(op) = &payload {
        let grants = backend.stored_grants(&op.table_id, &op.row_id).await?;
        if let Some(reason) = grant_refusal(op, person, &principals, &grants, &accesses) {
            return Err(refused(reason));
        }
    }
    let maker_grants = grants_of_maker(&payload, &needs, person, &accesses);
    let payload = as_permitted(payload, stored_remark.as_ref(), &accesses).map_err(refused)?;
    let answer = if payload.is_none() { b"\"\"".to_vec() } else { vec![] };
    Ok(Permit { payload, answer, maker_grants, places, stored_remark })
}

fn remark_id(payload: &Payload) -> Option<&str> {
    match payload {
        Payload::UpsertRemark(op) => Some(&op.id),
        Payload::DeleteRemark(op) => Some(&op.id),
        _ => None,
    }
}

/// What an operation is about beyond its needs.
fn also_about(payload: &Payload, stored_remark: Option<&Remark>) -> Vec<Subject> {
    match payload {
        Payload::TouchRow(op) => vec![Subject::of_row(&op.table_id, &op.row_id)],
        _ => stored_remark.map(subjects_of_remark).unwrap_or_default(),
    }
}

/// The operation as this person may do it (None: it does nothing).
fn as_permitted(payload: Payload, stored_remark: Option<&Remark>, accesses: &Accesses) -> Result<Option<Payload>, String> {
    Ok(Some(match payload {
        Payload::UpsertRemark(op) => Payload::UpsertRemark(keeping_hidden_targets(op, stored_remark, accesses)),
        Payload::CreateRow(op) => Payload::CreateRow(as_it_is_made(op, &accesses.granted().sharing)?),
        // Opened by someone who may only look: not refused (they did nothing wrong), nor noted in what others see.
        Payload::TouchRow(op) if Subject::of_row(&op.table_id, &op.row_id).access(accesses).level() < AccessLevel::Edit => return Ok(None),
        payload => payload,
    }))
}
