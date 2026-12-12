use crate::policy::Read;
use base64::{engine::general_purpose::STANDARD, Engine};
use http::{header::AUTHORIZATION, HeaderValue, Request};
use http_body_util::{BodyExt, Limited};
use kube_client::{
    client::{Body, ConfigExt},
    Client, Config,
};
use kubecmdr_core::{AppError, Auth, KResult, Target, Trust};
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

impl Cluster {
    pub fn new(target: Arc<Target>) -> KResult<Self> {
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

    pub(crate) async fn send(&self, read: Read<'_>) -> KResult<Body> {
        let cancel = self.target.child_token();
        let request = async {
            let response = self
                .authenticated(|| {
                    Request::get(read.path()?)
                        .body(Body::empty())
                        .map_err(|_| invalid())
                })
                .await?;
            if response.status().is_success() {
                Ok(response.into_body())
            } else {
                Err(failure(response.status().as_u16()))
            }
        };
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
        self.authenticated(|| exec.request()).await
    }

    async fn authenticated(
        &self,
        build: impl Fn() -> KResult<Request<Body>>,
    ) -> KResult<http::Response<Body>> {
        let mut retried = false;
        loop {
            let mut request = build()?;
            let auth = if let Auth::Credential(credential) = &self.target.auth {
                let token = credential.token().await?;
                let mut header = HeaderValue::from_str(&format!("Bearer {}", token.expose()))
                    .map_err(|_| failure(401))?;
                header.set_sensitive(true);
                request.headers_mut().insert(AUTHORIZATION, header);
                Some((credential, token))
            } else {
                None
            };
            let response = self.client.send(request).await.map_err(|err| {
                let mut source: Option<&dyn std::error::Error> = Some(&err);
                while let Some(e) = source {
                    if e.is::<rustls::Error>() {
                        return tls();
                    }
                    // io::Error::source skips the wrapped error itself.
                    source = e
                        .downcast_ref::<std::io::Error>()
                        .and_then(std::io::Error::get_ref)
                        .map(|inner| inner as &dyn std::error::Error)
                        .or_else(|| e.source());
                }
                failure(0)
            })?;
            if !retried && response.status() == 401 {
                if let Some((credential, token)) = auth {
                    credential.invalidate(&token).await;
                    retried = true;
                    continue;
                }
            }
            return Ok(response);
        }
    }

    pub(crate) async fn json(&self, read: Read<'_>) -> KResult<Value> {
        let body = self.send(read).await?;
        let cancel = self.target.child_token();
        let read_body = Limited::new(body, 64 * 1024 * 1024).collect();
        let data = tokio::select! {
            _ = cancel.cancelled() => return Err(failure(0)),
            result = tokio::time::timeout(Duration::from_secs(60), read_body) => {
                result.map_err(|_| failure(0))?.map_err(|_| invalid())?
            },
        };
        serde_json::from_slice(&data.to_bytes()).map_err(|_| invalid())
    }
}
