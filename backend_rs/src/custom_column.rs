use serde::{Deserialize, Serialize};
use sync_model::proto;

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct CustomColumn {
    pub id: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub expression: Option<String>,
    pub position_before: Option<String>,
    pub position_after: Option<String>,
    pub read_only: bool,
    pub types: Vec<String>,
    pub source_path: Option<Vec<String>>,
    pub data_types: Vec<String>,
    pub is_group: bool,
    pub parent_ids: Vec<String>,
    pub is_frozen: bool,
    /// For `types: ["reference"]`: the table whose row ids this column's cells hold.
    pub ref_table_id: Option<String>,
    /// For reference columns: only rows of these classes (or their subclasses) can be picked; empty = any row.
    pub ref_class_ids: Vec<String>,
    /// What it sits under in the column tree: its group column, or the class / view it belongs to (a move of it
    /// starts there). None for columns made up on the fly (built-in ones).
    #[sqlx(default)]
    #[serde(default)]
    pub tree_parent_id: Option<String>,
    /// Every class / view it belongs to (the tops of the column tree above it): an item has the attribute when its
    /// class is, or inherits from, one of them. Empty for columns made up on the fly (every item has them).
    #[sqlx(default)]
    #[serde(default)]
    pub owner_ids: Vec<String>,
    /// How far the view's class is from the class it comes from: 0 its own (or the view's), N > 0 inherited from a
    /// superclass N levels up, -N an attribute of a subclass N levels down. The client decides which it shows.
    #[sqlx(default)]
    #[serde(default)]
    pub class_distance: i32,
    /// Every node with this attribute should have a value in it: an empty cell is marked (never refused).
    #[sqlx(default)]
    #[serde(default)]
    pub required: bool,
    /// The attribute's validation rule; applies wherever the attribute appears.
    #[sqlx(default)]
    #[serde(default)]
    pub validation: Option<String>,
}

/// Full mutable spec for a custom column. Used both in the store trait and as the HTTP wire type.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CustomColumnInput {
    pub title: Option<String>,
    pub description: Option<String>,
    pub expression: Option<String>,
    pub position_before: Option<String>,
    pub position_after: Option<String>,
    /// Prevents the column from being edited by users. Builtin columns set this to true.
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub is_group: bool,
    #[serde(default)]
    pub parent_ids: Vec<String>,
    pub source_path: Option<Vec<String>>,
    /// Column display/filter type (e.g. "text", "numeric", "boolean", "array", "timestamptz", "rating").
    /// Defaults to ["text"].
    pub types: Option<Vec<String>>,
    /// Underlying data type for queries. Defaults to same as `types`.
    pub data_types: Option<Vec<String>>,
    /// Target table for reference columns (cell value = a row id of that table).
    #[serde(default)]
    pub ref_table_id: Option<String>,
    /// Reference columns: only rows of these classes (or their subclasses); empty = any row.
    #[serde(default)]
    pub ref_class_ids: Vec<String>,
}

/// What makes the same column elsewhere.
impl From<&CustomColumn> for CustomColumnInput {
    fn from(column: &CustomColumn) -> Self {
        Self {
            title: column.title.clone(),
            description: column.description.clone(),
            expression: column.expression.clone(),
            position_before: column.position_before.clone(),
            position_after: column.position_after.clone(),
            read_only: column.read_only,
            is_group: column.is_group,
            parent_ids: column.parent_ids.clone(),
            source_path: column.source_path.clone(),
            types: Some(column.types.clone()),
            data_types: Some(column.data_types.clone()),
            ref_table_id: column.ref_table_id.clone(),
            ref_class_ids: column.ref_class_ids.clone(),
        }
    }
}

/// As the app reads it (what is not set is an empty text there).
impl From<CustomColumn> for proto::CustomCol {
    fn from(column: CustomColumn) -> Self {
        Self {
            id: column.id,
            title: column.title,
            description: column.description.unwrap_or_default(),
            expression: column.expression.unwrap_or_default(),
            position_before: column.position_before.unwrap_or_default(),
            position_after: column.position_after.unwrap_or_default(),
            read_only: column.read_only,
            types: column.types,
            is_frozen: column.is_frozen,
            source_path: column.source_path.unwrap_or_default(),
            data_types: column.data_types,
            parent_ids: column.parent_ids,
            is_group: column.is_group,
            ref_table_id: column.ref_table_id.unwrap_or_default(),
            ref_class_ids: column.ref_class_ids,
            tree_parent_id: column.tree_parent_id.unwrap_or_default(),
            owner_ids: column.owner_ids,
            class_distance: column.class_distance,
            required: column.required,
            validation: column.validation.unwrap_or_default(),
        }
    }
}

/// How values of a column type are stored and filtered.
fn storage_kind(column_type: &str) -> &'static str {
    match column_type {
        "integer" | "bigint" | "numeric" | "rating" => "numeric",
        "boolean" => "boolean",
        "categorical" => "categorical",
        _ => "text",
    }
}

impl CustomColumnInput {
    /// As making the column is logged.
    pub fn logged(&self, table_id: &str, id: &str) -> serde_json::Value {
        let mut payload = serde_json::json!(self);
        payload["id"] = id.into();
        payload["table_id"] = table_id.into();
        payload
    }

    pub fn effective_types(&self) -> Vec<String> {
        self.types
            .clone()
            .unwrap_or_else(|| vec!["text".to_string()])
    }
    /// Storage kinds (`numeric` | `text` | `categorical` | `boolean`); when unset, derived from `types`
    /// (e.g. a `timestamptz` or `url` column is stored as text).
    pub fn effective_data_types(&self) -> Vec<String> {
        self.data_types.clone().unwrap_or_else(|| {
            let mut kinds: Vec<String> = Vec::new();
            for column_type in self.effective_types() {
                let kind = storage_kind(&column_type).to_string();
                if !kinds.contains(&kind) {
                    kinds.push(kind);
                }
            }
            kinds
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input_defaults() -> CustomColumnInput {
        CustomColumnInput::default()
    }

    // ── effective_types ───────────────────────────────────────────────────────

    #[test]
    fn effective_types_defaults_to_text() {
        assert_eq!(input_defaults().effective_types(), vec!["text"]);
    }

    #[test]
    fn effective_types_uses_provided_value() {
        let input = CustomColumnInput {
            types: Some(vec!["numeric".into()]),
            ..input_defaults()
        };
        assert_eq!(input.effective_types(), vec!["numeric"]);
    }

    #[test]
    fn effective_types_multiple() {
        let input = CustomColumnInput {
            types: Some(vec!["boolean".into(), "text".into()]),
            ..input_defaults()
        };
        assert_eq!(input.effective_types(), vec!["boolean", "text"]);
    }

    // ── effective_data_types ──────────────────────────────────────────────────

    #[test]
    fn effective_data_types_falls_back_to_types() {
        let input = CustomColumnInput {
            types: Some(vec!["numeric".into()]),
            ..input_defaults()
        };
        assert_eq!(input.effective_data_types(), vec!["numeric"]);
    }

    #[test]
    fn effective_data_types_stores_timestamps_and_urls_as_text() {
        let input = CustomColumnInput {
            types: Some(vec!["timestamptz".into(), "url".into()]),
            ..input_defaults()
        };
        assert_eq!(input.effective_data_types(), vec!["text"]);
    }

    #[test]
    fn effective_data_types_defaults_to_text_when_both_unset() {
        assert_eq!(input_defaults().effective_data_types(), vec!["text"]);
    }

    #[test]
    fn effective_data_types_uses_own_value() {
        let input = CustomColumnInput {
            types: Some(vec!["timestamptz".into()]),
            data_types: Some(vec!["text".into()]),
            ..input_defaults()
        };
        assert_eq!(input.effective_types(), vec!["timestamptz"]);
        assert_eq!(input.effective_data_types(), vec!["text"]);
    }

    // ── Default ───────────────────────────────────────────────────────────────

    #[test]
    fn default_is_non_group_text_column() {
        let d = input_defaults();
        assert!(!d.is_group);
        assert!(d.parent_ids.is_empty());
        assert!(d.source_path.is_none());
        assert!(d.types.is_none()); // None → "text" via effective_types()
        assert!(d.data_types.is_none());
    }
}
