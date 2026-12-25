//! A table: a view of the nodes of some classes, as it stands in the list of tables.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct Table {
    pub id: String,
    pub title: String,
    pub tagline: Option<String>,
    pub description: Option<String>,
    pub who_created: Option<String>,
    pub when_created: DateTime<Utc>,
    pub who_last_modified: Option<String>,
    pub when_last_modified: DateTime<Utc>,
    pub modify_count: i32,
    /// The classes whose nodes this table (a view) shows; by default the class with the table's id.
    #[sqlx(default)]
    pub class_ids: Option<Vec<String>>,
    /// View options, e.g. `{"child_class_ids": [...]}` (which classes may be children of its nodes).
    #[sqlx(default)]
    pub view_options: Option<serde_json::Value>,
}
