//! Which Google Sheet a table is kept in: a setting of the table (`store::table_entry`).

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What Google makes ids of. (It goes into the address of a request.)
const LONGEST_ID: usize = 200;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SheetLink {
    pub spreadsheet_id: String,
    /// Columns the sheet does without: those hidden where it was linked. One made later is in it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub left_out_column_ids: Vec<String>,
    /// With the notes and comments that everyone who sees the table may read: whoever can open the sheet reads them.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub with_notes: bool,
    /// Who linked it, as a principal: the sheet has what they may read. None: someone signed out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_by: Option<String>,
}

impl SheetLink {
    /// As it is stored (null: there is none). An error says what is wrong with it.
    pub fn read(value: &Value) -> Result<Option<Self>, &'static str> {
        if value.is_null() {
            return Ok(None);
        }
        let link: Self = serde_json::from_value(value.clone()).map_err(|_| "must name a sheet by its spreadsheet_id")?;
        let is_id = |id: &str| (1..=LONGEST_ID).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'));
        if is_id(&link.spreadsheet_id) { Ok(Some(link)) } else { Err("must name a sheet by the id in its address") }
    }

    /// As `giver` sends it: it is theirs, whoever it says it is of.
    pub fn made_by(giver: Option<&str>, value: &Value) -> Result<Option<Self>, &'static str> {
        Ok(Self::read(value)?.map(|link| Self { linked_by: giver.map(str::to_string), ..link }))
    }
}
