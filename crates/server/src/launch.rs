use crate::{Access, WebMode};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use kubecmdr_core::{AppError, KResult, SessionId};
use kubecmdr_engine::{Engine, HelperImage, VolumePolicy};
use kubecmdr_local::{LocalHost, LocalLayout};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

fn invalid() -> AppError {
    AppError::new(
        "invalidSession",
        "launch",
        "Open a fresh terminal link.",
        false,
    )
}

fn random() -> KResult<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| invalid())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

struct Tab {
    token: String,
    csrf: String,
    life: CancellationToken,
    last_seen: Instant,
}
#[derive(Default)]
struct StateMap {
    links: HashMap<String, Instant>,
    tabs: HashMap<SessionId, Tab>,
}
pub struct Local {
    pub(crate) engine: Arc<Engine>,
    origin: String,
    host: LocalHost,
    pub(crate) layout: LocalLayout,
    image: HelperImage,
    state: Mutex<StateMap>,
}
impl Local {
    pub(crate) fn from_host(
        origin: &str,
        host: LocalHost,
        image: HelperImage,
        layout: LocalLayout,
    ) -> Self {
        Self {
            engine: Arc::default(),
            origin: origin.into(),
            host,
            layout,
            image,
            state: Mutex::default(),
        }
    }
    pub fn issue(&self) -> KResult<String> {
        let token = random()?;
        let mut s = self.state.lock().unwrap();
        s.links.retain(|_, until| *until > Instant::now());
        s.links
            .insert(token.clone(), Instant::now() + Duration::from_secs(60));
        Ok(token)
    }
    pub fn shutdown(&self) {
        let mut s = self.state.lock().unwrap();
        s.links.clear();
        for (id, tab) in s.tabs.drain() {
            tab.life.cancel();
            self.engine.expire(id);
        }
    }
    pub(crate) fn reap(&self) {
        self.state.lock().unwrap().tabs.retain(|id, tab| {
            if tab.last_seen.elapsed() < Duration::from_secs(600) {
                return true;
            }
            tab.life.cancel();
            self.engine.expire(*id);
            false
        });
    }
}
pub(crate) async fn launch(
    State(local): State<Arc<Local>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    let denied = StatusCode::UNAUTHORIZED;
    let link = body["link"].as_str().ok_or(denied)?;
    let mut s = local.state.lock().unwrap();
    if s.links
        .remove(link)
        .is_none_or(|until| until <= Instant::now())
    {
        return Err(denied);
    }
    let token = random().map_err(|_| denied)?;
    let csrf = random().map_err(|_| denied)?;
    let id = local.engine.register_with_volume(
        local.host.registry().map_err(|_| denied)?,
        true,
        true,
        VolumePolicy::Local {
            image: local.image.clone(),
        },
    );
    let reply = json!({"token":token,"csrf":csrf,"layout":local.layout.snapshot()});
    s.tabs.insert(
        id,
        Tab {
            token,
            csrf,
            life: CancellationToken::new(),
            last_seen: Instant::now(),
        },
    );
    Ok(Json(reply))
}
impl Access for Local {
    fn mode(&self) -> WebMode {
        WebMode::Local
    }
    fn origin(&self) -> &str {
        &self.origin
    }
    fn authorize(&self, h: &HeaderMap) -> KResult<SessionId> {
        let bearer = h
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .ok_or_else(invalid)?;
        self.state
            .lock()
            .unwrap()
            .tabs
            .iter()
            .find_map(|(&id, tab)| (tab.token == bearer).then_some(id))
            .ok_or_else(invalid)
    }
    fn csrf(&self, id: SessionId, token: &str) -> bool {
        self.state
            .lock()
            .unwrap()
            .tabs
            .get_mut(&id)
            .is_some_and(|tab| {
                if tab.csrf != token {
                    return false;
                }
                tab.last_seen = Instant::now();
                true
            })
    }
    fn lifetime(&self, id: SessionId) -> KResult<CancellationToken> {
        self.state
            .lock()
            .unwrap()
            .tabs
            .get(&id)
            .map(|tab| tab.life.clone())
            .ok_or_else(invalid)
    }
    fn logout(&self, id: SessionId, _: &mut HeaderMap) {
        if let Some(tab) = self.state.lock().unwrap().tabs.remove(&id) {
            tab.life.cancel();
        }
    }
}
