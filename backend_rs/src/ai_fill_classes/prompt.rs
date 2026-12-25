//! What the model is told.

use serde_json::Value;

use super::FillRequest;
use crate::row_class::RowClass;

/// Small models have little room: of a long text (a readme) they get the beginning.
const MAX_FIELD_CHARS: usize = 4_000;

/// What it is to do, with the classes there are by now.
pub fn task(classes: &[RowClass], request: &FillRequest) -> String {
    let known: Vec<String> = classes.iter().map(|class| format!("  - id={} name=\"{}\"", class.id, class.name)).collect();
    let known = if known.is_empty() { "(there are none yet)".to_string() } else { known.join("\n") };
    let new = match request.create_new_classes {
        true => "array of names for NEW classes, only when none of the existing ones fits. Keep them short and general; at most 2.",
        false => "always an empty array.",
    };
    let more = request.instructions.as_deref().filter(|words| !words.trim().is_empty()).map(|words| format!("\n\nAdditional instructions: {words}"));
    format!(
        "You sort the items of a table into classes. You are told what is known of one item, and name the classes it belongs to.\n\n\
         Existing classes:\n{known}\n\n\
         Respond ONLY with a valid JSON object (no markdown fences, no explanation) with these keys:\n\
         - \"assign_existing\": array of the ids of the existing classes it belongs to.\n\
         - \"create_new\": {new}\n\n\
         Rules:\n\
         - Prefer existing classes over new ones.\n\
         - Name only classes that clearly fit.{}",
        more.unwrap_or_default()
    )
}

/// What is known of a row: one line for each of `fields` that has something in it. None: nothing.
pub fn known_of(row: &Value, fields: &[String]) -> Option<String> {
    let lines: Vec<String> = fields.iter().filter_map(|field| Some(format!("  {field}: {}", words_of(&row[field.as_str()])?))).collect();
    (!lines.is_empty()).then(|| format!("What is known of the item:\n{}", lines.join("\n")))
}

fn words_of(value: &Value) -> Option<String> {
    let words = match value {
        Value::Null => return None,
        Value::String(text) => text.clone(),
        other => other.to_string(),
    };
    let words = words.trim();
    (!words.is_empty()).then(|| words.chars().take(MAX_FIELD_CHARS).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request(more: Value) -> FillRequest {
        let mut request = json!({ "ollama_model": "llama3.2" });
        request.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        serde_json::from_value(request).unwrap()
    }

    #[test]
    fn the_model_is_told_the_classes_there_are_and_whether_it_may_make_more() {
        let tool = RowClass { id: "c1".into(), table_id: "classes".into(), name: "Tool".into(), color: None };
        let told = task(&[tool], &request(json!({ "instructions": "Only by language." })));
        assert!(told.contains("id=c1 name=\"Tool\"") && told.contains("array of names for NEW classes") && told.ends_with("Only by language."));
        let told = task(&[], &request(json!({ "create_new_classes": false, "instructions": " " })));
        assert!(told.contains("(there are none yet)") && told.contains("always an empty array") && !told.contains("Additional instructions"));
    }

    #[test]
    fn of_a_row_it_is_told_what_is_filled_in() {
        let row = json!({ "full_name": "Milk", "topics": ["food"], "stars": 5, "url": "", "readme": "x".repeat(MAX_FIELD_CHARS + 1), "notes": null });
        let fields = ["full_name", "topics", "stars", "url", "notes", "missing"].map(str::to_string);
        assert_eq!(known_of(&row, &fields).unwrap(), "What is known of the item:\n  full_name: Milk\n  topics: [\"food\"]\n  stars: 5");
        assert_eq!(known_of(&row, &["url".to_string()]), None);
        assert_eq!(known_of(&row, &["readme".to_string()]).unwrap().matches('x').count(), MAX_FIELD_CHARS);
    }
}
