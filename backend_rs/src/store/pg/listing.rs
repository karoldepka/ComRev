//! Pages of rows: of tables in the list of tables, of nodes in every other one.

use anyhow::Result;
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};
use sync_model::access::Reach;

use super::registry::TABLES_ROW_JSON;
use super::sharing::push_reach_filter;
use super::{page_row_json_sql, push_view_filter, selected_matrix_filter_sql, validated_sort_with_paths, PgStore};
use crate::store::access::Readable;
use crate::store::pg_filters::{push_row_filters, ViewColumns};
use crate::types::{PagedResponse, RowQuery};

const MOST_ROWS_PER_PAGE: u32 = 200;

impl PgStore {
    /// Tables in the order people put them in (else the oldest first), or (recycle bin) the deleted ones, the last
    /// deleted first.
    pub(super) async fn page_of_tables(&self, query: &RowQuery) -> Result<PagedResponse> {
        let readable = match query.only.as_deref() {
            None => None,
            Some(Readable::Tables(ids)) => Some(ids),
            Some(Readable::Nodes(_)) => return Ok(misread(query, "tables")),
        };
        let shown = |sql: &mut QueryBuilder<'_, Postgres>| {
            sql.push(if query.deleted_only { "when_deleted IS NOT NULL" } else { "when_deleted IS NULL" });
            if let Some(ids) = readable {
                sql.push(" AND id = ANY(").push_bind(ids.clone()).push(")");
            }
        };
        let mut page = QueryBuilder::new(format!("SELECT COUNT(*) OVER (), {TABLES_ROW_JSON} FROM tables WHERE "));
        shown(&mut page);
        page.push(if query.deleted_only { " ORDER BY when_deleted DESC" } else { " ORDER BY position NULLS LAST, when_created" });
        page.push(", id COLLATE \"C\"");
        push_page(&mut page, query);
        let mut count = QueryBuilder::new("SELECT COUNT(*) FROM tables WHERE ");
        shown(&mut count);
        self.read_page(page, count, query).await
    }

    /// The nodes a table shows, or (recycle bin) the deleted ones, the last deleted first.
    pub(super) async fn page_of_nodes(&self, table_id: &str, query: &RowQuery) -> Result<PagedResponse> {
        let reach = match query.only.as_deref() {
            None => None,
            Some(Readable::Nodes(reach)) => Some(reach),
            Some(Readable::Tables(_)) => return Ok(misread(query, table_id)),
        };
        if reach.is_some_and(Reach::is_empty) {
            return Ok(empty_page(query));
        }
        // Each query is a round trip to a possibly distant database, so this one is left out when it is not needed.
        let columns = if query.needs_column_types() { self.view_columns(table_id).await? } else { ViewColumns::default() };
        let order = if query.deleted_only && query.sort.is_none() {
            "when_deleted DESC".to_string()
        } else {
            validated_sort_with_paths(query.sort.as_deref(), &columns.types, &columns.paths)
        };
        let mut page = QueryBuilder::new(format!(
            // The page is found first, by its rows' ids: putting together what a row shows costs more than finding it, so
            // that is done for the page only, not for all the rows it is chosen from.
            "SELECT total, (SELECT {} || {} FROM nodes WHERE nodes.id = page.id) \
             FROM (SELECT *, row_number() OVER () AS place FROM (SELECT COUNT(*) OVER () AS total, id FROM nodes WHERE ",
            page_row_json_sql(query.select.as_deref()),
            matrix_cells_sql("nodes", query.select.as_deref()),
        ));
        push_shown_nodes(&mut page, table_id, query, &columns, reach);
        // Equal keys (rows not yet ordered by hand, say) keep the order they were made in, on every page and in every
        // database (ids compare by their bytes).
        page.push(format!(" ORDER BY {order}, when_created ASC, id COLLATE \"C\""));
        push_page(&mut page, query);
        page.push(") found) page ORDER BY place");
        let mut count = QueryBuilder::new("SELECT COUNT(*) FROM nodes WHERE ");
        push_shown_nodes(&mut count, table_id, query, &columns, reach);
        self.read_page(page, count, query).await
    }

    async fn read_page(&self, mut page: QueryBuilder<'_, Postgres>, mut count: QueryBuilder<'_, Postgres>, query: &RowQuery) -> Result<PagedResponse> {
        // How many there are in all rides along with the rows, which saves a round trip.
        let rows: Vec<(i64, Value)> = page.build_query_as().fetch_all(&self.pool).await?;
        let total = match rows.first() {
            Some((total, _)) => *total,
            // A page past the end has no rows to carry it.
            None if query.page > 1 => count.build_query_scalar().fetch_one(&self.pool).await?,
            None => 0,
        };
        Ok(PagedResponse { data: rows.into_iter().map(|(_, row)| row).collect(), total, ..empty_page(query) })
    }
}

/// Which nodes a list has: live or deleted ones, not those its reader hid, of what the table shows only what they may
/// see, and of that what they look for.
fn push_shown_nodes(sql: &mut QueryBuilder<'_, Postgres>, table_id: &str, query: &RowQuery, columns: &ViewColumns, reach: Option<&Reach>) {
    sql.push(if query.deleted_only { "when_deleted IS NOT NULL" } else { "when_deleted IS NULL" });
    if let Some(person) = query.hidden_by.as_ref().filter(|_| !query.deleted_only) {
        sql.push(" AND id NOT IN (SELECT row_id FROM hidden_rows WHERE COALESCE(who_created, '') = ").push_bind(person.clone()).push(")");
    }
    push_view_filter(sql, table_id);
    if let Some(reach) = reach {
        push_reach_filter(sql, reach);
    }
    push_row_filters(sql, query, columns);
}

fn push_page(sql: &mut QueryBuilder<'_, Postgres>, query: &RowQuery) {
    let per_page = i64::from(query.per_page.clamp(1, MOST_ROWS_PER_PAGE));
    let before = i64::from(query.page.max(1) - 1) * per_page;
    sql.push(" LIMIT ").push_bind(per_page).push(" OFFSET ").push_bind(before);
}

/// SQL: the matrix cells of `row` as JSON: {column id: {instance id: value}}.
pub(super) fn matrix_cells_sql(row: &str, select: Option<&[String]>) -> String {
    format!(
        "COALESCE((SELECT jsonb_object_agg(cells.column_id, cells.values_by_instance) FROM (\
           SELECT column_id, jsonb_object_agg(instance_id, value) AS values_by_instance \
           FROM matrix_cells WHERE row_id = {row}.id{} GROUP BY column_id) cells), '{{}}'::jsonb)",
        selected_matrix_filter_sql(select),
    )
}

fn empty_page(query: &RowQuery) -> PagedResponse {
    PagedResponse { page: query.page, per_page: query.per_page, ..Default::default() }
}

/// Asked for one kind of rows with what may be read of the other: a mistake in this program. Better nothing than too much.
fn misread(query: &RowQuery, table_id: &str) -> PagedResponse {
    tracing::error!(table_id, "asked for a list with the access to another kind of list: nothing is shown");
    empty_page(query)
}
