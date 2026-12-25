//! Files of cells: taken in, fetched from the web, and served. The app makes up their ids, so sending one again changes
//! nothing.

use std::time::Instant;

use axum::body::Bytes;
use axum::extract::{FromRequest, Path, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use serde::Deserialize;
use sync_model::access::AccessLevel;

use crate::app_state::AppState;
use crate::error::{ApiError, ApiResult};
use crate::file::{FileRef, StoredFile, MAX_FILE_BYTES};
use crate::url_preview::fetch_public;

const NO_KNOWN_KIND: &str = "application/octet-stream";

fn check_id(id: &str) -> ApiResult<()> {
    let is_plain = !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if is_plain { Ok(()) } else { Err(ApiError::new(StatusCode::BAD_REQUEST, format!("invalid file id '{id}'"))) }
}

/// A new file's id is its address, and the address is the only key (docs/auth.md §4): it must be one nobody can
/// guess. The app makes them up as nanoids of 21 letters and digits (structable/utils/ids.ts), imports included;
/// anything shorter or plainer is refused here, so no file is ever stored at a guessable address. Reading keeps
/// the plainer check above: files stored before this keep their addresses.
fn check_new_id(id: &str) -> ApiResult<()> {
    let is_unguessable = (21..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if is_unguessable {
        Ok(())
    } else {
        Err(ApiError::new(StatusCode::BAD_REQUEST, "a new file needs an unguessable id: at least 21 letters, digits, _ or -"))
    }
}

fn header_text<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

/// `PUT /files/:id`: the content as it is; `Content-Type` is its kind, `X-File-Name` its name (percent-encoded).
pub async fn put(State(state): State<AppState>, Path(id): Path<String>, request: Request) -> ApiResult<(StatusCode, Json<FileRef>)> {
    check_new_id(&id)?;
    // Before the content is taken in.
    state.needs_somewhere(AccessLevel::Comment).await?;
    let name = header_text(request.headers(), "x-file-name").map(|name| percent_decode_str(name).decode_utf8_lossy().into_owned());
    let mime_type = header_text(request.headers(), header::CONTENT_TYPE.as_str()).unwrap_or(NO_KNOWN_KIND).to_string();
    let content = Bytes::from_request(request, &state).await.map_err(|error| ApiError::new(error.status(), error.body_text()))?;
    let name = name.filter(|name| !name.trim().is_empty()).unwrap_or_else(|| id.clone());
    store(&state, StoredFile { id, name, mime_type, content: content.to_vec() }).await
}

#[derive(Debug, Deserialize)]
pub struct FromUrl {
    /// A public web address (a picture copied from a web page comes as its address).
    url: String,
    name: Option<String>,
}

/// `PUT /files/:id/from-url`: the server fetches a picture and keeps it like one sent (the browser can't read those of
/// most sites: CORS).
pub async fn put_from_url(State(state): State<AppState>, Path(id): Path<String>, Json(source): Json<FromUrl>) -> ApiResult<(StatusCode, Json<FileRef>)> {
    check_new_id(&id)?;
    state.needs_somewhere(AccessLevel::Comment).await?;
    let started = Instant::now();
    let (url, response) = fetch_public(&source.url, "image/*").await?;
    let mime_type = kind_of(response.headers());
    if !mime_type.starts_with("image/") {
        return Err(ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, format!("{url} is not an image ({mime_type})")));
    }
    let content = read_whole(response).await?;
    let last_of_address = url.path_segments().and_then(|mut parts| parts.next_back()).unwrap_or_default();
    let names = [source.name.as_deref().unwrap_or_default(), last_of_address, "image"];
    let name = names.into_iter().find(|name| !name.trim().is_empty()).unwrap_or_default().to_string();
    tracing::info!("picture fetched in {:?}", started.elapsed());
    store(&state, StoredFile { id, name, mime_type, content }).await
}

/// `image/png; charset=…` is an `image/png`.
fn kind_of(headers: &HeaderMap) -> String {
    header_text(headers, header::CONTENT_TYPE.as_str()).and_then(|kind| kind.split(';').next()).unwrap_or_default().trim().to_string()
}

async fn read_whole(mut response: reqwest::Response) -> ApiResult<Vec<u8>> {
    let mut content = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| ApiError::new(StatusCode::BAD_GATEWAY, format!("the file could not be read: {error}")))? {
        content.extend_from_slice(&chunk);
        if content.len() > MAX_FILE_BYTES {
            return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, format!("the file is larger than {MAX_FILE_BYTES} bytes")));
        }
    }
    Ok(content)
}

async fn store(state: &AppState, file: StoredFile) -> ApiResult<(StatusCode, Json<FileRef>)> {
    state.put_file(&file).await?;
    tracing::info!(file_id = %file.id, mime = %file.mime_type, bytes = file.content.len(), "file stored");
    Ok((StatusCode::CREATED, Json(FileRef::from(&file))))
}

/// `GET /files/:id`: shown in place, a part at a time when asked so (`Range`: sound and film can be wound).
pub async fn get(State(state): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult<Response> {
    check_id(&id)?;
    let file = state.file(&id).await?.ok_or_else(|| ApiError::not_found("file with this id"))?;
    let mut answer = headers_of(&file);
    let Some(range) = header_text(&headers, header::RANGE.as_str()) else {
        return Ok((StatusCode::OK, answer, file.content).into_response());
    };
    let length = file.content.len();
    let (status, range, content) = match parse_range(range, length) {
        Some((start, end)) => (StatusCode::PARTIAL_CONTENT, format!("bytes {start}-{end}/{length}"), file.content[start..=end].to_vec()),
        None => (StatusCode::RANGE_NOT_SATISFIABLE, format!("bytes */{length}"), Vec::new()),
    };
    answer.insert(header::CONTENT_RANGE, HeaderValue::from_str(&range).expect("it is made of digits"));
    Ok((status, answer, content).into_response())
}

fn headers_of(file: &StoredFile) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_str(&file.mime_type).unwrap_or(HeaderValue::from_static(NO_KNOWN_KIND)));
    headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    // What is under an id never changes.
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=31536000, immutable"));
    let disposition = format!("inline; filename*=UTF-8''{}", utf8_percent_encode(&file.name, NON_ALPHANUMERIC));
    headers.extend(HeaderValue::from_str(&disposition).map(|value| (header::CONTENT_DISPOSITION, value)));
    headers
}

/// The first and last byte asked for by `Range: bytes=…`, within `length`. None: there are no such bytes.
fn parse_range(range: &str, length: usize) -> Option<(usize, usize)> {
    let asked = range.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (start, end) = asked.split_once('-')?;
    let last = length.checked_sub(1)?;
    let (start, end) = match (start.trim(), end.trim()) {
        ("", from_the_end) => (length - from_the_end.parse::<usize>().ok()?.min(length), last),
        (start, "") => (start.parse().ok()?, last),
        (start, end) => (start.parse().ok()?, end.parse::<usize>().ok()?.min(last)),
    };
    (start <= end && end < length).then_some((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_common_ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=900-5000", 1000), Some((900, 999)));
    }

    #[test]
    fn rejects_unsatisfiable_ranges() {
        assert_eq!(parse_range("bytes=1000-", 1000), None);
        assert_eq!(parse_range("bytes=5-2", 1000), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
        assert_eq!(parse_range("bytes=0-1", 0), None);
    }

    #[test]
    fn a_file_is_served_with_its_name_and_kind_and_kept_by_the_browser() {
        let file = StoredFile { id: "f1".into(), name: "Zażółć.png".into(), mime_type: "image/png".into(), content: vec![1, 2, 3] };
        let headers = headers_of(&file);
        assert_eq!(headers[header::CONTENT_TYPE], "image/png");
        assert_eq!(headers[header::CONTENT_DISPOSITION], "inline; filename*=UTF-8''Za%C5%BC%C3%B3%C5%82%C4%87%2Epng");
        assert!(headers[header::CACHE_CONTROL].to_str().unwrap().contains("immutable"));
        assert_eq!(kind_of(&HeaderMap::from_iter([(header::CONTENT_TYPE, HeaderValue::from_static("image/png; charset=binary"))])), "image/png");
    }

    #[test]
    fn a_file_id_is_plain() {
        assert!(check_id("a-B_9").is_ok(), "one stored before, at a short address, is still read");
        for id in ["", "../x", "a b", &"x".repeat(65)] {
            assert!(check_id(id).is_err(), "{id}");
        }
    }

    #[test]
    fn a_new_file_needs_an_unguessable_id() {
        assert!(check_new_id("V1StGXR8_Z5jdHi6B-myT").is_ok(), "a nanoid of 21, as the app makes them");
        assert!(check_new_id(&"aB3".repeat(10)).is_ok());
        for id in ["f1", "a-B_9", &"x".repeat(20), &"x".repeat(65), "a b c d e f g h i j k"] {
            assert!(check_new_id(id).is_err(), "{id}");
        }
    }
}
