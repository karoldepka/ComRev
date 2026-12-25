//! What the web says of a row, for the model.

use anyhow::Result;
use serde_json::Value;

use super::FillRequest;
use crate::web_tools::{self, SearchResult};

const RESULTS: usize = 3;
const MOST_RESULTS: usize = 10;

pub struct WebSearch {
    http: reqwest::Client,
    /// None: a search that needs no key.
    brave_key: Option<String>,
    results: usize,
}

impl WebSearch {
    /// None: the web is not to be asked.
    pub fn asked_for(request: &FillRequest) -> Option<Self> {
        let sent = request.brave_api_key.clone().filter(|key| !key.trim().is_empty());
        let brave_key = sent.or_else(|| std::env::var("BRAVE_SEARCH_API_KEY").ok()).filter(|key| !key.is_empty());
        let results = request.web_search_result_count.unwrap_or(RESULTS).clamp(1, MOST_RESULTS);
        request.enable_web_search.then(|| Self { http: reqwest::Client::new(), brave_key, results })
    }

    /// What it finds, in words. Without an answer the model does without.
    pub async fn about(&self, name: &str) -> String {
        match self.results_for(name).await {
            Ok(results) if results.is_empty() => String::new(),
            Ok(results) => {
                let lines: Vec<String> = results.iter().map(|result| format!("  - {}: {} ({})", result.title, result.snippet, result.url)).collect();
                format!("\n\nFound on the web for \"{name}\":\n{}", lines.join("\n"))
            }
            Err(error) => {
                tracing::warn!("filling in classes: the web search failed, so the model does without: {error:#}");
                String::new()
            }
        }
    }

    async fn results_for(&self, name: &str) -> Result<Vec<SearchResult>> {
        let Some(key) = &self.brave_key else {
            let found = web_tools::find(name, self.results).await;
            return found.map(|answer| answer.results).map_err(|(status, reason)| anyhow::anyhow!("{status}: {reason}"));
        };
        // (https://api.search.brave.com/app/documentation/web-search/get-started)
        let response = self
            .http
            .get("https://api.search.brave.com/res/v1/web/search")
            .header("Accept", "application/json")
            .header("X-Subscription-Token", key)
            .query(&[("q", name), ("count", &self.results.to_string())])
            .send()
            .await?
            .error_for_status()?;
        Ok(brave_results(&response.json().await?, self.results))
    }
}

fn brave_results(answer: &Value, limit: usize) -> Vec<SearchResult> {
    let found = answer["web"]["results"].as_array().into_iter().flatten().take(limit);
    let text = |result: &Value, field: &str| result[field].as_str().unwrap_or_default().to_string();
    let read = found.map(|result| SearchResult { title: text(result, "title"), url: text(result, "url"), snippet: text(result, "description") });
    read.filter(|result| !result.title.is_empty()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_first_results_with_a_title_count() {
        let result = |title: &str| json!({ "title": title, "url": "https://example.com", "description": "What it is" });
        let answer = json!({ "web": { "results": [result("One"), result(""), result("Three"), result("Four")] } });
        let titles: Vec<String> = brave_results(&answer, 3).into_iter().map(|result| result.title).collect();
        assert_eq!(titles, ["One", "Three"]);
        assert!(brave_results(&json!({}), 3).is_empty());
    }
}
