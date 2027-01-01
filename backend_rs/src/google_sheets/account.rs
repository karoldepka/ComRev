//! Who the server is to Google: a service account, by the key its maker downloaded (a JSON file). It signs a claim with the
//! key and gets a token for an hour (https://developers.google.com/identity/protocols/oauth2/service-account).

use std::time::Duration;

use anyhow::{Context, Result};
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::Mutex;
use tokio::time::Instant;

use super::problem::Problem;

/// The content of the key file.
const KEY: &str = "GOOGLE_SERVICE_ACCOUNT_KEY";
/// To read and write the sheets that are shared with it, and nothing else of Google's.
const SCOPE: &str = "https://www.googleapis.com/auth/spreadsheets";
const GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const TOKEN_LIFE: Duration = Duration::from_secs(3600);
/// A token is replaced so long before it ends.
const BEFORE_ITS_END: Duration = Duration::from_secs(300);

#[derive(Deserialize)]
struct KeyFile {
    client_email: String,
    private_key: String,
    private_key_id: Option<String>,
    token_uri: String,
}

pub struct Account {
    /// Sheets are shared with it.
    pub email: String,
    key: EncodingKey,
    key_id: Option<String>,
    token_uri: String,
    /// The token in use, and until when.
    token: Mutex<Option<(String, Instant)>>,
}

#[derive(Deserialize)]
struct TokenAnswer {
    access_token: String,
    expires_in: Option<u64>,
}

impl Account {
    /// None: this server has none.
    pub fn from_env() -> Result<Option<Self>> {
        match std::env::var(KEY).ok().filter(|key| !key.trim().is_empty()) {
            Some(key) => Self::from_key_file(&key).with_context(|| format!("{KEY} is not the content of a service account's key file")).map(Some),
            None => Ok(None),
        }
    }

    pub fn from_key_file(content: &str) -> Result<Self> {
        // (What is wrong with it is told without quoting it.)
        let file: KeyFile = serde_json::from_str(content).map_err(|error| anyhow::anyhow!("line {}, column {}", error.line(), error.column()))?;
        let key = EncodingKey::from_rsa_pem(file.private_key.as_bytes()).context("its private_key")?;
        Ok(Self { email: file.client_email, key, key_id: file.private_key_id, token_uri: file.token_uri, token: Mutex::default() })
    }

    /// For the next request.
    pub async fn token(&self, http: &reqwest::Client) -> Result<String, Problem> {
        let mut token = self.token.lock().await;
        if let Some((token, until)) = token.as_ref().filter(|(_, until)| *until > Instant::now()) {
            tracing::trace!("the token for Google lasts {:?} more", until.duration_since(Instant::now()));
            return Ok(token.clone());
        }
        let answer = self.ask_for_token(http).await?;
        let life = answer.expires_in.map_or(TOKEN_LIFE, Duration::from_secs).saturating_sub(BEFORE_ITS_END);
        *token = Some((answer.access_token.clone(), Instant::now() + life));
        Ok(answer.access_token)
    }

    /// Google does not take the token any more.
    pub async fn forget_token(&self) {
        *self.token.lock().await = None;
    }

    async fn ask_for_token(&self, http: &reqwest::Client) -> Result<TokenAnswer, Problem> {
        let claim = self.signed_claim(chrono::Utc::now().timestamp()).map_err(|error| Problem::lasting(format!("the key of the server's Google account can not sign: {error}")))?;
        let asked = http.post(&self.token_uri).form(&[("grant_type", GRANT_TYPE), ("assertion", &claim)]).send().await;
        let answer = asked.map_err(|error| Problem::passing(format!("Google could not be reached ({})", error.without_url())))?;
        let status = answer.status();
        if status.is_success() {
            return answer.json().await.map_err(|error| Problem::passing(format!("Google's answer could not be read ({})", error.without_url())));
        }
        let reason = answer.text().await.unwrap_or_default();
        tracing::error!("Google gave the service account no token: {status}: {reason}");
        let words = format!("Google does not accept the server's account {} ({status})", self.email);
        Err(if status.is_server_error() || status.as_u16() == 429 { Problem::passing(words) } else { Problem::lasting(words) })
    }

    fn signed_claim(&self, now: i64) -> jsonwebtoken::errors::Result<String> {
        let header = Header { kid: self.key_id.clone(), ..Header::new(Algorithm::RS256) };
        let claim = json!({ "iss": self.email, "scope": SCOPE, "aud": self.token_uri, "iat": now, "exp": now + TOKEN_LIFE.as_secs() as i64 });
        jsonwebtoken::encode(&header, &claim, &self.key)
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use jsonwebtoken::{DecodingKey, Validation};
    use rsa::pkcs8::{EncodePrivateKey, EncodePublicKey, LineEnding};

    /// A key file for tests, with the public key that belongs to it. (Made once: that takes a moment.)
    pub fn key_file(token_uri: &str) -> (String, String) {
        static KEY: std::sync::LazyLock<(String, String)> = std::sync::LazyLock::new(|| {
            let key = rsa::RsaPrivateKey::new(&mut rand_core::OsRng, 2048).unwrap();
            let public = key.to_public_key().to_public_key_pem(LineEnding::LF).unwrap();
            (key.to_pkcs8_pem(LineEnding::LF).unwrap().to_string(), public)
        });
        let file = json!({
            "type": "service_account", "client_email": "sheets@example.iam.gserviceaccount.com", "private_key": KEY.0, "private_key_id": "k1", "token_uri": token_uri,
        });
        (file.to_string(), KEY.1.clone())
    }

    #[test]
    fn it_signs_who_it_is_and_what_it_wants() {
        let (file, public) = key_file("https://oauth2.example/token");
        let claim = Account::from_key_file(&file).unwrap().signed_claim(chrono::Utc::now().timestamp()).unwrap();
        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_audience(&["https://oauth2.example/token"]);
        validation.set_issuer(&["sheets@example.iam.gserviceaccount.com"]);
        let read = jsonwebtoken::decode::<serde_json::Value>(&claim, &DecodingKey::from_rsa_pem(public.as_bytes()).unwrap(), &validation).unwrap();
        assert_eq!((read.header.kid.as_deref(), &read.claims["scope"]), (Some("k1"), &json!(SCOPE)));
    }

    #[test]
    fn what_is_wrong_with_a_key_file_is_told_without_quoting_it() {
        for content in ["{ secret", r#"{ "client_email": "a", "private_key": "secret", "token_uri": "b" }"#] {
            let error = format!("{:#}", Account::from_key_file(content).err().expect("no key file"));
            assert!(!error.contains("secret"), "{error}");
        }
    }
}
