//! Taking over what nobody owns, in Postgres. It may be done again: what has an owner by then stays as it is.

use anyhow::Result;

use super::PgStore;
use crate::ownership::TakeOver;

/// Open to everyone, by nobody who is known: everyone's.
const IS_EVERYONES: &str = "principal = 'public' AND level <> 'none' AND COALESCE(who_last_modified, who_created, '') = ''";

impl PgStore {
    /// Returns how many tables, classes and nodes have an owner now that had none.
    pub(super) async fn take_over(&self, taking: &TakeOver) -> Result<u64> {
        let TakeOver { user_id, open_ids, hlc } = taking;
        let mut transaction = self.pool.begin().await?;
        // Every table, the registry of tables, and the classes and nodes that are everyone's.
        let owned = sqlx::query(&format!(
            "INSERT INTO node_grants AS known (table_id, row_id, principal, level, hlc, who_created, who_last_modified)
             SELECT table_id, id, 'user:' || $1, 'owner', $2, $1, $1
             FROM (SELECT 'tables' AS table_id, id FROM tables
                   UNION SELECT 'tables', 'tables'
                   UNION SELECT table_id, row_id FROM node_grants WHERE {IS_EVERYONES}) unowned
             WHERE NOT EXISTS (SELECT 1 FROM node_grants given WHERE given.row_id = unowned.id AND given.level = 'owner')
             ON CONFLICT (table_id, row_id, principal) DO UPDATE
               SET level = 'owner', share_up_to = 'none', hlc = EXCLUDED.hlc, who_last_modified = EXCLUDED.who_last_modified,
                   when_last_modified = NOW(), modify_count = known.modify_count + 1
             WHERE known.hlc COLLATE \"C\" < EXCLUDED.hlc"
        ))
        .bind(user_id)
        .bind(hlc)
        .execute(&mut *transaction)
        .await?
        .rows_affected();
        // Closed to everyone else, or open by its link: given by its owner, who is known.
        sqlx::query(&format!(
            "UPDATE node_grants
                SET level = CASE WHEN row_id = ANY($3) THEN level ELSE 'none' END,
                    share_up_to = CASE WHEN row_id = ANY($3) THEN share_up_to ELSE 'none' END,
                    hlc = $2, who_last_modified = $1, when_last_modified = NOW(), modify_count = modify_count + 1
              WHERE {IS_EVERYONES} AND hlc COLLATE \"C\" < $2"
        ))
        .bind(user_id)
        .bind(hlc)
        .bind(open_ids)
        .execute(&mut *transaction)
        .await?;
        // The classes in the tables taken over were put there by whoever that was: their owner answers for them now, so
        // that sharing such a table gives its items.
        sqlx::query(
            "UPDATE tables SET class_givers = class_givers || (
                 SELECT jsonb_object_agg(class_id, 'user:' || $1) FROM unnest(class_ids || jsonb_text_array(view_options->'child_class_ids')) class_id
                 WHERE class_id <> tables.id AND NOT class_givers ? class_id)
              WHERE EXISTS (SELECT 1 FROM node_grants given
                             WHERE given.table_id = 'tables' AND given.row_id = tables.id AND given.principal = 'user:' || $1 AND given.level = 'owner')
                AND EXISTS (SELECT 1 FROM unnest(class_ids || jsonb_text_array(view_options->'child_class_ids')) class_id
                             WHERE class_id <> tables.id AND NOT class_givers ? class_id)",
        )
        .bind(user_id)
        .execute(&mut *transaction)
        .await?;
        // What was hidden signed out stays hidden for them too.
        for (table, item_id) in [("hidden_columns", "column_id"), ("hidden_rows", "row_id")] {
            sqlx::query(&format!(
                "INSERT INTO {table} (id, {item_id}, who_created)
                 SELECT substr(md5(id || $1), 1, 21), {item_id}, $1 FROM {table} WHERE COALESCE(who_created, '') = ''
                 ON CONFLICT DO NOTHING"
            ))
            .bind(user_id)
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        Ok(owned)
    }
}
