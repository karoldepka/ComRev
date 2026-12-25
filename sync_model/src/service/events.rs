//! What is announced to the pages: one constructor per kind of event.

use super::request::current_edit_clock;
use crate::proto::*;

pub fn flag_event(kind: EventKind, data: Flag) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::Flag(FlagEvent { kind: kind.into(), data: Some(data) })), ..Default::default() }
}
pub fn remark_event(kind: EventKind, data: Remark) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::Remark(RemarkEvent { kind: kind.into(), data: Some(data) })), ..Default::default() }
}
pub fn hidden_row_event(kind: EventKind, data: HiddenRow) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::HiddenRow(HiddenRowEvent { kind: kind.into(), data: Some(data) })), ..Default::default() }
}
pub fn hidden_col_event(kind: EventKind, data: HiddenCol) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::HiddenCol(HiddenColEvent { kind: kind.into(), data: Some(data) })), ..Default::default() }
}
pub fn custom_col_event(kind: EventKind, data: CustomCol) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::CustomCol(CustomColEvent { kind: kind.into(), data: Some(data) })), ..Default::default() }
}
pub fn row_class_event(kind: EventKind, data: RowClass) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::RowClass(RowClassEvent { kind: kind.into(), data: Some(data) })), ..Default::default() }
}
pub fn many_to_many_event(kind: EventKind, data: ManyToManyValue) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::ManyToMany(ManyToManyEvent { kind: kind.into(), data: Some(data) })), ..Default::default() }
}
pub fn cell_value_event(table_id: impl Into<String>, row_id: impl Into<String>, col_id: impl Into<String>, value_json: impl Into<String>) -> ServerEvent {
    cell_value_event_at(table_id, row_id, col_id, value_json, current_edit_clock())
}
/// `cell_value_event` of a cell the current edit changed besides its own, with that cell's clock.
pub(super) fn cell_value_event_at(
    table_id: impl Into<String>,
    row_id: impl Into<String>,
    col_id: impl Into<String>,
    value_json: impl Into<String>,
    hlc: String,
) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::CellValue(CellValueEvent {
        table_id: table_id.into(),
        row_id: row_id.into(),
        col_id: col_id.into(),
        value_json: value_json.into(),
        hlc,
    })), ..Default::default() }
}
pub fn row_deleted_event(table_id: impl Into<String>, row_id: impl Into<String>) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::RowDeleted(RowDeletedEvent {
        table_id: table_id.into(),
        row_id: row_id.into(),
    })), ..Default::default() }
}
pub fn matrix_cell_event(op: &SetMatrixCellOp) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::MatrixCell(MatrixCellEvent {
        table_id: op.table_id.clone(),
        row_id: op.row_id.clone(),
        col_id: op.col_id.clone(),
        instance_id: op.instance_id.clone(),
        value_json: op.value_json.clone(),
        hlc: current_edit_clock(),
    })), ..Default::default() }
}
pub fn row_created_event(table_id: impl Into<String>, row_id: impl Into<String>, row_json: impl Into<String>) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::RowCreated(RowCreatedEvent {
        table_id: table_id.into(),
        row_id: row_id.into(),
        row_json: row_json.into(),
    })), ..Default::default() }
}
pub fn node_grant_event(op: &SetNodeGrantOp) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::NodeGrant(NodeGrantEvent {
        table_id: op.table_id.clone(),
        row_id: op.row_id.clone(),
        principal: op.principal.clone(),
        level: op.level.clone(),
        share_up_to: op.share_up_to.clone(),
    })), ..Default::default() }
}
pub fn presence_event(presence: Presence) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::Presence(presence)), ..Default::default() }
}
pub fn heartbeat_event() -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::Heartbeat(Heartbeat {})), ..Default::default() }
}
/// The page reads everything again.
pub fn resync_event() -> ServerEvent {
    resync_event_of("")
}
/// The page reads again what this table shows.
pub fn resync_event_of(table_id: impl Into<String>) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::Resync(Resync { table_id: table_id.into() })), ..Default::default() }
}
pub fn store_error_event(method: impl Into<String>, message: impl Into<String>) -> ServerEvent {
    ServerEvent { payload: Some(server_event::Payload::StoreError(StoreErrorEvent { method: method.into(), message: message.into() })), ..Default::default() }
}

#[cfg(test)]
mod tests {
    use super::super::request::with_edit;
    use super::*;

    #[tokio::test]
    async fn a_cell_event_carries_the_clock_of_its_edit() {
        let clock_of = |event: ServerEvent| match event.payload {
            Some(server_event::Payload::CellValue(cell)) => cell.hlc,
            _ => panic!("not a cell event"),
        };
        let event = with_edit("V1StGXR8Z5jdHi6BmyT3a", "1796640074140-00000-I3S5qbFf", async { cell_value_event("t", "r", "c", "1") }).await;
        assert_eq!(clock_of(event), "1796640074140-00000-I3S5qbFf");
        assert_eq!(clock_of(cell_value_event("t", "r", "c", "1")), "");
    }

    #[test]
    fn store_error_event_carries_method_and_message() {
        let event = store_error_event("list_flags", "db error");
        let Some(server_event::Payload::StoreError(error)) = event.payload else { panic!("wrong payload variant") };
        assert_eq!((error.method.as_str(), error.message.as_str()), ("list_flags", "db error"));
    }
}
