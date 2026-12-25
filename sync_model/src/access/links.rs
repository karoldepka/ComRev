//! What is open to anyone with the link is told only to whoever has it: it is in no one else's lists, and no one else
//! hears of it. A request shows the links it has (see `LINKS_HEADER`).

use std::collections::BTreeSet;

/// The header a request shows its links in: ids of tables and nodes, each percent-encoded, with commas between them.
pub const LINKS_HEADER: &str = "x-structable-links";
/// More than these are not looked at: the app sends the latest first.
const MOST_LINKS: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Links {
    /// Whatever is open to anyone counts: asked about one thing by its id, which is what a link tells.
    Any,
    /// Links to these tables and nodes.
    To(BTreeSet<String>),
}

impl Default for Links {
    fn default() -> Self {
        Self::To(BTreeSet::new())
    }
}

impl Links {
    pub fn to<Id: Into<String>>(ids: impl IntoIterator<Item = Id>) -> Self {
        Self::To(ids.into_iter().map(Into::into).collect())
    }

    /// Those a request shows in its header.
    pub fn shown_in(header: &str) -> Self {
        let ids = header.split(',').map(|id| percent_decoded(id.trim())).filter(|id| !id.is_empty());
        Self::to(ids.take(MOST_LINKS))
    }

    /// Whether one of them is to this table or node.
    pub fn open(&self, id: &str) -> bool {
        match self {
            Self::Any => true,
            Self::To(ids) => ids.contains(id),
        }
    }

    pub fn and_to<'a>(self, more: impl IntoIterator<Item = &'a str>) -> Self {
        match self {
            Self::Any => Self::Any,
            Self::To(mut ids) => {
                ids.extend(more.into_iter().map(str::to_string));
                Self::To(ids)
            }
        }
    }
}

/// (What is no valid encoding stays as it is.)
fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let code = (bytes[at] == b'%').then(|| text.get(at + 1..at + 3)).flatten().and_then(|digits| u8::from_str_radix(digits, 16).ok());
        decoded.push(code.unwrap_or(bytes[at]));
        at += if code.is_some() { 3 } else { 1 };
    }
    String::from_utf8(decoded).unwrap_or_else(|_| text.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_shows_its_links_in_a_header() {
        assert_eq!(Links::shown_in("plan, V1StGXR8_Z5jdHi6B-myT"), Links::to(["plan", "V1StGXR8_Z5jdHi6B-myT"]));
        assert_eq!(Links::shown_in(""), Links::default());
        assert_eq!(Links::shown_in(" , ,"), Links::default());
        assert_eq!(Links::shown_in("jab%C5%82ko,a%2Cb,100%,%zz,%C5"), Links::to(["jabłko", "a,b", "100%", "%zz", "%C5"]));
        let many = (0..100).map(|number| number.to_string()).collect::<Vec<_>>().join(",");
        assert!(Links::shown_in(&many).open("63") && !Links::shown_in(&many).open("64"));
    }

    #[test]
    fn a_link_opens_what_it_is_to() {
        let links = Links::to(["plan"]).and_to(["task_1"]);
        assert!(links.open("plan") && links.open("task_1") && !links.open("other"));
        assert!(Links::Any.and_to(["plan"]).open("other"));
        assert!(!Links::default().open("plan"));
    }
}
