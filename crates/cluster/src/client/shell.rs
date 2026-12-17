use super::{bearer, failure, invalid, send_failure, Cluster};
use crate::policy::{denied, pod, segment};
use futures_channel::mpsc::Sender;
use http::{header::AUTHORIZATION, Request};
use k8s_openapi::{api::core::v1::Pod, apimachinery::pkg::apis::meta::v1::Status};
use kube_client::{
    api::{AttachParams, AttachedProcess},
    client::{Body, UpgradeConnectionError},
    Api, Client, Error,
};
use kubecmdr_core::{AppError, Auth, KResult, ObjectRef};
use serde_json::Value;
use std::{future::Future, pin::Pin, time::Duration};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_util::sync::CancellationToken;
use tower::service_fn;

pub use kube_client::api::TerminalSize;

const COMMAND: [&str; 3] = [
    "/bin/sh",
    "-c",
    "if command -v bash >/dev/null 2>&1; then exec bash -i; else exec /bin/sh -i; fi",
];

/// The verified TTY and its channels. Retain this value while using the channels.
pub struct ShellIo {
    _process: AbortOnDrop,
    pub stdin: Box<dyn AsyncWrite + Send + Unpin>,
    pub stdout: Box<dyn AsyncRead + Send + Unpin>,
    pub resize: Sender<TerminalSize>,
    pub exit: Pin<Box<dyn Future<Output = KResult<Option<i32>>> + Send>>,
}

struct AbortOnDrop(AttachedProcess);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

impl ShellIo {
    fn new(process: AttachedProcess) -> KResult<Self> {
        let mut process = AbortOnDrop(process);
        let stdin = process.0.stdin().ok_or_else(invalid)?;
        let stdout = process.0.stdout().ok_or_else(invalid)?;
        let resize = process.0.terminal_size().ok_or_else(invalid)?;
        let status = process.0.take_status().ok_or_else(invalid)?;
        Ok(Self {
            _process: process,
            stdin: Box::new(stdin),
            stdout: Box::new(stdout),
            resize,
            exit: Box::pin(async move { exit_code(status.await.ok_or_else(|| failure(0))?) }),
        })
    }
}

impl Cluster {
    pub async fn open_shell(
        &self,
        object: &ObjectRef,
        container: &str,
        cancel: CancellationToken,
    ) -> KResult<ShellIo> {
        let target = self.target.child_token();
        let setup = async {
            let kind = self.selected(object)?;
            pod(&kind, &object.name)?;
            let namespace = object.namespace.as_deref().ok_or_else(denied)?;
            if !segment(container) {
                return Err(denied());
            }
            let before = self.get(&kind, object).await?;
            let identity = container_identity(&before, container)?;
            let client = self.shell_client().await?;
            let tty = AttachParams::interactive_tty().container(container);
            let process = Api::<Pod>::namespaced(client, namespace)
                .exec(&object.name, COMMAND, &tty)
                .await
                .map_err(upgrade_failure)?;
            let io = ShellIo::new(process)?;
            // Kubernetes exec has no atomic UID precondition. Withhold the TTY
            // channels until the original container instance is verified again.
            let after = self.get(&kind, object).await?;
            if identity != container_identity(&after, container)? {
                return Err(container_unavailable());
            }
            Ok(io)
        };
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(failure(0)),
            _ = target.cancelled() => Err(failure(0)),
            result = tokio::time::timeout(Duration::from_secs(45), setup) => result.map_err(|_| failure(0))?,
        }
    }

    async fn shell_client(&self) -> KResult<Client> {
        let client = self.client.clone();
        let Auth::Credential(credential) = &self.target.auth else {
            return Ok(client);
        };
        let token = credential.token().await?;
        let authorization = bearer(&token)?;
        let oidc = self.target.oidc.then(|| credential.clone());
        // Api::exec builds its own request. Add the header before passing it
        // to the existing transport, preserving TLS trust and client identity.
        Ok(Client::new(
            service_fn(move |mut request: Request<Body>| {
                request
                    .headers_mut()
                    .insert(AUTHORIZATION, authorization.clone());
                let client = client.clone();
                let oidc = oidc.clone();
                let token = token.clone();
                async move {
                    let response = client.send(request).await?;
                    if response.status() == 401 {
                        if let Some(credential) = oidc {
                            credential.invalidate(&token).await;
                        }
                    }
                    Ok::<_, Error>(response)
                }
            }),
            &self.target.namespace,
        ))
    }
}

fn container_unavailable() -> AppError {
    AppError::new(
        "containerUnavailable",
        "kubernetes",
        "The selected container is no longer available or running.",
        false,
    )
}

fn container_identity<'a>(pod: &'a Value, container: &str) -> KResult<(&'static str, &'a str)> {
    if pod["apiVersion"] != "v1" || pod["kind"] != "Pod" {
        return Err(denied());
    }
    let mut groups = [
        ("containers", "containerStatuses"),
        ("initContainers", "initContainerStatuses"),
        ("ephemeralContainers", "ephemeralContainerStatuses"),
    ]
    .into_iter()
    .flat_map(|(spec, status)| {
        pod["spec"][spec]
            .as_array()
            .into_iter()
            .flatten()
            .filter(move |entry| entry["name"] == container)
            .map(move |_| status)
    });
    let group = groups.next().ok_or_else(container_unavailable)?;
    if groups.next().is_some() {
        return Err(container_unavailable());
    }
    let mut statuses = pod["status"][group]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|status| status["name"] == container);
    let status = statuses.next().ok_or_else(container_unavailable)?;
    let state = &status["state"];
    if statuses.next().is_some()
        || !state["running"].is_object()
        || !state["waiting"].is_null()
        || !state["terminated"].is_null()
    {
        return Err(container_unavailable());
    }
    let id = status["containerID"]
        .as_str()
        .filter(|id| !id.trim().is_empty())
        .ok_or_else(container_unavailable)?;
    Ok((group, id))
}

fn upgrade_failure(error: Error) -> AppError {
    match error {
        Error::UpgradeConnection(UpgradeConnectionError::ProtocolSwitch(status)) => {
            failure(status.as_u16())
        }
        error => send_failure(error),
    }
}

fn exit_code(status: Status) -> KResult<Option<i32>> {
    if status.status.as_deref() == Some("Success") {
        return Ok(Some(0));
    }
    if status.reason.as_deref() == Some("NonZeroExitCode") {
        return Ok(status
            .details
            .and_then(|details| details.causes)
            .and_then(|causes| {
                causes
                    .into_iter()
                    .find(|cause| cause.reason.as_deref() == Some("ExitCode"))
            })
            .and_then(|cause| cause.message?.parse().ok()));
    }
    Err(AppError::new(
        "shellUnavailable",
        "kubernetes",
        "The container shell is unavailable.",
        false,
    ))
}

#[cfg(test)]
mod tests;
