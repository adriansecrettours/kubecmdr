use crate::{identity::unverified, Identity};
use async_trait::async_trait;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use kubecmdr_core::{AppError, KResult};
use reqwest::{redirect::Policy, Client};
use ring::{
    digest::{digest, SHA256},
    rand::{SecureRandom, SystemRandom},
};
use serde::Deserialize;
use std::time::Duration;
use url::Url;

const SCOPES: &str = concat!(
    "openid https://www.googleapis.com/auth/userinfo.email ",
    "https://www.googleapis.com/auth/cloud-platform.read-only ",
    "https://www.googleapis.com/auth/container.read-only ",
    "https://www.googleapis.com/auth/monitoring.read"
);
pub struct Authorization {
    pub url: String,
    pub state: String,
    pub verifier: String,
}
impl Authorization {
    pub fn new(client_id: &str, redirect: &str) -> KResult<Self> {
        let random = || {
            let mut bytes = [0; 32];
            SystemRandom::new()
                .fill(&mut bytes)
                .map_err(|_| failure())?;
            Ok::<_, AppError>(URL_SAFE_NO_PAD.encode(bytes))
        };
        let state = random()?;
        let verifier = random()?;
        let challenge = URL_SAFE_NO_PAD.encode(digest(&SHA256, verifier.as_bytes()));
        let mut url = Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap();
        url.query_pairs_mut().extend_pairs([
            ("client_id", client_id),
            ("redirect_uri", redirect),
            ("response_type", "code"),
            ("scope", SCOPES),
            ("state", &state),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("access_type", "offline"),
            ("prompt", "consent select_account"),
        ]);
        Ok(Self {
            url: url.into(),
            state,
            verifier,
        })
    }
}

#[derive(Deserialize)]
pub struct OAuthClient {
    pub client_id: String,
    pub client_secret: String,
}
impl OAuthClient {
    pub fn desktop(bytes: &[u8]) -> KResult<Self> {
        #[derive(Deserialize)]
        struct Desktop {
            installed: OAuthClient,
        }
        let c = serde_json::from_slice::<Desktop>(bytes)
            .map_err(|_| missing_client())?
            .installed;
        if c.client_id.trim().is_empty() || c.client_secret.trim().is_empty() {
            return Err(missing_client());
        }
        Ok(c)
    }
    pub async fn exchange(
        &self,
        api: &dyn GoogleApi,
        code: &str,
        redirect: &str,
        verifier: &str,
    ) -> KResult<Tokens> {
        api.token(&[
            ("client_id", &self.client_id),
            ("client_secret", &self.client_secret),
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirect),
            ("code_verifier", verifier),
        ])
        .await
    }
    pub async fn refresh(&self, api: &dyn GoogleApi, refresh: &str) -> KResult<Tokens> {
        api.token(&[
            ("client_id", &self.client_id),
            ("client_secret", &self.client_secret),
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh),
        ])
        .await
    }
}
pub fn missing_client() -> AppError {
    AppError::new(
        "missing_client",
        "signIn",
        "Choose a valid Google Desktop OAuth client JSON file.",
        false,
    )
}
fn failure() -> AppError {
    AppError::new(
        "google_unavailable",
        "oauth",
        "Could not contact Google securely. Check the network and retry.",
        true,
    )
}

#[derive(Deserialize)]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: u64,
}

#[async_trait]
pub trait GoogleApi: Send + Sync {
    async fn token(&self, form: &[(&str, &str)]) -> KResult<Tokens>;
    async fn userinfo(&self, access: &str) -> KResult<Identity>;
}

pub struct GoogleHttps(Client);
impl GoogleHttps {
    pub fn new() -> KResult<Self> {
        Client::builder()
            .https_only(true)
            .redirect(Policy::none())
            .timeout(Duration::from_secs(20))
            .build()
            .map(Self)
            .map_err(|_| failure())
    }
}
#[async_trait]
impl GoogleApi for GoogleHttps {
    async fn token(&self, form: &[(&str, &str)]) -> KResult<Tokens> {
        let response = self
            .0
            .post("https://oauth2.googleapis.com/token")
            .form(form)
            .send()
            .await
            .map_err(|_| failure())?;
        if response.status().is_client_error() && response.status() != 429 {
            return Err(AppError::new(
                "reauthenticate",
                "oauth",
                "Google rejected the credentials. Check the OAuth client and sign in again.",
                false,
            ));
        }
        if !response.status().is_success() {
            return Err(failure());
        }
        let tokens: Tokens = response.json().await.map_err(|_| failure())?;
        if tokens.access_token.trim().is_empty() || tokens.expires_in == 0 {
            return Err(failure());
        }
        Ok(tokens)
    }
    async fn userinfo(&self, access: &str) -> KResult<Identity> {
        let response = self
            .0
            .get("https://openidconnect.googleapis.com/v1/userinfo")
            .bearer_auth(access)
            .send()
            .await
            .map_err(|_| failure())?;
        if !response.status().is_success() {
            return Err(unverified());
        }
        response.json().await.map_err(|_| unverified())
    }
}
