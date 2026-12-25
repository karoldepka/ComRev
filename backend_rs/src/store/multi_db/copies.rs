//! Making the databases agree on a list (flags, remarks, columns…): what one lacks is copied into it, unless it was
//! removed there and the other one missed that; then it is removed in the other one too.

use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;

use anyhow::Result;
use futures::future::BoxFuture;
use serde::Serialize;
use serde_json::{json, Value};

use super::reads::Report;
use super::Database;
use crate::custom_column::{CustomColumn, CustomColumnInput};
use crate::flag::CellFlag;
use crate::hidden::{Hidden, HiddenKind};
use crate::remark::Remark;
use crate::store::{DatabaseStore, LoggedChange, LoggedItem};

/// Something to do in one database.
type Act = Arc<dyn Fn(Arc<dyn DatabaseStore>) -> BoxFuture<'static, Result<()>> + Send + Sync>;

/// An item of a list, for comparing it with another database's.
pub(super) struct Listed {
    /// What it is known by in every database.
    pub key: String,
    /// How the databases are made to agree on it (None: that one lacks it is only told).
    agreeing: Option<Agreeing>,
}

struct Agreeing {
    copy: Act,
    remove: Act,
    logged: LoggedItem,
}

fn act<Doing>(act: impl Fn(Arc<dyn DatabaseStore>) -> Doing + Send + Sync + 'static) -> Act
where
    Doing: Future<Output = Result<()>> + Send + 'static,
{
    Arc::new(move |store| Box::pin(act(store)))
}

/// One that is only told about.
pub(super) fn only_known_by(key: &str) -> Listed {
    Listed { key: key.to_string(), agreeing: None }
}

/// One that `made` (an operation and its payload) made.
fn agreed_on(key: &str, made: &str, payload: &Value, copy: Act, remove: Act) -> Listed {
    Listed { key: key.to_string(), agreeing: LoggedItem::of(made, payload).map(|logged| Agreeing { copy, remove, logged }) }
}

pub(super) fn of_flag(flag: &CellFlag) -> Listed {
    let (copied, key) = (flag.clone(), flag.key.clone());
    let copy = act(move |store| {
        let flag = copied.clone();
        async move { store.upsert_flag(&flag.id, &flag.key, &flag.color).await.map(drop) }
    });
    let remove = act(move |store| {
        let key = key.clone();
        async move { store.delete_flag(&key).await }
    });
    agreed_on(&flag.key, "flag.upsert", &json!(flag), copy, remove)
}

pub(super) fn of_remark(remark: &Remark) -> Listed {
    let (copied, id) = (remark.clone(), remark.id.clone());
    let copy = act(move |store| {
        let remark = copied.clone();
        async move { store.upsert_remark(&remark).await.map(drop) }
    });
    let remove = act(move |store| {
        let id = id.clone();
        async move { store.delete_remark(&id).await }
    });
    agreed_on(&remark.id, "remark.upsert", &json!(remark), copy, remove)
}

pub(super) fn of_hidden(kind: HiddenKind, hidden: &Hidden) -> Listed {
    let (copied, removed) = (hidden.clone(), hidden.clone());
    let copy = act(move |store| {
        let hidden = copied.clone();
        async move { store.hide(kind, &hidden).await.map(drop) }
    });
    let remove = act(move |store| {
        let hidden = removed.clone();
        async move { store.show(kind, &hidden.item_id, &hidden.who_created).await }
    });
    agreed_on(&hidden.item_id, kind.operations().0, &hidden.logged(kind), copy, remove)
}

/// A column in the list of `table_id`.
pub(super) fn of_column(table_id: &str, column: &CustomColumn) -> Listed {
    // One the table inherits goes to the class it belongs to.
    let owner_id = column.owner_ids.first().cloned().unwrap_or_else(|| table_id.to_string());
    let (input, id, removed_id) = (CustomColumnInput::from(column), column.id.clone(), column.id.clone());
    let copy = act(move |store| {
        let (owner_id, id, input) = (owner_id.clone(), id.clone(), input.clone());
        async move { store.upsert_custom_column(&owner_id, &id, &input).await.map(drop) }
    });
    let remove = act(move |store| {
        let id = removed_id.clone();
        async move { store.delete_custom_column(&id).await }
    });
    agreed_on(&column.id, "custom_column.upsert", &json!({ "id": column.id }), copy, remove)
}

/// Whether something was removed, that one database lacks and another one has, by the latest change of it that each knows:
/// the one that has it missed that. (Or the one that lacks it missed that it was made again since.)
fn was_removed(where_it_lacks: Option<LoggedChange>, where_it_is: Option<LoggedChange>) -> bool {
    let removed = where_it_lacks.filter(|change| change.is_removal);
    removed.is_some_and(|removed| where_it_is.is_none_or(|latest| latest.is_removal || latest.when < removed.when))
}

/// A list as one database has it.
pub(super) struct ListOf {
    database: Database,
    /// By key: the item as it is reported, and how to copy it.
    items: HashMap<String, (Value, Option<Agreeing>)>,
}

impl ListOf {
    pub(super) fn new<Item: Serialize>(database: Database, items: &[Item], listed: impl Fn(&Item) -> Listed) -> Self {
        let as_json = |item: &Item| serde_json::to_value(item).unwrap_or_else(|e| json!({ "unserializable": e.to_string() }));
        let known = items.iter().map(|item| {
            let Listed { key, agreeing } = listed(item);
            (key, (as_json(item), agreeing))
        });
        Self { database, items: known.collect() }
    }

    /// Settles what `other` lacks of this list. Returns whether it changed anything.
    pub(super) async fn settle_missing_in(&self, other: &ListOf, report: Report<'_>) -> bool {
        let missing: Vec<&String> = self.items.keys().filter(|key| !other.items.contains_key(*key)).collect();
        if missing.is_empty() {
            return false;
        }
        let objects: Vec<(String, Value)> = missing.iter().map(|key| ((*key).clone(), self.items[*key].0.clone())).collect();
        report.missing("object", &self.database.name, &other.database.name, &objects);
        let mut changed = false;
        for key in missing {
            let Some(agreeing) = &self.items[key].1 else { continue };
            match self.settle(agreeing, other).await {
                Ok(()) => changed = true,
                Err(e) => tracing::error!("REPAIR: {key}, which store[{}] lacks, could not be settled: {e}", other.database.name),
            }
        }
        changed
    }

    async fn settle(&self, item: &Agreeing, other: &ListOf) -> Result<()> {
        let latest = |list: &ListOf| {
            let store = Arc::clone(&list.database.store);
            async move { store.latest_change(&item.logged).await }
        };
        if was_removed(latest(other).await?, latest(self).await?) {
            tracing::info!("REPAIR: removing {} from store[{}], as it was in store[{}]", item.logged.named, self.database.name, other.database.name);
            return (item.remove)(Arc::clone(&self.database.store)).await;
        }
        tracing::info!("REPAIR: copying {} store[{}] → store[{}]", item.logged.named, self.database.name, other.database.name);
        (item.copy)(Arc::clone(&other.database.store)).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_removed_last_is_removed_everywhere() {
        let at = |seconds, is_removal| Some(LoggedChange { is_removal, when: chrono::DateTime::from_timestamp(seconds, 0).unwrap() });
        assert!(was_removed(at(2, true), at(1, false)), "the other one missed the removal");
        assert!(was_removed(at(2, true), None), "made before there was a log");
        assert!(was_removed(at(2, true), at(3, true)), "it was to be removed there too, which failed");
        assert!(!was_removed(at(2, true), at(3, false)), "made again since, which this one missed");
        assert!(!was_removed(at(2, false), at(1, false)), "never removed: it was not stored");
        assert!(!was_removed(None, at(1, false)));
    }
}
