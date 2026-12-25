//! Sharing in the browser: the Share dialog offers only what the server will take, by asking the same rule.

use serde::Deserialize;
use sync_model::access::{grant_change_refusal, Access, GrantChange};
use wasm_bindgen::prelude::*;

/// A change of who has access, as the dialog asks about it. An access is `{ level, share_up_to }`.
#[derive(Deserialize)]
struct AskedChange {
    /// What whoever is asking may do with the table or node.
    actor: Access,
    principal: String,
    current: Access,
    wanted: Access,
    #[serde(default)]
    given_by_actor: bool,
    #[serde(default)]
    own: bool,
    #[serde(default)]
    another_owner: bool,
}

/// Why the server would refuse this change of who has access (None: it would not).
#[wasm_bindgen]
pub fn grant_refusal(change_json: &str) -> Result<Option<String>, JsValue> {
    refusal_of(change_json).map_err(|error| JsValue::from_str(&error.to_string()))
}

fn refusal_of(change_json: &str) -> serde_json::Result<Option<String>> {
    let asked: AskedChange = serde_json::from_str(change_json)?;
    let change = GrantChange {
        principal: &asked.principal,
        current: asked.current,
        wanted: asked.wanted,
        given_by_actor: asked.given_by_actor,
        own: asked.own,
        another_owner: asked.another_owner,
    };
    Ok(grant_change_refusal(asked.actor, &change))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn refusal(change: serde_json::Value) -> Option<String> {
        refusal_of(&change.to_string()).unwrap()
    }

    #[test]
    fn the_dialog_gets_the_servers_answer() {
        let asked = |level: &str, wanted: serde_json::Value| {
            refusal(json!({ "actor": { "level": level }, "principal": "email:bob@example.com", "current": { "level": "none" }, "wanted": wanted }))
        };
        assert_eq!(asked("admin", json!({ "level": "edit", "share_up_to": "edit" })), None);
        assert!(asked("admin", json!({ "level": "admin" })).is_some());
        assert_eq!(asked("owner", json!({ "level": "owner" })), None);
        assert!(asked("edit", json!({ "level": "view" })).is_some());
    }

    #[test]
    fn an_editor_who_may_share_for_viewing_can_do_just_that() {
        let asked = |wanted: &str| {
            refusal(json!({ "actor": { "level": "edit", "share_up_to": "view" }, "principal": "email:bob@example.com", "current": { "level": "none" }, "wanted": { "level": wanted } }))
        };
        assert_eq!((asked("view"), asked("edit").is_some()), (None, true));
    }

    #[test]
    fn a_question_that_cannot_be_read_is_an_error_and_no_yes() {
        assert!(refusal_of("{}").is_err());
        assert!(refusal_of(r#"{"actor":{"level":"king"},"principal":"public","current":{"level":"none"},"wanted":{"level":"view"}}"#).is_err());
    }
}
