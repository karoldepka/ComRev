//! What a web page is (its title, description and picture), for the preview shown where its address is pasted
//! into a cell. The browser cannot read other sites (CORS), so the server fetches the page and reads its
//! Open Graph / Twitter / HTML tags. Only public addresses are fetched (never this machine or its network).

use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, Instant};

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::Json;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use sync_model::access::AccessLevel;

use crate::app_state::AppState;
use crate::error::ApiResult;

const FETCH_TIMEOUT: Duration = Duration::from_secs(8);
/// Most pages end their `<head>` (where the tags are) early and reading stops there; some put megabytes of
/// scripts before their tags (YouTube: ~900 KB), so up to this much is read.
const MAX_HTML_BYTES: usize = 3 * 1024 * 1024;
const HEAD_END: &[u8] = b"</head>";
const MAX_REDIRECTS: usize = 5;
const MAX_TEXT_CHARS: usize = 300;

#[derive(Debug, Deserialize)]
pub struct PreviewParams {
    pub url: String,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct UrlPreview {
    /// The address after redirects.
    pub url: String,
    pub title: Option<String>,
    pub description: Option<String>,
    /// Absolute address of the page's picture.
    pub image: Option<String>,
    pub site_name: Option<String>,
}

/// Why something could not be fetched: the status to answer with, and the reason in words.
pub type FetchError = (StatusCode, String);

/// `GET /url-preview?url=…`: for everyone who has something of the app to look at.
pub async fn get(State(state): State<AppState>, Query(params): Query<PreviewParams>) -> ApiResult<Json<UrlPreview>> {
    state.needs_somewhere(AccessLevel::View).await?;
    let started = Instant::now();
    let preview = fetch_preview(&params.url).await?;
    tracing::info!("url preview in {:?}", started.elapsed());
    Ok(Json(preview))
}

async fn fetch_preview(address: &str) -> Result<UrlPreview, FetchError> {
    let (url, response) = fetch_public(address, "text/html,application/xhtml+xml").await?;
    let is_html = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map_or(true, |kind| kind.contains("html"));
    if !is_html {
        return Ok(UrlPreview { url: url.to_string(), ..Default::default() });
    }
    let html = read_limited(response).await?;
    Ok(preview_of_html(&html, &url))
}

/// GETs a public address (following redirects, each checked to be public): the final address and its answer.
/// The site's own refusal (4xx) is UNPROCESSABLE_ENTITY (asking again will not help); a failure on the way is
/// BAD_GATEWAY (it may work later).
pub async fn fetch_public(address: &str, accept: &str) -> Result<(Url, reqwest::Response), FetchError> {
    let mut url = parse_public_url(address)?;
    for _ in 0..=MAX_REDIRECTS {
        let response = client_for_public_host(&url, FETCH_TIMEOUT)
            .await?
            .get(url.clone())
            .header(reqwest::header::ACCEPT, accept)
            .send()
            .await
            .map_err(|e| (StatusCode::BAD_GATEWAY, format!("could not fetch {url}: {e}")))?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| (StatusCode::BAD_GATEWAY, format!("{url} redirects nowhere")))?;
            url = url.join(location).map_err(|e| (StatusCode::BAD_GATEWAY, format!("bad redirect from {url}: {e}")))?;
            continue;
        }
        if response.status().is_client_error() {
            return Err((StatusCode::UNPROCESSABLE_ENTITY, format!("{url} answered {}", response.status())));
        }
        if !response.status().is_success() {
            return Err((StatusCode::BAD_GATEWAY, format!("{url} answered {}", response.status())));
        }
        return Ok((url, response));
    }
    Err((StatusCode::BAD_GATEWAY, format!("too many redirects from {address}")))
}

/// The page up to the end of its `<head>` (at most MAX_HTML_BYTES).
async fn read_limited(mut response: reqwest::Response) -> Result<String, FetchError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| (StatusCode::BAD_GATEWAY, format!("reading the page: {e}")))? {
        // Look for the end of the head in the new bytes (and the few before them, in case it was split).
        let search_from = bytes.len().saturating_sub(HEAD_END.len());
        bytes.extend_from_slice(&chunk);
        if contains(&bytes[search_from..], HEAD_END) || bytes.len() >= MAX_HTML_BYTES {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|window| window.eq_ignore_ascii_case(needle))
}

pub fn parse_public_url(address: &str) -> Result<Url, FetchError> {
    let url = Url::parse(address.trim()).map_err(|e| (StatusCode::BAD_REQUEST, format!("not a web address: {e}")))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err((StatusCode::BAD_REQUEST, format!("only http(s) addresses are fetched, not {}", url.scheme())));
    }
    Ok(url)
}

/// A client for `url`'s host that connects only to the addresses checked here: looked up again on connecting, the
/// host could by then name an internal one (DNS rebinding).
pub async fn client_for_public_host(url: &Url, timeout: Duration) -> Result<reqwest::Client, FetchError> {
    let addresses = public_addresses(url).await?;
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .resolve_to_addrs(url.host_str().unwrap_or_default(), &addresses)
        .timeout(timeout)
        .user_agent("Mozilla/5.0 (compatible; StructableLinkPreview/1.0)")
        .build()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("http client: {e}")))
}

/// The host's addresses. Refuses ones on this machine or a private network (so the preview cannot reach internal
/// services).
async fn public_addresses(url: &Url) -> Result<Vec<SocketAddr>, FetchError> {
    let host = url.host_str().ok_or_else(|| (StatusCode::BAD_REQUEST, "address without a host".to_string()))?;
    let port = url.port_or_known_default().unwrap_or(80);
    let addresses: Vec<SocketAddr> = tokio::net::lookup_host((host.trim_matches(['[', ']']), port))
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("unknown host {host}: {e}")))?
        .collect();
    if addresses.iter().any(|address| !is_public(address.ip())) {
        return Err((StatusCode::FORBIDDEN, format!("{host} is not a public address")));
    }
    Ok(addresses)
}

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_documentation()
                || a == 0
                || (a == 100 && (64..128).contains(&b)) // carrier-grade NAT
                || a >= 224)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public(IpAddr::V4(v4));
            }
            let first = v6.segments()[0];
            !(v6.is_loopback() || v6.is_unspecified() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80 || (first & 0xff00) == 0xff00)
        }
    }
}

/// The preview a page describes in its `<head>`: Open Graph first, then Twitter cards, then plain HTML.
pub fn preview_of_html(html: &str, page_url: &Url) -> UrlPreview {
    let head = &html[..head_end(html)];
    let metas = meta_tags(head);
    let meta = |keys: &[&str]| {
        keys.iter()
            .find_map(|key| metas.iter().find(|(name, _)| name.eq_ignore_ascii_case(key)).map(|(_, content)| content.clone()))
            .filter(|content| !content.trim().is_empty())
    };
    let title = meta(&["og:title", "twitter:title"]).or_else(|| title_tag(head));
    let image = meta(&["og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src"])
        .and_then(|image| page_url.join(image.trim()).ok())
        .filter(|image| matches!(image.scheme(), "http" | "https"))
        .map(|image| image.to_string());
    UrlPreview {
        url: page_url.to_string(),
        title: title.map(|text| clean_text(&text)),
        description: meta(&["og:description", "twitter:description", "description"]).map(|text| clean_text(&text)),
        image,
        site_name: meta(&["og:site_name"]).map(|text| clean_text(&text)),
    }
}

/// Where the `<head>` ends (or the whole text when there is no `</head>`).
fn head_end(html: &str) -> usize {
    let lower = html.to_ascii_lowercase();
    lower.find("</head").or_else(|| lower.find("<body")).unwrap_or(html.len())
}

/// Each `<meta>` tag's name (`property` or `name`) and `content`.
fn meta_tags(head: &str) -> Vec<(String, String)> {
    let lower = head.to_ascii_lowercase();
    let mut tags = Vec::new();
    let mut from = 0;
    while let Some(start) = lower[from..].find("<meta").map(|at| at + from) {
        let end = lower[start..].find('>').map_or(head.len(), |at| at + start);
        let attributes = tag_attributes(&head[start + 5..end]);
        let value = |key: &str| attributes.iter().find(|(name, _)| name == key).map(|(_, value)| value.clone());
        if let (Some(name), Some(content)) = (value("property").or_else(|| value("name")), value("content")) {
            tags.push((name, content));
        }
        from = end;
    }
    tags
}

/// `key="value"` pairs of a tag (keys lower case; quotes optional).
fn tag_attributes(text: &str) -> Vec<(String, String)> {
    let mut attributes = Vec::new();
    let mut rest = text.trim_start();
    while !rest.is_empty() {
        let key_end = rest.find(|c: char| c == '=' || c.is_whitespace() || c == '/').unwrap_or(rest.len());
        let key = rest[..key_end].to_ascii_lowercase();
        rest = rest[key_end..].trim_start();
        if let Some(after_equals) = rest.strip_prefix('=') {
            let after_equals = after_equals.trim_start();
            let (value, remaining) = match after_equals.chars().next() {
                Some(quote @ ('"' | '\'')) => {
                    let inner = &after_equals[1..];
                    let close = inner.find(quote).unwrap_or(inner.len());
                    (&inner[..close], inner.get(close + 1..).unwrap_or(""))
                }
                _ => {
                    let close = after_equals.find(char::is_whitespace).unwrap_or(after_equals.len());
                    (&after_equals[..close], &after_equals[close..])
                }
            };
            attributes.push((key, decode_entities(value)));
            rest = remaining.trim_start();
        } else {
            rest = rest.trim_start_matches('/').trim_start();
            if key.is_empty() {
                break;
            }
        }
    }
    attributes
}

fn title_tag(head: &str) -> Option<String> {
    let lower = head.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let open_end = lower[start..].find('>')? + start + 1;
    let close = lower[open_end..].find("</title")? + open_end;
    Some(decode_entities(&head[open_end..close])).filter(|title| !title.trim().is_empty())
}

/// One line, at most `MAX_TEXT_CHARS` characters.
fn clean_text(text: &str) -> String {
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.chars().count() <= MAX_TEXT_CHARS {
        return words;
    }
    format!("{}…", words.chars().take(MAX_TEXT_CHARS).collect::<String>())
}

fn decode_entities(text: &str) -> String {
    let mut decoded = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        decoded.push_str(&rest[..at]);
        rest = &rest[at..];
        let Some(end) = rest.find(';').filter(|&end| end <= 12) else {
            decoded.push('&');
            rest = &rest[1..];
            continue;
        };
        let entity = &rest[1..end];
        let character = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            _ => entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
                .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                .or_else(|| entity.strip_prefix('#').and_then(|decimal| decimal.parse().ok()))
                .and_then(char::from_u32),
        };
        match character {
            Some(character) => {
                decoded.push(character);
                rest = &rest[end + 1..];
            }
            None => {
                decoded.push('&');
                rest = &rest[1..];
            }
        }
    }
    decoded.push_str(rest);
    decoded
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_open_graph_then_falls_back_to_the_title_tag() {
        let page = Url::parse("https://example.com/a/b").unwrap();
        let html = r#"<html><head><title>Plain &amp; simple</title>
            <meta property="og:image" content="/img/card.png">
            <meta name='description' content='A  page
              about things'>
            </head><body><meta property="og:title" content="not in head"></body></html>"#;
        let preview = preview_of_html(html, &page);
        assert_eq!(preview.title.as_deref(), Some("Plain & simple"));
        assert_eq!(preview.image.as_deref(), Some("https://example.com/img/card.png"));
        assert_eq!(preview.description.as_deref(), Some("A page about things"));

        let og = r#"<head><meta content="OG title &#8211; x" property="og:title"/><title>Other</title></head>"#;
        assert_eq!(preview_of_html(og, &page).title.as_deref(), Some("OG title – x"));
    }

    #[test]
    fn private_addresses_are_not_public() {
        for private in ["127.0.0.1", "10.1.2.3", "192.168.0.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "::ffff:127.0.0.1"] {
            assert!(!is_public(private.parse().unwrap()), "{private}");
        }
        assert!(is_public("93.184.216.34".parse().unwrap()));
    }
}
