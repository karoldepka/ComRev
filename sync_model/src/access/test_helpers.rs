//! Tables, grants and places written short, for the tests of this folder and of `permissions`.

pub use std::collections::HashMap;
pub use std::sync::Arc;

pub use super::*;

pub fn texts(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

/// A table as it is stored, with its grants.
pub fn shared_table(class_ids: &[&str], grants: &[(&str, AccessLevel)]) -> SharedTable {
    SharedTable {
        class_ids: texts(class_ids),
        grants: grants.iter().map(|(principal, level)| (principal.to_string(), Access::from(*level))).collect(),
        registered: true,
        ..Default::default()
    }
}

/// The table with all its classes put there by `giver`.
pub fn given_by(giver: &str, mut table: SharedTable) -> SharedTable {
    table.class_givers = table.class_ids.iter().map(|class_id| (class_id.clone(), giver.to_string())).collect();
    table
}

pub fn tables_by_id(tables: &[(&str, SharedTable)]) -> HashMap<String, SharedTable> {
    tables.iter().map(|(id, table)| (id.to_string(), table.clone())).collect()
}

pub fn sharing(tables: &[(&str, SharedTable)]) -> Sharing {
    Sharing::new(tables_by_id(tables), HashMap::new(), ClassTree::default(), HashMap::new())
}

/// (subclass, superclass)
pub fn class_tree(links: &[(&str, &str)]) -> ClassTree {
    ClassTree::new(links.iter().map(|(subclass, superclass)| (subclass.to_string(), superclass.to_string())))
}

/// A table someone was given, that passes on everything of its classes and of the one with its id.
pub fn table(access: impl Into<Access>, class_ids: &[&str]) -> GrantedTable {
    let class_ids = texts(class_ids);
    GrantedTable {
        access: access.into(),
        passes_on: class_ids.iter().map(|class_id| (class_id.clone(), Access::OWNER)).collect(),
        child_class_ids: class_ids.clone(),
        class_ids,
        owned: true,
        registered: true,
        ..Default::default()
    }
}

pub fn granted(tables: &[(&str, GrantedTable)], nodes: &[(&str, AccessLevel)]) -> Granted {
    Granted {
        tables: tables.iter().map(|(id, table)| (id.to_string(), table.clone())).collect(),
        nodes: nodes.iter().map(|(id, level)| (id.to_string(), Access::from(*level))).collect(),
        ..Default::default()
    }
}

/// `granted` with some classes and what they inherit from.
pub fn with_classes(granted: Granted, class_ids: &[&str], links: &[(&str, &str)]) -> Granted {
    let homes = class_ids.iter().map(|id| (id.to_string(), SharedTable { class_ids: texts(&[id]), ..Default::default() })).collect();
    Granted { sharing: Arc::new(Sharing::new(homes, HashMap::new(), class_tree(links), HashMap::new())), ..granted }
}

/// (id, classes with what they inherit from, parents)
pub fn places(nodes: &[(&str, &[&str], &[&str])]) -> NodePlaces {
    nodes
        .iter()
        .map(|(id, classes, parents)| (id.to_string(), NodePlace { effective_classes: texts(classes), classless: classes.is_empty(), parent_ids: texts(parents) }))
        .collect()
}

pub fn level_of(granted: &Granted, places: &NodePlaces, node_id: &str) -> AccessLevel {
    granted.node_accesses(places).get(node_id).copied().unwrap_or_default().level()
}
