//! What may be under what, asked by the app before it makes, moves or pastes an item: the rule the server has too.

use serde::Deserialize;
use sync_model::access::ClassTree;
use sync_model::nesting::{Breach, NestingRules};
use wasm_bindgen::prelude::*;

#[derive(Deserialize)]
struct Question {
    #[serde(flatten)]
    rules: NestingRules,
    /// (subclass, superclass), along every kind of link.
    class_links: Vec<(String, String)>,
    parent_class_ids: Vec<String>,
    child_class_ids: Vec<String>,
}

/// Why an item of the child's classes may not be under one of the parent's (a `Breach` as JSON; None: it may).
#[wasm_bindgen]
pub fn nesting_breach(question_json: &str) -> Result<Option<String>, JsValue> {
    let answer = || match breach_of(question_json)? {
        Some(breach) => serde_json::to_string(&breach).map(Some),
        None => Ok(None),
    };
    answer().map_err(|error| JsValue::from_str(&error.to_string()))
}

fn breach_of(question_json: &str) -> serde_json::Result<Option<Breach>> {
    let Question { rules, class_links, parent_class_ids, child_class_ids } = serde_json::from_str(question_json)?;
    Ok(rules.breach(&ClassTree::new(class_links), &parent_class_ids, &child_class_ids))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_app_gets_the_rule_broken_and_what_it_allows() {
        let ask = |child: &str| {
            let question = json!({
                "sub_items": { "milestone": ["task"] }, "parents": {}, "class_links": [["bug", "task"]],
                "parent_class_ids": ["milestone"], "child_class_ids": [child],
            });
            breach_of(&question.to_string()).unwrap().map(|breach| serde_json::to_value(breach).unwrap())
        };
        assert_eq!(ask("bug"), None);
        assert_eq!(ask("note"), Some(json!({ "field": "allow_sub_items_class_ids", "of_class_ids": ["milestone"], "allowed_class_ids": ["task"] })));
        assert!(breach_of("{}").is_err(), "a question that cannot be read is no yes");
    }
}
