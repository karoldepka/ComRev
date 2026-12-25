//! Errors that are a definite "no": trying again gives the same answer. Any other one may go away (a database that does
//! not answer just now), so what failed with it is tried again.

use std::fmt;

/// A write named a row, table or class that does not exist.
#[derive(Debug)]
pub struct MissingReference(pub String);

impl fmt::Display for MissingReference {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for MissingReference {}

/// A write was about a deleted row.
#[derive(Debug)]
pub struct RowDeleted {
    pub table_id: String,
    pub row_id: String,
}

impl fmt::Display for RowDeleted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "row '{}' in table '{}' was deleted", self.row_id, self.table_id)
    }
}

impl std::error::Error for RowDeleted {}

/// A write that is not allowed as it stands (a move that would put a node inside itself, say). In words for people.
#[derive(Debug)]
pub struct Refusal(pub String);

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Refusal {}

/// How Postgres says that data can never be stored as it is. (Told by the text: the error may have been put into the
/// text of another one on its way.)
const REFUSED_BY_DATABASE: [&str; 2] = ["violates check constraint", "foreign key constraint"];

/// Why trying again would not help, in words for people (None: it may).
pub fn definite_reason(error: &anyhow::Error) -> Option<String> {
    if let Some(deleted) = error.downcast_ref::<RowDeleted>() {
        let row_id = &deleted.row_id;
        return Some(format!("node {row_id} was deleted (on another device?): restore it from the recycle bin to apply this change"));
    }
    let is_refusal = error.downcast_ref::<Refusal>().is_some() || error.downcast_ref::<MissingReference>().is_some();
    let text = format!("{error:#}");
    (is_refusal || REFUSED_BY_DATABASE.iter().any(|words| text.contains(words))).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_can_never_work_is_definite() {
        let check = anyhow::anyhow!("error returned from database: new row for relation \"custom_columns\" violates check constraint \"custom_columns_types_check\"");
        let foreign_key = anyhow::anyhow!("insert violates foreign key constraint \"x\"");
        let deleted: anyhow::Error = RowDeleted { table_id: "tasks".into(), row_id: "t1".into() }.into();
        let missing = anyhow::Error::from(MissingReference("there is no table 'x'".into()));
        for error in [check, foreign_key, deleted, missing] {
            assert!(definite_reason(&error).is_some(), "{error}");
        }
        assert_eq!(definite_reason(&Refusal("a table has no such setting".into()).into()).as_deref(), Some("a table has no such setting"));
        assert_eq!(definite_reason(&anyhow::anyhow!("connection refused")), None);
        assert_eq!(definite_reason(&sqlx::Error::PoolTimedOut.into()), None);
    }
}
