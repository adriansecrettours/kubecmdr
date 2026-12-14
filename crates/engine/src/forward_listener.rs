use kubecmdr_cluster::{Cluster, ForwardChannel, ForwardTarget};
use kubecmdr_core::{AppError, KResult};
use std::{net::Ipv4Addr, time::Duration};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::watch,
    task::JoinSet,
    time::{sleep, timeout, Instant},
};
use tokio_util::sync::CancellationToken;

#[cfg(test)]
mod tests;

const CLIENT_LIMIT: usize = 32;
const SETUP: Duration = Duration::from_secs(10);
const MONITOR: Duration = Duration::from_secs(10);
const RETRY: Duration = Duration::from_secs(2);
const GRACE: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum LinkState {
    Active,
    Reconnecting,
}

pub(crate) struct Listener {
    socket: TcpListener,
    port: u16,
    cluster: Cluster,
    target: ForwardTarget,
    warm: Option<ForwardChannel>,
    cancel: CancellationToken,
}

fn timed_out(_: tokio::time::error::Elapsed) -> AppError {
    AppError::new(
        "network",
        "portForward",
        "The Kubernetes API did not respond in time.",
        true,
    )
}

fn bind_error(error: std::io::Error) -> AppError {
    let message = match error.kind() {
        std::io::ErrorKind::AddrInUse => {
            "That local port is in use. Choose another or leave it blank."
        }
        std::io::ErrorKind::PermissionDenied => {
            "Permission denied. Choose another local port or leave it blank."
        }
        _ => "The local port could not be opened.",
    };
    AppError::new("forwardBind", "portForward", message, false)
}

async fn channel(
    cluster: &Cluster,
    target: &ForwardTarget,
    warm: Option<ForwardChannel>,
) -> KResult<ForwardChannel> {
    timeout(SETUP, async {
        cluster.recheck_forward(target).await?;
        if let Some(channel) = warm.filter(ForwardChannel::healthy) {
            return Ok(channel);
        }
        let channel = cluster.open_forward(target).await?;
        // Kubernetes addresses the upgrade by name. Check the UID again before relaying bytes.
        cluster.recheck_forward(target).await?;
        Ok(channel)
    })
    .await
    .map_err(timed_out)?
}

pub(crate) async fn prepare(
    cluster: Cluster,
    target: ForwardTarget,
    local: Option<u16>,
    cancel: CancellationToken,
) -> KResult<Listener> {
    if local == Some(0) {
        return Err(AppError::new(
            "invalidPort",
            "portForward",
            "Enter a local port from 1 to 65535 or leave it blank.",
            false,
        ));
    }
    let (socket, warm) = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(crate::obsolete()),
        result = async {
            let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, local.unwrap_or(0))).await.map_err(bind_error)?;
            let warm = channel(&cluster, &target, None).await?;
            KResult::Ok((socket, warm))
        } => result?,
    };
    let port = socket.local_addr().map_err(bind_error)?.port();
    Ok(Listener {
        socket,
        port,
        cluster,
        target,
        warm: Some(warm),
        cancel,
    })
}

type Pending = JoinSet<KResult<(ForwardChannel, TcpStream)>>;

impl Listener {
    pub(crate) fn port(&self) -> u16 {
        self.port
    }

    pub(crate) async fn run(mut self, status: watch::Sender<LinkState>) -> KResult<()> {
        let mut pending = Pending::new();
        let mut streams = JoinSet::new();
        let cancel = self.cancel.clone();
        let result = tokio::select! {
            biased;
            _ = cancel.cancelled() => Ok(()),
            result = self.serve(status,&mut pending,&mut streams) => result,
        };
        drop(self);
        streams.abort_all();
        pending.shutdown().await;
        streams.shutdown().await;
        result
    }

    async fn serve(
        &mut self,
        status: watch::Sender<LinkState>,
        pending: &mut Pending,
        streams: &mut JoinSet<()>,
    ) -> KResult<()> {
        let mut deadline = None;
        loop {
            let check = monitor(&self.cluster, &self.target, deadline);
            tokio::pin!(check);
            let result = loop {
                tokio::select! {
                    biased;
                    result = &mut check => break result,
                    Some(result) = pending.join_next(), if !pending.is_empty() => {
                        let setup = result.map_err(|_| AppError::new(
                            "forwardSetup", "portForward", "The port-forward connection failed.", false,
                        ))?;
                        match setup {
                            Ok((channel, socket)) => {
                                // A single client closing does not terminate the listener.
                                streams.spawn(async move { let _ = channel.relay(socket).await; });
                            }
                            Err(error) => break Err(error),
                        }
                    }
                    Some(_) = streams.join_next(), if !streams.is_empty() => {}
                    accepted = self.socket.accept() => {
                        let (socket, _) = accepted.map_err(|_| AppError::new(
                            "forwardAccept", "portForward", "The local listener failed.", false,
                        ))?;
                        if deadline.is_some() || pending.len() + streams.len() >= CLIENT_LIMIT {
                            continue;
                        }
                        let cluster = self.cluster.clone();
                        let target = self.target.clone();
                        let warm = self.warm.take();
                        pending.spawn(async move {
                            Ok((channel(&cluster, &target, warm).await?, socket))
                        });
                    }
                }
            };
            match result {
                Ok(recovered) => {
                    if let Some(channel) = recovered {
                        self.warm = Some(channel);
                        deadline = None;
                        status.send_replace(LinkState::Active);
                    }
                    self.warm = self.warm.take().filter(ForwardChannel::healthy);
                }
                Err(error) if !error.retryable => return Err(error),
                Err(_) if deadline.is_none() => {
                    deadline = Some(Instant::now() + GRACE);
                    status.send_replace(LinkState::Reconnecting);
                    self.warm = None;
                    // In-flight setups must not admit new clients during recovery.
                    pending.abort_all();
                    while let Some(result) = pending.join_next().await {
                        // A concurrent setup may already have confirmed target loss.
                        if let Ok(Err(error)) = result {
                            if !error.retryable {
                                return Err(error);
                            }
                        }
                    }
                }
                Err(_) => {} // A failed retry never extends the original deadline.
            }
        }
    }
}

async fn monitor(
    cluster: &Cluster,
    target: &ForwardTarget,
    deadline: Option<Instant>,
) -> KResult<Option<ForwardChannel>> {
    let Some(end) = deadline else {
        sleep(MONITOR).await;
        timeout(SETUP, cluster.recheck_forward(target))
            .await
            .map_err(timed_out)??;
        return Ok(None);
    };
    // A successful resource read alone cannot establish that upgrades work.
    let check = async {
        sleep(RETRY).await;
        channel(cluster, target, None).await.map(Some)
    };
    tokio::select! {
        biased;
        _ = tokio::time::sleep_until(end) => Err(AppError::new(
            "forwardTimeout", "portForward", "Could not reconnect to the Kubernetes API within 30 seconds.", false,
        )),
        result = check => result,
    }
}
