//! Two edits of the same text cell made from the same starting text (one device offline, say) are merged word
//! by word, so neither device's words are lost: each edit is a set of changes to the starting text, and
//! changes to different words both apply. Only where both changed the same words does the later edit win
//! there; text both inserted at the same place is kept, the stored text first (once, where one continues the other: an
//! edit that arrived twice, or is part of the next one).
//!
//! Formatting tags (`<b>`, `</i>`, `<br>`…) are single tokens, so a merge never splits one.

use similar::{capture_diff_slices, Algorithm, DiffTag};

/// Words, runs of whitespace, formatting tags, and single other characters (punctuation).
fn tokens(text: &str) -> Vec<&str> {
    let mut result = Vec::new();
    let mut rest = text;
    while let Some(first) = rest.chars().next() {
        let length = if first == '<' {
            rest.find('>')
                .map(|end| end + 1)
                .unwrap_or(first.len_utf8())
        } else if first.is_alphanumeric() {
            rest.find(|character: char| !character.is_alphanumeric())
                .unwrap_or(rest.len())
        } else if first.is_whitespace() {
            rest.find(|character: char| !character.is_whitespace())
                .unwrap_or(rest.len())
        } else {
            first.len_utf8()
        };
        let (token, tail) = rest.split_at(length);
        result.push(token);
        rest = tail;
    }
    result
}

/// One change to the starting text: tokens `start..end` of it replaced by `replacement`.
#[derive(Debug, Clone, PartialEq)]
struct Change<'a> {
    start: usize,
    end: usize,
    replacement: Vec<&'a str>,
}

fn changes<'a>(base: &[&'a str], edited: &[&'a str]) -> Vec<Change<'a>> {
    capture_diff_slices(Algorithm::Myers, base, edited)
        .into_iter()
        .map(|op| op.as_tag_tuple())
        .filter(|(tag, _, _)| *tag != DiffTag::Equal)
        .map(|(_, old, new)| Change {
            start: old.start,
            end: old.end,
            replacement: edited[new].to_vec(),
        })
        .collect()
}

/// Whether two changes touch the same part of the starting text (two insertions at one place do too).
fn overlap(a: &Change, b: &Change) -> bool {
    if a.start == a.end && b.start == b.end {
        return a.start == b.start;
    }
    a.start < b.end.max(b.start + 1) && b.start < a.end.max(a.start + 1)
}

/// The starting text's tokens `start..end` with `changes` (all inside that range) applied.
fn apply<'a>(
    base: &[&'a str],
    start: usize,
    end: usize,
    changes: &[&Change<'a>],
) -> Vec<&'a str> {
    let mut result = Vec::new();
    let mut at = start;
    for change in changes {
        result.extend_from_slice(&base[at..change.start]);
        result.extend_from_slice(&change.replacement);
        at = change.end;
    }
    result.extend_from_slice(&base[at..end]);
    result
}

/// What both sides inserted at one place: the stored text first, then the other; where one begins with all of the
/// other, only that longer one.
fn both_insertions<'a>(stored: Vec<&'a str>, edited: Vec<&'a str>) -> Vec<&'a str> {
    if stored.starts_with(&edited) {
        stored
    } else if edited.starts_with(&stored) {
        edited
    } else {
        [stored, edited].concat()
    }
}

/// `stored` and `edited` both started from `base`: the text with both edits. Where both changed the same
/// words, the later edit's words win (`edited_is_later`); text both only inserted at one place is all kept.
pub fn merge(
    base: &str,
    stored: &str,
    edited: &str,
    edited_is_later: bool,
) -> String {
    merge_texts(base, stored, edited, edited_is_later).text
}

/// Two edits of a text merged.
#[derive(Debug, Clone, PartialEq)]
pub struct MergedText {
    pub text: String,
    /// Both changed the same words, differently: there only the later edit's words are in the text.
    pub overlapped: bool,
}

/// `merge`, also saying whether one edit's words had to give way.
pub fn merge_texts(
    base: &str,
    stored: &str,
    edited: &str,
    edited_is_later: bool,
) -> MergedText {
    let whole = |text: &str| MergedText {
        text: text.to_string(),
        overlapped: false,
    };
    if stored == base || stored == edited {
        return whole(edited);
    }
    if edited == base {
        return whole(stored);
    }
    let mut overlapped = false;
    let base_tokens = tokens(base);
    let stored_changes = changes(&base_tokens, &tokens(stored));
    let edited_changes = changes(&base_tokens, &tokens(edited));

    // Walk the starting text; group changes from either side that touch the same part, and settle each group.
    let mut all: Vec<(bool, &Change)> = stored_changes
        .iter()
        .map(|change| (false, change))
        .chain(edited_changes.iter().map(|change| (true, change)))
        .collect();
    all.sort_by_key(|(from_edited, change)| {
        (change.start, change.end, *from_edited)
    });
    let mut result: Vec<&str> = Vec::new();
    let mut at = 0;
    let mut index = 0;
    while index < all.len() {
        let mut group = vec![all[index]];
        let (mut start, mut end) = (all[index].1.start, all[index].1.end);
        index += 1;
        while index < all.len()
            && group
                .iter()
                .any(|(_, change)| overlap(change, all[index].1))
        {
            start = start.min(all[index].1.start);
            end = end.max(all[index].1.end);
            group.push(all[index]);
            index += 1;
        }
        result.extend_from_slice(&base_tokens[at..start]);
        let side = |edited_side: bool| -> Vec<&Change> {
            group
                .iter()
                .filter(|(from_edited, _)| *from_edited == edited_side)
                .map(|(_, change)| *change)
                .collect()
        };
        let (from_stored, from_edited) = (side(false), side(true));
        let stored_version = apply(&base_tokens, start, end, &from_stored);
        let edited_version = apply(&base_tokens, start, end, &from_edited);
        let both_only_insert =
            start == end && !from_stored.is_empty() && !from_edited.is_empty();
        if from_edited.is_empty() || stored_version == edited_version {
            result.extend(stored_version);
        } else if from_stored.is_empty() {
            result.extend(edited_version);
        } else if both_only_insert {
            result.extend(both_insertions(stored_version, edited_version));
        } else {
            overlapped = true;
            result.extend(if edited_is_later {
                edited_version
            } else {
                stored_version
            });
        }
        at = end;
    }
    result.extend_from_slice(&base_tokens[at..]);
    MergedText {
        text: result.concat(),
        overlapped,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edits_of_different_words_both_apply() {
        let base = "The quick brown fox";
        assert_eq!(
            merge(base, "The quick red fox", "The quick brown fox jumps", true),
            "The quick red fox jumps"
        );
        assert_eq!(
            merge(
                base,
                "The quick brown fox jumps",
                "The quick red fox",
                false
            ),
            "The quick red fox jumps"
        );
        assert_eq!(
            merge(base, "A quick brown fox", "The quick brown dog", true),
            "A quick brown dog"
        );
    }

    #[test]
    fn text_added_at_the_same_place_is_all_kept_the_stored_first() {
        assert_eq!(
            merge("Buy milk", "Buy milk and eggs", "Buy milk and bread", true),
            "Buy milk and eggs and bread"
        );
    }

    #[test]
    fn the_same_words_changed_on_both_the_later_wins_there() {
        assert_eq!(
            merge("my cat sleeps", "my dog sleeps", "my bird sleeps", true),
            "my bird sleeps"
        );
        assert_eq!(
            merge("my cat sleeps", "my dog sleeps", "my bird sleeps", false),
            "my dog sleeps"
        );
    }

    #[test]
    fn the_same_edit_on_both_is_not_doubled() {
        assert_eq!(
            merge("Buy milk", "Buy milk today", "Buy milk today", false),
            "Buy milk today"
        );
        assert_eq!(merge("a b c", "a X c d", "a X c", true), "a X c d");
    }

    #[test]
    fn an_edit_that_arrives_again_after_the_next_one_is_not_doubled() {
        assert_eq!(merge("w0", "w0 w1 w2", "w0 w1", false), "w0 w1 w2");
        assert_eq!(merge("w0", "w0 w1", "w0 w1 w2", true), "w0 w1 w2");
        assert_eq!(merge("", "Buy milk", "Buy milk and eggs", true), "Buy milk and eggs");
        // Whole words only: "a" is not the beginning of "apple".
        assert_eq!(merge("eat", "eat a", "eat apple", true), "eat a apple");
    }

    #[test]
    fn an_unchanged_side_takes_the_other() {
        assert_eq!(merge("same", "same", "edited", false), "edited");
        assert_eq!(merge("same", "stored", "same", true), "stored");
    }

    #[test]
    fn a_deletion_and_an_edit_elsewhere_both_apply() {
        assert_eq!(
            merge(
                "one two three four",
                "one three four",
                "one two three four five",
                true
            ),
            "one three four five"
        );
    }

    #[test]
    fn formatting_tags_stay_whole() {
        let base = "a <b>bold</b> c";
        assert_eq!(
            merge(base, "a <b>bold</b> c d", "x a <b>bold</b> c", true),
            "x a <b>bold</b> c d"
        );
        assert_eq!(
            merge(base, "a <b>bold</b> c", "a <i>bold</i> c", true),
            "a <i>bold</i> c"
        );
    }

    #[test]
    fn non_latin_words_merge_by_word() {
        assert_eq!(
            merge(
                "Zażółć gęślą jaźń",
                "Zażółć gęślą jaźń!",
                "Bardzo zażółć gęślą jaźń",
                true
            ),
            "Bardzo zażółć gęślą jaźń!"
        );
    }

    #[test]
    fn line_edits_in_a_multiline_note_both_apply() {
        let base = "first line\nsecond line\nthird line";
        let stored = "first line (done)\nsecond line\nthird line";
        let edited = "first line\nsecond line\nthird line\nfourth line";
        assert_eq!(
            merge(base, stored, edited, true),
            "first line (done)\nsecond line\nthird line\nfourth line"
        );
    }
}
