//! What single databases refused while a request was served, though another one took it. A REST request is told by the
//! header `x-store-errors` of its answer (a JSON list of texts).

use std::sync::{Arc, Mutex, PoisonError};

use axum::extract::Request;
use axum::http::HeaderValue;
use axum::middleware::Next;
use axum::response::Response;

type Errors = Arc<Mutex<Vec<String>>>;

tokio::task_local! {
    static ERRORS: Errors;
}

/// Notes what the request being served is to be told. (Outside of one: nobody is.)
pub fn push(message: &str) {
    let _ = ERRORS.try_with(|errors| errors.lock().unwrap_or_else(PoisonError::into_inner).push(message.to_string()));
}

/// Does `work`, and returns what was noted meanwhile as well.
pub async fn noted_during<Work: std::future::Future>(work: Work) -> (Work::Output, Vec<String>) {
    let errors = Errors::default();
    let done = ERRORS.scope(Arc::clone(&errors), work).await;
    let noted = std::mem::take(&mut *errors.lock().unwrap_or_else(PoisonError::into_inner));
    (done, noted)
}

pub async fn middleware(request: Request, next: Next) -> Response {
    let (mut response, errors) = noted_during(next.run(request)).await;
    if !errors.is_empty() {
        // (A header has only ASCII: what is not is written as JSON escapes.)
        if let Ok(value) = HeaderValue::from_str(&ascii_json(&errors)) {
            response.headers_mut().insert("x-store-errors", value);
        }
    }
    response
}

fn ascii_json(texts: &[String]) -> String {
    let json = serde_json::json!(texts).to_string();
    let mut units = [0; 2];
    json.chars()
        .flat_map(|c| {
            let escaped: String = c.encode_utf16(&mut units).iter().map(|unit| format!("\\u{unit:04x}")).collect();
            if c.is_ascii() { c.to_string() } else { escaped }.into_bytes()
        })
        .map(char::from)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_request_hears_what_was_refused_while_it_was_served() {
        push("nobody is served: nobody hears it");
        let (answer, errors) = noted_during(async {
            push("store[b] refused: “full”");
            7
        })
        .await;
        assert_eq!((answer, errors.len()), (7, 1));
        let header = ascii_json(&errors);
        assert_eq!(header, r#"["store[b] refused: \u201cfull\u201d"]"#);
        assert_eq!(serde_json::from_str::<Vec<String>>(&header).unwrap(), errors);
    }
}
