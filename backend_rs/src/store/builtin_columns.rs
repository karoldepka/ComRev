//! The columns that are there without anybody making them.

use super::{CLASSES_FIELD, PARENT_CHILD};
use crate::custom_column::CustomColumn;

/// Audit fields every object carries (physical columns on every row table and on `tables`).
const AUDIT_COLUMNS: [(&str, &str, &str); 4] = [
    ("when_created", "When Created", "timestamptz"),
    ("when_last_modified", "When Last Modified", "timestamptz"),
    ("who_created", "Who Created", "text"),
    ("who_last_modified", "Who Last Modified", "text"),
];

/// A built-in (physical, non-custom) column definition; read-only unless changed by the caller.
fn builtin_column(id: &str, title: &str, ty: &str) -> CustomColumn {
    CustomColumn {
        id: id.to_string(),
        title: Some(title.to_string()),
        description: None,
        expression: None,
        position_before: None,
        position_after: None,
        read_only: true,
        types: vec![ty.to_string()],
        source_path: None,
        data_types: vec![if ty == "integer" { "numeric" } else { "text" }.to_string()],
        is_group: false,
        parent_ids: vec![],
        is_frozen: id == "full_name",
        ref_table_id: None,
        ref_class_ids: vec![],
        tree_parent_id: None,
        owner_ids: vec![],
        class_distance: 0,
        required: false,
        validation: None,
    }
}

pub fn table_registry_columns() -> Vec<CustomColumn> {
    let mut columns = vec![
        builtin_column("full_name", "Full Name", "text"),
        builtin_column("description", "Description", "text"),
        // Ids are for links and advanced use: after the names, not first.
        builtin_column("id", "ID", "text"),
    ];
    columns.extend(audit_columns());
    columns.push(builtin_column("modify_count", "Modify count", "integer"));
    columns
}

/// Read-only audit columns (When Created, When Last Modified, Who Created, Who Last Modified).
pub fn audit_columns() -> Vec<CustomColumn> {
    AUDIT_COLUMNS.iter().map(|(id, title, ty)| builtin_column(id, title, ty)).collect()
}

/// When a node was last opened or edited (nodes only: tables have none).
pub const WHEN_LAST_TOUCHED: &str = "when_last_touched";

/// A node's audit columns: the common ones, with When Last Touched after When Last Modified.
pub fn row_audit_columns() -> Vec<CustomColumn> {
    let mut columns = audit_columns();
    let touched = CustomColumn {
        description: Some("When it was last opened or edited: newest first, the recently used.".to_string()),
        ..builtin_column(WHEN_LAST_TOUCHED, "When Last Touched", "timestamptz")
    };
    let after_modified = columns.iter().position(|column| column.id == "when_last_modified").map_or(columns.len(), |at| at + 1);
    columns.insert(after_modified, touched);
    columns
}

/// When the thing a row is about really happened (a payment, a meeting), which may differ from When Created.
pub const WHEN_HAPPENED: &str = "when_happened";

/// Built-in columns every row has that people fill in themselves (kept with the custom values): after their own
/// columns, before the audit fields.
pub fn row_event_columns() -> Vec<CustomColumn> {
    vec![CustomColumn {
        description: Some("When it really happened, which may differ from When Created.".to_string()),
        read_only: false,
        ..builtin_column(WHEN_HAPPENED, "When Really Happened", "timestamptz")
    }]
}

/// Every class a node is an instance of, inherited ones too (its classes and all their superclasses). Worked out
/// by the store whenever classes or the class tree change; indexed, so all instances of a class (subclasses
/// included) are one lookup. Never written by people.
pub const EFFECTIVE_CLASSES: &str = "effective_classes";

/// The class list a node is stored with: each row's classes as a reference to the classes table (shown by name).
pub const CLASSES_TABLE_ID: &str = "classes";

/// Built-in columns worked out from other values (read-only): after the user's columns, before the audit fields.
pub fn derived_columns() -> Vec<CustomColumn> {
    vec![CustomColumn {
        description: Some("Its classes and every class they inherit from.".to_string()),
        ref_table_id: Some(CLASSES_TABLE_ID.to_string()),
        data_types: vec!["jsonb".to_string()],
        ..builtin_column(EFFECTIVE_CLASSES, "Effective Classes", "reference")
    }]
}

/// The built-in column every row has with this id (Full Name, When Created…), if any.
pub fn builtin_row_column(id: &str) -> Option<CustomColumn> {
    row_builtin_columns()
        .into_iter()
        .chain(row_event_columns())
        .chain(derived_columns())
        .chain(row_audit_columns())
        .find(|column| column.id == id)
}

/// Columns for the "tables" meta-table view.
/// `title` and `description` are editable; all others are read-only.
pub fn table_view_columns() -> Vec<CustomColumn> {
    table_registry_columns()
        .into_iter()
        .map(|mut c| {
            if c.id == "full_name" || c.id == "description" {
                c.read_only = false;
            }
            if c.id == "full_name" {
                c.is_frozen = true;
            }
            c
        })
        .collect()
}

pub fn row_builtin_columns() -> Vec<CustomColumn> {
    vec![CustomColumn {
        description: Some("Human-readable row name stored as a physical column.".to_string()),
        read_only: false,
        ..builtin_column("full_name", "Full Name", "text")
    }]
}

/// Fields the app itself shows as columns, or keeps for a table as if they were.
const COLUMNS_SHOWN_BY_THE_APP: [&str; 5] = [CLASSES_FIELD, PARENT_CHILD, "position", "__row_num__", "__node__"];

/// Whether every table has a column with this id: such a one belongs to no class.
pub fn is_built_in_column(id: &str) -> bool {
    COLUMNS_SHOWN_BY_THE_APP.contains(&id) || builtin_row_column(id).is_some() || table_registry_columns().iter().any(|column| column.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── table_registry_columns ────────────────────────────────────────────────

    #[test]
    fn registry_columns_non_empty() {
        assert!(!table_registry_columns().is_empty());
    }

    #[test]
    fn registry_columns_include_id_and_full_name() {
        let cols = table_registry_columns();
        let ids: Vec<&str> = cols.iter().map(|c| c.id.as_str()).collect();
        assert!(ids.contains(&"id"), "missing id column");
        assert!(ids.contains(&"full_name"), "missing full_name column");
    }

    #[test]
    fn registry_columns_all_read_only() {
        for col in table_registry_columns() {
            assert!(col.read_only, "column '{}' should be read_only", col.id);
        }
    }

    #[test]
    fn registry_columns_full_name_is_frozen() {
        let cols = table_registry_columns();
        let full_name = cols
            .iter()
            .find(|c| c.id == "full_name")
            .expect("full_name column missing");
        assert!(full_name.is_frozen, "full_name column should be frozen");
    }

    #[test]
    fn registry_columns_non_full_name_not_frozen() {
        for col in table_registry_columns() {
            if col.id != "full_name" {
                assert!(!col.is_frozen, "column '{}' should not be frozen", col.id);
            }
        }
    }

    #[test]
    fn registry_columns_all_have_titles() {
        for col in table_registry_columns() {
            assert!(col.title.is_some(), "column '{}' missing title", col.id);
        }
    }

    #[test]
    fn registry_columns_have_valid_types() {
        let valid = [
            "text",
            "timestamptz",
            "integer",
            "numeric",
            "boolean",
            "array",
            "jsonb",
            "url",
            "rating",
        ];
        for col in table_registry_columns() {
            for t in &col.types {
                assert!(
                    valid.contains(&t.as_str()),
                    "column '{}' has unknown type '{t}'",
                    col.id
                );
            }
        }
    }

    #[test]
    fn registry_columns_no_groups_no_parents() {
        for col in table_registry_columns() {
            assert!(
                !col.is_group,
                "registry column '{}' should not be a group",
                col.id
            );
            assert!(
                col.parent_ids.is_empty(),
                "registry column '{}' should have no parents",
                col.id
            );
        }
    }
}
