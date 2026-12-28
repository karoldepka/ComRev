//! How the client reaches the server: gRPC-Web with the signed-in user, and REST reads and writes.

use super::*;

// ── gRPC client factory ────────────────────────────────────────────────────────

thread_local! {
    /// Access token of the signed-in user (set by the app on sign-in / refresh, cleared on sign-out).
    pub(crate) static AUTH_TOKEN: RefCell<Option<String>> = const { RefCell::new(None) };
    /// The links this device has, as the header shows them (set by the app; empty: none).
    pub(crate) static LINKS: RefCell<String> = const { RefCell::new(String::new()) };
    /// Told when the server does not take that token: the app gets a new one.
    pub(crate) static ON_TOKEN_REFUSED: RefCell<Option<js_sys::Function>> = const { RefCell::new(None) };
}

/// `Bearer <token>` while someone is signed in.
pub(crate) fn auth_header() -> Option<String> {
    AUTH_TOKEN.with(|token| token.borrow().as_ref().map(|token| format!("Bearer {token}")))
}

/// The header with this device's links (ids of what is open to anyone with the link), when it has any.
fn links_header() -> Option<String> {
    LINKS.with(|links| Some(links.borrow().clone()).filter(|links| !links.is_empty()))
}

/// The access token expired while this tab slept, or this device's clock is wrong: a new one is needed.
pub(crate) fn tell_token_refused() {
    let cb = ON_TOKEN_REFUSED.with(|cb| cb.borrow().clone());
    call_js("token refused", cb, &JsValue::UNDEFINED);
}

pub(crate) fn tell_if_token_refused(status: &tonic::Status) {
    if status.code() == tonic::Code::Unauthenticated {
        tell_token_refused();
    }
}

pub(crate) type AddAuth = fn(tonic::Request<()>) -> Result<tonic::Request<()>, tonic::Status>;

/// Every gRPC call carries the current token and links (read when the call is made, so a refreshed token is used).
pub(crate) fn add_auth(mut request: tonic::Request<()>) -> Result<tonic::Request<()>, tonic::Status> {
    if let Some(value) = auth_header().and_then(|header| header.parse().ok()) {
        request.metadata_mut().insert("authorization", value);
    }
    if let Some(value) = links_header().and_then(|links| links.parse().ok()) {
        request.metadata_mut().insert(sync_model::access::LINKS_HEADER, value);
    }
    Ok(request)
}

pub(crate) fn grpc_client(
    base_url: &str,
) -> GrpcSyncClient<tonic::service::interceptor::InterceptedService<WasmTransport, AddAuth>> {
    GrpcSyncClient::with_interceptor(WasmTransport::new(base_url.to_string()), add_auth as AddAuth)
}

/// Sends one message that the browser delivers also when the page closes right after: a call of the gRPC client would be
/// cut off with the page (it has no `keepalive`). `method`: `/<service>/<method>`.
pub(crate) fn send_while_leaving(base_url: &str, method: &str, message: &impl prost::Message) -> Result<js_sys::Promise, JsValue> {
    let headers = web_sys::Headers::new()?;
    headers.set("content-type", "application/grpc-web+proto")?;
    headers.set("x-grpc-web", "1")?;
    for (name, value) in [("authorization", auth_header()), (sync_model::access::LINKS_HEADER, links_header())] {
        if let Some(value) = value {
            headers.set(name, &value)?;
        }
    }
    let request = web_sys::RequestInit::new();
    request.set_method("POST");
    request.set_headers(&headers);
    request.set_body(&js_sys::Uint8Array::from(&grpc_frame(message)[..]));
    js_sys::Reflect::set(&request, &"keepalive".into(), &JsValue::TRUE)?;
    let window = web_sys::window().ok_or("there is no page")?;
    Ok(window.fetch_with_str_and_init(&format!("{base_url}{method}"), &request))
}

/// A message as gRPC-Web sends it: not compressed (0), its length, itself.
fn grpc_frame(message: &impl prost::Message) -> Vec<u8> {
    let encoded = message.encode_to_vec();
    let length = (encoded.len() as u32).to_be_bytes();
    [&[0][..], &length, &encoded].concat()
}

/// REST requests carry them too.
pub(crate) fn with_auth(builder: gloo_net::http::RequestBuilder) -> gloo_net::http::RequestBuilder {
    let headers = [("Authorization", auth_header()), (sync_model::access::LINKS_HEADER, links_header())];
    headers.into_iter().fold(builder, |builder, (name, value)| match value {
        Some(value) => builder.header(name, &value),
        None => builder,
    })
}

// ── REST HTTP helpers (browser fetch via gloo-net) ────────────────────────────

/// Derive the REST base URL from the gRPC base URL.
/// By convention the REST server runs on port 3001 and gRPC on 3002.
pub(crate) fn rest_base(grpc_base: &str) -> String {
    std::env::var("NEXT_PUBLIC_API_URL").unwrap_or_else(|_| grpc_base.replace(":3002", ":3001"))
}

/// How long a read or a queued change may wait for the server before this attempt is given up (and retried).
/// Without a deadline one stuck request (e.g. the browser's connections per host all in use) stalls syncing forever.
pub(crate) const READ_DEADLINE_MS: u32 = 45_000;
pub(crate) const OP_DEADLINE_MS: u32 = 30_000;

/// `future`'s result, or `None` (logged) when it takes longer than `deadline_ms`.
pub(crate) async fn within<T>(deadline_ms: u32, what: &str, future: impl std::future::Future<Output = T>) -> Option<T> {
    let future = std::pin::pin!(future);
    let timer = std::pin::pin!(TimeoutFuture::new(deadline_ms));
    match futures_util::future::select(future, timer).await {
        futures_util::future::Either::Left((value, _)) => Some(value),
        futures_util::future::Either::Right(_) => {
            logger::warn("sync_core", &format!("{what}: no answer after {deadline_ms} ms; giving up this attempt"));
            None
        }
    }
}

/// How long a change waits for this device's storage before it goes on its way without it.
const STORAGE_PATIENCE_MS: u32 = 2_000;

/// Does `work` on this device's storage before what follows, unless that takes long (a disk under load): then it goes on
/// by itself, as a change is safer on the server than waiting here for its turn.
pub(crate) async fn storage_first(what: &str, work: impl std::future::Future<Output = ()> + 'static) {
    let done = future_to_promise(async move {
        work.await;
        Ok(JsValue::UNDEFINED)
    });
    let done = wasm_bindgen_futures::JsFuture::from(done);
    if let futures_util::future::Either::Right(_) = futures_util::future::select(done, TimeoutFuture::new(STORAGE_PATIENCE_MS)).await {
        logger::warn("sync_core", &format!("{what} takes longer than {STORAGE_PATIENCE_MS} ms: not waited for"));
    }
}

/// What a gRPC read answers. Given up after a while, which cancels its request: on a connection that died silently (the
/// network changed, the computer slept) it would wait for minutes, and with it whoever reads again until it works.
pub(crate) async fn read_within<T>(
    what: &str,
    call: impl std::future::Future<Output = Result<tonic::Response<T>, tonic::Status>>,
) -> Result<T, JsValue> {
    let Some(answer) = within(READ_DEADLINE_MS, what, call).await else {
        return Err(JsValue::from_str(&format!("{what} — no answer after {} s", READ_DEADLINE_MS / 1000)));
    };
    answer.map(tonic::Response::into_inner).map_err(|status| {
        tell_if_token_refused(&status);
        js_error(status)
    })
}

pub(crate) fn to_json(value: &impl serde::Serialize) -> Result<JsValue, JsValue> {
    serde_json::to_string(value).map(|json| JsValue::from_str(&json)).map_err(js_error)
}

pub(crate) fn js_error(error: impl std::fmt::Display) -> JsValue {
    JsValue::from_str(&error.to_string())
}

/// One REST request with the current token; aborted (freeing the connection) when it passes the deadline.
pub(crate) async fn http_send(
    method: fn(&str) -> gloo_net::http::RequestBuilder,
    method_name: &str,
    url: &str,
) -> Result<String, JsValue> {
    let what = format!("{method_name} {url}");
    let controller = web_sys::AbortController::new()?;
    let builder = with_auth(method(url)).abort_signal(Some(&controller.signal()));
    let request = builder.build().map_err(js_error)?;
    let exchange = async {
        let response = request.send().await.map_err(js_error)?;
        let text = response.text().await.map_err(js_error)?;
        Ok::<_, JsValue>((response.ok(), response.status(), text))
    };
    let Some(result) = within(READ_DEADLINE_MS, &what, exchange).await else {
        controller.abort();
        return Err(JsValue::from_str(&format!("{what} — no answer after {} s", READ_DEADLINE_MS / 1000)));
    };
    let (ok, status, text) = result?;
    if status == 401 {
        tell_token_refused();
    }
    if !ok {
        let detail: String = text.chars().take(500).collect();
        return Err(JsValue::from_str(&format!("{what} — HTTP {status}: {detail}")));
    }
    Ok(text)
}

pub(crate) async fn http_get_text(url: &str) -> Result<JsValue, JsValue> {
    http_send(gloo_net::http::Request::get, "GET", url).await.map(|text| JsValue::from_str(&text))
}

pub(crate) async fn http_delete(url: &str) -> Result<JsValue, JsValue> {
    http_send(gloo_net::http::Request::delete, "DELETE", url).await.map(|_| JsValue::UNDEFINED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_is_framed_as_grpc_web_reads_it() {
        let gone = Presence { gone: true, session_id: "s1".into(), ..Default::default() };
        let framed = grpc_frame(&gone);
        let encoded = prost::Message::encode_to_vec(&gone);
        assert_eq!(framed[..5], [0, 0, 0, 0, encoded.len() as u8]);
        assert_eq!(framed[5..], encoded);
    }
}
