//! The tables the app itself is made of, in which everyone keeps things of their own (`COMMON_CLASSES`): boards, what is
//! on them, the time tracked on nodes. The server makes them when it starts, so they are there before anyone needs one,
//! and belong to nobody who happened to be the first.

use anyhow::Result;
use serde_json::{json, Value};
use sync_model::access::{CLASS_OF_CLASSES, TABLES_REGISTRY};

use crate::custom_column::CustomColumnInput;
use crate::store::{DataStore, NewRow};

struct OwnTable {
    id: &'static str,
    title: &'static str,
    tagline: &'static str,
    /// Its class: name, icon and color.
    class: (&'static str, &'static str, &'static str),
    /// The classes of what is under its items; none: its own.
    child_class_ids: &'static [&'static str],
    /// Id, title and type, in their order after the name.
    columns: &'static [(&'static str, &'static str, &'static str)],
}

/// The ids are the app's (structable/services/boards.ts, timeTracking.ts).
const OWN_TABLES: [OwnTable; 3] = [
    OwnTable {
        id: "board",
        title: "Boards",
        tagline: "Whiteboards: what is drawn on one is its nodes",
        class: ("Board", "🧩", "#f97316"),
        child_class_ids: &["board_item"],
        columns: &[],
    },
    OwnTable {
        id: "board_item",
        title: "Board items",
        tagline: "Shapes, notes and placed nodes of the boards",
        class: ("Board item", "🔷", "#0ea5e9"),
        child_class_ids: &[],
        columns: &[
            ("board_x", "Board X", "numeric"),
            ("board_y", "Board Y", "numeric"),
            ("board_width", "Board Width", "numeric"),
            ("board_height", "Board Height", "numeric"),
            ("board_look", "Board Look", "text"),
            ("board_node", "Board Node", "text"),
            ("board_table", "Board Table", "text"),
        ],
    },
    OwnTable {
        id: "time_periods",
        title: "Time Periods",
        tagline: "Time tracked on nodes",
        class: ("Time period", "⏱️", "#14b8a6"),
        child_class_ids: &[],
        columns: &[
            ("when_started", "Started", "timestamptz"),
            ("when_ended", "Ended", "timestamptz"),
            ("node_id", "Node", "text"),
            ("node_table_id", "Node table", "text"),
        ],
    },
];

/// Makes what is missing of them. What is there stays as people changed it.
pub async fn ensure_own_tables(store: &dyn DataStore) -> Result<()> {
    // All of them first: one that is missing tells that the last start may have been cut short at another.
    let mut missing = false;
    for table in &OWN_TABLES {
        missing |= table.registered(store).await?.is_none() || !table.missing_columns(store).await?.is_empty();
    }
    if !missing {
        return Ok(());
    }
    let started = std::time::Instant::now();
    for table in &OWN_TABLES {
        table.complete(store).await?;
    }
    tracing::info!("made what was missing of the app's own tables in {:?}", started.elapsed());
    Ok(())
}

type OwnColumn = (&'static str, CustomColumnInput);

impl OwnTable {
    /// Its row in the registry, also when it was deleted: then it stays deleted.
    async fn registered(&self, store: &dyn DataStore) -> Result<Option<Value>> {
        store.stored_row(TABLES_REGISTRY, self.id).await
    }

    async fn missing_columns(&self, store: &dyn DataStore) -> Result<Vec<OwnColumn>> {
        if self.columns.is_empty() {
            return Ok(vec![]);
        }
        let known = store.list_custom_columns(self.id).await?;
        let before = std::iter::once("full_name").chain(self.columns.iter().map(|(id, ..)| *id));
        let columns = self.columns.iter().zip(before).map(|((id, title, column_type), after)| {
            let input = CustomColumnInput {
                title: Some(title.to_string()),
                types: Some(vec![column_type.to_string()]),
                position_after: Some(after.to_string()),
                ..Default::default()
            };
            (*id, input)
        });
        Ok(columns.filter(|(id, _)| !known.iter().any(|column| column.id == *id)).collect())
    }

    async fn complete(&self, store: &dyn DataStore) -> Result<()> {
        if self.registered(store).await?.is_none() {
            let (name, icon, color) = self.class;
            store.create_row_class(CLASS_OF_CLASSES, self.id, name, Some(color)).await?;
            store.patch_row_value(CLASS_OF_CLASSES, self.id, "icon", json!(icon)).await?;
            let row = NewRow { table_id: TABLES_REGISTRY.into(), row_id: self.id.into(), full_name: Some(self.title.into()), ..Default::default() };
            store.make_row(&row).await?;
        }
        let registered = self.registered(store).await?.unwrap_or_default();
        let settings = [("tagline", json!(self.tagline)), ("child_class_ids", json!(self.child_class_ids))];
        for (field, value) in settings.into_iter().filter(|(_, value)| *value != json!([])) {
            if registered.get(field).is_none_or(Value::is_null) {
                store.patch_row_value(TABLES_REGISTRY, self.id, field, value).await?;
            }
        }
        for (id, column) in self.missing_columns(store).await? {
            store.upsert_custom_column(self.id, id, &column).await?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_databases::make_test_store;
    use sync_model::access::COMMON_CLASSES;

    #[test]
    fn everyone_keeps_things_of_their_own_in_them() {
        assert!(OWN_TABLES.iter().all(|table| COMMON_CLASSES.contains(&table.id)));
        assert_eq!(OWN_TABLES.len() + 1, COMMON_CLASSES.len(), "and the classes, whose table comes with the schema");
    }

    #[tokio::test]
    async fn they_are_made_once_and_completed_after_a_start_that_was_cut_short() {
        let store = make_test_store().await;
        ensure_own_tables(&*store.inner).await.unwrap();
        let tables = store.list_tables().await.unwrap();
        let boards = tables.iter().find(|table| table.id == "board").expect("the boards");
        assert_eq!((boards.title.as_str(), boards.tagline.as_deref()), ("Boards", Some(OWN_TABLES[0].tagline)));
        assert_eq!(store.stored_row(CLASS_OF_CLASSES, "board").await.unwrap().unwrap()["icon"], "🧩");
        let columns = store.list_custom_columns("board_item").await.unwrap();
        let ours: Vec<(&str, &[String])> = columns.iter().filter(|column| column.id.starts_with("board_")).map(|column| (column.id.as_str(), &column.types[..])).collect();
        assert_eq!(ours.len(), 7);
        assert!(ours.contains(&("board_x", &["numeric".to_string()][..])), "{ours:?}");

        // People change them; the next start leaves that alone, and brings back only what the app can't do without.
        store.patch_row_value(TABLES_REGISTRY, "board", "tagline", json!("Ours")).await.unwrap();
        store.delete_custom_column("when_ended").await.unwrap();
        ensure_own_tables(&*store.inner).await.unwrap();
        let boards = store.stored_row(TABLES_REGISTRY, "board").await.unwrap().unwrap();
        assert_eq!((boards["tagline"].as_str(), &boards["child_class_ids"]), (Some("Ours"), &json!(["board_item"])));
        assert!(store.list_custom_columns("time_periods").await.unwrap().iter().any(|column| column.id == "when_ended"));
    }
}
