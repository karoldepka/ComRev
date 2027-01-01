//! The words of a cell's text, as people read them: a cell of a sheet has no formatting inside its text. The same words as
//! the app's (structable/utils/plainWords.ts) and the databases' (`plain_words`), but lines stay lines.

use std::sync::LazyLock;

use regex::{Captures, Regex};

/// A text with one of these is HTML; any other is plain text, where a "<" was typed.
static FORMATTING: LazyLock<Regex> = LazyLock::new(|| pattern(r#"(?i)</?(?:b|strong|i|em|u|s|mark|br)\b[^>]*>|<span class="text-[a-z0-9-]+">"#));
static LINE_BREAK: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)<br\s*/?>"));
static TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)</?(?:b|strong|i|em|u|s|mark|br|span)\b[^>]*>"));
/// `[title](address)` of a page, `![name](files/<id>)` of a picture (with its width: `![name|240](…)`).
static LINK: LazyLock<Regex> = LazyLock::new(|| pattern(r"(!?)\[([^\[\]]*)\]\(([^()\s]+)\)"));
static WIDTH: LazyLock<Regex> = LazyLock::new(|| pattern(r"\|\d{1,5}$"));

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("a pattern of this file")
}

pub fn words_of(text: &str) -> String {
    let words = if FORMATTING.is_match(text) { decoded(&TAG.replace_all(&LINE_BREAK.replace_all(text, "\n"), "")) } else { text.to_string() };
    LINK.replace_all(&words, |link: &Captures| title_of_link(!link[1].is_empty(), &link[2], &link[3])).into_owned()
}

fn title_of_link(is_picture: bool, title: &str, address: &str) -> String {
    let title = if is_picture { WIDTH.replace(title, "") } else { title.into() };
    match (title.is_empty(), is_picture) {
        (false, _) => title.into_owned(),
        (true, true) => "image".to_string(),
        (true, false) => address.to_string(),
    }
}

/// Written by the browser for the characters HTML has a use for. (`&amp;` last: each is decoded once.)
fn decoded(html: &str) -> String {
    html.replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Case {
        about: String,
        text: String,
        words: String,
    }

    /// The app and the databases are tested on the same cases. (Searched texts with links have a line more, before the
    /// one that is read.)
    #[test]
    fn words_are_the_same_as_in_the_app() {
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../../sync_model/cases/plain_words.json")).unwrap();
        for Case { about, text, words } in cases {
            assert_eq!(words_of(&text).replace(['\n', '\t', '\u{a0}'], " "), words.rsplit('\n').next().unwrap_or_default(), "{about}");
        }
    }

    #[test]
    fn lines_stay_and_links_are_their_titles() {
        assert_eq!(words_of("one<br>two <b>three</b>"), "one\ntwo three");
        assert_eq!(words_of("one\ntwo"), "one\ntwo");
        assert_eq!(words_of("![cat|240](files/a1) and ![](files/a2), [](https://example.org/x)"), "cat and image, https://example.org/x");
    }
}
