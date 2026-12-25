//! The store as the sync service sees it (`sync_model::service`): its operations and its lists, in the messages of the
//! protocol. What may be read is decided in `reading`, what may be changed in the service before it comes here.

use std::sync::Arc;

use anyhow::Result;
use async_trait::async_trait;
use serde_json::Value;
use sync_model::access::{AccessLevel, Granted, Links, Places};
use sync_model::permissions::{asked, wanted_access, Asked, StoredGrant, Subject};
use sync_model::proto::*;
use sync_model::service::{current_actor, refused, Announcer, CellWriteResult, SyncBackend};

use crate::custom_column::CustomColumnInput;
use crate::hidden::{Hidden, HiddenKind};
use crate::new_rows::{new_row, remaining_cells, without_kept};
use crate::reading::{grants_up_from, Reading};
use crate::store::pg::write_hlc;
use crate::store::{definite_reason, CellWrite, DataStore, RelationMove, RowDeleted};
use crate::types::RowQuery;

const MOST_ROWS_PER_PAGE: i32 = 200;

pub struct Backend {
    store: Arc<dyn DataStore>,
    announcer: Announcer,
}

impl Backend {
    pub fn new(store: Arc<dyn DataStore>, announcer: Announcer) -> Self {
        Self { store, announcer }
    }

    async fn reading(&self) -> Result<Reading> {
        Reading::new(Arc::clone(&self.store)).await
    }

    async fn reading_of(&self, table_id: &str) -> Result<Reading> {
        Reading::of(Arc::clone(&self.store), &[table_id]).await
    }

    async fn hide(&self, kind: HiddenKind, id: &str, item_id: &str) -> Result<Hidden> {
        let hidden = Hidden { id: id.to_string(), item_id: item_id.to_string(), who_created: hider() };
        self.store.hide(kind, &hidden).await
    }
}

/// For whom something is hidden: the person, or '' for everyone signed out.
fn hider() -> String {
    current_actor().map(|actor| actor.user_id).unwrap_or_default()
}

/// A value sent as JSON; anything else is refused (sending it again would not help).
fn json_value(value_json: &str) -> Result<Value> {
    serde_json::from_str(value_json).map_err(|error| refused(format!("the value is not valid JSON: {error}")))
}

/// The protocol has no "none": an empty text stands for it.
fn given(text: String) -> Option<String> {
    Some(text).filter(|text| !text.is_empty())
}

fn level_text(level: AccessLevel) -> String {
    if level == AccessLevel::None { String::new() } else { level.to_string() }
}

#[async_trait]
impl SyncBackend for Backend {
    // ── Reads ─────────────────────────────────────────────────────────────────

    async fn list_flags(&self) -> Result<Vec<Flag>> {
        Ok(self.reading().await?.flags().await?.into_iter().map(Flag::from).collect())
    }

    async fn list_remarks(&self) -> Result<Vec<Remark>> {
        self.reading().await?.remarks().await
    }

    async fn list_hidden_rows(&self) -> Result<Vec<HiddenRow>> {
        Ok(self.reading().await?.hidden(HiddenKind::Rows).await?.into_iter().map(HiddenRow::from).collect())
    }

    async fn list_hidden_columns(&self) -> Result<Vec<HiddenCol>> {
        Ok(self.reading().await?.hidden(HiddenKind::Columns).await?.into_iter().map(HiddenCol::from).collect())
    }

    async fn list_custom_columns(&self, table_id: &str) -> Result<Vec<CustomCol>> {
        Ok(self.reading_of(table_id).await?.columns(table_id).await?.into_iter().map(CustomCol::from).collect())
    }

    async fn list_repos(&self, request: ListReposRequest) -> Result<PagedRepos> {
        let mut asked_for = request.filters;
        if !request.sort.is_empty() {
            asked_for.insert("sort".to_string(), request.sort);
        }
        asked_for.insert("page".to_string(), request.page.max(1).to_string());
        asked_for.insert("per_page".to_string(), request.per_page.clamp(1, MOST_ROWS_PER_PAGE).to_string());
        let page = self.reading_of(&request.table_id).await?.rows(&request.table_id, RowQuery::from_map(&asked_for)).await?;
        Ok(PagedRepos {
            rows_json: page.data.iter().map(serde_json::to_vec).collect::<Result<_, _>>()?,
            total: page.total,
            page: page.page as i32,
            per_page: page.per_page as i32,
            my_level: page.my_level.unwrap_or_default().to_string(),
            my_share_up_to: page.my_share_up_to.unwrap_or_default().to_string(),
        })
    }

    // ── Flags, remarks, hidden things ─────────────────────────────────────────

    async fn upsert_flag(&self, id: &str, key: &str, color: &str) -> Result<Flag> {
        Ok(self.store.upsert_flag(id, key, color).await?.into())
    }

    async fn delete_flag(&self, key: &str) -> Result<()> {
        self.store.delete_flag(key).await
    }

    async fn upsert_remark(&self, op: UpsertRemarkOp) -> Result<Remark> {
        Ok(self.store.upsert_remark(&op.into()).await?.into())
    }

    async fn delete_remark(&self, id: &str) -> Result<()> {
        self.store.delete_remark(id).await
    }

    async fn add_hidden_row(&self, id: &str, row_id: &str) -> Result<HiddenRow> {
        Ok(self.hide(HiddenKind::Rows, id, row_id).await?.into())
    }

    async fn remove_hidden_row(&self, row_id: &str) -> Result<()> {
        self.store.show(HiddenKind::Rows, row_id, &hider()).await
    }

    async fn add_hidden_col(&self, id: &str, column_id: &str) -> Result<HiddenCol> {
        Ok(self.hide(HiddenKind::Columns, id, column_id).await?.into())
    }

    async fn remove_hidden_col(&self, column_id: &str) -> Result<()> {
        self.store.show(HiddenKind::Columns, column_id, &hider()).await
    }

    // ── Columns and classes ───────────────────────────────────────────────────

    async fn create_custom_col(&self, table_id: &str, id: &str, op: CreateCustomColOp) -> Result<CustomCol> {
        let input = CustomColumnInput {
            title: given(op.title),
            description: given(op.description),
            expression: given(op.expression),
            position_before: given(op.position_before),
            position_after: given(op.position_after),
            types: Some(op.types).filter(|types| !types.is_empty()),
            data_types: Some(op.data_types).filter(|types| !types.is_empty()),
            ref_table_id: given(op.ref_table_id),
            ref_class_ids: op.ref_class_ids,
            is_group: op.is_group,
            parent_ids: op.parent_ids,
            ..Default::default()
        };
        Ok(self.store.upsert_custom_column(table_id, id, &input).await?.into())
    }

    async fn delete_custom_col(&self, id: &str) -> Result<()> {
        self.store.delete_custom_column(id).await
    }

    async fn create_row_class(&self, op: CreateRowClassOp) -> Result<RowClass> {
        let color = given(op.color);
        Ok(self.store.create_row_class(&op.table_id, &op.id, &op.name, color.as_deref()).await?.into())
    }

    async fn delete_row_class(&self, table_id: &str, id: &str) -> Result<()> {
        self.store.delete_row_class(table_id, id).await
    }

    // ── Rows ──────────────────────────────────────────────────────────────────

    async fn create_row(&self, op: CreateRowOp) -> Result<Value> {
        let (row, values) = new_row(&op)?;
        let mut stored = self.store.make_row(&row).await?;
        // Made before, and deleted meanwhile (sent again by a device that did not hear it was taken).
        if stored["when_deleted"].is_string() {
            return Err(RowDeleted { table_id: row.table_id, row_id: row.row_id }.into());
        }
        let cells = remaining_cells(&row.table_id, &stored, values);
        let comes_with_cells = !cells.is_empty();
        for (column_id, value) in cells {
            self.store.patch_row_value(&row.table_id, &row.row_id, &column_id, value.clone()).await?;
            if let Some(fields) = stored.as_object_mut() {
                fields.insert(column_id, value);
            }
        }
        if comes_with_cells {
            self.store.finish_row(&row.table_id, &row.row_id, &write_hlc()).await?;
        }
        without_kept(&mut stored);
        Ok(stored)
    }

    async fn delete_row(&self, table_id: &str, row_id: &str) -> Result<()> {
        self.store.delete_row(table_id, row_id).await
    }

    async fn place_row(&self, op: PlaceRowOp) -> Result<String> {
        self.store.place_row(&op.table_id, &op.row_id, &op.after_id, &op.before_id).await
    }

    async fn restore_row(&self, table_id: &str, row_id: &str) -> Result<Value> {
        self.store.restore_row(table_id, row_id).await?;
        let restored = self.store.stored_row(table_id, row_id).await?;
        let mut row = restored.ok_or_else(|| refused("it was deleted for good, so it can't be restored"))?;
        without_kept(&mut row);
        Ok(row)
    }

    async fn touch_row(&self, table_id: &str, row_id: &str, when: &str) -> Result<String> {
        self.store.touch_row(table_id, row_id, when).await
    }

    async fn patch_cell(&self, op: PatchCellOp, hlc: &str) -> Result<CellWriteResult> {
        let value = json_value(&op.value_json)?;
        // No base (or an unreadable one): the plain rule, the later edit wins.
        let base: Option<Value> = serde_json::from_str(&op.base_json).ok();
        Ok(match self.store.patch_cell_at(&op.table_id, &op.row_id, &op.col_id, value, base.as_ref(), hlc).await? {
            CellWrite::Written => CellWriteResult::Written,
            CellWrite::Merged { value } => CellWriteResult::Merged(value.to_string()),
            CellWrite::Older { current } => CellWriteResult::NotApplied(current.to_string()),
            CellWrite::Conflict { value, values, field, field_hlc } => {
                CellWriteResult::Conflict { value: value.to_string(), field, values: values.to_string(), field_hlc }
            }
        })
    }

    async fn set_matrix_cell(&self, op: SetMatrixCellOp) -> Result<()> {
        let value = json_value(&op.value_json)?;
        self.store.set_matrix_cell(&op.table_id, &op.row_id, &op.col_id, &op.instance_id, value).await
    }

    // ── Relations ─────────────────────────────────────────────────────────────

    async fn set_many_to_many(&self, op: SetManyToManyOp) -> Result<ManyToManyValue> {
        self.store.set_many_to_many_assignments(&op.table_id, &op.row_id, &op.field_id, &op.item_ids).await?;
        Ok(ManyToManyValue { table_id: op.table_id, row_id: op.row_id, field_id: op.field_id, item_ids: op.item_ids })
    }

    async fn place_relation_item(&self, op: PlaceRelationItemOp) -> Result<ManyToManyValue> {
        let placing = self.store.place_many_to_many_item(&op.table_id, &op.row_id, &op.field_id, &op.item_id, &op.after_id, &op.before_id);
        let item_ids = placing.await?;
        Ok(ManyToManyValue { table_id: op.table_id, row_id: op.row_id, field_id: op.field_id, item_ids })
    }

    async fn remove_relation_item(&self, op: RemoveRelationItemOp) -> Result<ManyToManyValue> {
        let item_ids = self.store.remove_many_to_many_item(&op.table_id, &op.row_id, &op.field_id, &op.item_id).await?;
        Ok(ManyToManyValue { table_id: op.table_id, row_id: op.row_id, field_id: op.field_id, item_ids })
    }

    async fn move_relation_item(&self, op: MoveRelationItemOp, hlc: &str) -> Result<(bool, Vec<ManyToManyValue>)> {
        let change = RelationMove {
            table_id: op.table_id,
            field_id: op.field_id,
            item_id: op.item_id,
            from_row_id: op.from_row_id,
            to_row_id: op.row_id,
            after_id: op.after_id,
            before_id: op.before_id,
            hlc: hlc.to_string(),
        };
        let outcome = self.store.move_relation_item(&change).await?;
        let list = |(row_id, item_ids)| ManyToManyValue { table_id: change.table_id.clone(), row_id, field_id: change.field_id.clone(), item_ids };
        Ok((outcome.applied, outcome.lists.into_iter().map(list).collect()))
    }

    // ── Sharing ───────────────────────────────────────────────────────────────

    async fn granted(&self, principals: &[String], links: &Links) -> Result<Arc<Granted>> {
        self.store.granted(principals, links).await
    }

    async fn places(&self, asked: &Asked) -> Result<Arc<Places>> {
        Ok(Arc::new(self.store.places(asked).await?))
    }

    async fn stored_remark(&self, id: &str) -> Result<Option<Remark>> {
        Ok(self.store.stored_remark(id).await?.map(Remark::from))
    }

    async fn stored_grants(&self, table_id: &str, row_id: &str) -> Result<Vec<StoredGrant>> {
        let asked = asked(&[], &[Subject::of_grant(table_id, row_id)]);
        let (granted, places) = tokio::try_join!(self.store.granted(&[], &Links::Any), self.store.places(&asked))?;
        let grants = self.store.grants_on(&grants_up_from(table_id, row_id, &granted.sharing, &places)).await?;
        Ok(grants.iter().filter(|grant| grant.level > AccessLevel::None).map(StoredGrant::from).collect())
    }

    async fn set_node_grant(&self, op: SetNodeGrantOp, hlc: &str) -> Result<SetNodeGrantOp> {
        let wanted = wanted_access(&op).map_err(refused)?;
        let stored = self.store.set_node_grant(&op.table_id, &op.row_id, &op.principal, wanted, hlc).await?;
        Ok(SetNodeGrantOp { level: level_text(stored.level), share_up_to: level_text(stored.share_up_to), ..op })
    }

    fn announcer(&self) -> &Announcer {
        &self.announcer
    }

    fn definite_refusal(&self, error: &anyhow::Error) -> Option<String> {
        definite_reason(error)
    }
}
