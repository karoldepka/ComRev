//! Why a table could not be written into its sheet.

/// In words for whoever linked it.
#[derive(Debug, Clone, PartialEq)]
pub struct Problem {
    pub words: String,
    /// It may be over by itself (Google is out of reach), without anybody doing something.
    pub may_pass: bool,
}

impl Problem {
    pub fn passing(words: impl Into<String>) -> Self {
        Self { words: words.into(), may_pass: true }
    }

    pub fn lasting(words: impl Into<String>) -> Self {
        Self { words: words.into(), may_pass: false }
    }
}

/// The server's own (its database did not answer): what it was is for its log.
impl From<anyhow::Error> for Problem {
    fn from(error: anyhow::Error) -> Self {
        tracing::error!("a table could not be read for its Google Sheet: {error:#}");
        Self::passing("the server could not read the table")
    }
}
