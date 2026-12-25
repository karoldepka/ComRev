//! A class of rows, as the lists of classes tell it. (It is a node, whose class is `classes`.)

use serde::{Deserialize, Serialize};
use sync_model::proto;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, sqlx::FromRow)]
pub struct RowClass {
    pub id: String,
    /// The list it is in: `classes`, for every table. (Tables of the first versions had their own.)
    pub table_id: String,
    pub name: String,
    pub color: Option<String>,
}

impl From<RowClass> for proto::RowClass {
    fn from(RowClass { id, table_id, name, color }: RowClass) -> Self {
        Self { id, table_id, name, color: color.unwrap_or_default() }
    }
}
