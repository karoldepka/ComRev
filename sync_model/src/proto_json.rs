//! The proto types as JSON, for what the browser's read methods hand to JavaScript.

use crate::proto::*;

// ── serde impl for proto types (needed for JSON in read methods) ───────────────
// prost types don't derive serde; add manual impls for the read-response types.

impl serde::Serialize for Flag {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("Flag", 3)?;
        st.serialize_field("id", &self.id)?;
        st.serialize_field("key", &self.key)?;
        st.serialize_field("color", &self.color)?;
        st.end()
    }
}

impl serde::Serialize for RemarkTarget {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("RemarkTarget", 4)?;
        st.serialize_field("row_id", &self.row_id)?;
        st.serialize_field("column_id", &self.column_id)?;
        st.serialize_field("table_id", &self.table_id)?;
        st.serialize_field("quote", &self.quote)?;
        st.end()
    }
}

impl serde::Serialize for Remark {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("Remark", 9)?;
        st.serialize_field("id", &self.id)?;
        st.serialize_field("body", &self.body)?;
        st.serialize_field("kind", &self.kind)?;
        st.serialize_field("is_private", &self.is_private)?;
        st.serialize_field("user_ids_can_read", &self.user_ids_can_read)?;
        st.serialize_field("resolved_at", &self.resolved_at)?;
        st.serialize_field("who_created", &self.who_created)?;
        st.serialize_field("when_created", &self.when_created)?;
        st.serialize_field("targets", &self.targets)?;
        st.end()
    }
}

impl serde::Serialize for HiddenRow {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("HiddenRow", 2)?;
        st.serialize_field("id", &self.id)?;
        st.serialize_field("row_id", &self.row_id)?;
        st.end()
    }
}

impl serde::Serialize for HiddenCol {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("HiddenCol", 2)?;
        st.serialize_field("id", &self.id)?;
        st.serialize_field("column_id", &self.column_id)?;
        st.end()
    }
}

impl serde::Serialize for CustomCol {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("CustomCol", 19)?;
        st.serialize_field("id", &self.id)?;
        st.serialize_field("title", &self.title)?;
        st.serialize_field("expression", &self.expression)?;
        st.serialize_field("position_before", &self.position_before)?;
        st.serialize_field("position_after", &self.position_after)?;
        st.serialize_field("description", &self.description)?;
        st.serialize_field("read_only", &self.read_only)?;
        st.serialize_field("readOnly", &self.read_only)?;
        st.serialize_field("types", &self.types)?;
        st.serialize_field("is_frozen", &self.is_frozen)?;
        let source_path = if self.source_path.is_empty() {
            None
        } else {
            Some(self.source_path.clone())
        };
        st.serialize_field("source_path", &source_path)?;
        st.serialize_field("data_types", &self.data_types)?;
        st.serialize_field("parent_ids", &self.parent_ids)?;
        st.serialize_field("is_group", &self.is_group)?;
        let ref_table_id = (!self.ref_table_id.is_empty()).then_some(&self.ref_table_id);
        st.serialize_field("ref_table_id", &ref_table_id)?;
        st.serialize_field("ref_class_ids", &self.ref_class_ids)?;
        let tree_parent_id = (!self.tree_parent_id.is_empty()).then_some(&self.tree_parent_id);
        st.serialize_field("tree_parent_id", &tree_parent_id)?;
        st.serialize_field("owner_ids", &self.owner_ids)?;
        st.serialize_field("class_distance", &self.class_distance)?;
        st.serialize_field("required", &self.required)?;
        let validation = (!self.validation.is_empty()).then_some(&self.validation);
        st.serialize_field("validation", &validation)?;
        st.end()
    }
}

impl serde::Serialize for ServerEvent {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = s.serialize_map(None)?;
        match &self.payload {
            Some(server_event::Payload::Ack(v)) => {
                map.serialize_entry(
                    "ack",
                    &serde_json::json!({
                        "op_id": v.op_id,
                        "response": v.response,
                    }),
                )?;
            }
            Some(server_event::Payload::Error(v)) => {
                map.serialize_entry(
                    "error",
                    &serde_json::json!({
                        "op_id": v.op_id, "message": v.message,
                    }),
                )?;
            }
            Some(server_event::Payload::Flag(v)) => {
                map.serialize_entry(
                    "flag",
                    &serde_json::json!({
                        "kind": v.kind,
                        "data": v.data.as_ref().map(|d| serde_json::json!({
                            "id": d.id, "key": d.key, "color": d.color,
                        })),
                    }),
                )?;
            }
            Some(server_event::Payload::Remark(v)) => {
                map.serialize_entry(
                    "remark",
                    &serde_json::json!({
                        "kind": v.kind,
                        // Same shape as the Remark Serialize impl (single source of truth).
                        "data": v.data.as_ref().map(serde_json::to_value).transpose().map_err(serde::ser::Error::custom)?,
                    }),
                )?;
            }
            Some(server_event::Payload::HiddenRow(v)) => {
                map.serialize_entry(
                    "hidden_row",
                    &serde_json::json!({
                        "kind": v.kind,
                        "data": v.data.as_ref().map(|d| serde_json::json!({
                            "id": d.id, "row_id": d.row_id,
                        })),
                    }),
                )?;
            }
            Some(server_event::Payload::HiddenCol(v)) => {
                map.serialize_entry(
                    "hidden_col",
                    &serde_json::json!({
                        "kind": v.kind,
                        "data": v.data.as_ref().map(|d| serde_json::json!({
                            "id": d.id, "column_id": d.column_id,
                        })),
                    }),
                )?;
            }
            Some(server_event::Payload::CustomCol(v)) => {
                map.serialize_entry(
                    "custom_col",
                    &serde_json::json!({
                        "kind": v.kind,
                        // Same shape as the CustomCol Serialize impl (single source of truth).
                        "data": v.data.as_ref().map(serde_json::to_value).transpose().map_err(serde::ser::Error::custom)?,
                    }),
                )?;
            }
            Some(server_event::Payload::RowClass(v)) => {
                map.serialize_entry(
                    "row_class",
                    &serde_json::json!({
                        "kind": v.kind,
                        "data": v.data.as_ref().map(|d| serde_json::json!({
                            "id": d.id,
                            "table_id": d.table_id,
                            "name": d.name,
                            "color": d.color,
                        })),
                    }),
                )?;
            }
            Some(server_event::Payload::ManyToMany(v)) => {
                map.serialize_entry(
                    "many_to_many",
                    &serde_json::json!({
                        "kind": v.kind,
                        "data": v.data.as_ref().map(|d| serde_json::json!({
                            "table_id": d.table_id,
                            "row_id": d.row_id,
                            "field_id": d.field_id,
                            "item_ids": d.item_ids,
                        })),
                    }),
                )?;
            }
            Some(server_event::Payload::MatrixCell(v)) => {
                map.serialize_entry(
                    "matrix_cell",
                    &serde_json::json!({
                        "table_id":    v.table_id,
                        "row_id":      v.row_id,
                        "col_id":      v.col_id,
                        "instance_id": v.instance_id,
                        "value":       serde_json::from_str::<serde_json::Value>(&v.value_json)
                                           .unwrap_or(serde_json::Value::Null),
                        "hlc":         v.hlc,
                    }),
                )?;
            }
            Some(server_event::Payload::CellValue(v)) => {
                map.serialize_entry(
                    "cell_value",
                    &serde_json::json!({
                        "table_id": v.table_id,
                        "row_id":   v.row_id,
                        "col_id":   v.col_id,
                        "value":    serde_json::from_str::<serde_json::Value>(&v.value_json)
                                        .unwrap_or(serde_json::Value::Null),
                        "hlc":      v.hlc,
                    }),
                )?;
            }
            Some(server_event::Payload::RowDeleted(v)) => {
                map.serialize_entry(
                    "row_deleted",
                    &serde_json::json!({ "table_id": v.table_id, "row_id": v.row_id }),
                )?;
            }
            Some(server_event::Payload::RowCreated(v)) => {
                map.serialize_entry(
                    "row_created",
                    &serde_json::json!({
                        "table_id": v.table_id,
                        "row_id":   v.row_id,
                        "row":      serde_json::from_str::<serde_json::Value>(&v.row_json)
                                        .unwrap_or(serde_json::Value::Null),
                    }),
                )?;
            }
            Some(server_event::Payload::Presence(v)) => {
                map.serialize_entry(
                    "presence",
                    &serde_json::json!({
                        "session_id":   v.session_id,
                        "table_id":     v.table_id,
                        "row_id":       v.row_id,
                        "name":         v.name,
                        "color":        v.color,
                        "x":            v.x,
                        "y":            v.y,
                        "selected_ids": v.selected_ids,
                        "gone":         v.gone,
                        "user_id":      v.user_id,
                        "elements_json": v.elements_json,
                    }),
                )?;
            }
            Some(server_event::Payload::NodeGrant(v)) => {
                map.serialize_entry(
                    "node_grant",
                    &serde_json::json!({
                        "table_id":  v.table_id,
                        "row_id":    v.row_id,
                        "principal": v.principal,
                        "level":     v.level,
                        "share_up_to": v.share_up_to,
                    }),
                )?;
            }
            Some(server_event::Payload::Heartbeat(_)) => map.serialize_entry("heartbeat", &serde_json::json!({}))?,
            Some(server_event::Payload::Resync(v)) => {
                let only_table = (!v.table_id.is_empty()).then(|| serde_json::json!({ "table_id": v.table_id }));
                map.serialize_entry("resync", &only_table.unwrap_or_else(|| serde_json::json!({})))?
            }
            Some(server_event::Payload::StoreError(e)) => {
                map.serialize_entry(
                    "store_error",
                    &serde_json::json!({ "method": e.method, "message": e.message }),
                )?;
            }
            None => {
                map.serialize_entry("unknown", &serde_json::Value::Null)?;
            }
        }
        // After the payload: the page tells acks and errors by what the JSON starts with.
        if !self.operation_id.is_empty() {
            map.serialize_entry("operation_id", &self.operation_id)?;
            map.serialize_entry("operation_part", &self.operation_part)?;
        }
        map.end()
    }
}

impl serde::Serialize for PagedRepos {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        // rows_json elements are raw JSON bytes — parse them back so JS gets real objects
        let rows: Vec<serde_json::Value> = self
            .rows_json
            .iter()
            .filter_map(|b| serde_json::from_slice(b).ok())
            .collect();
        let mut st = s.serialize_struct("PagedRepos", 6)?;
        st.serialize_field("data", &rows)?;
        st.serialize_field("total", &self.total)?;
        st.serialize_field("page", &self.page)?;
        st.serialize_field("per_page", &self.per_page)?;
        st.serialize_field("my_level", &self.my_level)?;
        st.serialize_field("my_share_up_to", &self.my_share_up_to)?;
        st.end()
    }
}
