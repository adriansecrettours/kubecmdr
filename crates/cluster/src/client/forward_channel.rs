use super::{config, failure, invalid, send_failure, tls, Cluster, ForwardTarget};
use crate::policy::{denied, segment};
use futures_util::{
    future::{BoxFuture, Shared},
    FutureExt,
};
use k8s_openapi::api::core::v1::Pod;
use kube_client::{api::Portforwarder, client::UpgradeConnectionError, Api, Client, Error};
use kubecmdr_core::{AppError, Auth, KResult};
use std::{sync::Mutex, time::Duration};
use tokio::{
    io::{copy_bidirectional, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
};
use tokio_util::sync::CancellationToken;

// kube-client exposes the duplex stream as an opaque type.
trait Duplex: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Duplex for T {}

struct IdleStream {
    stream: Box<dyn Duplex>,
    greeting: Box<[u8; 8192]>,
    used: usize,
}

impl IdleStream {
    // A clean WebSocket close can shut down only the read half. Read past
    // any greeting to detect EOF, retaining at most 8 KiB for the first client.
    fn healthy(&mut self) -> bool {
        while self.used < self.greeting.len() {
            match self
                .stream
                .read(&mut self.greeting[self.used..])
                .now_or_never()
            {
                None => return true,
                Some(Ok(0) | Err(_)) => return false,
                Some(Ok(n)) => self.used += n,
            }
        }
        false
    }

    async fn relay(&mut self, socket: &mut TcpStream) -> std::io::Result<()> {
        socket.write_all(&self.greeting[..self.used]).await?;
        copy_bidirectional(socket, &mut self.stream).await?;
        Ok(())
    }
}

pub struct ForwardChannel {
    worker: Portforwarder,
    stream: Mutex<IdleStream>,
    failed: Shared<BoxFuture<'static, bool>>,
    cancel: CancellationToken,
}

impl Drop for ForwardChannel {
    fn drop(&mut self) {
        self.worker.abort();
    }
}

impl ForwardChannel {
    fn new(mut worker: Portforwarder, port: u16, cancel: CancellationToken) -> KResult<Self> {
        let (Some(stream), Some(error)) = (worker.take_stream(port), worker.take_error(port))
        else {
            worker.abort();
            return Err(invalid());
        };
        Ok(Self {
            worker,
            stream: Mutex::new(IdleStream {
                stream: Box::new(stream),
                greeting: Box::new([0; 8192]),
                used: 0,
            }),
            failed: error.map(|message| message.is_some()).boxed().shared(),
            cancel,
        })
    }

    pub fn healthy(&self) -> bool {
        if self.cancel.is_cancelled() || self.failed.clone().now_or_never().is_some() {
            return false;
        }
        self.stream.lock().unwrap().healthy()
    }

    pub async fn relay(mut self, mut socket: TcpStream) -> KResult<()> {
        let stream = self.stream.get_mut().unwrap();
        tokio::select! {
            biased;
            _ = self.cancel.cancelled() => Err(failure(0)),
            true = &mut self.failed => Err(stream_error()),
            result = stream.relay(&mut socket) => result.map_err(|_| stream_error()),
        }
    }
}

fn stream_error() -> AppError {
    AppError::new(
        "forwardStream",
        "portForward",
        "The port-forward stream closed unexpectedly.",
        false,
    )
}

fn upgrade_error(error: Error) -> AppError {
    let unsupported = || {
        AppError::new(
            "forwardUpgrade",
            "portForward",
            "The Kubernetes API or proxy does not support WebSocket port forwarding.",
            false,
        )
    };
    match error {
        Error::UpgradeConnection(UpgradeConnectionError::ProtocolSwitch(status)) => {
            match status.as_u16() {
                401 | 403 | 404 | 429 | 500..=599 => failure(status.as_u16()),
                _ => unsupported(),
            }
        }
        Error::UpgradeConnection(_) => unsupported(),
        Error::Api(response) => failure(response.code),
        _ => send_failure(error),
    }
}

impl Cluster {
    pub async fn open_forward(&self, target: &ForwardTarget) -> KResult<ForwardChannel> {
        let namespace = target.source.namespace.as_deref().ok_or_else(invalid)?;
        if !segment(namespace)
            || namespace.contains('.')
            || namespace.len() > 63
            || !segment(&target.pod_name)
            || target.pod_port == 0
        {
            return Err(denied());
        }
        let cancel = self.target.child_token();
        let open = async {
            let mut retried = false;
            loop {
                let mut config = config(&self.target)?;
                let auth = if let Auth::Credential(credential) = &self.target.auth {
                    let token = credential.token().await?;
                    config.auth_info.token = Some(token.expose().to_owned().into());
                    Some((credential, token))
                } else {
                    None
                };
                let client = Client::try_from(config).map_err(|_| tls())?;
                let pods = Api::<Pod>::namespaced(client, namespace);
                match pods
                    .portforward(&target.pod_name, &[target.pod_port])
                    .await
                    .map_err(upgrade_error)
                {
                    Ok(worker) => {
                        return ForwardChannel::new(worker, target.pod_port, cancel.clone())
                    }
                    Err(error) => {
                        if (!retried || self.target.oidc) && error.code == "unauthorized" {
                            if let Some((credential, token)) = auth {
                                credential.invalidate(&token).await;
                                if self.target.oidc {
                                    return Err(error);
                                }
                                retried = true;
                                continue;
                            }
                        }
                        return Err(error);
                    }
                }
            }
        };
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(failure(0)),
            result = tokio::time::timeout(Duration::from_secs(45), open) => result.map_err(|_|failure(0))?,
        }
    }
}
