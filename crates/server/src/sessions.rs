use crate::{hosted::Hosted, Access, WebMode};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use kubecmdr_core::*;
use kubecmdr_google::GoogleProvider;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::time::{sleep_until, Instant};
use tokio_util::sync::CancellationToken;

pub(crate) fn random() -> Result<String, StatusCode> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
pub(crate) fn cookie(headers: &HeaderMap) -> Option<&str> {
    let mut matches = headers
        .get_all("cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|s| s.split(';'))
        .filter_map(|s| s.trim().strip_prefix("__Host-kubecmdr="));
    let key = matches.next()?;
    matches.next().is_none().then_some(key)
}
pub(crate) fn set_cookie(headers: &mut HeaderMap, value: &str, ttl: u64) {
    headers.insert(
        "set-cookie",
        format!("__Host-kubecmdr={value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age={ttl}")
            .parse()
            .unwrap(),
    );
}
pub(crate) struct Session {
    provider: Arc<GoogleProvider>,
    expires: Instant,
    csrf: String,
    tabs: HashMap<String, Tab>,
}
struct Tab {
    id: SessionId,
    life: CancellationToken,
}
fn denied() -> AppError {
    AppError::new("invalidSession", "session", "Sign in again.", false)
}
impl Hosted {
    pub(crate) fn sign_in(
        self: &Arc<Self>,
        provider: GoogleProvider,
        ttl: u64,
        headers: &mut HeaderMap,
    ) -> Result<(), StatusCode> {
        let key = random()?;
        let expires = Instant::now() + Duration::from_secs(ttl);
        let session = Session {
            provider: Arc::new(provider),
            csrf: random()?,
            expires,
            tabs: HashMap::new(),
        };
        self.sessions.lock().unwrap().insert(key.clone(), session);
        set_cookie(headers, &key, ttl);
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            sleep_until(expires).await;
            if let Some(host) = weak.upgrade() {
                host.invalidate(&key)
            }
        });
        Ok(())
    }
    pub(crate) fn active(&self, key: &str) -> bool {
        self.sessions
            .lock()
            .unwrap()
            .get(key)
            .is_some_and(|s| s.expires > Instant::now())
    }
    fn invalidate(&self, key: &str) {
        if let Some(session) = self.sessions.lock().unwrap().remove(key) {
            for tab in session.tabs.into_values() {
                self.end(tab)
            }
        }
    }
    fn end(&self, tab: Tab) {
        tab.life.cancel();
        self.engine.expire(tab.id);
    }
    fn owner<T>(&self, id: SessionId, f: impl FnOnce(&str, &Session, &Tab) -> T) -> Option<T> {
        let sessions = self.sessions.lock().unwrap();
        for (key, s) in sessions.iter() {
            if let Some(tab) = s.tabs.values().find(|t| t.id == id) {
                return (s.expires > Instant::now()).then(|| f(key, s, tab));
            }
        }
        None
    }
}
pub(crate) async fn tab(
    State(host): State<Arc<Hosted>>,
    headers: HeaderMap,
) -> Result<Json<Value>, StatusCode> {
    let key = cookie(&headers).ok_or(StatusCode::UNAUTHORIZED)?;
    let mut sessions = host.sessions.lock().unwrap();
    let now = Instant::now();
    let s = sessions
        .get_mut(key)
        .filter(|s| s.expires > now)
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if s.tabs.len() >= 128 {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let tab = random()?;
    let mut registry = Registry::new(Mode::Hosted);
    let provider: Arc<dyn Provider> = s.provider.clone();
    #[cfg(test)]
    let provider = match &host.test_cluster {
        Some(cluster) => cluster(provider),
        None => provider,
    };
    registry
        .register(ProviderKind::Google, provider)
        .map_err(|_| StatusCode::FORBIDDEN)?;
    let id = host.options.register(&host.engine, registry);
    s.tabs.insert(
        tab.clone(),
        Tab {
            id,
            life: CancellationToken::new(),
        },
    );
    Ok(Json(
        json!({"tab":tab,"csrf":s.csrf,"remaining":(s.expires-now).as_secs()}),
    ))
}
pub(crate) async fn close(State(host): State<Arc<Hosted>>, headers: HeaderMap) -> StatusCode {
    let Some(key) = cookie(&headers) else {
        return StatusCode::UNAUTHORIZED;
    };
    let mut sessions = host.sessions.lock().unwrap();
    let Some(s) = sessions.get_mut(key) else {
        return StatusCode::UNAUTHORIZED;
    };
    if !headers
        .get("x-kubecmdr-csrf")
        .is_some_and(|v| v == s.csrf.as_str())
    {
        return StatusCode::FORBIDDEN;
    }
    if let Some(tab) = headers
        .get("x-kubecmdr-tab")
        .and_then(|v| v.to_str().ok())
        .and_then(|key| s.tabs.remove(key))
    {
        host.end(tab);
    }
    StatusCode::NO_CONTENT
}
impl Access for Hosted {
    fn mode(&self) -> WebMode {
        WebMode::Hosted
    }
    fn origin(&self) -> &str {
        &self.options.config.origin
    }
    fn authorize(&self, h: &HeaderMap) -> KResult<SessionId> {
        let key = cookie(h).ok_or_else(denied)?;
        let tab = h
            .get("x-kubecmdr-tab")
            .and_then(|v| v.to_str().ok())
            .ok_or_else(denied)?;
        self.sessions
            .lock()
            .unwrap()
            .get(key)
            .filter(|s| s.expires > Instant::now())
            .and_then(|s| s.tabs.get(tab))
            .map(|t| t.id)
            .ok_or_else(denied)
    }
    fn csrf(&self, id: SessionId, token: &str) -> bool {
        self.owner(id, |_, s, _| s.csrf == token)
            .unwrap_or_default()
    }
    fn lifetime(&self, id: SessionId) -> KResult<CancellationToken> {
        self.owner(id, |_, _, t| t.life.clone()).ok_or_else(denied)
    }
    fn logout(&self, id: SessionId, response: &mut HeaderMap) {
        if let Some(key) = self.owner(id, |key, _, _| key.to_owned()) {
            self.invalidate(&key);
            set_cookie(response, "", 0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{hosted::HostedOptions, oauth::Google, stream};
    use kubecmdr_google::{GoogleBinding, GooglePolicy, OAuthClient, Tokens};

    #[tokio::test(start_paused = true)]
    async fn expiry_drops_credentials_and_stops_open_feed() {
        let dir = tempfile::tempdir().unwrap();
        let secret = dir.path().join("client-secret");
        std::fs::write(&secret, "synthetic").unwrap();
        let config = dir.path().join("hosted.toml");
        std::fs::write(
            &config,
            include_str!("../../../deploy/hosted.example.toml").replace(
                "\"/run/secrets/google/client-secret\"",
                &toml::Value::String(secret.to_str().unwrap().into()).to_string(),
            ),
        )
        .unwrap();
        let options = HostedOptions::load(&config).unwrap();
        let google = Google::new(&options).unwrap();
        let host = Hosted::with_exchange(options, Arc::new(google));
        let provider = GoogleProvider::new(
            GoogleBinding {
                account: AccountRef {
                    id: AccountId::new(),
                    label: "synthetic".into(),
                    provider: ProviderKind::Google,
                },
                subject: "test".into(),
                client: OAuthClient {
                    client_id: "fake".into(),
                    client_secret: "fake".into(),
                },
                tokens: Tokens {
                    access_token: "test".into(),
                    refresh_token: None,
                    expires_in: 30,
                },
                quota_project: None,
            },
            GooglePolicy::Hosted {
                projects: vec![],
                endpoints: vec![],
            },
        )
        .unwrap();
        host.sign_in(provider, 30, &mut HeaderMap::new()).unwrap();
        let (key, provider) = {
            let sessions = host.sessions.lock().unwrap();
            let (key, s) = sessions.iter().next().unwrap();
            (key.clone(), Arc::downgrade(&s.provider))
        };
        let mut h = HeaderMap::new();
        h.insert("cookie", format!("__Host-kubecmdr={key}").parse().unwrap());
        let Json(tab) = tab(State(host.clone()), h.clone()).await.unwrap();
        h.insert(
            "x-kubecmdr-tab",
            tab["tab"].as_str().unwrap().parse().unwrap(),
        );
        let life = host.lifetime(host.authorize(&h).unwrap()).unwrap();
        let stop = CancellationToken::new();
        let (_tx, feed) = Feed::channel(stop.clone());
        let body = stream::response(feed, life).into_body();
        tokio::time::advance(Duration::from_secs(30)).await;
        tokio::task::yield_now().await;
        assert!(host.sessions.lock().unwrap().is_empty());
        assert!(provider.upgrade().is_none());
        assert_eq!(
            axum::body::to_bytes(body, 1024).await.unwrap(),
            "{\"expired\":true}\n"
        );
        tokio::task::yield_now().await;
        assert!(stop.is_cancelled());
    }
}
