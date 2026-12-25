//! Notes and comments on cells, rows, columns and tables. How they are stored, and logged: a change of one is logged as
//! the remark it makes.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sync_model::proto;

/// What a remark is about.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RemarkTarget {
    /// '' for a column (its header) or a table.
    pub row_id: String,
    /// '' for a whole row or table.
    pub column_id: String,
    /// The table it was made in: whose header it is on, where every table has the column.
    #[serde(default)]
    pub table_id: String,
    /// The chunk of the cell's text the remark is about ('' = the whole cell).
    #[serde(default)]
    pub quote: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Remark {
    pub id: String,
    #[serde(default)]
    pub body: String,
    #[serde(default = "note")]
    pub kind: String,
    #[serde(default)]
    pub is_private: bool,
    /// Ids of the users who may read this object (common to all objects). None named: whoever may read what it is about.
    #[serde(default)]
    pub user_ids_can_read: Vec<String>,
    #[serde(default)]
    pub resolved_at: Option<DateTime<Utc>>,
    /// Who made it (None: someone signed out) and when: kept when it is changed.
    #[serde(default)]
    pub who_created: Option<String>,
    #[serde(default)]
    pub when_created: Option<DateTime<Utc>>,
    #[serde(default)]
    pub targets: Vec<RemarkTarget>,
}

fn note() -> String {
    "note".to_string()
}

impl From<RemarkTarget> for proto::RemarkTarget {
    fn from(RemarkTarget { row_id, column_id, table_id, quote }: RemarkTarget) -> Self {
        Self { row_id, column_id, table_id, quote }
    }
}

impl From<proto::RemarkTarget> for RemarkTarget {
    fn from(proto::RemarkTarget { row_id, column_id, table_id, quote }: proto::RemarkTarget) -> Self {
        Self { row_id, column_id, table_id, quote }
    }
}

impl From<Remark> for proto::Remark {
    fn from(remark: Remark) -> Self {
        let text = |time: Option<DateTime<Utc>>| time.map(|time| time.to_rfc3339()).unwrap_or_default();
        Self {
            id: remark.id,
            body: remark.body,
            kind: remark.kind,
            is_private: remark.is_private,
            resolved_at: text(remark.resolved_at),
            targets: remark.targets.into_iter().map(Into::into).collect(),
            user_ids_can_read: remark.user_ids_can_read,
            who_created: remark.who_created.unwrap_or_default(),
            when_created: text(remark.when_created),
        }
    }
}

/// As it is written: who made it and when is known to the store.
impl From<proto::UpsertRemarkOp> for Remark {
    fn from(op: proto::UpsertRemarkOp) -> Self {
        Self {
            id: op.id,
            body: op.body,
            kind: if op.kind.is_empty() { note() } else { op.kind },
            user_ids_can_read: op.user_ids_can_read,
            targets: op.targets.into_iter().map(Into::into).collect(),
            ..Default::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_remark_logged_by_an_older_version_can_still_be_read() {
        let logged = r#"{"id":"r1","body":"Check","kind":"comment","is_private":false,"user_ids_can_read":[],"resolved_at":null,
            "targets":[{"row_id":"t1","column_id":"due"}]}"#;
        let remark: Remark = serde_json::from_str(logged).unwrap();
        assert_eq!((remark.kind.as_str(), remark.who_created), ("comment", None));
        assert_eq!(remark.targets, [RemarkTarget { row_id: "t1".into(), column_id: "due".into(), ..Default::default() }]);
        assert_eq!(serde_json::from_str::<Remark>(r#"{"id":"r1"}"#).unwrap().kind, "note");
    }
}
