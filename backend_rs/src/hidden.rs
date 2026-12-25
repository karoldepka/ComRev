//! Rows and columns people hide: each person for themselves. Everyone signed out shares one list.

use serde::{Deserialize, Serialize};
use sync_model::proto;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HiddenKind {
    Rows,
    Columns,
}

impl HiddenKind {
    /// Where they are stored.
    pub fn table(self) -> &'static str {
        match self {
            HiddenKind::Rows => "hidden_rows",
            HiddenKind::Columns => "hidden_columns",
        }
    }

    /// The operations that hide one, and show it again.
    pub fn operations(self) -> (&'static str, &'static str) {
        match self {
            HiddenKind::Rows => ("hidden_row.add", "hidden_row.remove"),
            HiddenKind::Columns => ("hidden_column.add", "hidden_column.remove"),
        }
    }

    /// What the id of the hidden thing is called, stored and in the log.
    pub fn id_field(self) -> &'static str {
        match self {
            HiddenKind::Rows => "row_id",
            HiddenKind::Columns => "column_id",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Hidden {
    pub id: String,
    /// The row or column that is hidden.
    pub item_id: String,
    /// For whom: their user id ('' for everyone signed out).
    pub who_created: String,
}

impl Hidden {
    /// As it is logged.
    pub fn logged(&self, kind: HiddenKind) -> serde_json::Value {
        serde_json::json!({ "id": self.id, kind.id_field(): self.item_id, "who_created": self.who_created })
    }
}

impl From<Hidden> for proto::HiddenRow {
    fn from(hidden: Hidden) -> Self {
        Self { id: hidden.id, row_id: hidden.item_id }
    }
}

impl From<Hidden> for proto::HiddenCol {
    fn from(hidden: Hidden) -> Self {
        Self { id: hidden.id, column_id: hidden.item_id }
    }
}
