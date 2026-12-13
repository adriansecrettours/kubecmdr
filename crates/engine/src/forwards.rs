use super::*;
use crate::forward_listener::{self, LinkState};
use std::{collections::VecDeque, sync::Weak, time::Duration};
use tokio::{sync::watch, time::timeout};

pub(super) fn supported(mode: Mode) -> bool {
    mode == Mode::LocalWeb || (mode == Mode::Desktop && cfg!(target_os = "macos"))
}

#[derive(Default)]
pub(super) struct ForwardRegistry {
    entries: Vec<Entry>,
    failures: VecDeque<ForwardFailure>,
}

struct Entry {
    forward: Forward,
    status: Option<watch::Receiver<LinkState>>,
    cancel: CancellationToken,
    done: CancellationToken,
}

impl ForwardRegistry {
    fn snapshot(&self) -> Reply {
        let items = self
            .entries
            .iter()
            .filter_map(|entry| {
                let mut item = entry.forward.clone();
                item.status = match *entry.status.as_ref()?.borrow() {
                    LinkState::Active => ForwardStatus::Active,
                    LinkState::Reconnecting => ForwardStatus::Reconnecting,
                };
                Some(item)
            })
            .collect();
        Reply::Forwards {
            items,
            failures: self.failures.iter().cloned().collect(),
        }
    }
}

// Owned first by the request, then by the listener. Dropping either future
// releases only this reservation, even if a new selection has the same Pod.
struct Reservation {
    state: Weak<Mutex<State>>,
    id: ForwardId,
    done: CancellationToken,
    failure: Option<AppError>,
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if let Some(state) = self.state.upgrade() {
            let mut state = state.lock().unwrap();
            let registry = &mut state.forwards;
            if let Some(index) = registry
                .entries
                .iter()
                .position(|e| e.forward.id == self.id)
            {
                let entry = registry.entries.remove(index);
                if let Some(error) = self.failure.take().filter(|_| !entry.cancel.is_cancelled()) {
                    if registry.failures.len() == 32 {
                        registry.failures.pop_front();
                    }
                    registry.failures.push_back(ForwardFailure {
                        id: self.id,
                        message: error.message,
                    });
                }
            }
        }
        self.done.cancel();
    }
}

impl Engine {
    pub(super) async fn forward_command(
        &self,
        id: SessionId,
        owner: &Owner,
        cmd: Command,
    ) -> KResult<Reply> {
        if !supported(owner.registry.mode()) {
            return Err(AppError::new(
                "forwardUnsupported",
                "portForward",
                "Port forwarding is unavailable on this host.",
                false,
            ));
        }
        match cmd {
            Command::StartForward {
                object,
                remote,
                local,
                scheme,
            } => {
                self.start_forward(id, owner, object, remote, local, scheme)
                    .await
            }
            Command::ListForwards { connection } => self.forward_snapshot(id, owner, connection),
            Command::StopForward {
                connection,
                id: forward_id,
            } => {
                let done = {
                    let state = owner.state.lock().unwrap();
                    self.sessions.get(id, connection)?;
                    let entry = state
                        .forwards
                        .entries
                        .iter()
                        .find(|e| e.forward.id == forward_id)
                        .ok_or_else(obsolete)?;
                    entry.cancel.cancel();
                    entry.done.clone()
                };
                done.cancelled().await;
                self.forward_snapshot(id, owner, connection)
            }
            _ => unreachable!(),
        }
    }

    fn forward_snapshot(
        &self,
        id: SessionId,
        owner: &Owner,
        connection: ConnectionId,
    ) -> KResult<Reply> {
        let state = owner.state.lock().unwrap();
        self.sessions.get(id, connection)?;
        Ok(state.forwards.snapshot())
    }

    async fn start_forward(
        &self,
        id: SessionId,
        owner: &Owner,
        object: ObjectRef,
        remote: u16,
        local: Option<u16>,
        scheme: Scheme,
    ) -> KResult<Reply> {
        let connection = object.view.connection;
        let (cluster, cancel, mut reservation) = {
            let mut state = owner.state.lock().unwrap();
            let cancel = self.sessions.get(id, connection)?.child_token();
            let cluster = state.active.clone().ok_or_else(obsolete)?;
            let kind = cluster.forward_kind(&object)?;
            let namespace = object.namespace.clone().ok_or_else(obsolete)?;
            if remote == 0 || local == Some(0) {
                return Err(AppError::new(
                    "invalidPort",
                    "portForward",
                    "Enter a port from 1 to 65535.",
                    false,
                ));
            }
            if state.forwards.entries.iter().any(|entry| {
                let f = &entry.forward;
                f.kind == kind
                    && f.namespace == namespace
                    && f.uid == object.uid
                    && f.remote == remote
            }) {
                return Err(AppError::new(
                    "forwardDuplicate",
                    "portForward",
                    "This port is already forwarding or starting.",
                    false,
                ));
            }
            let id = ForwardId::new();
            let done = CancellationToken::new();
            state.forwards.entries.push(Entry {
                forward: Forward {
                    id,
                    kind,
                    namespace,
                    name: object.name.clone(),
                    uid: object.uid.clone(),
                    remote,
                    local: 0,
                    scheme,
                    status: ForwardStatus::Active,
                },
                status: None,
                cancel: cancel.clone(),
                done: done.clone(),
            });
            (
                cluster,
                cancel,
                Reservation {
                    state: Arc::downgrade(&owner.state),
                    id,
                    done,
                    failure: None,
                },
            )
        };
        let target = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(obsolete()),
            result = timeout(Duration::from_secs(10), cluster.resolve_forward(&object, remote)) => {
                result.map_err(|_| AppError::new(
                    "network", "portForward", "The Kubernetes API did not respond in time.", true,
                ))??
            }
        };
        let listener = forward_listener::prepare(cluster, target, local, cancel.clone()).await?;
        let (tx, rx) = watch::channel(LinkState::Active);
        let mut state = owner.state.lock().unwrap();
        self.sessions.get(id, connection)?;
        let entry = state
            .forwards
            .entries
            .iter_mut()
            .find(|e| e.forward.id == reservation.id)
            .ok_or_else(obsolete)?;
        if cancel.is_cancelled() {
            return Err(obsolete());
        }
        entry.forward.local = listener.port();
        entry.status = Some(rx);
        let forward = entry.forward.clone();
        tokio::spawn(async move {
            reservation.failure = listener.run(tx).await.err();
            drop(reservation);
        });
        Ok(Reply::ForwardStarted { forward })
    }
}
