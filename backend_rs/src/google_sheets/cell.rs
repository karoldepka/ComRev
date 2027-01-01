//! What a cell of a sheet holds, and how Google says it.

use serde_json::{json, Value};

/// Google refuses a cell with more characters.
const LONGEST_TEXT: usize = 50_000;

#[derive(Debug, Clone, PartialEq, Default)]
pub enum SheetCell {
    #[default]
    Empty,
    Text(String),
    /// Also a date: the days since the end of 1899.
    Number(f64),
    Bool(bool),
}

impl SheetCell {
    pub fn text(text: &str) -> Self {
        let text = text.trim_end();
        match text.char_indices().nth(LONGEST_TEXT - 1) {
            _ if text.is_empty() => Self::Empty,
            Some((end, last)) if end + last.len_utf8() < text.len() => Self::Text(format!("{}…", &text[..end])),
            _ => Self::Text(text.to_string()),
        }
    }

    /// As Google answers it (unformatted).
    pub fn read(value: &Value) -> Self {
        match value {
            Value::String(text) if !text.is_empty() => Self::Text(text.clone()),
            Value::Number(number) => number.as_f64().map_or(Self::Empty, Self::Number),
            Value::Bool(is_so) => Self::Bool(*is_so),
            _ => Self::Empty,
        }
    }

    /// As it is sent. The kind of value is named, so a text is never read as a formula, a number or a date.
    pub fn entered(&self) -> Value {
        match self {
            Self::Empty => json!({}),
            Self::Text(text) => json!({ "userEnteredValue": { "stringValue": text } }),
            Self::Number(number) => json!({ "userEnteredValue": { "numberValue": number } }),
            Self::Bool(is_so) => json!({ "userEnteredValue": { "boolValue": is_so } }),
        }
    }

    /// (A number may come back with its last digit rounded.)
    pub fn is_same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Number(a), Self::Number(b)) => (a - b).abs() <= a.abs().max(b.abs()) * 1e-13,
            _ => self == other,
        }
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        *self == Self::Empty
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_never_a_formula() {
        assert_eq!(SheetCell::text("=1+1").entered(), json!({ "userEnteredValue": { "stringValue": "=1+1" } }));
        assert_eq!(SheetCell::text(" \n"), SheetCell::Empty);
    }

    #[test]
    fn a_text_too_long_for_google_is_cut() {
        let fits = "ż".repeat(LONGEST_TEXT);
        assert_eq!(SheetCell::text(&fits), SheetCell::Text(fits.clone()));
        let SheetCell::Text(cut) = SheetCell::text(&format!("{fits}x")) else { panic!("a text") };
        assert_eq!((cut.chars().count(), cut.ends_with("ż…")), (LONGEST_TEXT, true));
    }

    #[test]
    fn what_was_written_is_known_again_when_it_is_read() {
        for cell in [SheetCell::Number(46023.645833333336), SheetCell::Number(0.1), SheetCell::Bool(false), SheetCell::text("a\nb")] {
            let sent = cell.entered();
            let read = sent["userEnteredValue"].as_object().unwrap().values().next().unwrap().clone();
            assert!(SheetCell::read(&read).is_same(&cell), "{cell:?}");
        }
        assert!(SheetCell::Number(46023.64583333334).is_same(&SheetCell::Number(46023.645833333336)));
        assert!(!SheetCell::Number(46023.6458).is_same(&SheetCell::Number(46023.64583)));
        assert!(SheetCell::read(&json!("")).is_empty() && SheetCell::read(&Value::Null).is_empty());
    }
}
