//! A coloured flag on a cell, or on a column's header.

use serde::{Deserialize, Serialize};
use sync_model::proto;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, sqlx::FromRow)]
pub struct CellFlag {
    pub id: String,
    /// What it is on: `<row id>:<column id>`, or `header:<column id>`.
    pub key: String,
    pub color: String,
}

impl From<CellFlag> for proto::Flag {
    fn from(CellFlag { id, key, color }: CellFlag) -> Self {
        Self { id, key, color }
    }
}
