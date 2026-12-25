//! Rows and columns people hide, in Postgres.

use anyhow::Result;

use super::PgStore;
use crate::hidden::{Hidden, HiddenKind};

/// What a person hid is theirs alone. ('' stands for everyone signed out, stored as no one.)
const OF_PERSON: &str = "COALESCE(who_created, '')";

impl PgStore {
    pub(super) async fn read_hidden(&self, kind: HiddenKind, person: &str) -> Result<Vec<Hidden>> {
        let (table, item_id) = (kind.table(), kind.id_field());
        let hidden: Vec<(String, String, String)> = sqlx::query_as(&format!(
            "SELECT id, {item_id}, {OF_PERSON} FROM {table} WHERE {OF_PERSON} = $1 ORDER BY when_created, id COLLATE \"C\""
        ))
        .bind(person)
        .fetch_all(&self.pool)
        .await?;
        Ok(hidden.into_iter().map(as_hidden).collect())
    }

    pub(super) async fn write_hidden(&self, kind: HiddenKind, hidden: &Hidden) -> Result<Hidden> {
        let (table, item_id) = (kind.table(), kind.id_field());
        // The "update" changes nothing: it makes the stored one come back.
        let stored: (String, String, String) = sqlx::query_as(&format!(
            "INSERT INTO {table} (id, {item_id}, who_created) VALUES ($1, $2, NULLIF($3, ''))
             ON CONFLICT (({OF_PERSON}), {item_id}) DO UPDATE SET {item_id} = EXCLUDED.{item_id}
             RETURNING id, {item_id}, {OF_PERSON}"
        ))
        .bind(&hidden.id)
        .bind(&hidden.item_id)
        .bind(&hidden.who_created)
        .fetch_one(&self.pool)
        .await?;
        Ok(as_hidden(stored))
    }

    pub(super) async fn remove_hidden(&self, kind: HiddenKind, item_id: &str, person: &str) -> Result<()> {
        sqlx::query(&format!("DELETE FROM {} WHERE {OF_PERSON} = $1 AND {} = $2", kind.table(), kind.id_field()))
            .bind(person)
            .bind(item_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

fn as_hidden((id, item_id, who_created): (String, String, String)) -> Hidden {
    Hidden { id, item_id, who_created }
}
