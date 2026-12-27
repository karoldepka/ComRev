//! The registry of tables. A table is a view of classes, at first of the class with its id; what it shows and how are the
//! cells of its entry (`TableEntry`).

use std::collections::HashMap;

use anyhow::Result;
use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::types::Json;
use sqlx::{Postgres, Transaction};
use sync_model::access::user_principal;

use super::{actor_id, add_class_to_nodes, merge, PgStore, CLASSES_CLASS, TABLES_REGISTRY_ID};
use crate::store::table_entry::{is_table_setting, TableEntry};
use crate::store::{CellWrite, MissingReference, NewRow, Refusal, RowDeleted, RowSyncState};

/// A table as a row of the list of tables. (A `TableEntry` is read from it too.)
pub(super) const TABLES_ROW_JSON: &str = "jsonb_build_object(
   'id', id,
   'full_name', title,
   'title', title,
   'tagline', tagline,
   'description', description,
   'who_created', who_created,
   'when_created', when_created,
   'who_last_modified', who_last_modified,
   'when_last_modified', when_last_modified,
   'modify_count', modify_count,
   'user_ids_can_read', user_ids_can_read,
   'parent_child', parent_child,
   'position', position,
   'class_ids', COALESCE(class_ids, ARRAY[id]),
   'child_class_ids', view_options->'child_class_ids',
   'view_options', view_options,
   'class_givers', class_givers,
   'cell_hlc', cell_hlc,
   'when_deleted', when_deleted
 )";

/// A class is shown as a table before it has an entry. It gets one with its first setting: made when, and by whom, the
/// class was, so every database makes the same.
const REGISTER_CLASS: &str = "INSERT INTO tables (id, title, class_ids, who_created, when_created, who_last_modified, when_last_modified)
     SELECT id, full_name, ARRAY[id], who_created, when_created, who_last_modified, when_last_modified FROM nodes
     WHERE id = $1 AND classes ? 'classes' AND when_deleted IS NULL
     ON CONFLICT (id) DO NOTHING";

/// The class made with a table, once the table shows others: in the recycle bin while nothing is of it (no item, no
/// subclass), so a table of existing classes leaves no empty class behind.
const DELETE_UNUSED_CLASS: &str = "UPDATE nodes SET when_deleted = NOW()
     WHERE id = $1 AND when_deleted IS NULL AND classes ? 'classes' AND jsonb_array_length(parent_child) = 0
       AND NOT EXISTS (SELECT 1 FROM nodes other WHERE other.when_deleted IS NULL AND other.id <> $1 AND other.classes ? $1)
       AND NOT EXISTS (SELECT 1 FROM class_links() WHERE superclass_id = $1 AND subclass_id <> $1)";

impl PgStore {
    /// Makes a table with its class, or completes one whose making was cut short.
    pub(super) async fn make_table(&self, table: &NewRow) -> Result<Value> {
        let name = table.full_name.as_deref().unwrap_or_default();
        let who_created = table.who_created.clone().or_else(actor_id);
        let mut transaction = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO tables (id, title, class_ids, who_created, when_created, when_last_modified)
             VALUES ($1, $2, ARRAY[$1::text], $3, LEAST($4, NOW()), LEAST($4, NOW())) ON CONFLICT (id) DO NOTHING",
        )
        .bind(&table.row_id)
        .bind(name)
        .bind(&who_created)
        .bind(table.when_created)
        .execute(&mut *transaction)
        .await?;
        sqlx::query(
            "INSERT INTO nodes (id, full_name, classes, who_created, when_created, when_last_modified)
             VALUES ($1, COALESCE(NULLIF($2, ''), $1), jsonb_build_array($3::text), $4, LEAST($5, NOW()), LEAST($5, NOW()))
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(&table.row_id)
        .bind(name)
        .bind(CLASSES_CLASS)
        .bind(&who_created)
        .bind(table.when_created)
        .execute(&mut *transaction)
        .await?;
        add_class_to_nodes(&mut transaction, std::slice::from_ref(&table.row_id), CLASSES_CLASS).await?;
        let made = sqlx::query_scalar(&format!("SELECT {TABLES_ROW_JSON} FROM tables WHERE id = $1"))
            .bind(&table.row_id)
            .fetch_one(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(made)
    }

    /// Writes one cell of a table, unless a later edit of it is stored.
    pub(super) async fn write_table_cell(&self, table_id: &str, column_id: &str, value: &Value, hlc: &str) -> Result<CellWrite> {
        if !is_table_setting(column_id) {
            return Err(Refusal(format!("a table has no setting '{column_id}'")).into());
        }
        let mut transaction = self.pool.begin().await?;
        let mut table = lock_table(&mut transaction, table_id).await?;
        let giver = actor_id().map(|user_id| user_principal(&user_id));
        let shows_its_class = |table: &TableEntry| table.class_ids.contains(&table.id);
        let showed_its_class = shows_its_class(&table);
        if let Some(current) = table.write(column_id, value, giver.as_deref(), hlc)? {
            return Ok(CellWrite::Older { current });
        }
        let leaves_its_class = showed_its_class && !shows_its_class(&table);
        store_edited(&mut transaction, table).await?;
        if leaves_its_class {
            sqlx::query(DELETE_UNUSED_CLASS).bind(table_id).execute(&mut *transaction).await?;
        }
        transaction.commit().await?;
        Ok(CellWrite::Written)
    }

    /// Takes over from another database's copies of tables what is later there. Returns how many changed here.
    pub(super) async fn take_over_tables(&self, copies: &[Value]) -> Result<usize> {
        let mut changed = 0;
        for copy in copies {
            let copy: TableEntry = match serde_json::from_value(copy.clone()) {
                Ok(copy) => copy,
                Err(e) => {
                    tracing::error!("a table from another database cannot be read, so it is not copied: {e}: {copy}");
                    continue;
                }
            };
            changed += usize::from(self.take_over_table(&copy).await?);
        }
        let ids: Vec<String> = copies.iter().filter_map(|copy| copy["id"].as_str().map(str::to_string)).collect();
        merge::reconcile_relation_assignments(&self.pool, TABLES_REGISTRY_ID, &ids, copies).await?;
        tracing::info!("take_over_tables: {changed} of {} changed", copies.len());
        Ok(changed)
    }

    async fn take_over_table(&self, copy: &TableEntry) -> Result<bool> {
        let mut transaction = self.pool.begin().await?;
        let stored = locked_table(&mut transaction, &copy.id).await?;
        let mut table = stored.clone().unwrap_or_else(|| copy.clone());
        table.take_later(copy);
        let is_changed = stored.is_none_or(|stored| stored != table);
        if is_changed {
            store(&mut transaction, &table).await?;
            transaction.commit().await?;
        }
        Ok(is_changed)
    }

    /// For comparing databases: which of these tables this one has, and when they were deleted. (When their cells were
    /// edited is told by their rows.)
    pub(super) async fn table_sync_states(&self, table_ids: &[String]) -> Result<HashMap<String, RowSyncState>> {
        let tables: Vec<(String, Option<DateTime<Utc>>, Option<DateTime<Utc>>)> =
            sqlx::query_as("SELECT id, when_deleted, when_last_modified FROM tables WHERE id = ANY($1)").bind(table_ids).fetch_all(&self.pool).await?;
        let state = |when_deleted, when_last_modified| RowSyncState { when_deleted, when_last_modified, ..Default::default() };
        Ok(tables.into_iter().map(|(id, when_deleted, when_last_modified)| (id, state(when_deleted, when_last_modified))).collect())
    }
}

/// The table to change, which nobody else changes meanwhile.
async fn lock_table(transaction: &mut Transaction<'_, Postgres>, table_id: &str) -> Result<TableEntry> {
    if table_id == TABLES_REGISTRY_ID {
        return Err(Refusal("the list of tables has no settings of its own yet".to_string()).into());
    }
    sqlx::query(REGISTER_CLASS).bind(table_id).execute(&mut **transaction).await?;
    let table = locked_table(transaction, table_id).await?.ok_or_else(|| MissingReference(format!("there is no table '{table_id}'")))?;
    if table.when_deleted.is_some() {
        return Err(RowDeleted { table_id: TABLES_REGISTRY_ID.to_string(), row_id: table_id.to_string() }.into());
    }
    Ok(table)
}

async fn locked_table(transaction: &mut Transaction<'_, Postgres>, table_id: &str) -> Result<Option<TableEntry>> {
    let stored: Option<Json<TableEntry>> = sqlx::query_scalar(&format!("SELECT {TABLES_ROW_JSON} FROM tables WHERE id = $1 FOR UPDATE"))
        .bind(table_id)
        .fetch_optional(&mut **transaction)
        .await?;
    Ok(stored.map(|Json(table)| table))
}

/// Stores a table that the signed-in person just edited.
async fn store_edited(transaction: &mut Transaction<'_, Postgres>, mut table: TableEntry) -> Result<()> {
    table.who_last_modified = actor_id().or(table.who_last_modified);
    table.when_last_modified = Utc::now();
    store(transaction, &table).await
}

async fn store(transaction: &mut Transaction<'_, Postgres>, table: &TableEntry) -> Result<()> {
    sqlx::query(
        "INSERT INTO tables AS known (id, title, tagline, description, class_ids, view_options, class_givers, cell_hlc,
                                      who_created, when_created, who_last_modified, when_last_modified, when_deleted, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT (id) DO UPDATE
           SET title = EXCLUDED.title, tagline = EXCLUDED.tagline, description = EXCLUDED.description, class_ids = EXCLUDED.class_ids,
               view_options = EXCLUDED.view_options, class_givers = EXCLUDED.class_givers, cell_hlc = EXCLUDED.cell_hlc,
               who_created = EXCLUDED.who_created, when_created = EXCLUDED.when_created,
               who_last_modified = EXCLUDED.who_last_modified, when_last_modified = EXCLUDED.when_last_modified,
               position = EXCLUDED.position, modify_count = known.modify_count + 1",
    )
    .bind(&table.id)
    .bind(&table.full_name)
    .bind(&table.tagline)
    .bind(&table.description)
    .bind(&table.class_ids)
    .bind(Json(&table.view_options))
    .bind(Json(&table.class_givers))
    .bind(Json(&table.cell_hlc))
    .bind(&table.who_created)
    .bind(table.when_created)
    .bind(&table.who_last_modified)
    .bind(table.when_last_modified)
    .bind(table.when_deleted)
    .bind(&table.position)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}
