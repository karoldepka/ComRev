//! What a divergence report says about each object: its full name and every property, so a reader of the log
//! knows which object it is and what each store holds without looking it up.

use serde_json::Value;

/// Fields that name an object, most telling first.
const NAME_FIELDS: &[&str] = &["full_name", "short_name", "name", "label", "title"];

/// The object's name, if it has one.
pub(super) fn item_name(item: &Value) -> Option<&str> {
    NAME_FIELDS
        .iter()
        .find_map(|field| item.get(*field).and_then(Value::as_str).filter(|name| !name.trim().is_empty()))
}

/// `"Full Name" (key)`; the key alone when the object has no name.
pub(super) fn item_label(item: &Value, key: &str) -> String {
    match item_name(item) {
        Some(name) => format!("\"{name}\" ({key})"),
        None => key.to_owned(),
    }
}

/// One line per object: its label and all its properties.
pub(super) fn item_details(items: &[(String, Value)]) -> String {
    items.iter().map(|(key, item)| format!("\n  - {}: {item}", item_label(item, key))).collect()
}

/// One line per object two stores hold differently: its label and each store's copy with all its properties.
pub(super) fn item_pair_details(store_a: &str, store_b: &str, pairs: &[(String, &Value, &Value)]) -> String {
    pairs
        .iter()
        .map(|(key, a, b)| format!("\n  - {}:\n      store[{store_a}]: {a}\n      store[{store_b}]: {b}", item_label(a, key)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn labels_name_the_object_and_details_carry_every_property() {
        let row = json!({ "id": "r1", "full_name": "Ok", "stars": 5 });
        assert_eq!(item_label(&row, "r1"), "\"Ok\" (r1)");
        assert_eq!(item_label(&json!({ "column_id": "examples" }), "examples"), "examples");
        assert_eq!(item_label(&json!({ "full_name": " ", "name": "Fallback" }), "k"), "\"Fallback\" (k)");
        let details = item_details(&[("r1".into(), row)]);
        assert!(details.contains("\"Ok\" (r1)") && details.contains("\"stars\":5"), "{details}");
    }
}
