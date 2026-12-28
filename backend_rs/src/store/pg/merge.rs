//! Merging edits from devices that did them in parallel (one of them offline, say):
//! - a cell keeps the later edit (by hybrid logical clock, `cell_hlc` per row: `{column id: timestamp}`),
//!   whatever order the edits arrive in;
//! - a node moves in one step; its entry under a parent (a row of many_to_many_assignments) keeps its
//!   identity when it moves, remembering when it last moved (`moved_hlc`) and every parent it came from
//!   (`came_from`, only ever added to). Of two concurrent moves of a node the later wins, wherever the
//!   earlier put it; moves of different nodes both apply (A into C and, meanwhile, B into A: C › A › B);
//! - a node is never put inside itself (that would detach both from the tree) or into a deleted node.

use super::*;
use crate::store::{CellWrite, MoveOutcome, Refusal, RelationMove};
use sync_model::conflict;

/// The relation that forms the tree: no node may end up inside itself.
const TREE_FIELD: &str = "parent_child";

/// Timestamp for a write that came without one: that of the edit it is part of (a created node's values), else
/// (REST, imports, AI fill) now, on the server's clock. Taken once per write, so every database stores the same.
pub fn write_hlc() -> String {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default();
    sync_model::hlc::effective(&sync_model::service::current_edit_clock(), now_ms)
}

/// Serializes every change of a tree (moves, places) so a cycle check sees what it guards.
pub(super) async fn lock_tree(transaction: &mut sqlx::Transaction<'_, Postgres>, table_id: &str, field_id: &str) -> Result<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("tree:{table_id}:{field_id}"))
        .execute(&mut **transaction)
        .await?;
    Ok(())
}

/// Whether `node_id` is `ancestor_id` or under it (cycle-safe).
async fn is_within(transaction: &mut sqlx::Transaction<'_, Postgres>, table_id: &str, field_id: &str, ancestor_id: &str, node_id: &str) -> Result<bool> {
    if ancestor_id == node_id {
        return Ok(true);
    }
    // UNION (not UNION ALL): a cycle already in the data ends the walk instead of looping.
    let within: bool = sqlx::query_scalar(
        "WITH RECURSIVE under(id) AS (
           SELECT item_id FROM many_to_many_assignments WHERE table_id = $1 AND field_id = $2 AND row_id = $3
           UNION
           SELECT m.item_id FROM many_to_many_assignments m JOIN under ON m.row_id = under.id
            WHERE m.table_id = $1 AND m.field_id = $2
         )
         SELECT EXISTS (SELECT 1 FROM under WHERE id = $4)",
    )
    .bind(table_id)
    .bind(field_id)
    .bind(ancestor_id)
    .bind(node_id)
    .fetch_one(&mut **transaction)
    .await?;
    Ok(within)
}

/// The name of a node, table or column for messages (its id when it has none or is unknown).
async fn node_name(transaction: &mut sqlx::Transaction<'_, Postgres>, table_id: &str, row_id: &str) -> String {
    let name_field = if table_id == TABLES_REGISTRY_ID { "title" } else { "full_name" };
    sqlx::query_scalar::<_, String>(&format!("SELECT {name_field} FROM {} WHERE id = $1", row_table_ident(table_id)))
        .bind(row_id)
        .fetch_optional(&mut **transaction)
        .await
        .ok()
        .flatten()
        .filter(|name| !name.is_empty())
        .map(|name| format!("“{name}”"))
        .unwrap_or_else(|| row_id.to_string())
}

/// Refuses putting `item_id` under `parent_id` when that makes a cycle, or when the parent was deleted.
pub(super) async fn check_tree_place(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    table_id: &str,
    field_id: &str,
    parent_id: &str,
    item_id: &str,
) -> Result<()> {
    if field_id != TREE_FIELD || parent_id.is_empty() {
        return Ok(());
    }
    if is_within(transaction, table_id, field_id, item_id, parent_id).await? {
        let (item, parent) = (node_name(transaction, table_id, item_id).await, node_name(transaction, table_id, parent_id).await);
        return Err(Refusal(format!("{item} cannot go into {parent}: {parent} is inside {item} (moved there meanwhile?)")).into());
    }
    let tname = row_table_ident(table_id);
    let deleted: Option<bool> = sqlx::query_scalar(&format!("SELECT when_deleted IS NOT NULL FROM {tname} WHERE id = $1"))
        .bind(parent_id)
        .fetch_optional(&mut **transaction)
        .await?;
    if deleted == Some(true) {
        let parent = node_name(transaction, table_id, parent_id).await;
        return Err(Refusal(format!("{parent} was deleted (on another device?): restore it from the recycle bin to put things in it")).into());
    }
    Ok(())
}

/// Position key for `item_id` in `row_id`'s list right after `after_id` (if there; else right before
/// `before_id`; else first when `after_id` is empty, last otherwise).
pub(super) async fn position_between(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    table_id: &str,
    row_id: &str,
    field_id: &str,
    item_id: &str,
    after_id: &str,
    before_id: &str,
) -> Result<String> {
    let items = positioned_relation_items(transaction, table_id, row_id, field_id).await?;
    ordering::key_between(&items, item_id, after_id, before_id)
}

/// A group that is deleted never takes its columns with it: they go to where it is, right after it, in their order —
/// in every class / view / group it is in. One that is there too stays where it is. Returns those parents.
pub(super) async fn take_columns_out_of_group(transaction: &mut sqlx::Transaction<'_, Postgres>, group_id: &str) -> Result<Vec<String>> {
    let parents: Vec<String> = sqlx::query_scalar(
        "SELECT row_id FROM many_to_many_assignments WHERE table_id = $1 AND field_id = $2 AND item_id = $3 ORDER BY row_id COLLATE \"C\"",
    )
    .bind(COLUMNS_SCOPE)
    .bind(TREE_FIELD)
    .bind(group_id)
    .fetch_all(&mut **transaction)
    .await?;
    let in_group = positioned_relation_items(transaction, COLUMNS_SCOPE, group_id, TREE_FIELD).await?;
    for parent in &parents {
        let mut after_id = group_id.to_string();
        for (column_id, _) in &in_group {
            let position = position_between(transaction, COLUMNS_SCOPE, parent, TREE_FIELD, column_id, &after_id, "").await?;
            let taken_out = sqlx::query(
                "INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id, position, when_created, moved_hlc, came_from)
                 SELECT table_id, $4, field_id, item_id, $5, when_created, moved_hlc,
                        CASE WHEN came_from ? $3 THEN came_from ELSE came_from || to_jsonb($3::text) END
                   FROM many_to_many_assignments WHERE table_id = $1 AND field_id = $2 AND row_id = $3 AND item_id = $6
                 ON CONFLICT (table_id, row_id, field_id, item_id) DO NOTHING",
            )
            .bind(COLUMNS_SCOPE)
            .bind(TREE_FIELD)
            .bind(group_id)
            .bind(parent)
            .bind(&position)
            .bind(column_id)
            .execute(&mut **transaction)
            .await?;
            if taken_out.rows_affected() > 0 {
                after_id.clone_from(column_id);
            }
        }
    }
    Ok(parents)
}

/// The item's entry that a move from `from_row_id` is about: the one still there, else the one an earlier
/// (concurrent) move took from there. (parent now, when it last moved, the parents it came from)
async fn entry_moved_from(
    transaction: &mut sqlx::Transaction<'_, Postgres>,
    change: &RelationMove,
    table_id: &str,
) -> Result<Option<(String, Option<String>, serde_json::Value)>> {
    if change.from_row_id.is_empty() {
        return Ok(None);
    }
    Ok(sqlx::query_as(
        "SELECT row_id, moved_hlc, came_from FROM many_to_many_assignments
          WHERE table_id = $1 AND field_id = $2 AND item_id = $3 AND (row_id = $4 OR came_from ? $4)
          ORDER BY (row_id = $4) DESC, moved_hlc DESC NULLS LAST
          LIMIT 1",
    )
    .bind(table_id)
    .bind(&change.field_id)
    .bind(&change.item_id)
    .bind(&change.from_row_id)
    .fetch_optional(&mut **transaction)
    .await?)
}

/// `came_from` plus `parent` (kept once, in order): parents are only ever added.
fn with_parent(came_from: &serde_json::Value, parent: &str) -> serde_json::Value {
    let mut parents: Vec<serde_json::Value> = came_from.as_array().cloned().unwrap_or_default();
    if !parent.is_empty() && !parents.iter().any(|known| known == parent) {
        parents.push(serde_json::Value::String(parent.to_string()));
    }
    serde_json::Value::Array(parents)
}

impl PgStore {
    /// Puts column `id` in the column tree (docs/columns-as-nodes.md) with the move every node uses: a new column
    /// under its group (`parent_ids`), else under the class / view `table_id`. An existing one moves only when its
    /// group changes: into another group, or out of its group back to the class it belongs to (the top of its
    /// tree), or when a place among its siblings is given (`position_after` / `position_before`: a reorder).
    /// So upserting it again, from any view, never takes it from its class. A new column goes last.
    pub(super) async fn place_column(&self, table_id: &str, id: &str, input: &crate::custom_column::CustomColumnInput) -> Result<()> {
        let current: Option<String> = sqlx::query_scalar(
            "SELECT row_id FROM many_to_many_assignments WHERE table_id = $1 AND field_id = $2 AND item_id = $3 LIMIT 1",
        )
        .bind(COLUMNS_SCOPE)
        .bind(TREE_FIELD)
        .bind(id)
        .fetch_optional(&self.pool)
        .await?;
        let group = input.parent_ids.last().filter(|group| !group.is_empty() && group.as_str() != id);
        let placed = [&input.position_after, &input.position_before].iter().any(|sibling| sibling.as_deref().is_some_and(|s| !s.is_empty()));
        // Staying under the same parent: moved only when a place among the siblings is given (a reorder).
        let stay = |parent: &String| if placed { Some(parent.clone()) } else { None };
        let target = match (&current, group) {
            (None, group) => Some(group.cloned().unwrap_or_else(|| table_id.to_string())),
            (Some(parent), Some(group)) if parent != group => Some(group.clone()),
            (Some(parent), Some(_)) => stay(parent),
            (Some(parent), None) => match self.column_tree_owner(parent).await? {
                Some(owner) if owner != *parent => Some(owner),
                _ => stay(parent),
            },
        };
        let Some(target) = target else { return Ok(()) };
        // Placed nowhere in particular: last among its new siblings (an empty "after" would put it first).
        let after_id = match (&input.position_after, placed) {
            (Some(after), true) => after.clone(),
            (_, true) => String::new(),
            (_, false) => self.last_column_under(&target).await?.unwrap_or_default(),
        };
        let change = RelationMove {
            table_id: COLUMNS_SCOPE.to_string(),
            field_id: TREE_FIELD.to_string(),
            item_id: id.to_string(),
            from_row_id: current.unwrap_or_default(),
            to_row_id: target,
            after_id,
            before_id: input.position_before.clone().unwrap_or_default(),
            hlc: write_hlc(),
        };
        self.move_relation_item_in_tx(&change).await?;
        Ok(())
    }

    /// The last column in `parent_id`'s list of columns (a class's, a view's or a group's).
    async fn last_column_under(&self, parent_id: &str) -> Result<Option<String>> {
        Ok(sqlx::query_scalar(
            "SELECT item_id FROM many_to_many_assignments WHERE table_id = $1 AND field_id = $2 AND row_id = $3
             ORDER BY position COLLATE \"C\" DESC LIMIT 1",
        )
        .bind(COLUMNS_SCOPE)
        .bind(TREE_FIELD)
        .bind(parent_id)
        .fetch_optional(&self.pool)
        .await?)
    }

    /// The class / view at the top of the column tree above `parent_id` (itself when it is no column).
    pub(super) async fn column_tree_owner(&self, parent_id: &str) -> Result<Option<String>> {
        Ok(sqlx::query_scalar(
            "WITH RECURSIVE up(id, depth) AS (
               SELECT $1::text, 0
               UNION
               SELECT m.row_id, up.depth + 1 FROM many_to_many_assignments m JOIN up ON m.item_id = up.id
                WHERE m.table_id = 'columns' AND m.field_id = 'parent_child' AND up.depth < 32
             )
             SELECT id FROM up WHERE NOT EXISTS (SELECT 1 FROM columns c WHERE c.id = up.id) ORDER BY depth LIMIT 1",
        )
        .bind(parent_id)
        .fetch_optional(&self.pool)
        .await?)
    }

    /// Column `id` as view `view_id` shows it (frozen there or not; "" = no view).
    pub(super) async fn column_in_view(&self, view_id: &str, id: &str) -> Result<CustomColumn> {
        self.saved_column_in_view(view_id, id)
            .await?
            .ok_or_else(|| no_such_column(id))
    }

    async fn saved_column_in_view(&self, view_id: &str, id: &str) -> Result<Option<CustomColumn>> {
        Ok(sqlx::query_as::<_, CustomColumn>(&format!(
            "SELECT {} FROM columns c WHERE c.id = $2",
            column_projection("c", &column_parent_sql("c"), &column_frozen_sql("c", "$1")),
        ))
        .bind(view_id)
        .bind(id)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub(super) async fn move_relation_item_in_tx(&self, change: &RelationMove) -> Result<MoveOutcome> {
        let table_id = node_scope(&change.table_id);
        let field_id = change.field_id.as_str();
        validate_field_id(field_id)?;
        self.ensure_many_to_many_field(table_id, field_id).await?;
        let mut transaction = self.pool.begin().await?;
        lock_tree(&mut transaction, table_id, field_id).await?;
        validate_many_to_many_items(&mut transaction, table_id, field_id, &[change.item_id.clone()]).await?;
        check_tree_place(&mut transaction, table_id, field_id, &change.to_row_id, &change.item_id).await?;

        let entry = entry_moved_from(&mut transaction, change, table_id).await?;
        // A concurrent move took it from there later than this one: that one stands.
        if let Some((now_in, Some(moved_hlc), _)) = &entry {
            if now_in != &change.from_row_id && moved_hlc.as_str() > change.hlc.as_str() {
                let lists = vec![
                    (now_in.clone(), sync_many_to_many_jsonb(&mut transaction, table_id, now_in, field_id).await?),
                    (change.to_row_id.clone(), sync_many_to_many_jsonb(&mut transaction, table_id, &change.to_row_id, field_id).await?),
                ];
                transaction.commit().await?;
                return Ok(MoveOutcome { applied: false, lists });
            }
        }

        let (source, came_from) = match entry {
            Some((now_in, _, came_from)) => {
                let came_from = with_parent(&came_from, &now_in);
                (Some(now_in), came_from)
            }
            None => (None, with_parent(&serde_json::json!([]), &change.from_row_id)),
        };
        if let Some(source) = source.as_deref().filter(|source| *source != change.to_row_id) {
            sqlx::query("DELETE FROM many_to_many_assignments WHERE table_id = $1 AND row_id = $2 AND field_id = $3 AND item_id = $4")
                .bind(table_id)
                .bind(source)
                .bind(field_id)
                .bind(&change.item_id)
                .execute(&mut *transaction)
                .await?;
        }
        let position = position_between(&mut transaction, table_id, &change.to_row_id, field_id, &change.item_id, &change.after_id, &change.before_id).await?;
        // Already under the new parent (another entry): one entry, with both histories.
        sqlx::query(
            "INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id, position, when_created, moved_hlc, came_from)
             VALUES ($1, $2, $3, $4, $5, clock_timestamp(), $6, $7)
             ON CONFLICT (table_id, row_id, field_id, item_id) DO UPDATE
               SET position = EXCLUDED.position,
                   moved_hlc = GREATEST(many_to_many_assignments.moved_hlc, EXCLUDED.moved_hlc),
                   came_from = many_to_many_assignments.came_from
                     || (SELECT COALESCE(jsonb_agg(parent), '[]'::jsonb) FROM jsonb_array_elements(EXCLUDED.came_from) parent
                          WHERE NOT many_to_many_assignments.came_from @> jsonb_build_array(parent))",
        )
        .bind(table_id)
        .bind(&change.to_row_id)
        .bind(field_id)
        .bind(&change.item_id)
        .bind(&position)
        .bind(&change.hlc)
        .bind(&came_from)
        .execute(&mut *transaction)
        .await?;

        let mut lists = Vec::new();
        if let Some(source) = source.filter(|source| *source != change.to_row_id) {
            lists.push((source.clone(), sync_many_to_many_jsonb(&mut transaction, table_id, &source, field_id).await?));
        }
        lists.push((change.to_row_id.clone(), sync_many_to_many_jsonb(&mut transaction, table_id, &change.to_row_id, field_id).await?));
        transaction.commit().await?;
        Ok(MoveOutcome { applied: true, lists })
    }

    /// A cell write on a column node: only its settings, each a valid value, and only on a column that exists
    /// (a cell write never creates a column: it would belong to no class).
    pub(super) async fn check_column_setting(&self, column_id: &str, col_id: &str, value: &serde_json::Value) -> Result<()> {
        if !COLUMN_SETTING_CELLS.contains(&col_id) {
            return Err(crate::store::Refusal(format!("'{col_id}' is not a column setting")).into());
        }
        match col_id {
            "types" => validate_column_types(&column_setting_texts(col_id, value)?, &[])?,
            "data_types" => validate_column_types(&["text".to_string()], &column_setting_texts(col_id, value)?)?,
            "ref_class_ids" => {
                column_setting_texts(col_id, value)?;
            }
            "source_path" if !value.is_null() => {
                column_setting_texts(col_id, value)?;
            }
            "is_group" | "required" if !value.is_boolean() => {
                return Err(crate::store::Refusal(format!("column setting {col_id} must be true or false")).into());
            }
            _ => {}
        }
        let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM columns WHERE id = $1 AND when_deleted IS NULL)")
            .bind(column_id)
            .fetch_one(&self.pool)
            .await?;
        if !exists {
            return Err(crate::store::RowDeleted { table_id: COLUMNS_SCOPE.to_string(), row_id: column_id.to_string() }.into());
        }
        Ok(())
    }

    /// Writes a cell (full name or a custom value) unless a later edit of it is stored. (It never makes a row: one with
    /// a single cell would have no class, so it would be in no table.)
    pub(super) async fn write_cell_at(
        &self,
        table_id: &str,
        row_id: &str,
        col_id: &str,
        value: serde_json::Value,
        base: Option<&serde_json::Value>,
        hlc: &str,
    ) -> Result<CellWrite> {
        self.ensure_user_table(table_id).await?;
        if let Some(base) = base.filter(|_| !conflict::accompanies_a_cell(col_id)) {
            if let Some(write) = self.settle_cell(table_id, row_id, col_id, base, &value, hlc).await? {
                return Ok(write);
            }
        }
        let tname = row_table_ident(table_id);
        let is_full_name = col_id == "full_name";
        let set_value = if is_full_name {
            "full_name = $3::jsonb #>> '{}'"
        } else {
            "custom_vals = custom_vals || jsonb_build_object($2::text, $3::jsonb)"
        };
        let value = if is_full_name && !value.is_string() { serde_json::Value::String(String::new()) } else { value };
        let result = sqlx::query(&format!(
            "UPDATE {tname}
                SET {set_value},
                    cell_hlc = cell_hlc || jsonb_build_object($2::text, $5::text),
                    when_last_modified = NOW(),
                    who_last_modified = COALESCE($4, who_last_modified),
                    modify_count = modify_count + 1
              WHERE id = $1 AND when_deleted IS NULL
                AND COALESCE(cell_hlc ->> $2::text, '') COLLATE \"C\" < $5::text COLLATE \"C\"",
        ))
        .bind(row_id)
        .bind(col_id)
        .bind(&value)
        .bind(actor_id())
        .bind(hlc)
        .execute(&self.pool)
        .await?;
        if result.rows_affected() > 0 {
            return Ok(CellWrite::Written);
        }
        // Not written: there is no such row (any more), or a later edit of the cell is stored.
        let current: Option<(bool, serde_json::Value)> = sqlx::query_as(&format!(
            "SELECT when_deleted IS NOT NULL,
                    CASE WHEN $2::text = 'full_name' THEN to_jsonb(full_name) ELSE COALESCE(custom_vals -> $2::text, 'null'::jsonb) END
               FROM {tname} WHERE id = $1"
        ))
        .bind(row_id)
        .bind(col_id)
        .fetch_optional(&self.pool)
        .await?;
        match current {
            Some((false, current)) => Ok(CellWrite::Older { current }),
            Some((true, _)) => Err(crate::store::RowDeleted { table_id: table_id.to_string(), row_id: row_id.to_string() }.into()),
            None => Err(MissingReference(format!("there is no row '{row_id}' in table '{table_id}'")).into()),
        }
    }

    /// An edit that knows its base (the cell's value when the user started): if the stored value changed since,
    /// the two are settled (sync_model conflict: texts merged word by word, else the later edit is shown), and what
    /// cannot both stand is kept in the cell's conflict field until someone chooses. The row is locked meanwhile,
    /// so concurrent edits see each other. None: there is no such row.
    async fn settle_cell(
        &self,
        table_id: &str,
        row_id: &str,
        col_id: &str,
        base: &serde_json::Value,
        edited: &serde_json::Value,
        hlc: &str,
    ) -> Result<Option<CellWrite>> {
        let tname = row_table_ident(table_id);
        let is_full_name = col_id == "full_name";
        let conflict_field = conflict::conflict_field(col_id);
        let mut transaction = self.pool.begin().await?;
        let stored: Option<(bool, serde_json::Value, Option<String>, serde_json::Value, Option<String>)> = sqlx::query_as(&format!(
            "SELECT when_deleted IS NOT NULL,
                    CASE WHEN $2::text = 'full_name' THEN to_jsonb(full_name) ELSE COALESCE(custom_vals -> $2::text, 'null'::jsonb) END,
                    cell_hlc ->> $2::text,
                    COALESCE(custom_vals -> $3::text, 'null'::jsonb),
                    cell_hlc ->> $3::text
               FROM {tname} WHERE id = $1 FOR UPDATE"
        ))
        .bind(row_id)
        .bind(col_id)
        .bind(&conflict_field)
        .fetch_optional(&mut *transaction)
        .await?;
        let Some((deleted, stored_value, stored_hlc, known_values, known_hlc)) = stored else { return Ok(None) };
        if deleted {
            return Err(crate::store::RowDeleted { table_id: table_id.to_string(), row_id: row_id.to_string() }.into());
        }
        let stored_hlc = stored_hlc.unwrap_or_default();
        // A name is always a text.
        let cell_value = |value: &serde_json::Value| if is_full_name && !value.is_string() { serde_json::json!("") } else { value.clone() };
        let settled = conflict::settle(base, &stored_value, &stored_hlc, edited, hlc);
        let value = cell_value(&settled.value);
        let edited_value = cell_value(edited);
        // The cell holds the later of the two edits: an older one merged into it never moves its clock back.
        let cell_hlc = stored_hlc.as_str().max(hlc).to_string();
        let (mut values, mut clocks) = (serde_json::Map::new(), serde_json::Map::new());
        if value != stored_value || value == edited_value {
            clocks.insert(col_id.to_string(), cell_hlc.clone().into());
            if !is_full_name {
                values.insert(col_id.to_string(), value.clone());
            }
        }
        let conflict = settled.conflict.then(|| {
            let of_edit = |value: serde_json::Value, hlc: &str| conflict::ConflictValue { value, hlc: hlc.to_string() };
            let in_conflict = conflict::with_values(&known_values, [of_edit(stored_value.clone(), &stored_hlc), of_edit(edited_value.clone(), hlc)]);
            // Never before an earlier state of the field: an edit made long ago still reopens a conflict settled since.
            (serde_json::json!(in_conflict), known_hlc.unwrap_or_default().max(cell_hlc.clone()))
        });
        if let Some((in_conflict, field_hlc)) = &conflict {
            values.insert(conflict_field.clone(), in_conflict.clone());
            clocks.insert(conflict_field.clone(), field_hlc.clone().into());
        }
        if !clocks.is_empty() {
            sqlx::query(&format!(
                "UPDATE {tname}
                    SET custom_vals = custom_vals || $2::jsonb,
                        full_name = COALESCE($3::text, full_name),
                        cell_hlc = cell_hlc || $4::jsonb,
                        when_last_modified = NOW(),
                        who_last_modified = COALESCE($5, who_last_modified),
                        modify_count = modify_count + 1
                  WHERE id = $1"
            ))
            .bind(row_id)
            .bind(serde_json::Value::Object(values))
            .bind(value.as_str().filter(|_| is_full_name))
            .bind(serde_json::Value::Object(clocks))
            .bind(actor_id())
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        if let Some((values, field_hlc)) = conflict {
            tracing::info!(table_id, row_id, col_id, "two edits of a cell in conflict: both kept until someone chooses");
            return Ok(Some(CellWrite::Conflict { value, values, field: conflict_field, field_hlc }));
        }
        Ok(Some(if value == edited_value { CellWrite::Written } else { CellWrite::Merged { value } }))
    }

    /// Adds the children in `item_ids` a node does not have yet (at the end); never removes any: a list
    /// sent whole (e.g. picked in a cell) must not drop children added meanwhile elsewhere.
    pub(super) async fn add_children(&self, table_id: &str, row_id: &str, item_ids: &[String]) -> Result<()> {
        let scope = node_scope(table_id);
        let mut children: Vec<String> = sqlx::query_scalar(
            "SELECT item_id FROM many_to_many_assignments WHERE table_id = $1 AND row_id = $2 AND field_id = $3
              ORDER BY position NULLS LAST, when_created",
        )
        .bind(scope)
        .bind(row_id)
        .bind(TREE_FIELD)
        .fetch_all(&self.pool)
        .await?;
        for item_id in item_ids {
            if children.contains(item_id) {
                continue;
            }
            let last = children.last().cloned().unwrap_or_default();
            // After the last child: an empty anchor would put it first.
            let after_id = if last.is_empty() { String::new() } else { last };
            self.place_many_to_many_item(table_id, row_id, TREE_FIELD, item_id, &after_id, "").await?;
            children.push(item_id.clone());
        }
        Ok(())
    }
}

fn no_such_column(id: &str) -> anyhow::Error {
    MissingReference(format!("there is no column '{id}'")).into()
}

/// A row's relation lists (classes, children) are its assignments; the JSONB on the row is their cache. A repair
/// that copied a row from the other store set the cache only, so the row was there but in no view (no class).
/// For the repaired rows, every item this store's own cached list names gets its missing assignment (only
/// added: trusting this store's row, never the other's, an item removed here is not brought back), then the
/// changed rows' caches are rebuilt from the assignments (their order).
///
/// The other store's rows (`incoming`) also bring their items: an item this store lacks is a write that did not
/// reach it, and is added — unless this store's operations log says it was removed here (its latest operation on
/// that item: removed, a set without it, or a move away), which no repair undoes. A row-level "newer row wins"
/// cannot decide this: each store may have missed a different write.
pub(super) async fn reconcile_relation_assignments(
    pool: &sqlx::PgPool,
    table_id: &str,
    row_ids: &[String],
    incoming: &[serde_json::Value],
) -> Result<()> {
    if row_ids.is_empty() {
        return Ok(());
    }
    let scope = node_scope(table_id);
    let rows_of = row_table_ident(table_id);
    let mut transaction = pool.begin().await?;
    let adopted = adopt_missed_relation_items(&mut transaction, scope, &rows_of, incoming).await?;
    let repaired: Vec<(String, String)> = sqlx::query_as(&format!(
        "INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id, position, when_created)
         SELECT $1, t.id, list.field, item.value, NULL, clock_timestamp() + item.ordinality * interval '1 microsecond'
         FROM {rows_of} AS t
         CROSS JOIN LATERAL jsonb_each(jsonb_build_object({lists})) AS list(field, items)
         CROSS JOIN LATERAL jsonb_array_elements_text(list.items) WITH ORDINALITY AS item(value, ordinality)
         WHERE t.id = ANY($2)
           AND (list.field = 'classes' OR EXISTS (SELECT 1 FROM {rows_of} AS child WHERE child.id = item.value))
         ON CONFLICT (table_id, row_id, field_id, item_id) DO NOTHING
         RETURNING row_id, field_id",
        lists = relation_lists(scope).iter().map(|field| format!("'{field}', t.{field}")).collect::<Vec<_>>().join(", "),
    ))
    .bind(scope)
    .bind(row_ids)
    .fetch_all(&mut *transaction)
    .await?;
    let mut changed: Vec<(String, String)> = repaired;
    changed.extend(adopted);
    changed.sort();
    changed.dedup();
    rebuild_relation_lists(&mut transaction, scope, &rows_of, &changed).await?;
    transaction.commit().await?;
    if !changed.is_empty() {
        tracing::warn!(table_id, repaired = ?changed, "reconcile: relation assignments were missing for listed items; added");
    }
    Ok(())
}

/// The relation lists a scope's rows keep a copy of: tables and columns have no classes.
fn relation_lists(scope: &str) -> &'static [&'static str] {
    if scope == NODES_SCOPE {
        &RELATION_FIELDS
    } else {
        &[TREE_FIELD]
    }
}

/// Rebuilds the cached lists (classes, children) of the rows in `changed` from their assignments, all in one
/// statement: one at a time, thousands of repaired rows took half an hour of round trips.
async fn rebuild_relation_lists(
    transaction: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    scope: &str,
    rows_of: &str,
    changed: &[(String, String)],
) -> Result<()> {
    let mut row_ids: Vec<&str> = changed.iter().map(|(row_id, _)| row_id.as_str()).collect();
    row_ids.dedup();
    if row_ids.is_empty() {
        return Ok(());
    }
    let of_each = |sql: fn(&str) -> String| relation_lists(scope).iter().map(|field| sql(field)).collect::<Vec<_>>().join(", ");
    let assigned = of_each(|field| {
        format!("COALESCE(jsonb_agg(item_id ORDER BY position NULLS LAST, when_created) FILTER (WHERE field_id = '{field}'), '[]'::jsonb) AS {field}")
    });
    let set_lists = of_each(|field| format!("{field} = lists.{field}"));
    sqlx::query(&format!(
        "UPDATE {rows_of} AS t
            SET {set_lists}, when_last_modified = NOW(), modify_count = t.modify_count + 1
           FROM (
             SELECT row_id, {assigned}
               FROM many_to_many_assignments
              WHERE table_id = $1 AND row_id = ANY($2)
              GROUP BY row_id
           ) AS lists
          WHERE t.id = lists.row_id"
    ))
    .bind(scope)
    .bind(&row_ids)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

/// Items of `incoming` rows' relation lists (classes, children) this store has no assignment for and did not
/// remove itself (see reconcile_relation_assignments): assigned here, after the list's other items. Returns the
/// (row, field) lists that changed.
async fn adopt_missed_relation_items(
    transaction: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    scope: &str,
    rows_of: &str,
    incoming: &[serde_json::Value],
) -> Result<Vec<(String, String)>> {
    if incoming.is_empty() {
        return Ok(Vec::new());
    }
    let adopted: Vec<(String, String, String)> = sqlx::query_as(&format!(
        "WITH incoming AS (
           SELECT r->>'id' AS row_id, field, item.value AS item_id, item.ordinality
           FROM jsonb_array_elements($2::jsonb) AS r
           CROSS JOIN unnest($3::text[]) AS field
           CROSS JOIN LATERAL jsonb_array_elements_text(
             CASE WHEN jsonb_typeof(r->field) = 'array' THEN r->field ELSE '[]'::jsonb END
           ) WITH ORDINALITY AS item(value, ordinality)
           WHERE r->>'id' IS NOT NULL
         ),
         candidates AS (
           SELECT i.* FROM incoming AS i
           WHERE EXISTS (SELECT 1 FROM {rows_of} AS t WHERE t.id = i.row_id)
             AND (i.field = 'classes' OR EXISTS (SELECT 1 FROM {rows_of} AS child WHERE child.id = i.item_id))
             AND NOT EXISTS (
               SELECT 1 FROM many_to_many_assignments AS a
               WHERE a.table_id = $1 AND a.row_id = i.row_id AND a.field_id = i.field AND a.item_id = i.item_id
             )
         ),
         latest AS (
           -- This store's latest operation on each (row, field, item).
           SELECT DISTINCT ON (c.row_id, c.field, c.item_id) c.row_id, c.field, c.item_id,
             CASE
               WHEN o.op = 'many_to_many.remove_item' THEN true
               WHEN o.op = 'many_to_many.set' THEN NOT (o.payload->'item_ids' ? c.item_id)
               WHEN o.op = 'many_to_many.move' THEN o.payload->>'from_row_id' = c.row_id
               ELSE false
             END AS removed
           FROM candidates AS c
           JOIN operations_log AS o ON o.payload->>'field_id' = c.field AND (
                (o.op IN ('many_to_many.add', 'many_to_many.set') AND o.payload->>'row_id' = c.row_id
                  AND (o.op = 'many_to_many.set' OR o.payload->'item_ids' ? c.item_id))
             OR (o.op IN ('many_to_many.remove_item', 'many_to_many.place') AND o.payload->>'row_id' = c.row_id
                  AND o.payload->>'item_id' = c.item_id)
             OR (o.op = 'many_to_many.move' AND o.payload->>'item_id' = c.item_id
                  AND c.row_id IN (o.payload->>'from_row_id', o.payload->>'to_row_id')))
           ORDER BY c.row_id, c.field, c.item_id, o.seq DESC
         )
         INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id, position, when_created)
         SELECT $1, c.row_id, c.field, c.item_id, NULL, clock_timestamp() + c.ordinality * interval '1 microsecond'
         FROM candidates AS c
         LEFT JOIN latest AS l USING (row_id, field, item_id)
         WHERE NOT COALESCE(l.removed, false)
         ON CONFLICT (table_id, row_id, field_id, item_id) DO NOTHING
         RETURNING row_id, field_id, item_id"
    ))
    .bind(scope)
    .bind(serde_json::Value::Array(incoming.to_vec()))
    .bind(relation_lists(scope))
    .fetch_all(&mut **transaction)
    .await?;
    if !adopted.is_empty() {
        tracing::warn!(scope, adopted = ?adopted, "reconcile: relation items the other store has (a write that missed this one) added");
    }
    Ok(adopted.into_iter().map(|(row_id, field_id, _)| (row_id, field_id)).collect())
}
