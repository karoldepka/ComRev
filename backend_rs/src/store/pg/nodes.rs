//! Making a node, and reading one row as it is stored.

use anyhow::Result;
use serde_json::Value;
use sqlx::PgConnection;

use super::listing::matrix_cells_sql;
use super::registry::TABLES_ROW_JSON;
use super::{actor_id, page_row_json_sql, row_table_ident, unique_item_ids, validate_many_to_many_items, PgStore, NODES_SCOPE, TABLES_REGISTRY_ID};
use crate::store::{NewRow, CLASSES_FIELD};

impl PgStore {
    /// Makes a node of the classes it names, else of the first one its table shows. If there is one with its id already,
    /// that one stays as it is.
    pub(super) async fn make_node(&self, node: &NewRow) -> Result<Value> {
        let class_ids = match &node.class_ids {
            Some(class_ids) => unique_item_ids(class_ids),
            None => vec![self.view_first_class(&node.table_id).await?],
        };
        let mut transaction = self.pool.begin().await?;
        if node.class_ids.is_some() {
            validate_many_to_many_items(&mut transaction, NODES_SCOPE, CLASSES_FIELD, &class_ids).await?;
        }
        // Its classes come with it. Given to it after, they would be an edit: its When Last Modified (and Touched) would
        // be later than its When Created.
        let made = sqlx::query(
            "INSERT INTO nodes (id, full_name, classes, who_created, when_created, when_last_modified)
             VALUES ($1, $2, to_jsonb($3::text[]), $4, LEAST($5, NOW()), LEAST($5, NOW())) ON CONFLICT (id) DO NOTHING",
        )
        .bind(&node.row_id)
        .bind(node.full_name.as_deref().unwrap_or_default())
        .bind(&class_ids)
        .bind(node.who_created.clone().or_else(actor_id))
        .bind(node.when_created)
        .execute(&mut *transaction)
        .await?;
        if made.rows_affected() > 0 {
            link_classes(&mut transaction, &node.row_id, &class_ids).await?;
        }
        let stored = read_row(&mut transaction, &node.table_id, &node.row_id).await?;
        transaction.commit().await?;
        stored.ok_or_else(|| anyhow::anyhow!("node {} was made but is not stored", node.row_id))
    }

    /// See `DataStore::finish_row`. (Opened meanwhile, a node keeps the time of that.)
    pub(super) async fn count_cells_as_made(&self, table_id: &str, row_id: &str, hlc: &str) -> Result<()> {
        let touched = match table_id {
            TABLES_REGISTRY_ID => "",
            _ => ", when_last_touched = CASE WHEN when_last_touched > when_last_modified THEN when_last_touched ELSE when_created END",
        };
        sqlx::query(&format!(
            "UPDATE {} SET when_last_modified = when_created{touched}
              WHERE id = $1 AND when_last_modified > when_created
                AND NOT EXISTS (SELECT 1 FROM jsonb_each_text(cell_hlc) AS cell(column_id, edited) WHERE edited COLLATE \"C\" > $2::text COLLATE \"C\")",
            row_table_ident(table_id),
        ))
        .bind(row_id)
        .bind(hlc)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// A row as the lists show it, wherever it is shown and also when it is deleted.
    pub(super) async fn read_stored_row(&self, table_id: &str, row_id: &str) -> Result<Option<Value>> {
        let mut connection = self.pool.acquire().await?;
        read_row(&mut connection, table_id, row_id).await
    }
}

/// In the order they are named.
async fn link_classes(connection: &mut PgConnection, node_id: &str, class_ids: &[String]) -> Result<()> {
    sqlx::query(
        "INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id, when_created)
         SELECT 'nodes', $1, 'classes', class_id, clock_timestamp() + place * interval '1 microsecond'
         FROM unnest($2::text[]) WITH ORDINALITY AS named(class_id, place)
         ON CONFLICT DO NOTHING",
    )
    .bind(node_id)
    .bind(class_ids)
    .execute(connection)
    .await?;
    Ok(())
}

async fn read_row(connection: &mut PgConnection, table_id: &str, row_id: &str) -> Result<Option<Value>> {
    if table_id == TABLES_REGISTRY_ID {
        let table = format!("SELECT {TABLES_ROW_JSON} FROM tables WHERE id = $1");
        return Ok(sqlx::query_scalar(&table).bind(row_id).fetch_optional(connection).await?);
    }
    let node = format!(
        "SELECT {} || {} || jsonb_build_object('table_id', $2::text) FROM nodes WHERE id = $1",
        page_row_json_sql(None),
        matrix_cells_sql("nodes", None),
    );
    Ok(sqlx::query_scalar(&node).bind(row_id).bind(table_id).fetch_optional(connection).await?)
}
