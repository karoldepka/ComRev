//! Who owns what nobody owns: everything made before there were accounts is open to everyone, until whoever runs the
//! server opens its setup link, signed in, and takes it over. The link is told on the server itself only
//! (`--ownership-link`), and works until the app has an owner.

use ring::hmac;
use serde::{Deserialize, Serialize};

const WHAT_FOR: &[u8] = b"structable: whoever has this may own the app";

/// What the setup link proves: that someone can read the server's configuration. Always the same for the same databases,
/// so it need not be kept anywhere.
#[derive(Clone)]
pub struct SetupCode(hmac::Key);

impl SetupCode {
    /// `databases`: their ids and addresses, with the passwords.
    pub fn of(databases: &[(String, String)]) -> Self {
        let secret = databases.iter().map(|(id, address)| format!("{id} {address}")).collect::<Vec<_>>().join("\n");
        Self(hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()))
    }

    pub fn text(&self) -> String {
        hmac::sign(&self.0, WHAT_FOR).as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
    }

    /// (Takes as long whatever is wrong with it.)
    pub fn is(&self, code: &str) -> bool {
        let code = code.trim();
        let bytes = (0..code.len()).step_by(2).map(|at| u8::from_str_radix(code.get(at..at + 2)?, 16).ok()).collect::<Option<Vec<u8>>>();
        bytes.is_some_and(|bytes| hmac::verify(&self.0, WHAT_FOR, &bytes).is_ok())
    }

    /// `app`: where the app is served. (After the `#`, so browsers send it to no server.)
    pub fn link(&self, app: &str) -> String {
        format!("{}/own#{}", app.trim_end_matches('/'), self.text())
    }
}

/// Someone becomes the owner of everything that has none.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TakeOver {
    pub user_id: String,
    /// Tables and nodes that stay open, to anyone with their link; the others are the owner's alone.
    pub open_ids: Vec<String>,
    /// When, by the server's clock (sync_model::hlc): grants changed later stay as they are.
    pub hlc: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(password: &str) -> SetupCode {
        SetupCode::of(&[("neon".to_string(), format!("postgres://app:{password}@db/app"))])
    }

    #[test]
    fn a_link_works_for_the_server_that_made_it() {
        let link = code("a").link("https://app.example.org/");
        let text = link.strip_prefix("https://app.example.org/own#").expect(&link).to_string();
        assert_eq!(text.len(), 64);
        assert!(code("a").is(&text) && code("a").is(&format!(" {text}\n")));
        assert!(!code("b").is(&text), "another password, another code");
    }

    #[test]
    fn anything_else_does_not() {
        let text = code("a").text();
        for wrong in ["", "00", "zz", "ł", &text[..62], &format!("{text}00"), &text.replace(&text[..1], "x")] {
            assert!(!code("a").is(wrong), "{wrong}");
        }
    }
}
