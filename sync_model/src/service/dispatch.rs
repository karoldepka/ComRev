//! Applies an operation to the store, whatever it is, and tells what happened.

use super::events::*;
use super::{refused, CellWriteResult, SyncBackend};
use crate::proto::{client_op::Payload as OpPayload, *};

/// Applies an op; `hlc` is when it was done (cells and moves keep the later of concurrent edits).
/// Returns the events to broadcast and the response for the sender.
pub(super) async fn dispatch<B: SyncBackend + ?Sized>(backend: &B, op_id: &str, payload: OpPayload, hlc: &str) -> anyhow::Result<(Vec<ServerEvent>, Vec<u8>)> {
    match payload {
        OpPayload::UpsertFlag(p) => {
            let id = record_id(op_id, &p.id);
            let f = backend.upsert_flag(&id, &p.key, &p.color).await?;
            let resp = serde_json::to_vec(&serde_json::json!({ "id": f.id, "key": f.key, "color": f.color }))?;
            Ok((vec![flag_event(EventKind::Upsert, f)], resp))
        }
        OpPayload::DeleteFlag(p) => {
            backend.delete_flag(&p.key).await?;
            Ok((vec![flag_event(EventKind::Delete, Flag { id: String::new(), key: p.key, color: String::new() })], vec![]))
        }
        OpPayload::UpsertRemark(p) => {
            let r = backend.upsert_remark(p).await?;
            let resp = serde_json::to_vec(&serde_json::json!({ "id": r.id, "body": r.body, "kind": r.kind }))?;
            Ok((vec![remark_event(EventKind::Upsert, r)], resp))
        }
        OpPayload::DeleteRemark(p) => {
            backend.delete_remark(&p.id).await?;
            Ok((vec![remark_event(EventKind::Delete, Remark { id: p.id, ..Default::default() })], vec![]))
        }
        OpPayload::AddHiddenRow(p) => {
            let id = record_id(op_id, &p.id);
            let row = backend.add_hidden_row(&id, &p.row_id).await?;
            let resp = serde_json::to_vec(&serde_json::json!({ "id": row.id, "row_id": row.row_id }))?;
            Ok((vec![hidden_row_event(EventKind::Upsert, row)], resp))
        }
        OpPayload::RemoveHiddenRow(p) => {
            backend.remove_hidden_row(&p.row_id).await?;
            Ok((vec![hidden_row_event(EventKind::Delete, HiddenRow { id: String::new(), row_id: p.row_id })], vec![]))
        }
        OpPayload::AddHiddenCol(p) => {
            let id = record_id(op_id, &p.id);
            let col = backend.add_hidden_col(&id, &p.column_id).await?;
            let resp = serde_json::to_vec(&serde_json::json!({ "id": col.id }))?;
            Ok((vec![hidden_col_event(EventKind::Upsert, col)], resp))
        }
        OpPayload::RemoveHiddenCol(p) => {
            backend.remove_hidden_col(&p.column_id).await?;
            Ok((vec![hidden_col_event(EventKind::Delete, HiddenCol { id: String::new(), column_id: p.column_id })], vec![]))
        }
        OpPayload::CreateCustomCol(p) => {
            let table_id = required_table_id(p.table_id.clone(), "CreateCustomCol")?;
            let id = record_id(op_id, &p.id);
            let col = backend.create_custom_col(&table_id, &id, p).await?;
            let resp = serde_json::to_vec(&serde_json::json!({ "id": col.id }))?;
            Ok((vec![custom_col_event(EventKind::Upsert, col)], resp))
        }
        OpPayload::DeleteCustomCol(p) => {
            backend.delete_custom_col(&p.id).await?;
            Ok((vec![custom_col_event(EventKind::Delete, CustomCol { id: p.id, ..Default::default() })], vec![]))
        }
        OpPayload::CreateRowClass(p) => {
            required_table_id(p.table_id.clone(), "CreateRowClass")?;
            let row_class = backend.create_row_class(p).await?;
            let resp = serde_json::to_vec(&serde_json::json!({
                "id": row_class.id,
                "table_id": row_class.table_id,
                "name": row_class.name,
                "color": row_class.color,
            }))?;
            Ok((vec![row_class_event(EventKind::Upsert, row_class)], resp))
        }
        OpPayload::DeleteRowClass(p) => {
            let table_id = required_table_id(p.table_id, "DeleteRowClass")?;
            backend.delete_row_class(&table_id, &p.id).await?;
            Ok((vec![row_class_event(EventKind::Delete, RowClass { id: p.id, table_id, ..Default::default() })], vec![]))
        }
        OpPayload::SetManyToMany(p) => {
            required_table_id(p.table_id.clone(), "SetManyToMany")?;
            let value = backend.set_many_to_many(p).await?;
            let resp = serde_json::to_vec(&serde_json::json!({
                "table_id": value.table_id,
                "row_id": value.row_id,
                "field_id": value.field_id,
                "item_ids": value.item_ids,
            }))?;
            Ok((vec![many_to_many_event(EventKind::Upsert, value)], resp))
        }
        OpPayload::CreateRow(p) => {
            let table_id = required_table_id(p.table_id.clone(), "CreateRow")?;
            let row_id = p.row_id.clone();
            // Under its parent first: cut short between the two, the parent names a child still to be made (as a
            // copied tree does), never a node nobody finds.
            let placed = match place_of_new_row(&p) {
                Some(place) => Some(backend.place_relation_item(place).await?),
                None => None,
            };
            let row = backend.create_row(p).await?;
            let resp = serde_json::to_vec(&row)?;
            let mut events = vec![row_created_event(table_id, row_id, row.to_string())];
            events.extend(placed.map(|value| many_to_many_event(EventKind::Upsert, value)));
            Ok((events, resp))
        }
        OpPayload::DeleteRow(p) => {
            let table_id = required_table_id(p.table_id, "DeleteRow")?;
            backend.delete_row(&table_id, &p.row_id).await?;
            Ok((vec![row_deleted_event(table_id, p.row_id)], vec![]))
        }
        OpPayload::PlaceRelationItem(p) => {
            required_table_id(p.table_id.clone(), "PlaceRelationItem")?;
            let value = backend.place_relation_item(p).await?;
            let resp = serde_json::to_vec(&serde_json::json!({ "row_id": value.row_id, "item_ids": value.item_ids }))?;
            Ok((vec![many_to_many_event(EventKind::Upsert, value)], resp))
        }
        OpPayload::RemoveRelationItem(p) => {
            required_table_id(p.table_id.clone(), "RemoveRelationItem")?;
            let value = backend.remove_relation_item(p).await?;
            let resp = serde_json::to_vec(&serde_json::json!({ "row_id": value.row_id, "item_ids": value.item_ids }))?;
            Ok((vec![many_to_many_event(EventKind::Upsert, value)], resp))
        }
        OpPayload::PlaceRow(p) => {
            let table_id = required_table_id(p.table_id.clone(), "PlaceRow")?;
            let row_id = p.row_id.clone();
            let position = backend.place_row(p).await?;
            let value_json = serde_json::to_string(&position)?;
            Ok((vec![cell_value_event(table_id, row_id, "position", value_json.clone())], value_json.into_bytes()))
        }
        OpPayload::RestoreRow(p) => {
            let table_id = required_table_id(p.table_id, "RestoreRow")?;
            let row = backend.restore_row(&table_id, &p.row_id).await?;
            let resp = serde_json::to_vec(&row)?;
            Ok((vec![row_created_event(table_id, p.row_id, row.to_string())], resp))
        }
        OpPayload::TouchRow(p) => {
            let table_id = required_table_id(p.table_id, "TouchRow")?;
            let stored = backend.touch_row(&table_id, &p.row_id, &p.when).await?;
            let value_json = serde_json::to_string(&stored)?;
            // No such node: nothing stamped, nothing to tell anyone.
            let events = if stored.is_empty() { vec![] } else { vec![cell_value_event(table_id, p.row_id, "when_last_touched", value_json.clone())] };
            Ok((events, value_json.into_bytes()))
        }
        OpPayload::SetMatrixCell(p) => {
            required_table_id(p.table_id.clone(), "SetMatrixCell")?;
            let event = matrix_cell_event(&p);
            backend.set_matrix_cell(p).await?;
            Ok((vec![event], vec![]))
        }
        OpPayload::PatchCell(p) => {
            required_table_id(p.table_id.clone(), "PatchCell")?;
            let (table_id, row_id, col_id) = (p.table_id.clone(), p.row_id.clone(), p.col_id.clone());
            let sent_value = p.value_json.clone();
            // Everyone (the sender too, whose screen shows its own value) gets what is stored now: the sent
            // value, both edits merged, or (an older edit, not written) the value that won.
            let mut conflict = None;
            let (applied, merged, value) = match backend.patch_cell(p, hlc).await? {
                CellWriteResult::Written => (true, false, sent_value),
                CellWriteResult::Merged(value) => (true, true, value),
                CellWriteResult::NotApplied(value) => (false, false, value),
                CellWriteResult::Conflict { value, field, values, field_hlc } => {
                    conflict = Some(cell_value_event_at(&table_id, &row_id, field, values, field_hlc));
                    (true, false, value)
                }
            };
            let resp = serde_json::to_vec(&serde_json::json!({ "applied": applied, "merged": merged, "conflict": conflict.is_some() }))?;
            let mut events = vec![cell_value_event(table_id, row_id, col_id, value)];
            events.extend(conflict);
            Ok((events, resp))
        }
        OpPayload::MoveRelationItem(p) => {
            required_table_id(p.table_id.clone(), "MoveRelationItem")?;
            // Not applied: a later move of the item stands; the lists still go out, so the sender's screen
            // (which shows its own move) shows where the item is.
            let (applied, lists) = backend.move_relation_item(p, hlc).await?;
            let resp = serde_json::to_vec(&serde_json::json!({ "applied": applied }))?;
            Ok((lists.into_iter().map(|value| many_to_many_event(EventKind::Upsert, value)).collect(), resp))
        }
        OpPayload::SetNodeGrant(p) => {
            // Not applied (a later change stands): everyone, the sender too, is told what is stored.
            let stored = backend.set_node_grant(p, hlc).await?;
            Ok((vec![node_grant_event(&stored)], vec![]))
        }
    }
}

/// The id a record gets: the one sent, else the end of the operation's own.
fn record_id(op_id: &str, provided_id: &str) -> String {
    if !provided_id.is_empty() {
        return provided_id.to_string();
    }
    op_id.rsplit(':').next().filter(|id| !id.is_empty()).unwrap_or(op_id).to_string()
}

/// An operation without its table id is a definite "no": it would be the same when sent again.
fn required_table_id(table_id: String, operation: &str) -> anyhow::Result<String> {
    if table_id.is_empty() {
        return Err(refused(format!("{operation}: table_id is required")));
    }
    Ok(table_id)
}

/// Where a row made under a node goes among its children.
fn place_of_new_row(op: &CreateRowOp) -> Option<PlaceRelationItemOp> {
    (!op.parent_id.is_empty()).then(|| PlaceRelationItemOp {
        table_id: op.table_id.clone(),
        row_id: op.parent_id.clone(),
        field_id: "parent_child".to_string(),
        item_id: op.row_id.clone(),
        after_id: op.after_id.clone(),
        before_id: op.before_id.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_record_gets_the_id_sent_or_the_end_of_the_operations_own() {
        assert_eq!(record_id("op:abc123", "explicit-id"), "explicit-id");
        assert_eq!(record_id("op:abc123", ""), "abc123");
        assert_eq!(record_id("plainopid", ""), "plainopid");
    }
}
