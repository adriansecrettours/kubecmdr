pub use crate::oauth::Exchange;
use crate::{
    oauth::{self, Google, Pending},
    protect, router,
    sessions::{self, Session},
};
use axum::{
    extract::{ConnectInfo, Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Router,
};
use kubecmdr_core::{AppError, KResult, Registry, SessionId};
use kubecmdr_engine::{Engine, HelperImage, VolumePolicy};
use kubecmdr_google::OAuthClient;
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use url::Url;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Config {
    listen: SocketAddr,
    trusted_proxy: IpAddr,
    pub origin: String,
    client_id: String,
    secret_file: PathBuf,
    pub emails: Vec<String>,
    pub projects: Vec<String>,
    pub endpoints: Vec<String>,
    #[serde(default)]
    allow_yaml_edits: bool,
    #[serde(default)]
    allow_pod_files: bool,
}
pub struct HostedOptions {
    volumes: VolumePolicy,
    pub(crate) config: Config,
    pub(crate) client: Arc<OAuthClient>,
    pub(crate) redirect: String,
}
pub(crate) fn config_error() -> AppError {
    AppError::new(
        "config",
        "startup",
        "Check the hosted configuration, secret file and listener.",
        false,
    )
}
fn label(s: &str) -> bool {
    (1..=63).contains(&s.len())
        && !s.starts_with('-')
        && !s.ends_with('-')
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}
fn endpoint(s: &str) -> bool {
    (s.len() <= 253 && s.ends_with(".gke.goog") && s.split('.').all(label))
        || s.parse::<Ipv4Addr>().is_ok_and(|ip| {
            !ip.is_loopback() && !ip.is_link_local() && (1..224).contains(&ip.octets()[0])
        })
}
pub(crate) fn setting(key: &str) -> KResult<Option<String>> {
    std::env::var_os(key)
        .map(|s| s.into_string().map_err(|_| config_error()))
        .transpose()
}

pub fn volume_policy(image: Option<&str>, rules: Option<&str>) -> KResult<VolumePolicy> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Rule {
        cluster: String,
        namespace: String,
    }
    let rules: Vec<Rule> =
        serde_json::from_str(rules.unwrap_or("[]")).map_err(|_| config_error())?;
    let mut allowlist = std::collections::HashSet::new();
    for Rule { cluster, namespace } in rules {
        let (resource, url) = cluster.split_once('@').ok_or_else(config_error)?;
        let parts = resource.split('/').collect::<Vec<_>>();
        let ["projects", project, "locations", location, "clusters", name] = parts.as_slice()
        else {
            return Err(config_error());
        };
        let parsed = Url::parse(url).map_err(|_| config_error())?;
        if ![project, location, name].iter().all(|part| label(part))
            || !label(&namespace)
            || parsed.scheme() != "https"
            || parsed.origin().ascii_serialization() != url
            || parsed.port() == Some(0)
            || !parsed.host_str().is_some_and(endpoint)
        {
            return Err(config_error());
        }
        allowlist.insert((cluster, namespace));
    }
    Ok(VolumePolicy::Hosted {
        image: image
            .map(HelperImage::parse)
            .transpose()?
            .unwrap_or_default(),
        allowlist,
    })
}

impl HostedOptions {
    pub fn register(&self, engine: &Engine, registry: Registry) -> SessionId {
        engine.register_with_volume(
            registry,
            self.config.allow_yaml_edits,
            self.config.allow_pod_files,
            self.volumes.clone(),
        )
    }

    pub fn load(path: &Path) -> KResult<Self> {
        let config: Config = toml::from_str(&fs::read_to_string(path).map_err(|_| config_error())?)
            .map_err(|_| config_error())?;
        let url = Url::parse(&config.origin).map_err(|_| config_error())?;
        if url.scheme() != "https"
            || url.origin().ascii_serialization() != config.origin
            || url.port() == Some(0)
            || config.trusted_proxy.is_unspecified()
            || config.trusted_proxy.is_multicast()
            || !config
                .client_id
                .strip_suffix(".apps.googleusercontent.com")
                .is_some_and(label)
            || !config.secret_file.is_absolute()
            || !config.secret_file.is_file()
            || config.emails.is_empty()
            || !config.emails.iter().all(|e| {
                e.split_once('@').is_some_and(|(a, b)| {
                    !a.is_empty()
                        && !a.contains('*')
                        && !a.chars().any(char::is_whitespace)
                        && b.split('.').all(label)
                })
            })
            || config.projects.is_empty()
            || !config.projects.iter().all(|p| label(p))
            || config.endpoints.is_empty()
            || !config.endpoints.iter().all(|e| endpoint(e))
        {
            return Err(config_error());
        }
        let secret = fs::read_to_string(&config.secret_file).map_err(|_| config_error())?;
        let secret = secret.trim();
        if secret.is_empty()
            || !secret
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        {
            return Err(config_error());
        }
        Ok(Self {
            volumes: volume_policy(
                setting("KUBECMDR_VOLUME_IMAGE")?.as_deref(),
                setting("KUBECMDR_VOLUME_ALLOWLIST")?.as_deref(),
            )?,
            client: Arc::new(OAuthClient {
                client_id: config.client_id.clone(),
                client_secret: secret.into(),
            }),
            redirect: format!("{}/oauth/callback", config.origin),
            config,
        })
    }
}

pub struct Hosted {
    #[cfg(test)]
    pub(crate) test_cluster: Option<crate::image::ClusterFactory>,
    pub(crate) options: HostedOptions,
    pub(crate) exchange: Arc<dyn Exchange>,
    pub(crate) engine: Arc<Engine>,
    pub(crate) pending: Mutex<HashMap<String, Pending>>,
    pub(crate) sessions: Mutex<HashMap<String, Session>>,
}
impl Hosted {
    pub fn with_exchange(options: HostedOptions, exchange: Arc<dyn Exchange>) -> Arc<Self> {
        Arc::new(Self {
            #[cfg(test)]
            test_cluster: None,
            options,
            exchange,
            engine: Arc::default(),
            pending: Mutex::default(),
            sessions: Mutex::default(),
        })
    }
    pub fn router(self: &Arc<Self>) -> Router {
        let proxy = self.options.config.trusted_proxy;
        let auth = Router::new()
            .route("/oauth/start", post(oauth::start))
            .route("/oauth/callback", get(oauth::callback))
            .route("/api/v1/session", post(sessions::tab))
            .route("/api/v1/close", post(sessions::close))
            .with_state(self.clone());
        router(self.engine.clone(), self.clone())
            .merge(protect(auth, &self.options.config.origin))
            .layer(middleware::from_fn_with_state(proxy, proxy_guard))
    }
}
// Trust the socket peer only. The operator's TLS terminator must overwrite
// X-Forwarded-Proto and preserve the original Host.
async fn proxy_guard(
    State(proxy): State<IpAddr>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
    next: Next,
) -> Response {
    let mut proto = req.headers().get_all("x-forwarded-proto").iter();
    if peer.ip() != proxy || !proto.next().is_some_and(|v| v == "https") || proto.next().is_some() {
        return StatusCode::FORBIDDEN.into_response();
    }
    let callback = req.uri().path() == "/oauth/callback";
    let mut res = next.run(req).await;
    if callback {
        res.headers_mut()
            .insert("referrer-policy", "no-referrer".parse().unwrap());
    }
    res
}
pub async fn run_hosted(options: HostedOptions) -> KResult<()> {
    let google = Google::new(&options)?;
    let listener = tokio::net::TcpListener::bind(options.config.listen)
        .await
        .map_err(|_| config_error())?;
    let app = Hosted::with_exchange(options, Arc::new(google)).router();
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    .map_err(|_| config_error())
}
