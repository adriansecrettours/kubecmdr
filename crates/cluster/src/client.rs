mod forward_channel;
pub(crate) mod shell;
pub use forward_channel::ForwardChannel;
mod forward_target;
pub use forward_target::ForwardTarget;
mod restart;

use crate::policy::Read;
use base64::{engine::general_purpose::STANDARD, Engine};
use http::{
    header::{AUTHORIZATION, CONTENT_TYPE, DATE},
    HeaderValue, Request,
};
use http_body_util::{BodyExt, LengthLimitError, Limited};
use k8s_openapi::chrono::{NaiveDateTime, SecondsFormat};
use kube_client::{
    client::{Body, ConfigExt},
    Client, Config,
};
use kubecmdr_core::{AccessToken, AppError, Auth, KResult, ObjectRef, Target, Trust};
use rustls::pki_types::{pem::PemObject, CertificateDer};
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use tokio::sync::OnceCell;

#[derive(Clone)]
pub struct Cluster {
    client: Client,
    pub(crate) target: Arc<Target>,
    pub(crate) catalog: Arc<OnceCell<crate::discovery::Catalog>>,
}

pub(crate) fn invalid() -> AppError {
    AppError::new(
        "invalidResponse",
        "kubernetes",
        "Malformed Kubernetes response.",
        false,
    )
}

fn tls() -> AppError {
    AppError::new(
        "tls",
        "connect",
        "Check the cluster certificate and TLS settings.",
        false,
    )
}
pub(crate) fn failure(status: u16) -> AppError {
    let (code, message, retryable) = match status {
        401 => (
            "unauthorized",
            "Check cluster credentials or sign in again.",
            false,
        ),
        403 => ("forbidden", "Kubernetes access denied.", false),
        404 => ("notFound", "Resource unavailable.", false),
        410 => ("expired", "Resource version expired.", true),
        0 => ("network", "Could not reach the Kubernetes API.", true),
        429 | 500..=599 => (
            "unavailable",
            "Kubernetes API temporarily unavailable.",
            true,
        ),
        _ => ("rejected", "Kubernetes request rejected.", false),
    };
    AppError::new(code, "kubernetes", message, retryable)
}

fn bearer(token: &AccessToken) -> KResult<HeaderValue> {
    let mut header =
        HeaderValue::from_str(&format!("Bearer {}", token.expose())).map_err(|_| failure(401))?;
    header.set_sensitive(true);
    Ok(header)
}

fn config(target: &Target) -> KResult<Config> {
    let mut config = Config::new(target.endpoint().as_str().parse().map_err(|_| tls())?);
    config.default_namespace = target.namespace.clone();
    config.connect_timeout = Some(Duration::from_secs(10));
    config.read_timeout = Some(Duration::from_secs(270));
    if let Trust::CaPem(pem) = &target.trust {
        let roots = CertificateDer::pem_slice_iter(pem)
            .map(|cert| cert.map(|c| c.to_vec()).map_err(|_| tls()))
            .collect::<KResult<Vec<_>>>()?;
        if roots.is_empty() {
            return Err(tls());
        }
        config.root_cert = Some(roots);
    }
    if let Auth::ClientIdentity {
        certificate_pem,
        key_pem,
    } = &target.auth
    {
        config.auth_info.client_certificate_data = Some(STANDARD.encode(certificate_pem));
        config.auth_info.client_key_data = Some(STANDARD.encode(key_pem).into());
    }
    Ok(config)
}

impl Cluster {
    pub fn new(target: Arc<Target>) -> KResult<Self> {
        let config = config(&target)?;
        // The default kube-client TraceLayer records request URIs including exec arguments.
        // Keep the same verified TLS connector and timeouts without that layer.
        let mut connector = hyper_timeout::TimeoutConnector::new(
            config.rustls_https_connector().map_err(|_| tls())?,
        );
        connector.set_connect_timeout(config.connect_timeout);
        connector.set_read_timeout(config.read_timeout);
        connector.set_write_timeout(config.write_timeout);
        let service = tower::ServiceBuilder::new()
            .layer(config.base_uri_layer())
            .service(
                hyper_util::client::legacy::Client::builder(hyper_util::rt::TokioExecutor::new())
                    .build(connector),
            );
        let client = Client::new(service, config.default_namespace);
        Ok(Self {
            target,
            client,
            catalog: Arc::default(),
        })
    }

    async fn authenticate(&self, request: &mut Request<Body>) -> KResult<Option<AccessToken>> {
        let Auth::Credential(credential) = &self.target.auth else {
            return Ok(None);
        };
        let token = credential.token().await?;
        let header = bearer(&token)?;
        request.headers_mut().insert(AUTHORIZATION, header);
        Ok(Some(token))
    }

    pub(crate) async fn send(&self, read: Read<'_>) -> KResult<Body> {
        let response = self.read_response(read).await?;
        if response.status().is_success() {
            Ok(response.into_body())
        } else {
            Err(failure(response.status().as_u16()))
        }
    }

    async fn read_response(&self, read: Read<'_>) -> KResult<http::Response<Body>> {
        let cancel = self.target.child_token();
        let request = self.authenticated(true, || {
            Request::get(read.path()?)
                .body(Body::empty())
                .map_err(|_| invalid())
        });
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(failure(0)),
            result = tokio::time::timeout(Duration::from_secs(45), request) => result.map_err(|_| failure(0))?,
        }
    }

    pub(crate) async fn upgrade_files(
        &self,
        exec: &crate::files::ExecRequest,
    ) -> KResult<http::Response<Body>> {
        self.authenticated(!self.target.oidc, || exec.request())
            .await
    }

    // A rejected OIDC token must not survive a write, even though we
    // must never replay that write. Other providers retain their own policy.
    async fn send_once(
        &self,
        request: Request<Body>,
        token: Option<&AccessToken>,
    ) -> KResult<http::Response<Body>> {
        let response = self.client.send(request).await.map_err(send_failure)?;
        if self.target.oidc && response.status() == 401 {
            if let (Auth::Credential(credential), Some(token)) = (&self.target.auth, token) {
                credential.invalidate(token).await;
            }
        }
        Ok(response)
    }

    async fn authenticated(
        &self,
        allow_retry: bool,
        build: impl Fn() -> KResult<Request<Body>>,
    ) -> KResult<http::Response<Body>> {
        let mut retried = false;
        loop {
            let mut request = build()?;
            let auth = self.authenticate(&mut request).await?;
            let response = self.send_once(request, auth.as_ref()).await?;
            if allow_retry && !retried && response.status() == 401 {
                if let (Auth::Credential(credential), Some(token)) = (&self.target.auth, auth) {
                    if !self.target.oidc {
                        credential.invalidate(&token).await;
                    }
                    retried = true;
                    continue;
                }
            }
            return Ok(response);
        }
    }

    pub(crate) async fn json(&self, read: Read<'_>) -> KResult<Value> {
        self.json_body(self.send(read).await?, 64 * 1024 * 1024)
            .await
    }

    // Only an HTTP denial counts. Credential providers can also return "forbidden".
    pub(crate) async fn edit_api_service(
        &self,
        group: &str,
        version: &str,
    ) -> KResult<Option<Value>> {
        let response = self.read_response(Read::ApiService(group, version)).await?;
        match response.status().as_u16() {
            403 => Ok(None),
            200..=299 => self
                .json_body(response.into_body(), MAX_EDIT_RESPONSE_BYTES)
                .await
                .map(Some),
            status => Err(failure(status)),
        }
    }

    pub(crate) async fn edit_json(&self, read: Read<'_>) -> KResult<(Value, Option<String>)> {
        let response = self.read_response(read).await?;
        if !response.status().is_success() {
            return Err(failure(response.status().as_u16()));
        }
        let date = edit_date(response.headers());
        let value = self
            .json_body(response.into_body(), MAX_EDIT_RESPONSE_BYTES)
            .await?;
        Ok((value, date))
    }

    async fn json_body(&self, body: Body, maximum: usize) -> KResult<Value> {
        let cancel = self.target.child_token();
        let read_body = Limited::new(body, maximum).collect();
        let data = tokio::select! {
            _ = cancel.cancelled() => return Err(failure(0)),
            result = tokio::time::timeout(Duration::from_secs(60), read_body) => {
                result.map_err(|_| failure(0))?.map_err(|error| {
                    if maximum == MAX_EDIT_RESPONSE_BYTES && error.is::<LengthLimitError>() {
                        AppError::new(
                            "invalid_yaml",
                            "edit_yaml",
                            "The Kubernetes response exceeds the 4 MiB editing limit.",
                            false,
                        )
                    } else if error.is::<LengthLimitError>() {
                        invalid()
                    } else {
                        failure(0)
                    }
                })?
            },
        };
        serde_json::from_slice(&data.to_bytes()).map_err(|_| invalid())
    }

    pub(crate) async fn patch_edit(
        &self,
        object: &ObjectRef,
        patch: &Value,
        dry_run: bool,
    ) -> Result<Value, PatchError> {
        let kind = self.selected(object).map_err(PatchError::Failed)?;
        let path = Read::Object(&kind, object.namespace.as_deref(), &object.name)
            .path()
            .map_err(PatchError::Failed)?;
        let query = if dry_run {
            "dryRun=All&fieldValidation=Strict"
        } else {
            "fieldValidation=Strict"
        };
        let payload = serde_json::to_vec(patch).map_err(|_| PatchError::Failed(invalid()))?;
        let mut request = Request::patch(format!("{path}?{query}"))
            .header(CONTENT_TYPE, "application/json-patch+json")
            .body(Body::from(payload))
            .map_err(|_| PatchError::Failed(invalid()))?;
        let mut dispatched = false;
        let cancel = self.target.child_token();
        let send = async {
            let auth = self.authenticate(&mut request).await?;
            if cancel.is_cancelled() {
                return Err(failure(0));
            }
            dispatched = true;
            // The raw kube client does not follow redirects or refresh credentials.
            self.send_once(request, auth.as_ref()).await
        };
        let response = tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(failure(0)),
            result = tokio::time::timeout(Duration::from_secs(45), send) => {
                result.unwrap_or_else(|_| Err(failure(0)))
            },
        }
        .map_err(|error| {
            if !dry_run && dispatched {
                PatchError::Failed(outcome_unknown())
            } else {
                PatchError::Failed(error)
            }
        })?;
        let status = response.status();
        if !status.is_success() {
            if !dry_run && (status.is_server_error() || status.as_u16() == 408) {
                return Err(PatchError::Failed(outcome_unknown()));
            }
            return Err(PatchError::Rejected(status.as_u16()));
        }
        if status != http::StatusCode::OK {
            return Err(PatchError::Failed(if dry_run {
                invalid()
            } else {
                outcome_unknown()
            }));
        }
        self.json_body(response.into_body(), MAX_EDIT_RESPONSE_BYTES)
            .await
            .map_err(|error| PatchError::Failed(if dry_run { error } else { outcome_unknown() }))
    }
}

// Kubernetes sends IMF-fixdate. Reject ambiguous headers and noncanonical dates.
fn edit_date(headers: &http::HeaderMap) -> Option<String> {
    const FORMAT: &str = "%a, %d %b %Y %H:%M:%S GMT";
    let mut dates = headers.get_all(DATE).iter();
    let raw = dates.next()?.to_str().ok()?;
    if dates.next().is_some() || raw.len() != 29 {
        return None;
    }
    let time = NaiveDateTime::parse_from_str(raw, FORMAT).ok()?.and_utc();
    // Chrono accepts :60 in any minute and encodes it as excess nanoseconds.
    (time.timestamp_subsec_nanos() == 0 && time.format(FORMAT).to_string() == raw)
        .then(|| time.to_rfc3339_opts(SecondsFormat::Secs, true))
}

const MAX_EDIT_RESPONSE_BYTES: usize = 4 * 1024 * 1024;

pub(crate) enum PatchError {
    Failed(AppError),
    Rejected(u16),
}

pub(crate) fn outcome_unknown() -> AppError {
    AppError::new(
        "outcomeUnknown",
        "edit_yaml",
        "Kubernetes may have applied the patch. Read the resource again before reviewing another edit.",
        false,
    )
}

fn send_failure(err: kube_client::Error) -> AppError {
    let mut source: Option<&dyn std::error::Error> = Some(&err);
    while let Some(error) = source {
        if error.is::<rustls::Error>() {
            return tls();
        }
        // io::Error::source skips the wrapped error itself.
        source = error
            .downcast_ref::<std::io::Error>()
            .and_then(std::io::Error::get_ref)
            .map(|inner| inner as &dyn std::error::Error)
            .or_else(|| error.source());
    }
    failure(0)
}

impl Cluster {
    // Cleanup must remain possible after the connection token is cancelled.
    // The supervisor bounds the lifetime of those requests independently.
    pub(crate) async fn volume_send(&self, op: crate::policy::VolumeRequest<'_>) -> KResult<Body> {
        let mut request = op.build()?;
        let auth = self.authenticate(&mut request).await?;
        self.volume_response(request, auth).await
    }

    async fn volume_response(
        &self,
        request: Request<Body>,
        auth: Option<AccessToken>,
    ) -> KResult<Body> {
        let response = self.send_once(request, auth.as_ref()).await?;
        if response.status() == http::StatusCode::CONFLICT {
            return Err(AppError::new(
                "volumeConflict",
                "browseVolume",
                "The resource changed during volume browsing. Refresh and check its binding.",
                false,
            ));
        }
        if !response.status().is_success() {
            return Err(failure(response.status().as_u16()));
        }
        Ok(response.into_body())
    }

    async fn volume_body(body: Body) -> KResult<Value> {
        let data = Limited::new(body, 64 * 1024 * 1024)
            .collect()
            .await
            .map_err(|_| invalid())?;
        serde_json::from_slice(&data.to_bytes()).map_err(|_| invalid())
    }

    pub(crate) async fn volume_json(&self, op: crate::policy::VolumeRequest<'_>) -> KResult<Value> {
        let result = async { Self::volume_body(self.volume_send(op).await?).await };
        tokio::time::timeout(Duration::from_secs(5), result)
            .await
            .map_err(|_| failure(0))?
    }

    // Cancellation while obtaining credentials must drop the operation.
    // Only the already authenticated send can be retained during teardown.
    pub(crate) async fn prepare_volume_create(
        &self,
        ns: &str,
        job: &Value,
    ) -> KResult<impl std::future::Future<Output = KResult<Value>> + Send + 'static> {
        let mut request = crate::policy::VolumeRequest::Create(ns, job).build()?;
        let auth = tokio::time::timeout(Duration::from_secs(5), self.authenticate(&mut request))
            .await
            .map_err(|_| failure(0))??;
        let cluster = self.clone();
        Ok(async move {
            let result =
                async { Self::volume_body(cluster.volume_response(request, auth).await?).await };
            tokio::time::timeout(Duration::from_secs(5), result)
                .await
                .map_err(|_| failure(0))?
        })
    }
}
