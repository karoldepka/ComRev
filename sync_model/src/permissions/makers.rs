//! What whoever makes something is given of it.

use super::{class_ids_of_new_row, new_row_values, Need};
use crate::access::{user_principal, Access, AccessLevel, Accesses, PUBLIC_PRINCIPAL, TABLES_REGISTRY};
use crate::proto::{client_op::Payload, CreateRowOp, SetNodeGrantOp};

/// Names a node in a grant, whatever table shows it.
const ANY_NODE: &str = "nodes";

/// The grants to set before `payload` is applied: a table or a class belongs to who makes it, any other item only
/// where they could not edit it otherwise. What is there already gives nothing: it has who it has. What someone makes
/// signed out is open to everyone, as nobody could open it again.
pub fn grants_of_maker(payload: &Payload, needs: &[Need], person: Option<&str>, accesses: &Accesses) -> Vec<SetNodeGrantOp> {
    let made_table = matches!(payload, Payload::CreateRow(op) if op.table_id == TABLES_REGISTRY);
    let table_id = if made_table { TABLES_REGISTRY } else { ANY_NODE };
    let new_classes = needs.iter().filter_map(|need| match need {
        Need::MakeClass(id) if !accesses.granted().sharing.is_class(id) => Some(id),
        _ => None,
    });
    let mut grants: Vec<SetNodeGrantOp> = new_classes.map(|id| grant_of_maker(table_id, id, person, access_to_new_class(id, accesses))).collect();
    if let Payload::CreateRow(op) = payload {
        if grants.is_empty() && !made_table && needs_an_owner(op, accesses) {
            grants.push(grant_of_maker(ANY_NODE, &op.row_id, person, Access::OWNER));
        }
    }
    grants
}

/// Who makes a class of an item that was there before gets no more than they have of the item.
fn access_to_new_class(id: &str, accesses: &Accesses) -> Access {
    if accesses.places().nodes.contains_key(id) { accesses.node(id) } else { Access::OWNER }
}

fn needs_an_owner(op: &CreateRowOp, accesses: &Accesses) -> bool {
    if accesses.places().nodes.contains_key(&op.row_id) {
        return false;
    }
    let class_ids = class_ids_of_new_row(op, &new_row_values(op).unwrap_or_default(), &accesses.granted().sharing);
    let made_under = Some(op.parent_id.as_str()).filter(|id| !id.is_empty());
    accesses.new_node(&op.row_id, &class_ids, made_under).level() < AccessLevel::Edit
}

fn grant_of_maker(table_id: &str, row_id: &str, person: Option<&str>, access: Access) -> SetNodeGrantOp {
    let (principal, access) = match person {
        Some(user_id) => (user_principal(user_id), access),
        None => (PUBLIC_PRINCIPAL.to_string(), Access::from(AccessLevel::Edit)),
    };
    // Admins and owners may share anyway: only an editor's right to is kept with the grant.
    let share_up_to = if access.level() == AccessLevel::Edit { access.share_up_to() } else { AccessLevel::None };
    SetNodeGrantOp {
        table_id: table_id.to_string(),
        row_id: row_id.to_string(),
        principal,
        level: access.level().to_string(),
        share_up_to: if share_up_to == AccessLevel::None { String::new() } else { share_up_to.to_string() },
    }
}
