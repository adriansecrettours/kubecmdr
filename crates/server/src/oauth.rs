use crate::{
    hosted::{config_error, Hosted, HostedOptions},
    sessions::{cookie, random, set_cookie},
};
use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
    Json,
};
use kubecmdr_core::*;
use kubecmdr_google::{
    Authorization, GoogleBinding, GooglePolicy, GoogleProvider, Identity, OAuthClient, Tokens,
};
use openidconnect::{
    core::{CoreIdToken, CoreIdTokenVerifier, CoreJwsSigningAlgorithm},
    ClientId, IssuerUrl, Nonce,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tokio::time::Instant;

#[async_trait::async_trait]
pub trait Exchange: Send + Sync {
    /// Return the token endpoint JSON and Google's public signing keys.
    async fn exchange(&self, code: &str, verifier: &str) -> KResult<(Value, Value)>;
}
pub(crate) struct Google {
    http: reqwest::Client,
    client: Arc<OAuthClient>,
    redirect: String,
}
fn unavailable() -> AppError {
    AppError::new("oauth", "signIn", "Google sign-in failed.", true)
}
impl Google {
    pub fn new(options: &HostedOptions) -> KResult<Self> {
        let http = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|_| config_error())?;
        Ok(Self {
            http,
            client: options.client.clone(),
            redirect: options.redirect.clone(),
        })
    }
}
async fn fetch(request: reqwest::RequestBuilder) -> KResult<Value> {
    let res = request.send().await.map_err(|_| unavailable())?;
    if !res.status().is_success() {
        return Err(unavailable());
    }
    res.json().await.map_err(|_| unavailable())
}
#[async_trait::async_trait]
impl Exchange for Google {
    async fn exchange(&self, code: &str, verifier: &str) -> KResult<(Value, Value)> {
        let token = fetch(
            self.http
                .post("https://oauth2.googleapis.com/token")
                .form(&[
                    ("client_id", self.client.client_id.as_str()),
                    ("client_secret", &self.client.client_secret),
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", &self.redirect),
                    ("code_verifier", verifier),
                ]),
        )
        .await?;
        let keys = fetch(self.http.get("https://www.googleapis.com/oauth2/v3/certs")).await?;
        Ok((token, keys))
    }
}
pub(crate) struct Pending {
    state: String,
    nonce: String,
    verifier: String,
    expires: Instant,
}
const DENIED: StatusCode = StatusCode::FORBIDDEN;
pub(crate) async fn start(
    State(host): State<Arc<Hosted>>,
    headers: HeaderMap,
) -> Result<Response, StatusCode> {
    if cookie(&headers).is_some_and(|key| host.active(key)) {
        return Err(DENIED);
    }
    let auth = Authorization::new(&host.options.client.client_id, &host.options.redirect)
        .map_err(|_| DENIED)?;
    let browser = random()?;
    let nonce = random()?;
    let url = format!("{}&nonce={nonce}", auth.url);
    let mut pending = host.pending.lock().unwrap();
    let now = Instant::now();
    pending.retain(|_, p| p.expires > now);
    if pending.len() >= 1024 {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    pending.insert(
        browser.clone(),
        Pending {
            state: auth.state,
            nonce,
            verifier: auth.verifier,
            expires: now + Duration::from_secs(300),
        },
    );
    let mut res = Json(json!({"url":url})).into_response();
    set_cookie(res.headers_mut(), &browser, 300);
    Ok(res)
}

#[derive(Deserialize)]
pub(crate) struct Callback {
    code: String,
    state: String,
}
pub(crate) async fn callback(
    State(host): State<Arc<Hosted>>,
    headers: HeaderMap,
    query: Result<Query<Callback>, axum::extract::rejection::QueryRejection>,
) -> Result<Response, StatusCode> {
    let Query(query) = query.map_err(|_| DENIED)?;
    let key = cookie(&headers).ok_or(DENIED)?;
    let p = host.pending.lock().unwrap().remove(key).ok_or(DENIED)?;
    if p.state != query.state || p.expires <= Instant::now() || query.code.is_empty() {
        return Err(DENIED);
    }
    let (raw, keys) = host
        .exchange
        .exchange(&query.code, &p.verifier)
        .await
        .map_err(|_| DENIED)?;
    let options = &host.options;
    let verifier = CoreIdTokenVerifier::new_public_client(
        ClientId::new(options.client.client_id.clone()),
        IssuerUrl::new("https://accounts.google.com".into()).unwrap(),
        serde_json::from_value(keys).map_err(|_| DENIED)?,
    )
    .set_allowed_algs([CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha256]);
    let id: CoreIdToken = raw["id_token"]
        .as_str()
        .ok_or(DENIED)?
        .parse()
        .map_err(|_| DENIED)?;
    let claims = id
        .claims(&verifier, &Nonce::new(p.nonce))
        .map_err(|_| DENIED)?;
    let email = claims.email().ok_or(DENIED)?.as_str();
    if claims.email_verified() != Some(true)
        || !options
            .config
            .emails
            .iter()
            .any(|e| e.eq_ignore_ascii_case(email))
        || claims
            .authorized_party()
            .is_some_and(|azp| azp.as_str() != options.client.client_id)
    {
        return Err(DENIED);
    }
    let identity = Identity {
        sub: claims.subject().as_str().into(),
        email: Some(email.into()),
    };
    identity.verify(None).map_err(|_| DENIED)?;
    let tokens: Tokens = serde_json::from_value(raw).map_err(|_| DENIED)?;
    if tokens.expires_in == 0 {
        return Err(DENIED);
    }
    let ttl = if tokens.refresh_token.as_ref().is_some_and(|r| !r.is_empty()) {
        8 * 3600
    } else {
        tokens.expires_in.min(8 * 3600)
    };
    let provider = GoogleProvider::new(
        GoogleBinding {
            subject: identity.sub,
            account: AccountRef {
                id: AccountId::new(),
                label: email.into(),
                provider: ProviderKind::Google,
            },
            tokens,
            client: OAuthClient {
                client_id: options.client.client_id.clone(),
                client_secret: options.client.client_secret.clone(),
            },
            quota_project: None,
        },
        GooglePolicy::Hosted {
            projects: options.config.projects.clone(),
            endpoints: options.config.endpoints.clone(),
        },
    )
    .map_err(|_| DENIED)?;
    let mut res = Redirect::to("/").into_response();
    host.sign_in(provider, ttl, res.headers_mut())?;
    Ok(res)
}
