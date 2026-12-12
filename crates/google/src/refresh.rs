use crate::{GoogleApi, OAuthClient, Tokens};
use async_trait::async_trait;
use kubecmdr_core::*;
use std::{sync::Arc, time::Duration};
use tokio::{sync::Mutex, time::Instant};

/// Host-only verified grant. Construct a fresh binding per session and source.
pub struct GoogleBinding {
    pub account: AccountRef,
    pub subject: String,
    pub client: OAuthClient,
    pub tokens: Tokens,
    pub quota_project: Option<String>,
}
pub(crate) struct Renewable {
    api: Arc<dyn GoogleApi>,
    subject: String,
    client: OAuthClient,
    state: Mutex<State>,
}
struct State {
    access: AccessToken,
    refresh: Option<String>,
    expires: Instant,
    failure: Option<(Instant, AppError)>,
}
impl State {
    fn new(tokens: Tokens, now: Instant) -> Self {
        let lifetime = tokens.expires_in.min(86400);
        let margin = if tokens.refresh_token.as_ref().is_some_and(|s| !s.is_empty()) {
            (lifetime / 2).min(60)
        } else {
            0
        };
        Self {
            access: AccessToken::new(tokens.access_token),
            refresh: tokens.refresh_token,
            expires: now + Duration::from_secs(lifetime - margin),
            failure: None,
        }
    }
}
pub(crate) fn reauth(op: &str) -> AppError {
    AppError::new(
        "reauthenticate",
        op,
        "Google credentials expired or were rejected. Sign in again.",
        false,
    )
}
impl Renewable {
    pub fn new(binding: GoogleBinding, api: Arc<dyn GoogleApi>) -> Self {
        Self {
            api,
            subject: binding.subject,
            client: binding.client,
            state: Mutex::new(State::new(binding.tokens, Instant::now())),
        }
    }
    async fn renew(&self, grant: Option<&str>) -> KResult<Tokens> {
        let grant = grant
            .filter(|g| !g.is_empty())
            .ok_or_else(|| reauth("refresh"))?;
        let tokens = self.client.refresh(self.api.as_ref(), grant).await?;
        self.api
            .userinfo(&tokens.access_token)
            .await?
            .verify(Some(&self.subject))?;
        Ok(tokens)
    }
}
#[async_trait]
impl Credential for Renewable {
    async fn token(&self) -> KResult<AccessToken> {
        let mut state = self.state.lock().await;
        let now = Instant::now();
        if let Some((at, error)) = &state.failure {
            if !error.retryable || now.duration_since(*at) < Duration::from_secs(2) {
                return Err(error.clone());
            }
        }
        if now >= state.expires {
            match self.renew(state.refresh.as_deref()).await {
                Ok(mut tokens) => {
                    if tokens.refresh_token.is_none() {
                        tokens.refresh_token = state.refresh.take();
                    }
                    *state = State::new(tokens, now);
                }
                Err(e) => {
                    state.failure = Some((Instant::now(), e.clone()));
                    return Err(e);
                }
            }
        }
        Ok(state.access.clone())
    }
    async fn invalidate(&self, rejected: &AccessToken) {
        let mut state = self.state.lock().await;
        if state.access.expose() == rejected.expose() {
            state.expires = Instant::now();
        }
    }
}
