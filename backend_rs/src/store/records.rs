//! What the stores take and give, besides the objects themselves.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sync_model::history::{HistoryEntry, UsedNode};

/// A row to make: a node, or (in the registry of tables) a table. It is logged as it is here.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct NewRow {
    pub table_id: String,
    pub row_id: String,
    #[serde(rename = "title")]
    pub full_name: Option<String>,
    /// None: the first class its table shows.
    #[serde(default)]
    pub class_ids: Option<Vec<String>>,
    /// None: whoever is signed in.
    pub who_created: Option<String>,
    /// When it was made on its device, which may have been offline. None: now. (Never in the future.)
    pub when_created: Option<DateTime<Utc>>,
}

/// What a timestamped cell write did.
#[derive(Debug, Clone, PartialEq)]
pub enum CellWrite {
    Written,
    /// A later edit of the cell is stored: not written. The cell's current value.
    Older { current: Value },
    /// The text was edited meanwhile elsewhere (since the edit's base): both edits merged into `value`.
    Merged { value: Value },
    /// Edited meanwhile elsewhere and both cannot stand: the cell shows `value`, and `values` (all in conflict)
    /// are kept in the cell `field` of the same row, stamped `field_hlc` (see sync_model::conflict).
    Conflict { value: Value, values: Value, field: String, field_hlc: String },
}

/// How a store holds a row, for comparing stores (`row_sync_states`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RowSyncState {
    /// When the row was deleted; None: live.
    pub when_deleted: Option<DateTime<Utc>>,
    pub when_last_modified: Option<DateTime<Utc>>,
    /// When each cell was last edited (hybrid logical clock), by column id; cells never edited have none.
    pub cell_clocks: HashMap<String, String>,
    /// The value of each cell that has a clock, read with the clocks (a page read earlier may be older: a
    /// write landing in between must not make a stale value look like the later edit).
    pub cell_values: HashMap<String, Value>,
}

/// A node as a history names it: its current name and classes (for its link and class icons).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct NodeSummary {
    pub full_name: String,
    pub classes: Vec<String>,
}

/// A node someone used lately, as it is now.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RecentNode {
    #[serde(flatten)]
    pub used: UsedNode,
    #[serde(flatten)]
    pub node: NodeSummary,
}

/// A page of history with the nodes its entries touch, as they are now.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HistoryPage {
    pub entries: Vec<HistoryEntry>,
    pub nodes: HashMap<String, NodeSummary>,
}

/// One item moved from one relation list to another (a node to another parent). See `move_relation_item`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelationMove {
    pub table_id: String,
    pub field_id: String,
    pub item_id: String,
    /// The list it is moved from (empty: it was in none, e.g. a top-level node).
    pub from_row_id: String,
    pub to_row_id: String,
    pub after_id: String,
    pub before_id: String,
    /// When the move was made (hybrid logical clock): of concurrent moves of the item, the later wins.
    pub hlc: String,
}

/// What a move did: `applied` false when a later move of the item was applied already. `lists`: the
/// resulting lists it touched (row id, items), for everyone's screens (the sender's too, when not applied).
#[derive(Debug, Clone, Default)]
pub struct MoveOutcome {
    pub applied: bool,
    pub lists: Vec<(String, Vec<String>)>,
}
