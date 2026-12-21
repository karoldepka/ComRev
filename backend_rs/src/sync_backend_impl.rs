// Implements sync_model::service::SyncBackend for AppState.
//
// This is the adapter between the generic SyncServiceImpl (in sync_model) and
// the concrete backend_rs store layer.  All domain→proto conversions live here.

use async_trait::async_trait;
use sync_model::{
    access::AccessLevel,
    proto::*,
    service::{EventTx, SyncBackend},
};

use crate::data_row::AppState;
use crate::store::{CellWrite, MissingReference, Refusal, RelationMove, RowDeleted};
use sync_model::service::{refused, CellWriteResult};

#[async_trait]
impl SyncBackend for AppState {
    // ── Reads ─────────────────────────────────────────────────────────────────

    async fn list_flags(&self) -> anyhow::Result<Vec<Flag>> {
        let flags = self.store.list_flags().await?;
        Ok(flags
            .into_iter()
            .map(|f| Flag {
                id: f.id,
                key: f.key,
                color: f.color,
            })
            .collect())
    }

    async fn list_remarks(&self) -> anyhow::Result<Vec<Remark>> {
        let remarks = self.store.list_remarks().await?;
        Ok(remarks.iter().map(remark_to_proto).collect())
    }

    async fn list_hidden_rows(&self) -> anyhow::Result<Vec<HiddenRow>> {
        let rows = self.store.list_hidden_rows().await?;
        Ok(rows
            .into_iter()
            .map(|r| HiddenRow {
                id: r.id,
                row_id: r.row_id,
            })
            .collect())
    }

    async fn list_hidden_columns(&self) -> anyhow::Result<Vec<HiddenCol>> {
        let cols = self.store.list_hidden_columns().await?;
        Ok(cols
            .into_iter()
            .map(|c| HiddenCol {
                id: c.id,
                column_id: c.column_id,
            })
            .collect())
    }

    async fn list_custom_columns(&self, table_id: &str) -> anyhow::Result<Vec<CustomCol>> {
        let cols = self.store.list_custom_columns(table_id).await?;
        Ok(cols.iter().map(custom_col_to_proto).collect())
    }

    async fn list_repos(&self, req: ListReposRequest) -> anyhow::Result<PagedRepos> {
        let mut raw_params = req.filters;
        if !req.sort.is_empty() {
            raw_params.insert("sort".to_string(), req.sort);
        }
        raw_params.insert("page".to_string(), req.page.max(1).to_string());
        raw_params.insert(
            "per_page".to_string(),
            req.per_page.clamp(1, 200).to_string(),
        );
        let mut params = crate::types::RowQuery::from_map(&raw_params);
        params.readable_by = Some(crate::sharing::request_principals());
        let paged = self.store.list_data_rows(&req.table_id, &params).await?;
        let rows_json = paged
            .data
            .iter()
            .map(|v| serde_json::to_vec(v).unwrap_or_default())
            .collect();
        Ok(PagedRepos {
            rows_json,
            total: paged.total,
            page: paged.page as i32,
            per_page: paged.per_page as i32,
        })
    }

    // ── Writes ────────────────────────────────────────────────────────────────

    async fn upsert_flag(&self, id: &str, key: &str, color: &str) -> anyhow::Result<Flag> {
        let f = self.store.upsert_flag(id, key, color).await?;
        Ok(Flag {
            id: f.id,
            key: f.key,
            color: f.color,
        })
    }

    async fn delete_flag(&self, key: &str) -> anyhow::Result<()> {
        Ok(self.store.delete_flag(key).await?)
    }

    async fn upsert_remark(&self, op: UpsertRemarkOp) -> anyhow::Result<Remark> {
        let targets: Vec<crate::remark::RemarkTarget> = op
            .targets
            .iter()
            .map(|t| crate::remark::RemarkTarget {
                row_id: t.row_id.clone(),
                column_id: t.column_id.clone(),
                table_id: t.table_id.clone(),
                quote: t.quote.clone(),
            })
            .collect();
        let r = self
            .store
            .upsert_remark(&op.id, &op.body, &op.kind, false, &op.user_ids_can_read, None, &targets)
            .await?;
        Ok(remark_to_proto(&r))
    }

    async fn delete_remark(&self, id: &str) -> anyhow::Result<()> {
        Ok(self.store.delete_remark(id).await?)
    }

    async fn add_hidden_row(&self, id: &str, row_id: &str) -> anyhow::Result<HiddenRow> {
        let row = self.store.add_hidden_row(id, row_id).await?;
        Ok(HiddenRow {
            id: row.id,
            row_id: row.row_id,
        })
    }

    async fn remove_hidden_row(&self, row_id: &str) -> anyhow::Result<()> {
        Ok(self.store.remove_hidden_row(row_id).await?)
    }

    async fn create_row(&self, op: CreateRowOp) -> anyhow::Result<serde_json::Value> {
        let values: serde_json::Value = serde_json::from_str(&op.values_json).unwrap_or_default();
        crate::data_row::create_row_with_values(
            &self.store,
            &op.table_id,
            &op.row_id,
            None,
            None,
            None,
            values.as_object(),
        )
        .await
    }

    async fn delete_row(&self, table_id: &str, row_id: &str) -> anyhow::Result<()> {
        Ok(self.store.delete_row(table_id, row_id).await?)
    }

    async fn place_row(&self, op: PlaceRowOp) -> anyhow::Result<String> {
        // A deleted (or unknown) row is a "no", kept as refused, not a failure retried for ever.
        self.store.place_row(&op.table_id, &op.row_id, &op.after_id, &op.before_id).await.map_err(refusal_of)
    }

    async fn restore_row(&self, table_id: &str, row_id: &str) -> anyhow::Result<serde_json::Value> {
        self.store.restore_row(table_id, row_id).await?;
        // The restored row as stored (create is idempotent: it only reads the existing row back).
        self.store.create_row_at(table_id, row_id, None, None, None).await
    }

    async fn touch_row(&self, table_id: &str, row_id: &str, when: &str) -> anyhow::Result<String> {
        // A node deleted for good (or never stored) is a "no", kept as refused, not a failure retried for ever.
        self.store.touch_row(table_id, row_id, when).await.map_err(refusal_of)
    }

    async fn access_level(&self, principals: &[String], table_id: &str, row_id: Option<&str>) -> anyhow::Result<AccessLevel> {
        Ok(AccessLevel::from_rank(self.store.access_rank(principals, table_id, row_id).await?))
    }

    async fn direct_grant(&self, table_id: &str, row_id: &str, principal: &str) -> anyhow::Result<AccessLevel> {
        // The node's own grants are among those up its tree (a table's are on its "tables" registry row).
        let grants = self.store.grants_up_tree(table_id, Some(row_id)).await?;
        Ok(grants
            .iter()
            .find(|grant| grant.table_id == table_id && grant.row_id == row_id && grant.principal == principal)
            .and_then(|grant| AccessLevel::parse(&grant.level))
            .unwrap_or(AccessLevel::None))
    }

    async fn set_node_grant(&self, op: SetNodeGrantOp) -> anyhow::Result<()> {
        let level = Some(op.level.as_str()).filter(|level| !level.is_empty());
        Ok(self.store.set_node_grant(&op.table_id, &op.row_id, &op.principal, level).await?)
    }

    async fn set_matrix_cell(&self, op: SetMatrixCellOp) -> anyhow::Result<()> {
        let value = json_value(&op.value_json)?;
        self.store
            .set_matrix_cell(&op.table_id, &op.row_id, &op.col_id, &op.instance_id, value)
            .await
            .map_err(refusal_of)
    }

    async fn patch_cell(&self, op: PatchCellOp, hlc: &str) -> anyhow::Result<CellWriteResult> {
        let value = json_value(&op.value_json)?;
        // No base (or an unreadable one): the plain rule, the later edit wins.
        let base = (!op.base_json.is_empty()).then(|| serde_json::from_str::<serde_json::Value>(&op.base_json).ok()).flatten();
        let written = self.store.patch_cell_at(&op.table_id, &op.row_id, &op.col_id, value, base.as_ref(), hlc).await.map_err(refusal_of)?;
        Ok(match written {
            CellWrite::Written => CellWriteResult::Written,
            CellWrite::Merged { value } => CellWriteResult::Merged(value.to_string()),
            CellWrite::Older { current } => CellWriteResult::NotApplied(current.to_string()),
            CellWrite::Conflict { value, values, field, field_hlc } => {
                CellWriteResult::Conflict { value: value.to_string(), field, values: values.to_string(), field_hlc }
            }
        })
    }

    async fn move_relation_item(&self, op: MoveRelationItemOp, hlc: &str) -> anyhow::Result<(bool, Vec<ManyToManyValue>)> {
        let change = RelationMove {
            table_id: op.table_id.clone(),
            field_id: op.field_id.clone(),
            item_id: op.item_id,
            from_row_id: op.from_row_id,
            to_row_id: op.row_id,
            after_id: op.after_id,
            before_id: op.before_id,
            hlc: hlc.to_string(),
        };
        let outcome = self.store.move_relation_item(&change).await.map_err(refusal_of)?;
        let lists = outcome
            .lists
            .into_iter()
            .map(|(row_id, item_ids)| ManyToManyValue { table_id: op.table_id.clone(), row_id, field_id: op.field_id.clone(), item_ids })
            .collect();
        Ok((outcome.applied, lists))
    }

    async fn add_hidden_col(&self, id: &str, column_id: &str) -> anyhow::Result<HiddenCol> {
        let col = self.store.add_hidden_column(id, column_id).await?;
        Ok(HiddenCol {
            id: col.id,
            column_id: col.column_id,
        })
    }

    async fn remove_hidden_col(&self, column_id: &str) -> anyhow::Result<()> {
        Ok(self.store.remove_hidden_column(column_id).await?)
    }

    async fn create_custom_col(
        &self,
        table_id: &str,
        id: &str,
        op: CreateCustomColOp,
    ) -> anyhow::Result<CustomCol> {
        let input = crate::custom_column::CustomColumnInput {
            title: (!op.title.is_empty()).then(|| op.title),
            description: (!op.description.is_empty()).then(|| op.description),
            expression: (!op.expression.is_empty()).then(|| op.expression),
            position_before: (!op.position_before.is_empty()).then(|| op.position_before),
            position_after: (!op.position_after.is_empty()).then(|| op.position_after),
            types: (!op.types.is_empty()).then(|| op.types),
            data_types: (!op.data_types.is_empty()).then(|| op.data_types),
            ref_table_id: (!op.ref_table_id.is_empty()).then(|| op.ref_table_id),
            ref_class_ids: op.ref_class_ids,
            is_group: op.is_group,
            parent_ids: op.parent_ids,
            ..Default::default()
        };
        let col = self
            .store
            .upsert_custom_column(table_id, id, &input)
            .await?;
        Ok(custom_col_to_proto(&col))
    }

    async fn delete_custom_col(&self, id: &str) -> anyhow::Result<()> {
        Ok(self.store.delete_custom_column(id).await?)
    }

    async fn create_row_class(&self, op: CreateRowClassOp) -> anyhow::Result<RowClass> {
        let row_class = self
            .store
            .create_row_class(
                &op.table_id,
                &op.id,
                &op.name,
                (!op.color.is_empty()).then_some(op.color.as_str()),
            )
            .await?;
        Ok(row_class_to_proto(&row_class))
    }

    async fn delete_row_class(&self, table_id: &str, id: &str) -> anyhow::Result<()> {
        Ok(self.store.delete_row_class(table_id, id).await?)
    }

    async fn set_many_to_many(&self, op: SetManyToManyOp) -> anyhow::Result<ManyToManyValue> {
        self.store
            .set_many_to_many_assignments(&op.table_id, &op.row_id, &op.field_id, &op.item_ids)
            .await?;
        Ok(ManyToManyValue {
            table_id: op.table_id,
            row_id: op.row_id,
            field_id: op.field_id,
            item_ids: op.item_ids,
        })
    }

    async fn place_relation_item(&self, op: PlaceRelationItemOp) -> anyhow::Result<ManyToManyValue> {
        let item_ids = self
            .store
            .place_many_to_many_item(&op.table_id, &op.row_id, &op.field_id, &op.item_id, &op.after_id, &op.before_id)
            .await
            .map_err(refusal_of)?;
        Ok(ManyToManyValue { table_id: op.table_id, row_id: op.row_id, field_id: op.field_id, item_ids })
    }

    async fn remove_relation_item(&self, op: RemoveRelationItemOp) -> anyhow::Result<ManyToManyValue> {
        let item_ids = self
            .store
            .remove_many_to_many_item(&op.table_id, &op.row_id, &op.field_id, &op.item_id)
            .await
            .map_err(refusal_of)?;
        Ok(ManyToManyValue { table_id: op.table_id, row_id: op.row_id, field_id: op.field_id, item_ids })
    }

    fn event_tx(&self) -> &EventTx {
        &self.event_tx
    }
}

// ── Refusals ──────────────────────────────────────────────────────────────────

/// A value sent as JSON; anything else is refused (sending it again would not help).
fn json_value(value_json: &str) -> anyhow::Result<serde_json::Value> {
    serde_json::from_str(value_json).map_err(|e| refused(format!("the value is not valid JSON: {e}")))
}

/// Store errors that mean "no" (the node was deleted, the change is not allowed) become refusals: the
/// client keeps the change and says so at once, instead of retrying it for minutes as a server failure.
fn refusal_of(error: anyhow::Error) -> anyhow::Error {
    if let Some(deleted) = error.downcast_ref::<RowDeleted>() {
        return refused(format!(
            "node {} was deleted (on another device?): restore it from the recycle bin to apply this change",
            deleted.row_id
        ));
    }
    if let Some(refusal) = error.downcast_ref::<Refusal>() {
        return refused(refusal.0.clone());
    }
    if let Some(missing) = error.downcast_ref::<MissingReference>() {
        return refused(missing.to_string());
    }
    error
}

// ── Conversion helpers ────────────────────────────────────────────────────────

fn remark_to_proto(r: &crate::remark::Remark) -> Remark {
    Remark {
        id: r.id.clone(),
        body: r.body.clone(),
        kind: r.kind.clone(),
        is_private: r.is_private,
        user_ids_can_read: r.user_ids_can_read.clone(),
        resolved_at: r.resolved_at.map(|dt| dt.to_rfc3339()).unwrap_or_default(),
        targets: r
            .targets
            .iter()
            .map(|t| RemarkTarget {
                row_id: t.row_id.clone(),
                column_id: t.column_id.clone(),
                table_id: t.table_id.clone(),
                quote: t.quote.clone(),
            })
            .collect(),
    }
}

fn custom_col_to_proto(c: &crate::custom_column::CustomColumn) -> CustomCol {
    CustomCol {
        id: c.id.clone(),
        title: c.title.clone(),
        description: c.description.clone().unwrap_or_default(),
        expression: c.expression.clone().unwrap_or_default(),
        position_before: c.position_before.clone().unwrap_or_default(),
        position_after: c.position_after.clone().unwrap_or_default(),
        read_only: c.read_only,
        types: c.types.clone(),
        is_frozen: c.is_frozen,
        source_path: c.source_path.clone().unwrap_or_default(),
        data_types: c.data_types.clone(),
        parent_ids: c.parent_ids.clone(),
        is_group: c.is_group,
        ref_table_id: c.ref_table_id.clone().unwrap_or_default(),
        ref_class_ids: c.ref_class_ids.clone(),
        tree_parent_id: c.tree_parent_id.clone().unwrap_or_default(),
        owner_ids: c.owner_ids.clone(),
        class_distance: c.class_distance,
        required: c.required,
    }
}

fn row_class_to_proto(row_class: &crate::row_class::RowClass) -> RowClass {
    RowClass {
        id: row_class.id.clone(),
        table_id: row_class.table_id.clone(),
        name: row_class.name.clone(),
        color: row_class.color.clone().unwrap_or_default(),
    }
}
