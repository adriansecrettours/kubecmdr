#[cfg(any(target_os = "macos", windows))]
use crate::oidc::{credential::Renewals, OidcBinding};
use async_trait::async_trait;
use base64::{engine::general_purpose::STANDARD, Engine};
use kubecmdr_core::*;
use rustls::{
    pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer},
    sign::CertifiedKey,
    RootCertStore,
};
use serde::Deserialize;
use serde_yaml_ng::Value;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

pub(super) fn invalid() -> AppError {
    AppError::new(
        "invalid_config",
        "kubeconfig",
        "Check the selected context, its files and TLS settings.",
        false,
    )
}
pub(super) fn unsupported() -> AppError {
    AppError::new(
        "unsupported_auth",
        "kubeconfig",
        if cfg!(any(target_os = "macos", windows)) {
            "Use an OIDC user, static token or client certificate. For GKE exec contexts, use Google Cloud sign-in."
        } else {
            "Use a static token or client certificate. For GKE exec contexts, use Google Cloud sign-in."
        },
        false,
    )
}

#[derive(Default)]
pub struct LocalSources {
    #[cfg(any(target_os = "macos", windows))]
    pub(crate) renewals: Option<Renewals>,
    files: Mutex<Vec<(SourceId, PathBuf)>>,
}

impl LocalSources {
    pub fn for_home(home: &Path) -> Self {
        let local = Self::default();
        let path = home.join(".kube/config");
        if path.is_file() {
            local.add(path);
        }
        local
    }
    #[cfg(any(target_os = "macos", windows))]
    pub(crate) fn with_renewals(home: &Path, renewals: Renewals) -> Self {
        Self {
            renewals: Some(renewals),
            ..Self::for_home(home)
        }
    }
    /// Only the native picker or operator may register paths.
    pub fn add(&self, path: impl Into<PathBuf>) -> SourceId {
        let path = path.into();
        let mut files = self.files.lock().unwrap();
        if let Some((id, _)) = files.iter().find(|(_, p)| p == &path) {
            return *id;
        }
        let id = SourceId::new();
        files.push((id, path));
        id
    }
    pub(crate) fn path(&self, id: SourceId) -> KResult<PathBuf> {
        self.files
            .lock()
            .unwrap()
            .iter()
            .find(|(i, _)| *i == id)
            .map(|(_, p)| p.clone())
            .ok_or_else(invalid)
    }
    pub fn contexts(&self, source: SourceId) -> KResult<Vec<Context>> {
        let config = read(&self.path(source)?)?;
        Ok(config
            .contexts
            .into_iter()
            .map(|c| Context {
                name: c.name,
                namespace: c.context.namespace(),
            })
            .collect())
    }
}

#[async_trait]
impl Provider for LocalSources {
    #[cfg(not(any(target_os = "macos", windows)))]
    async fn oidc_info(&self, _source: SourceId, _context: &str) -> KResult<Reply> {
        Ok(Reply::OidcInfo {
            snapshot: None,
            revoked: false,
            eligible: false,
            share: false,
            revision: 0,
            reason: None,
            issuer: None,
            state: OidcState::None,
        })
    }
    async fn sources(&self) -> KResult<Vec<Source>> {
        let files = self.files.lock().unwrap().clone();
        files
            .into_iter()
            .map(|(id, path)| {
                Ok(Source {
                    id,
                    label: path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    contexts: self.contexts(id).unwrap_or_default(),
                })
            })
            .collect()
    }
    async fn resolve(&self, selection: &Selection) -> KResult<Target> {
        let Selection::Local { source, context } = selection else {
            return Err(invalid());
        };
        let path = self.path(*source)?;
        let cfg = read(&path)?;
        let (ctx, user) = cfg.selected(context)?;
        #[cfg(any(target_os = "macos", windows))]
        if user.get("auth-provider").is_some() {
            let b = OidcBinding::read(&path, context)?.ok_or_else(unsupported)?;
            let renewals = self.renewals.as_ref().ok_or_else(unsupported)?;
            return renewals.connect(b).await;
        }
        // Reject mixed and unknown authentication fields before any referenced file I/O.
        let auth: User = serde_yaml_ng::from_value(user.clone()).map_err(|_| unsupported())?;
        let dir = path.parent().ok_or_else(invalid)?;
        cfg.target(ctx, dir, || auth.validate(dir))
    }
}

impl Config {
    pub(super) fn selected(&self, context: &str) -> KResult<(&Binding, &Value)> {
        let ctx = &unique(&self.contexts, |c| c.name == context)?.context;
        let user = &unique(&self.users, |u| u.name == ctx.user)?.user;
        Ok((ctx, user))
    }

    pub(super) fn other_clusters<'a>(
        &'a self,
        selected: &'a Binding,
    ) -> impl Iterator<Item = &'a Binding> {
        self.contexts
            .iter()
            .filter(move |c| {
                c.context.user == selected.user && c.context.cluster != selected.cluster
            })
            .map(|c| &c.context)
    }

    pub(super) fn target(
        &self,
        ctx: &Binding,
        dir: &Path,
        auth: impl FnOnce() -> KResult<Auth>,
    ) -> KResult<Target> {
        let cluster = &unique(&self.clusters, |c| c.name == ctx.cluster)?.cluster;
        let cluster: Cluster = serde_yaml_ng::from_value(cluster.clone()).map_err(|_| invalid())?;
        if cluster.insecure_skip_tls_verify {
            return Err(invalid());
        }
        let auth = auth()?;
        let trust = match roots(
            dir,
            cluster.certificate_authority_data,
            cluster.certificate_authority,
        )? {
            Some(pem) => Trust::CaPem(pem),
            None => Trust::System,
        };
        let mut target = Target::new(&cluster.server, trust, auth)?;
        target.namespace = ctx.namespace();
        Ok(target)
    }
}

fn unique<T>(items: &[T], matches: impl Fn(&&T) -> bool) -> KResult<&T> {
    let mut iter = items.iter().filter(matches);
    let item = iter.next().ok_or_else(invalid)?;
    if iter.next().is_some() {
        return Err(invalid());
    }
    Ok(item)
}

#[derive(Deserialize)]
pub(super) struct Config {
    contexts: Vec<NamedContext>,
    #[serde(default)]
    users: Vec<NamedUser>,
    #[serde(default)]
    clusters: Vec<NamedCluster>,
}
#[derive(Deserialize)]
struct NamedContext {
    name: String,
    context: Binding,
}
#[derive(Deserialize)]
pub(super) struct Binding {
    cluster: String,
    #[serde(default)]
    pub(super) user: String,
    #[serde(default)]
    namespace: String,
}
impl Binding {
    fn namespace(&self) -> String {
        if self.namespace.is_empty() {
            "default".into()
        } else {
            self.namespace.clone()
        }
    }
}
#[derive(Deserialize)]
struct NamedUser {
    name: String,
    user: Value,
}
#[derive(Deserialize)]
struct NamedCluster {
    name: String,
    cluster: Value,
}

pub(super) fn read(path: &Path) -> KResult<Config> {
    serde_yaml_ng::from_slice(&std::fs::read(path).map_err(|_| invalid())?).map_err(|_| invalid())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
struct Cluster {
    server: String,
    #[serde(default)]
    insecure_skip_tls_verify: bool,
    certificate_authority: Option<String>,
    certificate_authority_data: Option<String>,
    #[serde(rename = "extensions")]
    _extensions: Option<Value>,
    #[serde(rename = "disable-compression")]
    _disable_compression: Option<bool>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
struct User {
    token: Option<String>,
    client_certificate: Option<String>,
    client_certificate_data: Option<String>,
    client_key: Option<String>,
    client_key_data: Option<String>,
    #[serde(rename = "extensions")]
    _extensions: Option<Value>,
}
impl User {
    fn validate(self, dir: &Path) -> KResult<Auth> {
        if let Some(token) = self.token {
            if self.client_certificate.is_some()
                || self.client_certificate_data.is_some()
                || self.client_key.is_some()
                || self.client_key_data.is_some()
                || token.is_empty()
                || !token.bytes().all(|b| b.is_ascii_graphic())
            {
                return Err(unsupported());
            }
            return Ok(Auth::Credential(Arc::new(AccessToken::new(token))));
        }
        let certificate_pem = material(dir, self.client_certificate_data, self.client_certificate)?
            .ok_or_else(unsupported)?;
        let key_pem =
            material(dir, self.client_key_data, self.client_key)?.ok_or_else(unsupported)?;
        let key = PrivateKeyDer::from_pem_slice(&key_pem).map_err(|_| invalid())?;
        let signer = rustls::crypto::ring::sign::any_supported_type(&key).map_err(|_| invalid())?;
        let identity = CertifiedKey::new(certificates(&certificate_pem)?, signer);
        identity.keys_match().map_err(|_| invalid())?;
        Ok(Auth::ClientIdentity {
            certificate_pem,
            key_pem,
        })
    }
}

fn certificates(pem: &[u8]) -> KResult<Vec<CertificateDer<'static>>> {
    let chain = CertificateDer::pem_slice_iter(pem)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| invalid())?;
    if chain.is_empty() {
        return Err(invalid());
    }
    Ok(chain)
}

fn material(dir: &Path, data: Option<String>, path: Option<String>) -> KResult<Option<Vec<u8>>> {
    match (data, path) {
        (None, None) => Ok(None),
        (Some(encoded), None) => STANDARD.decode(encoded).map(Some).map_err(|_| invalid()),
        (None, Some(file)) => std::fs::read(dir.join(file))
            .map(Some)
            .map_err(|_| invalid()),
        _ => Err(invalid()),
    }
}

pub(super) fn roots(
    dir: &Path,
    data: Option<String>,
    path: Option<String>,
) -> KResult<Option<Vec<u8>>> {
    let pem = material(dir, data, path)?;
    if let Some(bytes) = &pem {
        let mut roots = RootCertStore::empty();
        for cert in certificates(bytes)? {
            roots.add(cert).map_err(|_| invalid())?;
        }
    }
    Ok(pem)
}
