//! Sign-in: verifies Supabase Auth access tokens (ES256, keys from the project's JWKS) on REST and
//! gRPC requests and runs the request as that user (`sync_model::service::with_actor`), so writes
//! record who made them. Requests without a token run as nobody (sharing will restrict those).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use axum::{
    extract::{Request, State},
    http::{HeaderMap, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
};
use jsonwebtoken::{decode, decode_header, jwk::JwkSet, Algorithm, DecodingKey, Validation};
use serde::Deserialize;

use sync_model::access::{Links, LINKS_HEADER};
use sync_model::service::with_links;
pub use sync_model::service::{with_actor, Actor};

use crate::store::DataStore;

/// Public project URL (same value the frontend uses); override with SUPABASE_URL.
const DEFAULT_SUPABASE_URL: &str = "https://peiabfabxjrxaadvsxxw.supabase.co";
/// Supabase caches its JWKS for 10 minutes; refreshing every 5 keeps rotated keys working.
const REFRESH_EVERY: Duration = Duration::from_secs(5 * 60);
/// Audience of tokens issued to signed-in users.
const AUDIENCE: &str = "authenticated";

#[derive(Debug, Deserialize)]
struct Claims {
    sub: String,
    email: Option<String>,
}

#[derive(Clone)]
pub struct Auth {
    inner: Arc<AuthInner>,
}

struct AuthInner {
    jwks_url: String,
    issuer: String,
    keys: RwLock<HashMap<String, DecodingKey>>,
    /// Users already recorded in the `users` table by this process.
    seen_users: Mutex<HashSet<String>>,
    store: Option<Arc<dyn DataStore>>,
}

impl Auth {
    pub fn new(supabase_url: &str, store: Option<Arc<dyn DataStore>>) -> Self {
        let base = supabase_url.trim_end_matches('/');
        Self {
            inner: Arc::new(AuthInner {
                jwks_url: format!("{base}/auth/v1/.well-known/jwks.json"),
                issuer: format!("{base}/auth/v1"),
                keys: RwLock::new(HashMap::new()),
                seen_users: Mutex::new(HashSet::new()),
                store,
            }),
        }
    }

    pub fn from_env(store: Arc<dyn DataStore>) -> Self {
        let url = std::env::var("SUPABASE_URL").unwrap_or_else(|_| DEFAULT_SUPABASE_URL.to_string());
        Self::new(&url, Some(store))
    }

    /// Replaces the signing keys with the project's current JWKS; returns how many were loaded.
    pub async fn refresh(&self) -> anyhow::Result<usize> {
        let started = std::time::Instant::now();
        let set: JwkSet = reqwest::get(&self.inner.jwks_url).await?.error_for_status()?.json().await?;
        let keys: HashMap<String, DecodingKey> = set
            .keys
            .iter()
            .filter_map(|jwk| {
                let kid = jwk.common.key_id.clone()?;
                match DecodingKey::from_jwk(jwk) {
                    Ok(key) => Some((kid, key)),
                    Err(e) => {
                        tracing::warn!("auth: skipping signing key {kid}: {e}");
                        None
                    }
                }
            })
            .collect();
        let count = keys.len();
        *self.inner.keys.write().unwrap() = keys;
        tracing::info!("auth: loaded {count} signing key(s) in {}ms", started.elapsed().as_millis());
        Ok(count)
    }

    /// Loads the keys now and keeps them fresh in the background (failures are logged and retried).
    pub fn spawn_refresh(&self) {
        let auth = self.clone();
        tokio::spawn(async move {
            loop {
                if let Err(e) = auth.refresh().await {
                    tracing::warn!("auth: could not load signing keys from {}: {e}", auth.inner.jwks_url);
                }
                tokio::time::sleep(REFRESH_EVERY).await;
            }
        });
    }

    /// Tests: verify with these keys instead of fetching the JWKS.
    #[cfg(test)]
    pub fn set_keys(&self, keys: HashMap<String, DecodingKey>) {
        *self.inner.keys.write().unwrap() = keys;
    }

    /// The user a token was issued to, if it is a valid, unexpired token of this project.
    pub fn verify(&self, token: &str) -> Result<Actor, String> {
        let header = decode_header(token).map_err(|e| format!("malformed token: {e}"))?;
        let kid = header.kid.ok_or("token has no key id")?;
        let key = self.inner.keys.read().unwrap().get(&kid).cloned();
        let Some(key) = key else {
            // Possibly a newly rotated key: fetch the keys again for the next attempt.
            let auth = self.clone();
            tokio::spawn(async move { let _ = auth.refresh().await; });
            return Err(format!("unknown signing key {kid}"));
        };
        let mut validation = Validation::new(Algorithm::ES256);
        validation.set_issuer(&[&self.inner.issuer]);
        validation.set_audience(&[AUDIENCE]);
        let claims = decode::<Claims>(token, &key, &validation).map_err(|e| format!("invalid token: {e}"))?.claims;
        let actor = Actor { user_id: claims.sub, email: claims.email };
        self.remember_user(&actor);
        Ok(actor)
    }

    /// Records the user once per process (id, email, last seen) without delaying the request.
    fn remember_user(&self, actor: &Actor) {
        let Some(store) = self.inner.store.clone() else { return };
        if !self.inner.seen_users.lock().unwrap().insert(actor.user_id.clone()) {
            return;
        }
        let actor = actor.clone();
        tokio::spawn(async move {
            if let Err(e) = store.upsert_user(&actor.user_id, actor.email.as_deref()).await {
                tracing::warn!("auth: could not record user {}: {e}", actor.user_id);
            }
        });
    }

    /// `Ok(None)` without a token, `Err` for a bad one.
    fn actor_from(&self, authorization: Option<&str>) -> Result<Option<Actor>, String> {
        let Some(value) = authorization else { return Ok(None) };
        let token = value.strip_prefix("Bearer ").ok_or("Authorization must be 'Bearer <token>'")?;
        self.verify(token.trim()).map(Some)
    }
}

fn authorization(headers: &HeaderMap) -> Option<&str> {
    headers.get(axum::http::header::AUTHORIZATION).and_then(|value| value.to_str().ok())
}

fn links(headers: &HeaderMap) -> Links {
    headers.get(LINKS_HEADER).and_then(|value| value.to_str().ok()).map(Links::shown_in).unwrap_or_default()
}

/// REST: run the handler as the token's user, with the links the request shows; a bad token is refused (401) so the
/// client signs in again.
pub async fn rest_middleware(State(auth): State<Auth>, request: Request, next: Next) -> Response {
    match auth.actor_from(authorization(request.headers())) {
        Ok(actor) => with_links(links(request.headers()), with_actor(actor, next.run(request))).await,
        Err(reason) => (StatusCode::UNAUTHORIZED, reason).into_response(),
    }
}

/// gRPC: the service reads the user from the request (see sync_model's apply_op).
pub fn grpc_interceptor(auth: Auth) -> impl Fn(tonic::Request<()>) -> Result<tonic::Request<()>, tonic::Status> + Clone {
    move |mut request: tonic::Request<()>| {
        let header = request.metadata().get("authorization").and_then(|value| value.to_str().ok()).map(str::to_owned);
        match auth.actor_from(header.as_deref()) {
            Ok(Some(actor)) => {
                request.extensions_mut().insert(actor);
                Ok(request)
            }
            Ok(None) => Ok(request),
            Err(reason) => Err(tonic::Status::unauthenticated(reason)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{encode, EncodingKey, Header};

    use p256::pkcs8::{EncodePrivateKey, EncodePublicKey, LineEnding};
    use std::sync::OnceLock;

    const ISSUER_BASE: &str = "https://example-project.supabase.co";

    /// A throwaway ES256 keypair made for this test run (PEM private, PEM public).
    fn test_keys() -> &'static (String, String) {
        static KEYS: OnceLock<(String, String)> = OnceLock::new();
        KEYS.get_or_init(|| {
            let secret = p256::SecretKey::random(&mut rand_core::OsRng);
            let private = secret.to_pkcs8_pem(LineEnding::LF).unwrap().to_string();
            let public = secret.public_key().to_public_key_pem(LineEnding::LF).unwrap();
            (private, public)
        })
    }

    fn auth() -> Auth {
        let auth = Auth::new(ISSUER_BASE, None);
        let public = DecodingKey::from_ec_pem(test_keys().1.as_bytes()).unwrap();
        auth.set_keys(HashMap::from([("k1".to_string(), public)]));
        auth
    }

    fn token(kid: &str, issuer: &str, audience: &str, expires_in: i64) -> String {
        let mut header = Header::new(Algorithm::ES256);
        header.kid = Some(kid.to_string());
        let claims = serde_json::json!({
            "sub": "user-1", "email": "ana@example.com", "iss": issuer, "aud": audience,
            "exp": chrono::Utc::now().timestamp() + expires_in, "role": "authenticated",
        });
        encode(&header, &claims, &EncodingKey::from_ec_pem(test_keys().0.as_bytes()).unwrap()).unwrap()
    }

    #[tokio::test]
    async fn accepts_a_valid_token() {
        let actor = auth().verify(&token("k1", &format!("{ISSUER_BASE}/auth/v1"), AUDIENCE, 600)).unwrap();
        assert_eq!(actor, Actor { user_id: "user-1".into(), email: Some("ana@example.com".into()) });
    }

    #[tokio::test]
    async fn refuses_expired_foreign_or_unknown_tokens() {
        let issuer = format!("{ISSUER_BASE}/auth/v1");
        assert!(auth().verify(&token("k1", &issuer, AUDIENCE, -600)).is_err(), "expired");
        assert!(auth().verify(&token("k1", "https://other.supabase.co/auth/v1", AUDIENCE, 600)).is_err(), "other project");
        assert!(auth().verify(&token("k1", &issuer, "anon", 600)).is_err(), "not a signed-in user");
        assert!(auth().verify(&token("k2", &issuer, AUDIENCE, 600)).is_err(), "unknown key");
        assert!(auth().verify("not-a-token").is_err());
    }

    #[tokio::test]
    async fn no_token_means_nobody_and_bad_header_is_refused() {
        assert_eq!(auth().actor_from(None).unwrap(), None);
        assert!(auth().actor_from(Some("Basic abc")).is_err());
    }
}
