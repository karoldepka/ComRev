//! Sharing in Postgres: who was given what, where nodes and columns belong, and which rows someone may read.

use std::collections::{BTreeSet, HashMap, HashSet};

use anyhow::Result;
use async_trait::async_trait;
use sqlx::types::Json;
use sqlx::{Postgres, QueryBuilder};
use sync_model::access::{Access, NodePlace, Places, Reach, TABLES_REGISTRY};
use sync_model::permissions::{clock_of_changed_grant, Asked};

use super::{actor_id, node_scope, PgStore};
use crate::ownership::TakeOver;
use crate::store::access::{Grant, SharingState, SharingStore};
use crate::store::is_built_in_column;

/// One answer with everything, as it is at one moment.
const SHARING_STATE: &str = "SELECT jsonb_build_object(
  'tables', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
       'id', id, 'class_ids', class_ids,
       'child_class_ids', CASE WHEN jsonb_typeof(view_options->'child_class_ids') = 'array' THEN view_options->'child_class_ids' END,
       'class_givers', class_givers, 'parent_child', jsonb_text_array(parent_child), 'deleted', when_deleted IS NOT NULL,
       'when_changed', GREATEST(when_created, when_last_modified, when_deleted))), '[]'::jsonb) FROM tables),
  'classes', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'deleted', when_deleted IS NOT NULL,
       'allow_sub_items_class_ids', jsonb_text_array(custom_vals->'allow_sub_items_class_ids'),
       'allow_parents_of_class_ids', jsonb_text_array(custom_vals->'allow_parents_of_class_ids'))), '[]'::jsonb)
     FROM nodes WHERE classes ? 'classes'),
  'class_links', (SELECT COALESCE(jsonb_agg(jsonb_build_array(subclass_id, superclass_id) ORDER BY subclass_id, superclass_id), '[]'::jsonb) FROM class_links()),
  'grants', (SELECT COALESCE(jsonb_agg(to_jsonb(given)), '[]'::jsonb) FROM node_grants given
     WHERE given.table_id = 'tables' OR EXISTS (SELECT 1 FROM nodes WHERE nodes.id = given.row_id AND nodes.classes ? 'classes')),
  'emails', (SELECT COALESCE(jsonb_object_agg(id, email), '{}'::jsonb) FROM users WHERE email IS NOT NULL AND id IN (
     SELECT substr(giver.value, 6) FROM tables, jsonb_each_text(class_givers) giver WHERE giver.value LIKE 'user:%')))";

/// The nodes `$1` and everything above them. One that is not stored may be named by a parent already.
const PLACES_OF_NODES: &str = "WITH RECURSIVE above(id) AS (
    SELECT unnest($1::text[])
    UNION
    SELECT link.row_id FROM above
    JOIN many_to_many_assignments link ON link.table_id = 'nodes' AND link.field_id = 'parent_child' AND link.item_id = above.id
  )
  SELECT above.id, node.id IS NOT NULL, jsonb_text_array(node.effective_classes), COALESCE(node.classes, '[]'::jsonb) = '[]'::jsonb,
         ARRAY(SELECT link.row_id FROM many_to_many_assignments link
                WHERE link.table_id = 'nodes' AND link.field_id = 'parent_child' AND link.item_id = above.id ORDER BY link.row_id)
  FROM above LEFT JOIN nodes node ON node.id = above.id";

/// The nodes `$1` and everything under them.
const UNDER_NODES: &str = "WITH RECURSIVE under(id) AS (
    SELECT unnest($1::text[])
    UNION
    SELECT link.item_id FROM under
    JOIN many_to_many_assignments link ON link.table_id = 'nodes' AND link.field_id = 'parent_child' AND link.row_id = under.id
  )";

#[async_trait]
impl SharingStore for PgStore {
    async fn sharing_state(&self) -> Result<SharingState> {
        let Json(state) = sqlx::query_scalar::<_, Json<SharingState>>(SHARING_STATE).fetch_one(&self.pool).await?;
        Ok(state)
    }

    async fn node_grants_of(&self, principals: &[String]) -> Result<Vec<Grant>> {
        let grants: Vec<Json<Grant>> = sqlx::query_scalar(
            "SELECT to_jsonb(given) FROM node_grants given WHERE given.principal = ANY($1) AND given.table_id = 'nodes'
               AND NOT EXISTS (SELECT 1 FROM nodes WHERE nodes.id = given.row_id AND nodes.classes ? 'classes')",
        )
        .bind(principals)
        .fetch_all(&self.pool)
        .await?;
        Ok(plain(grants))
    }

    async fn classes_under(&self, node_ids: &[String]) -> Result<HashSet<String>> {
        let class_ids: Vec<String> = sqlx::query_scalar(&format!(
            "{UNDER_NODES} SELECT DISTINCT jsonb_array_elements_text(node.effective_classes)
             FROM under JOIN nodes node ON node.id = under.id WHERE node.when_deleted IS NULL"
        ))
        .bind(node_ids)
        .fetch_all(&self.pool)
        .await?;
        Ok(class_ids.into_iter().collect())
    }

    async fn stored_places(&self, asked: &Asked) -> Result<Places> {
        let column_owners = self.owners_of_columns(&asked.column_ids).await?;
        // A column belongs to classes, and those are nodes too.
        let owners = column_owners.values().flatten().filter(|id| *id != TABLES_REGISTRY);
        let node_ids: BTreeSet<&String> = asked.all_node_ids().chain(owners).collect();
        let mut places = self.places_of_nodes(node_ids.into_iter().cloned().collect()).await?;
        places.column_owners = column_owners;
        places.used_class_ids = self.used_as_classes(&asked.new_class_ids).await?;
        Ok(places)
    }

    async fn grants_on(&self, ids: &[String]) -> Result<Vec<Grant>> {
        let grants: Vec<Json<Grant>> =
            sqlx::query_scalar("SELECT to_jsonb(given) FROM node_grants given WHERE given.table_id IN ('tables', 'nodes') AND given.row_id = ANY($1)")
                .bind(ids)
                .fetch_all(&self.pool)
                .await?;
        Ok(plain(grants))
    }

    async fn set_node_grant(&self, table_id: &str, row_id: &str, principal: &str, wanted: Access, hlc: &str) -> Result<Grant> {
        // The app names the table a node was shared in.
        let table_id = node_scope(table_id);
        let person = actor_id();
        let mut transaction = self.pool.begin().await?;
        // So there is always one to lock: two changes at once are decided one after the other.
        sqlx::query("INSERT INTO node_grants (table_id, row_id, principal, level, who_created) VALUES ($1, $2, $3, 'none', $4) ON CONFLICT DO NOTHING")
            .bind(table_id)
            .bind(row_id)
            .bind(principal)
            .bind(&person)
            .execute(&mut *transaction)
            .await?;
        let Json(stored): Json<Grant> = sqlx::query_scalar(
            "SELECT to_jsonb(given) FROM node_grants given WHERE table_id = $1 AND row_id = $2 AND principal = $3 FOR UPDATE",
        )
        .bind(table_id)
        .bind(row_id)
        .bind(principal)
        .fetch_one(&mut *transaction)
        .await?;
        let Some(clock) = clock_of_changed_grant(stored.access(), &stored.hlc, wanted, hlc) else {
            return Ok(stored);
        };
        let Json(changed): Json<Grant> = sqlx::query_scalar(
            "UPDATE node_grants given
                SET level = $4, share_up_to = $5, hlc = $6, who_last_modified = COALESCE($7, ''), when_last_modified = NOW(),
                    modify_count = modify_count + 1
              WHERE table_id = $1 AND row_id = $2 AND principal = $3
              RETURNING to_jsonb(given)",
        )
        .bind(table_id)
        .bind(row_id)
        .bind(principal)
        .bind(wanted.level().as_str())
        .bind(wanted.share_up_to().as_str())
        .bind(clock)
        .bind(&person)
        .fetch_one(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(changed)
    }

    async fn take_over_unowned(&self, taking: &TakeOver) -> Result<u64> {
        self.take_over(taking).await
    }
}

impl PgStore {
    /// Those another database has that this one has not, or knows as they were before.
    pub(super) async fn take_over_grants(&self, grants: &[Grant]) -> Result<()> {
        sqlx::query(
            "INSERT INTO node_grants AS known (table_id, row_id, principal, level, share_up_to, hlc, who_created, when_created,
                                               who_last_modified, when_last_modified)
             SELECT table_id, row_id, principal, level, share_up_to, hlc, who_created, when_created, who_last_modified, when_last_modified
             FROM jsonb_to_recordset($1) AS copied(table_id TEXT, row_id TEXT, principal TEXT, level TEXT, share_up_to TEXT, hlc TEXT,
                  who_created TEXT, when_created TIMESTAMPTZ, who_last_modified TEXT, when_last_modified TIMESTAMPTZ)
             ON CONFLICT (table_id, row_id, principal) DO UPDATE
               SET level = EXCLUDED.level, share_up_to = EXCLUDED.share_up_to, hlc = EXCLUDED.hlc,
                   who_last_modified = EXCLUDED.who_last_modified, when_last_modified = EXCLUDED.when_last_modified,
                   modify_count = known.modify_count + 1
             WHERE (known.hlc COLLATE \"C\", known.when_last_modified) < (EXCLUDED.hlc COLLATE \"C\", EXCLUDED.when_last_modified)",
        )
        .bind(Json(grants))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn places_of_nodes(&self, node_ids: Vec<String>) -> Result<Places> {
        let mut places = Places::default();
        if node_ids.is_empty() {
            return Ok(places);
        }
        let known: Vec<(String, bool, Vec<String>, bool, Vec<String>)> =
            sqlx::query_as(PLACES_OF_NODES).bind(node_ids).fetch_all(&self.pool).await?;
        for (id, stored, effective_classes, classless, parent_ids) in known {
            if stored {
                places.nodes.insert(id, NodePlace { effective_classes, classless, parent_ids });
            } else if !parent_ids.is_empty() {
                places.parents_of_new.insert(id, parent_ids);
            }
        }
        Ok(places)
    }

    /// The classes and tables each column belongs to. The columns every table has, and those in no table, belong to the
    /// registry of tables. (Missing: there is no such column.)
    async fn owners_of_columns(&self, column_ids: &[String]) -> Result<HashMap<String, Vec<String>>> {
        let (built_in, others): (Vec<String>, Vec<String>) = column_ids.iter().cloned().partition(|id| is_built_in_column(id));
        let mut owners: Vec<(String, Vec<String>)> = built_in.into_iter().map(|id| (id, vec![])).collect();
        if !others.is_empty() {
            let stored: Vec<(String, Vec<String>)> =
                sqlx::query_as("SELECT id, column_owners(id) FROM columns WHERE id = ANY($1)").bind(others).fetch_all(&self.pool).await?;
            owners.extend(stored);
        }
        let of_registry = || vec![TABLES_REGISTRY.to_string()];
        Ok(owners.into_iter().map(|(id, owners)| (id, if owners.is_empty() { of_registry() } else { owners })).collect())
    }

    /// Those of these ids that some nodes have as a class.
    async fn used_as_classes(&self, ids: &[String]) -> Result<HashSet<String>> {
        if ids.is_empty() {
            return Ok(HashSet::new());
        }
        let used: Vec<String> = sqlx::query_scalar("SELECT class_id FROM unnest($1::text[]) class_id WHERE EXISTS (SELECT 1 FROM nodes WHERE nodes.classes ? class_id)")
            .bind(ids)
            .fetch_all(&self.pool)
            .await?;
        Ok(used.into_iter().collect())
    }
}

fn plain(grants: Vec<Json<Grant>>) -> Vec<Grant> {
    grants.into_iter().map(|Json(grant)| grant).collect()
}

/// Restricts a listing of nodes to those its reader has: the same ones `Granted::node_accesses` tells one by one.
pub(super) fn push_reach_filter(sql: &mut QueryBuilder<'_, Postgres>, reach: &Reach) {
    sql.push(" AND (id = ANY(").push_bind(reach.class_node_ids.clone()).push(")");
    if !reach.item_class_ids.is_empty() {
        sql.push(" OR effective_classes ?| ").push_bind(reach.item_class_ids.clone());
        push_classless_below_items(sql, &reach.item_class_ids);
    }
    if !reach.root_ids.is_empty() {
        sql.push(" OR id IN (WITH RECURSIVE under(id) AS (SELECT unnest(").push_bind(reach.root_ids.clone()).push(
            "::text[]) UNION SELECT link.item_id FROM under JOIN many_to_many_assignments link \
             ON link.table_id = 'nodes' AND link.field_id = 'parent_child' AND link.row_id = under.id) SELECT id FROM under)",
        );
    }
    for (above, children) in &reach.below {
        sql.push(" OR id IN (WITH RECURSIVE shown(id) AS (SELECT node.id FROM nodes node WHERE node.effective_classes ?| ")
            .push_bind(above.clone())
            .push(
                " UNION SELECT child.id FROM shown JOIN many_to_many_assignments link \
                 ON link.table_id = 'nodes' AND link.field_id = 'parent_child' AND link.row_id = shown.id \
                 JOIN nodes child ON child.id = link.item_id WHERE child.classes = '[]'::jsonb OR child.effective_classes ?| ",
            )
            .push_bind(children.clone())
            .push(") SELECT id FROM shown)");
    }
    sql.push(")");
}

/// A node of no class goes with the one above it. There are few, so the search starts from them.
fn push_classless_below_items(sql: &mut QueryBuilder<'_, Postgres>, item_class_ids: &[String]) {
    sql.push(
        " OR (classes = '[]'::jsonb AND id IN (WITH RECURSIVE above(node_id, id) AS (\
           SELECT node.id, link.row_id FROM nodes node JOIN many_to_many_assignments link \
             ON link.table_id = 'nodes' AND link.field_id = 'parent_child' AND link.item_id = node.id \
            WHERE node.classes = '[]'::jsonb \
           UNION SELECT above.node_id, link.row_id FROM above JOIN nodes node ON node.id = above.id AND node.classes = '[]'::jsonb \
             JOIN many_to_many_assignments link ON link.table_id = 'nodes' AND link.field_id = 'parent_child' AND link.item_id = node.id) \
         SELECT above.node_id FROM above JOIN nodes node ON node.id = above.id WHERE node.effective_classes ?| ",
    )
    .push_bind(item_class_ids.to_vec())
    .push("))");
}
