//! Pages of rows: only those their reader may see, and of each only what it tells them.

use std::sync::Arc;

use anyhow::Result;
use serde_json::Value;
use sync_model::access::{AccessLevel, TABLES_REGISTRY};
use sync_model::permissions::{is_for_editors, without_people, Subject};

use super::Reading;
use crate::new_rows::without_kept;
use crate::store::access::Readable;
use crate::types::{PagedResponse, RowQuery};

/// What the reader may do with a row, where that is not what they may do with its table.
const MY_LEVEL: &str = "my_level";

impl Reading {
    /// A page of what a table shows. A table they may not open looks like one that is not there: empty, and with no
    /// access (`my_level`), which the page tells in words.
    pub async fn rows(&self, table_id: &str, mut query: RowQuery) -> Result<PagedResponse> {
        let access = self.granted.opened_table(table_id);
        let (my_level, my_share_up_to) = (Some(access.level()), Some(access.may_give().level()));
        if access.level() == AccessLevel::None {
            return Ok(PagedResponse { page: query.page, per_page: query.per_page, my_level, my_share_up_to, ..Default::default() });
        }
        self.may_look_at_columns_of(table_id, &query)?;
        let needed = if query.deleted_only { AccessLevel::Edit } else { AccessLevel::View };
        query.only = self.readable_rows(table_id, needed).map(Arc::new);
        query.hidden_by = Some(self.person.clone().unwrap_or_default());
        let mut page = self.store.list_data_rows(table_id, &query).await?;
        match table_id {
            TABLES_REGISTRY => self.tell_levels_of_tables(&mut page.data).await?,
            _ => self.tell_levels_of_nodes(table_id, access.level(), &mut page.data).await?,
        }
        page.data.iter_mut().for_each(without_kept);
        Ok(PagedResponse { my_level, my_share_up_to, ..page })
    }

    /// Looking for the items someone made, or sorting by it, would tell who made them. (The list of tables is not
    /// filtered or sorted here.)
    fn may_look_at_columns_of(&self, table_id: &str, query: &RowQuery) -> Result<()> {
        if table_id == TABLES_REGISTRY || self.granted.has_whole_table(table_id, AccessLevel::Edit) {
            return Ok(());
        }
        match query.columns_looked_at().find(|column_id| is_for_editors(column_id)) {
            Some(column_id) => Err(self.refusal(format!("only who may edit the whole table can filter or sort it by {}", column_id.replace('_', " ")))),
            None => Ok(()),
        }
    }

    /// The rows of a table on which they have this level. None: all of them.
    fn readable_rows(&self, table_id: &str, level: AccessLevel) -> Option<Readable> {
        if table_id == TABLES_REGISTRY {
            return Some(Readable::Tables(self.listed_table_ids()));
        }
        (!self.granted.has_whole_table(table_id, level)).then(|| Readable::Nodes(self.granted.reach(level)))
    }

    async fn tell_levels_of_nodes(&self, table_id: &str, of_table: AccessLevel, rows: &mut [Value]) -> Result<()> {
        let levels = self.levels_of_nodes(table_id, of_table, rows).await?;
        for (row, level) in rows.iter_mut().zip(levels) {
            if level < AccessLevel::Edit {
                without_people(row);
            }
            if let Some(fields) = row.as_object_mut().filter(|_| level != of_table) {
                fields.insert(MY_LEVEL.to_string(), level.as_str().into());
            }
        }
        Ok(())
    }

    /// Looked up one by one only where they may differ.
    async fn levels_of_nodes(&self, table_id: &str, of_table: AccessLevel, rows: &[Value]) -> Result<Vec<AccessLevel>> {
        if !self.granted.rows_may_differ(table_id) {
            return Ok(vec![of_table; rows.len()]);
        }
        let subjects: Vec<Subject> = rows.iter().map(|row| Subject::Node(id_of(row).to_string())).collect();
        let places = self.places(&subjects).await?;
        let accesses = self.accesses(&places);
        // (They have the row before them, so they may see it, even when it is moved away just now.)
        Ok(subjects.iter().map(|subject| subject.access(&accesses).level().max(AccessLevel::View)).collect())
    }

    async fn tell_levels_of_tables(&self, rows: &mut [Value]) -> Result<()> {
        let public = self.public().await?;
        for row in rows {
            let levels = self.levels_of_table(id_of(row), &public);
            if levels.my_level < AccessLevel::Edit {
                without_people(row);
            }
            if let (Some(fields), Value::Object(levels)) = (row.as_object_mut(), serde_json::to_value(levels)?) {
                fields.extend(levels);
            }
        }
        Ok(())
    }
}

impl PagedResponse {
    /// Its rows that their reader may edit.
    pub fn into_editable_rows(self) -> impl Iterator<Item = Value> {
        let of_table = self.my_level.unwrap_or_default();
        self.data.into_iter().filter(move |row| row[MY_LEVEL].as_str().and_then(AccessLevel::parse).unwrap_or(of_table) >= AccessLevel::Edit)
    }
}

fn id_of(row: &Value) -> &str {
    row["id"].as_str().unwrap_or_default()
}
