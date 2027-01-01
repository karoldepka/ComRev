//! The tables someone has, and single ones they open by a link.

use std::collections::BTreeSet;

use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use sync_model::access::{AccessLevel, Granted, CLASS_OF_CLASSES, TABLES_REGISTRY};
use sync_model::permissions::without_google_sheet;

use super::Reading;
use crate::table::Table;

/// What may be done with a table.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct TableLevels {
    pub my_level: AccessLevel,
    /// The most they may give others.
    pub my_share_up_to: AccessLevel,
    /// What anyone with the link may do. (The app marks such a table with a globe.)
    pub public_level: AccessLevel,
    /// They may change which classes it shows, place it and delete it: its admins, and while nobody owns it, its editors.
    pub may_manage: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ListedTable {
    #[serde(flatten)]
    pub table: Table,
    #[serde(flatten)]
    pub levels: TableLevels,
}

#[derive(Debug, Clone, Serialize)]
pub struct OpenedTable {
    #[serde(flatten)]
    pub listed: ListedTable,
    /// Not so: a class that has no table, shown as one all the same.
    pub registered: bool,
    /// Only who may restore it can open one that is deleted.
    pub when_deleted: Option<DateTime<Utc>>,
}

impl Reading {
    /// Their tables, in the order of the list. (One that is only open to anyone with the link is not listed.)
    pub async fn tables(&self) -> Result<Vec<ListedTable>> {
        let (tables, public) = tokio::try_join!(self.store.list_tables(), self.public())?;
        let theirs = tables.into_iter().filter(|table| self.granted.lists_table(&table.id));
        Ok(theirs.map(|table| self.listed(table, &public)).collect())
    }

    pub(super) fn listed_table_ids(&self) -> Vec<String> {
        let known = self.granted.tables.keys().chain(&self.granted.tables_of_nodes);
        let listed: BTreeSet<&String> = known.filter(|table_id| self.granted.lists_table(table_id)).collect();
        listed.into_iter().cloned().collect()
    }

    /// One table, also when it is not in their list. None: there is none they may open.
    pub async fn table(&self, id: &str) -> Result<Option<OpenedTable>> {
        if !self.granted.sees_table(id) {
            return Ok(None);
        }
        let registered = self.granted.sharing.is_registered(id);
        let list = if registered { TABLES_REGISTRY } else { CLASS_OF_CLASSES };
        let (row, public) = tokio::try_join!(self.store.stored_row(list, id), self.public())?;
        let Some(row) = row else { return Ok(None) };
        let when_deleted = time_in(&row, "when_deleted");
        let table = if registered { serde_json::from_value(row).context("the table as it is stored")? } else { table_of_class(id, &row) };
        Ok(Some(OpenedTable { listed: self.listed(table, &public), registered, when_deleted }))
    }

    /// Who made and changed it is told only to those who may edit it. Who may not edit it is told only the classes
    /// of it they may see: a table shared in part (one node, one of its classes) does not name the rest of its
    /// schema; nor is where else it is kept (a Google Sheet). Who may edit it keeps the whole definition, as they may
    /// change what it shows.
    fn listed(&self, mut table: Table, public: &Granted) -> ListedTable {
        let levels = self.levels_of_table(&table.id, public);
        if levels.my_level < AccessLevel::Edit {
            table.who_created = None;
            table.who_last_modified = None;
            table.view_options.iter_mut().for_each(without_google_sheet);
            if let Some(class_ids) = &mut table.class_ids {
                class_ids.retain(|class_id| self.sees_class(class_id));
            }
            if let Some(child_class_ids) = table
                .view_options
                .as_mut()
                .and_then(|options| options.get_mut("child_class_ids"))
                .and_then(Value::as_array_mut)
            {
                child_class_ids.retain(|class_id| class_id.as_str().is_some_and(|class_id| self.sees_class(class_id)));
            }
        }
        ListedTable { table, levels }
    }

    pub(super) fn levels_of_table(&self, table_id: &str, public: &Granted) -> TableLevels {
        let access = self.granted.opened_table(table_id);
        TableLevels {
            my_level: access.level(),
            my_share_up_to: access.may_give().level(),
            public_level: public.table_access(table_id).level(),
            may_manage: self.granted.may_manage(table_id),
        }
    }
}

/// The table a class without one is shown as: it has the class's name, and nothing set up.
fn table_of_class(id: &str, class: &Value) -> Table {
    let text = |field: &str| class[field].as_str().filter(|text| !text.is_empty()).map(str::to_string);
    let when_created = time_in(class, "when_created").unwrap_or_default();
    Table {
        id: id.to_string(),
        title: text("full_name").unwrap_or_else(|| id.to_string()),
        tagline: None,
        description: text("description"),
        who_created: text("who_created"),
        when_created,
        who_last_modified: text("who_last_modified"),
        when_last_modified: time_in(class, "when_last_modified").unwrap_or(when_created),
        modify_count: 0,
        class_ids: Some(vec![id.to_string()]),
        view_options: None,
    }
}

fn time_in(row: &Value, field: &str) -> Option<DateTime<Utc>> {
    let time = DateTime::parse_from_rfc3339(row[field].as_str()?).ok()?;
    Some(time.with_timezone(&Utc))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_class_without_a_table_is_shown_as_one_with_its_name() {
        let class = json!({ "full_name": "Bug", "when_created": "2026-12-01T10:00:00+00:00", "when_last_modified": null, "who_created": "ana", "description": "" });
        let table = table_of_class("bug", &class);
        assert_eq!((table.title.as_str(), table.class_ids.as_deref(), table.description), ("Bug", Some(["bug".to_string()].as_slice()), None));
        assert_eq!((table.who_created.as_deref(), table.when_last_modified), (Some("ana"), "2026-12-01T10:00:00Z".parse().unwrap()));
        assert_eq!(table_of_class("bug", &json!({})).title, "bug");
    }
}
