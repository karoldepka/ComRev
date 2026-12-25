//! The model that is asked, and what it answers.

use std::time::Duration;

use anyhow::{Context, Result};
use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::{json, Value};

use super::FillRequest;
use crate::error::{ApiError, ApiResult};
use crate::url_preview::{client_for_public_host, parse_public_url};

const USUAL_ADDRESS: &str = "http://localhost:11434";
/// For one answer, loading the model included.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(10 * 60);

pub struct Model {
    http: reqwest::Client,
    /// Of the Ollama it runs in.
    address: String,
    name: String,
}

impl Model {
    pub async fn asked_for(request: &FillRequest) -> ApiResult<Self> {
        let name = request.ollama_model.trim().to_string();
        if name.is_empty() {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "ollama_model is required"));
        }
        let own = std::env::var("OLLAMA_URL").ok().filter(|address| !address.is_empty()).unwrap_or_else(|| USUAL_ADDRESS.to_string());
        let own = own.trim_end_matches('/').to_string();
        let other = request.ollama_base_url.as_deref().map(|address| address.trim().trim_end_matches('/'));
        let Some(other) = other.filter(|address| !address.is_empty() && *address != own) else {
            let http = reqwest::Client::builder().timeout(ANSWER_TIMEOUT).build().context("a client for the model")?;
            return Ok(Self { http, address: own, name });
        };
        // It may name anything this server can reach: only what everyone can reach is asked.
        let http = client_for_public_host(&parse_public_url(other)?, ANSWER_TIMEOUT).await?;
        Ok(Self { http, address: other.to_string(), name })
    }

    pub async fn answer(&self, task: &str, question: &str) -> Result<String> {
        let messages = json!([{ "role": "system", "content": task }, { "role": "user", "content": question }]);
        let request = json!({ "model": self.name, "stream": false, "messages": messages });
        let response = self.http.post(format!("{}/v1/chat/completions", self.address)).json(&request).send().await?;
        let status = response.status();
        if !status.is_success() {
            anyhow::bail!("the model answered {status}: {}", response.text().await.unwrap_or_default());
        }
        let answer: Value = response.json().await?;
        let words = answer["choices"][0]["message"]["content"].as_str();
        words.map(str::to_string).context("the model answered nothing")
    }
}

/// The classes a model names for a row.
#[derive(Debug, Default, PartialEq, Deserialize)]
pub struct NamedClasses {
    /// Ids of classes there are.
    #[serde(default, deserialize_with = "texts")]
    pub assign_existing: Vec<String>,
    /// Names of classes to make.
    #[serde(default, deserialize_with = "texts")]
    pub create_new: Vec<String>,
}

impl NamedClasses {
    /// From its answer, which should be JSON (and often has a Markdown fence around it).
    pub fn read(answer: &str) -> Result<Self> {
        let json = answer.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
        serde_json::from_str(json).with_context(|| format!("the model's answer is not what was asked for: {answer}"))
    }
}

/// A list of texts. Small models also write it as one text ("[a, b]").
fn texts<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    let list = |items: Vec<Value>| items.iter().filter_map(text_of).collect();
    Ok(match Value::deserialize(deserializer)? {
        Value::Array(items) => list(items),
        Value::String(text) => {
            let inner = text.trim().trim_start_matches('[').trim_end_matches(']');
            match serde_json::from_str(&format!("[{inner}]")) {
                Ok(items) => list(items),
                Err(_) => inner.split(',').map(|item| item.trim().to_string()).filter(|item| !item.is_empty()).collect(),
            }
        }
        _ => Vec::new(),
    })
}

fn text_of(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(answer: &str) -> (Vec<String>, Vec<String>) {
        let NamedClasses { assign_existing, create_new } = NamedClasses::read(answer).unwrap();
        (assign_existing, create_new)
    }

    #[test]
    fn the_answers_of_small_models_can_be_read() {
        let list = |texts: &[&str]| texts.iter().map(|text| text.to_string()).collect::<Vec<_>>();
        assert_eq!(named(r#"{"assign_existing":["a",7],"create_new":["Tool"]}"#), (list(&["a", "7"]), list(&["Tool"])));
        assert_eq!(named("```json\n{\"assign_existing\":\"[a, b]\",\"create_new\":null}\n```"), (list(&["a", "b"]), list(&[])));
        assert_eq!(named(r#"{"assign_existing":"[\"a\",\"b\"]"}"#), (list(&["a", "b"]), list(&[])));
        assert_eq!(named(r#"{"assign_existing":""}"#), (list(&[]), list(&[])));
        assert!(NamedClasses::read("I think it is a tool.").is_err());
    }
}
