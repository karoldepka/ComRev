//! Two edits of one cell that did not know of each other: what the cell shows, and whether someone must choose.
//!
//! The later edit is shown (texts are merged word by word first, see text_merge). When the two cannot both stand,
//! both values are kept beside the cell, in the field `<column>__conflict`, until someone picks one: the cell stays
//! marked, on every device, however much later the pick is made. The same rule runs on the server and on a device.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{hlc, text_merge};

const CONFLICT_SUFFIX: &str = "__conflict";

/// The field holding the values in conflict of a cell of this column.
pub fn conflict_field(column_id: &str) -> String {
    format!("{column_id}{CONFLICT_SUFFIX}")
}

/// Whether a field accompanies a cell of another column (its conflict, its formula): never a column of its own, and
/// never in conflict itself.
pub fn accompanies_a_cell(field_id: &str) -> bool {
    field_id.ends_with(CONFLICT_SUFFIX) || field_id.ends_with("__formula")
}

pub const VALUE_NOTE_SUFFIX: &str = "__value_note";

/// The field holding the notes on the values of this column (rich text beside any value: "yes, because …").
pub fn value_note_field(column_id: &str) -> String {
    format!("{column_id}{VALUE_NOTE_SUFFIX}")
}

/// Whether a field is kept with a cell of another column (its conflict, formula or value note): never a column of its
/// own. A value note is text, merged as any text is (unlike the conflict and the formula).
pub fn belongs_to_a_cell(field_id: &str) -> bool {
    accompanies_a_cell(field_id) || field_id.ends_with(VALUE_NOTE_SUFFIX)
}

/// One of the values in conflict. `hlc`: the edit it comes from (its log entry says who made it); empty: unknown.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConflictValue {
    pub value: Value,
    pub hlc: String,
}

/// What a cell holds after an edit that started from an older value.
#[derive(Debug, Clone, PartialEq)]
pub struct Settled {
    pub value: Value,
    /// Both changed the same thing differently: someone must choose.
    pub conflict: bool,
}

fn is_empty(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.is_empty(),
        Value::Array(items) => items.is_empty(),
        _ => false,
    }
}

/// The same content: an empty cell may be null, "" or []; 5 and 5.0 are one number.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        _ => a == b || (is_empty(a) && is_empty(b)),
    }
}

/// Text to merge: a text, or an empty cell that gets one.
fn as_text(value: &Value) -> Option<&str> {
    match value {
        Value::String(text) => Some(text),
        Value::Null => Some(""),
        _ => None,
    }
}

/// `edited` was made from `base`, while the cell now holds `stored`. One device never conflicts with itself: it saw
/// its own earlier edit.
pub fn settle(base: &Value, stored: &Value, stored_hlc: &str, edited: &Value, edited_hlc: &str) -> Settled {
    let only = |value: &Value| Settled { value: value.clone(), conflict: false };
    if same(stored, base) || same(stored, edited) {
        return only(edited);
    }
    if same(edited, base) {
        return only(stored);
    }
    let edited_is_later = edited_hlc > stored_hlc;
    let same_device = hlc::device(edited_hlc).is_some_and(|device| hlc::device(stored_hlc) == Some(device));
    if let (Some(base), Some(stored), Some(edited)) = (as_text(base), as_text(stored), as_text(edited)) {
        let merged = text_merge::merge_texts(base, stored, edited, edited_is_later);
        return Settled { value: Value::String(merged.text), conflict: merged.overlapped && !same_device };
    }
    Settled { value: if edited_is_later { edited } else { stored }.clone(), conflict: !same_device }
}

/// Values kept in one conflict (all of them are in the history anyway).
const MAX_VALUES: usize = 20;

/// The values in conflict, with `more` added: each value once, in the order the edits were made.
pub fn with_values(known: &Value, more: impl IntoIterator<Item = ConflictValue>) -> Vec<ConflictValue> {
    let mut values: Vec<ConflictValue> = serde_json::from_value(known.clone()).unwrap_or_default();
    for candidate in more {
        if !values.iter().any(|value| same(&value.value, &candidate.value)) {
            values.push(candidate);
        }
    }
    values.sort_by(|a, b| a.hlc.cmp(&b.hlc));
    let surplus = values.len().saturating_sub(MAX_VALUES);
    values.split_off(surplus)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const EARLIER: &str = "1796640000001-00000-phone";
    const LATER: &str = "1796640000002-00000-laptop";

    fn settled(base: Value, stored: Value, edited: Value) -> Settled {
        settle(&base, &stored, EARLIER, &edited, LATER)
    }

    #[test]
    fn an_edit_that_knew_the_stored_value_is_no_conflict() {
        assert_eq!(settled(json!(5), json!(5), json!(7)), Settled { value: json!(7), conflict: false });
        assert_eq!(settled(json!(null), json!(""), json!(7)), Settled { value: json!(7), conflict: false });
        assert_eq!(settled(json!(5), json!(5.0), json!(7)), Settled { value: json!(7), conflict: false });
    }

    #[test]
    fn the_same_value_entered_twice_is_no_conflict() {
        assert!(!settled(json!(5), json!(7), json!(7)).conflict);
        assert!(!settled(json!(["a"]), json!([]), json!(null)).conflict);
    }

    #[test]
    fn two_different_values_show_the_later_and_are_in_conflict() {
        assert_eq!(settled(json!(5), json!(6), json!(7)), Settled { value: json!(7), conflict: true });
        let older = settle(&json!(5), &json!(6), LATER, &json!(7), EARLIER);
        assert_eq!(older, Settled { value: json!(6), conflict: true }, "an older edit arriving late is kept too");
        assert!(settled(json!(5), json!(null), json!(7)).conflict, "cleared there, changed here");
    }

    #[test]
    fn texts_conflict_only_where_both_changed_the_same_words() {
        assert_eq!(
            settled(json!("The quick brown fox"), json!("The quick red fox"), json!("The quick brown fox jumps")),
            Settled { value: json!("The quick red fox jumps"), conflict: false }
        );
        assert_eq!(settled(json!("my cat"), json!("my dog"), json!("my bird")), Settled { value: json!("my bird"), conflict: true });
        assert_eq!(settled(json!("my cat"), json!("my dog"), json!("")), Settled { value: json!(""), conflict: true });
    }

    #[test]
    fn a_device_does_not_conflict_with_itself() {
        let second = settle(&json!(5), &json!(6), "1796640000001-00000-phone", &json!(7), "1796640000009-00000-phone");
        assert_eq!(second, Settled { value: json!(7), conflict: false });
    }

    #[test]
    fn a_conflict_keeps_each_value_once() {
        let value = |value: Value, hlc: &str| ConflictValue { value, hlc: hlc.into() };
        let first = with_values(&Value::Null, [value(json!(7), LATER), value(json!(6), EARLIER)]);
        assert_eq!(first, [value(json!(6), EARLIER), value(json!(7), LATER)]);
        let third = with_values(&json!(first), [value(json!(6.0), LATER), value(json!(8), "1796640000003-00000-tablet")]);
        assert_eq!(third.iter().map(|value| value.value.clone()).collect::<Vec<_>>(), [json!(6), json!(7), json!(8)]);
    }

    #[test]
    fn a_cells_companions_are_no_columns() {
        assert_eq!(conflict_field("price"), "price__conflict");
        assert!(accompanies_a_cell("price__conflict") && accompanies_a_cell("price__formula") && !accompanies_a_cell("stars__7d"));
        assert_eq!(value_note_field("done"), "done__value_note");
        assert!(belongs_to_a_cell("done__value_note") && !accompanies_a_cell("done__value_note") && belongs_to_a_cell("price__formula"));
    }
}
