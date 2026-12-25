//! Web search and the readable text of a page, for the AI fill (structable/services/aiFill): its model runs in the
//! browser (a local Ollama), which may not read other sites (CORS), so the server searches and reads for it.
//! Only public addresses are fetched (url_preview::fetch_public: never this machine or its network).

use std::time::Instant;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::Json;
use reqwest::Url;
use scraper::{Html, Node, Selector};
use serde::{Deserialize, Serialize};
use sync_model::access::AccessLevel;

use crate::app_state::AppState;
use crate::error::{ApiError, ApiResult};
use crate::url_preview::{fetch_public, FetchError};

const DEFAULT_RESULTS: usize = 5;
const MAX_RESULTS: usize = 10;
const MAX_QUERY_CHARS: usize = 300;
const DEFAULT_PAGE_CHARS: usize = 6_000;
const MAX_PAGE_CHARS: usize = 30_000;
/// Pages are read up to this much (the text wanted is near the top; the rest is scripts and footers).
const MAX_PAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_SNIPPET_CHARS: usize = 400;

/// Elements whose text is no part of what a page says (code, menus, forms).
const SKIPPED: &[&str] = &[
    "script", "style", "noscript", "template", "svg", "canvas", "iframe", "nav", "footer", "header", "aside", "form",
    "button", "select", "option", "head",
];
/// Elements that start a new line of text.
const BLOCKS: &[&str] = &[
    "p", "div", "section", "article", "main", "li", "ul", "ol", "dl", "dt", "dd", "tr", "table", "h1", "h2", "h3", "h4",
    "h5", "h6", "br", "blockquote", "pre", "figure", "figcaption", "details", "summary",
];

#[derive(Debug, Deserialize)]
pub struct SearchParams {
    pub q: String,
    pub limit: Option<usize>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Debug, Serialize)]
pub struct SearchAnswer {
    /// Who answered: "duckduckgo", or "wikipedia" when DuckDuckGo found nothing or did not answer.
    pub engine: &'static str,
    pub results: Vec<SearchResult>,
}

#[derive(Debug, Deserialize)]
pub struct PageParams {
    pub url: String,
    pub max_chars: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct PageText {
    /// The address after redirects.
    pub url: String,
    pub title: Option<String>,
    pub text: String,
    /// The page says more than `text` (cut at `max_chars`).
    pub truncated: bool,
}

/// `GET /web-search?q=…&limit=…`: the first results of a web search (DuckDuckGo; Wikipedia when it fails), for who
/// may edit something.
pub async fn search(State(state): State<AppState>, Query(params): Query<SearchParams>) -> ApiResult<Json<SearchAnswer>> {
    state.needs_somewhere(AccessLevel::Edit).await?;
    let started = Instant::now();
    let query: String = params.q.trim().chars().take(MAX_QUERY_CHARS).collect();
    if query.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "nothing to search for"));
    }
    let limit = params.limit.unwrap_or(DEFAULT_RESULTS).clamp(1, MAX_RESULTS);
    let answer = find(&query, limit).await?;
    tracing::info!("web search: {} results from {} in {:?}", answer.results.len(), answer.engine, started.elapsed());
    Ok(Json(answer))
}

/// The first results DuckDuckGo has; those of Wikipedia when it has none, or does not answer.
pub async fn find(query: &str, limit: usize) -> Result<SearchAnswer, FetchError> {
    match duckduckgo(query, limit).await {
        Ok(results) if !results.is_empty() => return Ok(SearchAnswer { engine: "duckduckgo", results }),
        Ok(_) => {}
        Err((status, _)) => tracing::warn!("web search: DuckDuckGo failed ({status}), so Wikipedia is asked"),
    }
    Ok(SearchAnswer { engine: "wikipedia", results: wikipedia(query, limit).await? })
}

/// `GET /page-text?url=…&max_chars=…`: what a page says, as plain text (its menus, scripts and forms left out), for who
/// may edit something.
pub async fn page_text(State(state): State<AppState>, Query(params): Query<PageParams>) -> ApiResult<Json<PageText>> {
    state.needs_somewhere(AccessLevel::Edit).await?;
    let started = Instant::now();
    let max_chars = params.max_chars.unwrap_or(DEFAULT_PAGE_CHARS).clamp(200, MAX_PAGE_CHARS);
    let page = read_page(&params.url, max_chars).await?;
    tracing::info!("page text: {} chars in {:?}", page.text.chars().count(), started.elapsed());
    Ok(Json(page))
}

async fn read_page(address: &str, max_chars: usize) -> Result<PageText, FetchError> {
    let (url, response) = fetch_public(address, "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8").await?;
    let kind = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("text/html")
        .to_ascii_lowercase();
    let is_html = kind.contains("html");
    if !is_html && !kind.starts_with("text/") && !kind.contains("json") {
        return Err((StatusCode::UNPROCESSABLE_ENTITY, format!("{url} is {kind}, not a page of text")));
    }
    let body = read_limited(response).await?;
    let (title, text) = if is_html { text_of_html(&body) } else { (None, lines_of(&body)) };
    let (text, truncated) = cut(&text, max_chars);
    Ok(PageText { url: url.to_string(), title, text, truncated })
}

async fn read_limited(mut response: reqwest::Response) -> Result<String, FetchError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| (StatusCode::BAD_GATEWAY, format!("reading the page: {e}")))? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() >= MAX_PAGE_BYTES {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

async fn duckduckgo(query: &str, limit: usize) -> Result<Vec<SearchResult>, FetchError> {
    let mut url = Url::parse("https://html.duckduckgo.com/html/").expect("a valid address");
    url.query_pairs_mut().append_pair("q", query);
    let (_, response) = fetch_public(url.as_str(), "text/html").await?;
    Ok(duckduckgo_results(&read_limited(response).await?, limit))
}

/// The results on DuckDuckGo's HTML page (ads left out), with their real addresses (not DuckDuckGo's redirects).
pub fn duckduckgo_results(html: &str, limit: usize) -> Vec<SearchResult> {
    let document = Html::parse_document(html);
    let result = Selector::parse("div.result").expect("a valid selector");
    let link = Selector::parse("a.result__a").expect("a valid selector");
    let snippet = Selector::parse(".result__snippet").expect("a valid selector");
    document
        .select(&result)
        .filter(|block| !block.value().classes().any(|class| class == "result--ad"))
        .filter_map(|block| {
            let anchor = block.select(&link).next()?;
            let url = result_address(anchor.value().attr("href")?)?;
            let title = words(&anchor.text().collect::<String>());
            let snippet = block.select(&snippet).next().map(|element| words(&element.text().collect::<String>())).unwrap_or_default();
            (!title.is_empty()).then(|| SearchResult { title, url, snippet: cut(&snippet, MAX_SNIPPET_CHARS).0 })
        })
        .take(limit)
        .collect()
}

/// A result's address: DuckDuckGo links through `//duckduckgo.com/l/?uddg=<address>`; only http(s) ones are kept.
fn result_address(href: &str) -> Option<String> {
    let absolute = if href.starts_with("//") { format!("https:{href}") } else { href.to_string() };
    let url = Url::parse(&absolute).ok()?;
    let target = url
        .query_pairs()
        .find(|(key, _)| key == "uddg")
        .and_then(|(_, value)| Url::parse(&value).ok())
        .unwrap_or(url);
    matches!(target.scheme(), "http" | "https").then(|| target.to_string())
}

async fn wikipedia(query: &str, limit: usize) -> Result<Vec<SearchResult>, FetchError> {
    let mut url = Url::parse("https://en.wikipedia.org/w/api.php").expect("a valid address");
    url.query_pairs_mut()
        .append_pair("action", "query")
        .append_pair("list", "search")
        .append_pair("format", "json")
        .append_pair("utf8", "1")
        .append_pair("srlimit", &limit.to_string())
        .append_pair("srsearch", query);
    let (_, response) = fetch_public(url.as_str(), "application/json").await?;
    let body: serde_json::Value = serde_json::from_str(&read_limited(response).await?)
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("Wikipedia answered something unreadable: {e}")))?;
    Ok(wikipedia_results(&body))
}

/// The results of Wikipedia's search API (their snippets are HTML).
pub fn wikipedia_results(body: &serde_json::Value) -> Vec<SearchResult> {
    let found = body.pointer("/query/search").and_then(|value| value.as_array()).cloned().unwrap_or_default();
    found
        .iter()
        .filter_map(|item| {
            let title = item.get("title")?.as_str()?.to_string();
            let mut url = Url::parse("https://en.wikipedia.org/wiki/").expect("a valid address");
            url.path_segments_mut().ok()?.pop().push(&title.replace(' ', "_"));
            let snippet_html = item.get("snippet").and_then(|value| value.as_str()).unwrap_or_default();
            let snippet = words(&Html::parse_fragment(snippet_html).root_element().text().collect::<String>());
            Some(SearchResult { title, url: url.to_string(), snippet })
        })
        .collect()
}

/// A page's title and its text: of its `<main>` (or `<article>`, else `<body>`), one line per paragraph, item, row…
pub fn text_of_html(html: &str) -> (Option<String>, String) {
    let document = Html::parse_document(html);
    let title = Selector::parse("title")
        .ok()
        .and_then(|selector| document.select(&selector).next())
        .map(|element| words(&element.text().collect::<String>()))
        .filter(|title| !title.is_empty());
    let root = ["main", "article", "[role=main]", "body"]
        .iter()
        .filter_map(|query| Selector::parse(query).ok())
        .find_map(|selector| document.select(&selector).next())
        .unwrap_or_else(|| document.root_element());
    let mut text = String::new();
    for node in root.descendants() {
        match node.value() {
            Node::Element(element) if BLOCKS.contains(&element.name()) => text.push('\n'),
            Node::Text(content) => {
                let hidden = node
                    .ancestors()
                    .any(|ancestor| ancestor.value().as_element().is_some_and(|element| SKIPPED.contains(&element.name())));
                if !hidden {
                    text.push_str(content);
                    // Cells and inline elements next to each other still read apart.
                    text.push(' ');
                }
            }
            _ => {}
        }
    }
    (title, lines_of(&text))
}

/// Text with its spaces collapsed, one non-empty line per line.
fn lines_of(text: &str) -> String {
    text.lines().map(words).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
}

fn words(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// At most `max_chars` characters (with "…" when cut), and whether it was cut.
fn cut(text: &str, max_chars: usize) -> (String, bool) {
    if text.chars().count() <= max_chars {
        return (text.to_string(), false);
    }
    (format!("{}…", text.chars().take(max_chars).collect::<String>()), true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RESULTS: &str = r#"<html><body>
      <div class="result results_links results_links_deep result--ad"><h2 class="result__title">
        <a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Buy now</a></h2></div>
      <div class="result results_links results_links_deep web-result "><div class="links_main links_deep result__body">
        <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Ftokio%2Drs%2Ftokio&amp;rut=27">GitHub - tokio-rs/tokio: A runtime for writing reliable asynchronous ...</a></h2>
        <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Ftokio%2Drs%2Ftokio"><b>Tokio</b> is an event-driven,
          non-blocking I/O platform</a></div></div>
      <div class="result results_links web-result"><h2 class="result__title">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=javascript%3Aalert(1)">Not a page</a></h2></div>
      <div class="result results_links web-result"><h2 class="result__title">
        <a class="result__a" href="https://tokio.rs/">Tokio - An asynchronous Rust runtime</a></h2></div>
    </body></html>"#;

    #[test]
    fn reads_duckduckgo_results_with_their_real_addresses_and_no_ads() {
        let results = duckduckgo_results(RESULTS, 5);
        assert_eq!(
            results,
            vec![
                SearchResult {
                    title: "GitHub - tokio-rs/tokio: A runtime for writing reliable asynchronous ...".into(),
                    url: "https://github.com/tokio-rs/tokio".into(),
                    snippet: "Tokio is an event-driven, non-blocking I/O platform".into(),
                },
                SearchResult { title: "Tokio - An asynchronous Rust runtime".into(), url: "https://tokio.rs/".into(), snippet: String::new() },
            ]
        );
        assert_eq!(duckduckgo_results(RESULTS, 1).len(), 1);
    }

    #[test]
    fn reads_wikipedia_results() {
        let body = serde_json::json!({ "query": { "search": [
            { "title": "Tokio (software)", "snippet": "<span class=\"searchmatch\">Tokio</span> is a runtime" }
        ] } });
        assert_eq!(
            wikipedia_results(&body),
            vec![SearchResult {
                title: "Tokio (software)".into(),
                url: "https://en.wikipedia.org/wiki/Tokio_(software)".into(),
                snippet: "Tokio is a runtime".into(),
            }]
        );
        assert!(wikipedia_results(&serde_json::json!({})).is_empty());
    }

    #[test]
    fn a_page_reads_as_its_main_text_line_by_line() {
        let html = r#"<html><head><title> Tokio  docs </title><style>p { color: red }</style></head><body>
          <nav><a href="/">Home</a> <a href="/blog">Blog</a></nav>
          <main><h1>Tokio</h1><p>A runtime for   writing <b>reliable</b> apps.</p><script>var x = 1;</script>
            <table><tr><td>Stars</td><td>28k</td></tr></table><ul><li>Fast</li><li>Reliable</li></ul></main>
          <footer>© 2026</footer></body></html>"#;
        let (title, text) = text_of_html(html);
        assert_eq!(title.as_deref(), Some("Tokio docs"));
        assert_eq!(text, "Tokio\nA runtime for writing reliable apps.\nStars 28k\nFast\nReliable");
    }

    #[test]
    fn without_main_the_body_is_read_without_its_menus() {
        let (title, text) = text_of_html("<body><header>Menu</header><div>One</div><div>Two</div><form>Search</form></body>");
        assert_eq!(title, None);
        assert_eq!(text, "One\nTwo");
    }

    #[test]
    fn cuts_long_text() {
        assert_eq!(cut("abcdef", 3), ("abc…".to_string(), true));
        assert_eq!(cut("abc", 3), ("abc".to_string(), false));
    }
}
