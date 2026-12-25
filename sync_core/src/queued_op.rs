//! A change queued on this device (kept in IndexedDB until the server has it), and one the server refused.

use super::*;

// ── Queued operation (stored in IDB) ──────────────────────────────────────────

/// How far a queued change has come, as far as this tab knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum Stage {
    /// Read from the device's store: made by another tab or an earlier session, which may have sent it already.
    #[default]
    FromDevice,
    /// Made in this tab and never sent: a later edit of the same thing may take its place.
    Waiting,
    /// Made in this tab, and sending it began at least once: the server may have it or not. It is sent until the
    /// server answers, and a later edit of the same thing follows it.
    SendingBegan,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct QueuedOp {
    /// Its record on the device, "<operation id>/<target>": one for each change, except that an edit replacing
    /// one that was never sent takes over its record.
    pub(crate) op_id: String,
    pub(crate) seq: u64,
    pub(crate) retries: u32,
    // Discriminant matching ClientOp oneof payload field names
    pub(crate) kind: String,
    // JSON-encoded payload for this specific op type
    pub(crate) data: serde_json::Value,
    // Milliseconds since Unix epoch; 0 = unknown (ops from older builds without this field)
    #[serde(default)]
    pub(crate) enqueued_at: u64,
    /// Why the last attempt to send it failed (network error, no answer in time), shown in the sync panel.
    #[serde(default)]
    pub(crate) last_error: Option<String>,
    /// When the user did it (hybrid logical clock, see hlc.rs): the later edit of a cell wins on the server.
    #[serde(default)]
    pub(crate) hlc: String,
    /// This one operation.
    #[serde(default)]
    pub(crate) operation_id: String,
    /// Who was signed in when it was made: it is sent, and shown, as them only. None: nobody was (then it is of
    /// whoever signs in next, who made it signed out).
    #[serde(default)]
    pub(crate) user_id: Option<String>,
    /// Not stored: whoever reads it from the device cannot know.
    #[serde(skip)]
    pub(crate) stage: Stage,
    /// This device could not store it: it is in this tab only, and lost if that closes before the server has it.
    #[serde(skip)]
    pub(crate) only_here: bool,
}

/// A queued op the server refused (validation, permission): kept on the device, never dropped, until the user
/// retries or discards it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct RejectedOp {
    #[serde(flatten)]
    pub(crate) op: QueuedOp,
    pub(crate) reason: String,
    /// Milliseconds since Unix epoch.
    pub(crate) rejected_at: u64,
    /// It is in the device store: gone from there, another tab sent it again or discarded it. (Else it is only here.)
    #[serde(skip)]
    pub(crate) on_device: bool,
}

pub(crate) fn describe_op(kind: &str, data: &serde_json::Value) -> String {
    let s = |key: &str| data[key].as_str().unwrap_or("").to_string();
    match kind {
        "upsert_flag" => {
            let color = s("color");
            let key = s("key");
            if color.is_empty() {
                format!("Set flag [{key}]")
            } else {
                format!("Set {color} flag [{key}]")
            }
        }
        "delete_flag" => format!("Remove flag [{}]", s("key")),
        "upsert_remark" => {
            let kind = s("kind");
            let body = s("body");
            let preview: String = body.chars().take(40).collect();
            let ellipsis = if body.chars().count() > 40 { "…" } else { "" };
            format!("Save {kind}: \"{preview}{ellipsis}\"")
        }
        "delete_remark" => "Delete remark".to_string(),
        "add_hidden_row" => format!("Hide row {}", s("row_id")),
        "remove_hidden_row" => format!("Unhide row {}", s("row_id")),
        "create_row" => {
            let name = data["values"]["full_name"].as_str().unwrap_or("").to_string();
            if name.is_empty() { "Create row".to_string() } else { format!("Create row \"{name}\"") }
        }
        "delete_row" => format!("Delete row {}", s("row_id")),
        "restore_row" => format!("Restore row {}", s("row_id")),
        "touch_row" => format!("Opened row {}", s("row_id")),
        "place_row" => format!("Reorder row {}", s("row_id")),
        "patch_cell" => format!("Edit cell [{}] of row {}", s("col_id"), s("row_id")),
        "set_matrix_cell" => format!("Edit [{}] of row {} at {}", s("col_id"), s("row_id"), s("instance_id")),
        "set_node_grant" => match s("level").as_str() {
            "" => format!("Stop sharing row {} with {}", s("row_id"), s("principal")),
            level => format!("Share row {} with {} ({level})", s("row_id"), s("principal")),
        },
        "place_relation_item" => format!("Place {} in [{}] of row {}", s("item_id"), s("field_id"), s("row_id")),
        "remove_relation_item" => format!("Remove {} from [{}] of row {}", s("item_id"), s("field_id"), s("row_id")),
        "move_relation_item" => format!("Move {} from row {} to row {}", s("item_id"), s("from_row_id"), s("row_id")),
        "add_hidden_col" => {
            let col = s("column_id");
            format!("Hide column [{col}]")
        }
        "remove_hidden_col" => {
            let col = s("column_id");
            format!("Unhide column [{col}]")
        }
        "create_custom_col" => {
            // "title" is the current field name; "name"/"label" are kept for
            // backward-compat with ops saved before the proto rename.
            let title = s("title");
            let display = if !title.is_empty() { title } else { s("name") };
            if display.is_empty() {
                "Create column".to_string()
            } else {
                format!("Create column \"{display}\"")
            }
        }
        "delete_custom_col" => "Delete column".to_string(),
        "create_row_class" => format!("Create row class \"{}\"", s("name")),
        "delete_row_class" => "Delete row class".to_string(),
        "set_many_to_many" => {
            let field = s("field_id");
            let row = s("row_id");
            format!("Update [{field}] for row {row}")
        }
        _ => kind.to_string(),
    }
}

/// `data[key]` as a list of strings (non-strings skipped; missing → empty).
pub(crate) fn json_string_array(data: &serde_json::Value, key: &str) -> Vec<String> {
    data.get(key)
        .and_then(|value| value.as_array())
        .map(|array| array.iter().filter_map(|item| item.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

impl QueuedOp {
    /// Whether someone else than `user_id` (who is signed in now) made it on this device: it waits for them.
    pub(crate) fn is_of_someone_else(&self, user_id: Option<&str>) -> bool {
        self.user_id.is_some() && self.user_id.as_deref() != user_id
    }

    /// What it changes: edits of the same cell have the same target.
    pub(crate) fn target(&self) -> &str {
        self.op_id.split_once('/').map_or(&self.op_id, |(_, target)| target)
    }

    /// The change as the page gets it: with kind and data it can describe it by the names (rows, columns) it knows.
    pub(crate) fn as_json(&self) -> serde_json::Value {
        serde_json::json!({
            "id": self.op_id,
            "operation_id": self.operation_id,
            "target": self.target(),
            "description": describe_op(&self.kind, &self.data),
            "enqueued_at": self.enqueued_at,
            "hlc": self.hlc,
            "kind": self.kind,
            "data": self.data,
            "retries": self.retries,
            "last_error": self.last_error,
        })
    }

    pub(crate) fn record_id(&self) -> String {
        self.data["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| {
                self.op_id
                    .rsplit(':')
                    .next()
                    .filter(|id| !id.is_empty())
                    .unwrap_or(&self.op_id)
                    .to_string()
            })
    }

    pub(crate) fn into_client_op(self) -> Option<ClientOp> {
        let payload = match self.kind.as_str() {
            "upsert_flag" => Some(OpPayload::UpsertFlag(UpsertFlagOp {
                id: self.record_id(),
                key: self.data["key"].as_str().unwrap_or("").to_string(),
                color: self.data["color"].as_str().unwrap_or("").to_string(),
            })),
            "delete_flag" => Some(OpPayload::DeleteFlag(DeleteFlagOp {
                key: self.data["key"].as_str().unwrap_or("").to_string(),
            })),
            "upsert_remark" => Some(OpPayload::UpsertRemark(UpsertRemarkOp {
                id: self.data["id"].as_str().unwrap_or("").to_string(),
                body: self.data["body"].as_str().unwrap_or("").to_string(),
                kind: self.data["kind"].as_str().unwrap_or("note").to_string(),
                user_ids_can_read: self.data["user_ids_can_read"]
                    .as_array()
                    .map(|ids| ids.iter().filter_map(|id| id.as_str().map(str::to_owned)).collect())
                    .unwrap_or_default(),
                targets: self.data["targets"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|t| {
                                Some(RemarkTarget {
                                    row_id: t["row_id"].as_str().unwrap_or("").to_string(),
                                    column_id: t["column_id"].as_str()?.to_string(),
                                    table_id: t["table_id"].as_str().unwrap_or("").to_string(),
                                    quote: t["quote"].as_str().unwrap_or("").to_string(),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            })),
            "delete_remark" => Some(OpPayload::DeleteRemark(DeleteRemarkOp {
                id: self.data["id"].as_str().unwrap_or("").to_string(),
            })),
            "add_hidden_row" => Some(OpPayload::AddHiddenRow(AddHiddenRowOp {
                id: self.record_id(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
            })),
            "remove_hidden_row" => Some(OpPayload::RemoveHiddenRow(RemoveHiddenRowOp {
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
            })),
            "add_hidden_col" => Some(OpPayload::AddHiddenCol(AddHiddenColumnOp {
                id: self.record_id(),
                column_id: self.data["column_id"].as_str().unwrap_or("").to_string(),
            })),
            "remove_hidden_col" => Some(OpPayload::RemoveHiddenCol(RemoveHiddenColumnOp {
                column_id: self.data["column_id"].as_str().unwrap_or("").to_string(),
            })),
            "create_custom_col" => Some(OpPayload::CreateCustomCol(CreateCustomColOp {
                id: self.data["id"].as_str().unwrap_or("").to_string(),
                // "title" is current; fall back to "name" for ops saved before the rename.
                title: self.data["title"]
                    .as_str()
                    .or_else(|| self.data["name"].as_str())
                    .unwrap_or("")
                    .to_string(),
                expression: self.data["expression"].as_str().unwrap_or("").to_string(),
                position_before: self.data["position_before"]
                    .as_str()
                    .unwrap_or("")
                    .to_string(),
                position_after: self.data["position_after"]
                    .as_str()
                    .unwrap_or("")
                    .to_string(),
                description: self.data["description"].as_str().unwrap_or("").to_string(),
                table_id: self.data["table_id"]
                    .as_str()
                    .unwrap_or("gh_repos")
                    .to_string(),
                types: json_string_array(&self.data, "types"),
                data_types: json_string_array(&self.data, "data_types"),
                ref_table_id: self.data["ref_table_id"].as_str().unwrap_or("").to_string(),
                ref_class_ids: json_string_array(&self.data, "ref_class_ids"),
                is_group: self.data["is_group"].as_bool().unwrap_or(false),
                parent_ids: json_string_array(&self.data, "parent_ids"),
            })),
            "delete_custom_col" => Some(OpPayload::DeleteCustomCol(DeleteCustomColOp {
                id: self.data["id"].as_str().unwrap_or("").to_string(),
            })),
            "create_row_class" => Some(OpPayload::CreateRowClass(CreateRowClassOp {
                id: self.data["id"].as_str().unwrap_or("").to_string(),
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                name: self.data["name"].as_str().unwrap_or("").to_string(),
                color: self.data["color"].as_str().unwrap_or("").to_string(),
            })),
            "delete_row_class" => Some(OpPayload::DeleteRowClass(DeleteRowClassOp {
                id: self.data["id"].as_str().unwrap_or("").to_string(),
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
            })),
            "set_many_to_many" => Some(OpPayload::SetManyToMany(SetManyToManyOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
                field_id: self.data["field_id"].as_str().unwrap_or("").to_string(),
                item_ids: self.data["item_ids"]
                    .as_array()
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| item.as_str().map(str::to_owned))
                            .collect()
                    })
                    .unwrap_or_default(),
            })),
            "create_row" => Some(OpPayload::CreateRow(CreateRowOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["id"].as_str().unwrap_or("").to_string(),
                values_json: self.data["values"].to_string(),
                parent_id: self.data["parent_id"].as_str().unwrap_or("").to_string(),
                after_id: self.data["after_id"].as_str().unwrap_or("").to_string(),
                before_id: self.data["before_id"].as_str().unwrap_or("").to_string(),
            })),
            "delete_row" => Some(OpPayload::DeleteRow(DeleteRowOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
            })),
            "place_relation_item" => Some(OpPayload::PlaceRelationItem(PlaceRelationItemOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
                field_id: self.data["field_id"].as_str().unwrap_or("").to_string(),
                item_id: self.data["item_id"].as_str().unwrap_or("").to_string(),
                after_id: self.data["after_id"].as_str().unwrap_or("").to_string(),
                before_id: self.data["before_id"].as_str().unwrap_or("").to_string(),
            })),
            "move_relation_item" => Some(OpPayload::MoveRelationItem(MoveRelationItemOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
                field_id: self.data["field_id"].as_str().unwrap_or("").to_string(),
                item_id: self.data["item_id"].as_str().unwrap_or("").to_string(),
                after_id: self.data["after_id"].as_str().unwrap_or("").to_string(),
                before_id: self.data["before_id"].as_str().unwrap_or("").to_string(),
                from_row_id: self.data["from_row_id"].as_str().unwrap_or("").to_string(),
            })),
            "remove_relation_item" => Some(OpPayload::RemoveRelationItem(RemoveRelationItemOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
                field_id: self.data["field_id"].as_str().unwrap_or("").to_string(),
                item_id: self.data["item_id"].as_str().unwrap_or("").to_string(),
            })),
            "place_row" => Some(OpPayload::PlaceRow(PlaceRowOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
                after_id: self.data["after_id"].as_str().unwrap_or("").to_string(),
                before_id: self.data["before_id"].as_str().unwrap_or("").to_string(),
            })),
            "restore_row" => Some(OpPayload::RestoreRow(RestoreRowOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
            })),
            "touch_row" => Some(OpPayload::TouchRow(TouchRowOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
                when: self.data["when"].as_str().unwrap_or("").to_string(),
            })),
            "set_node_grant" => Some(OpPayload::SetNodeGrant(SetNodeGrantOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
                principal: self.data["principal"].as_str().unwrap_or("").to_string(),
                level: self.data["level"].as_str().unwrap_or("").to_string(),
                share_up_to: self.data["share_up_to"].as_str().unwrap_or("").to_string(),
            })),
            "set_matrix_cell" => Some(OpPayload::SetMatrixCell(SetMatrixCellOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
                col_id: self.data["col_id"].as_str().unwrap_or("").to_string(),
                instance_id: self.data["instance_id"].as_str().unwrap_or("").to_string(),
                value_json: self.data["value"].to_string(),
            })),
            "patch_cell" => Some(OpPayload::PatchCell(PatchCellOp {
                table_id: self.data["table_id"].as_str().unwrap_or("").to_string(),
                row_id: self.data["row_id"].as_str().unwrap_or("").to_string(),
                col_id: self.data["col_id"].as_str().unwrap_or("").to_string(),
                value_json: self.data["value"].to_string(),
                // Absent (an op from before bases, or a write with no known start): plain later-edit-wins.
                base_json: self.data.get("base").map(|base| base.to_string()).unwrap_or_default(),
            })),
            _ => None,
        }?;
        Some(ClientOp {
            op_id: self.op_id,
            seq: self.seq,
            hlc: self.hlc,
            operation_id: self.operation_id,
            payload: Some(payload),
        })
    }
}
