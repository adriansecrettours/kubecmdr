mod commands;
mod forward_listener;
mod forwards;
mod shell;
mod streams;
mod volume;
mod yaml;
pub use volume::{HelperImage, VolumePolicy};

use kubecmdr_cluster::Cluster;
use kubecmdr_core::*;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio_util::sync::CancellationToken;

/// One engine per host profile. Each tab/window gets its own registry.
#[derive(Default)]
pub struct Engine {
    owners: Mutex<HashMap<SessionId, Arc<Owner>>>,
    sessions: Sessions,
}
struct Owner {
    registry: Registry,
    yaml_edits: bool,
    files_allowed: bool,
    volume_policy: VolumePolicy,
    file_slots: Arc<tokio::sync::Semaphore>,
    life: CancellationToken,
    state: Arc<Mutex<State>>,
}
#[derive(Default)]
struct State {
    account: Option<AccountId>,
    selection: CancellationToken,
    active: Option<Cluster>,
    files_enabled: Option<ConnectionId>,
    forwards: forwards::ForwardRegistry,
    connected: Option<(Selection, ConnectionId)>,
    accounts: HashMap<AccountId, CancellationToken>,
    edit: Option<yaml::Slot>,
    volumes: volume::Volumes,
    shells: HashMap<(ConnectionId, SubscriptionId), shell::Control>,
}
fn expired() -> AppError {
    AppError::new("invalidSession", "session", "Session unavailable.", false)
}
fn obsolete() -> AppError {
    AppError::new(
        "invalidConnection",
        "connection",
        "Selection unavailable.",
        false,
    )
}
impl Engine {
    pub fn register(&self, registry: Registry) -> SessionId {
        let enabled = registry.mode() != Mode::Hosted;
        self.register_with_options(registry, enabled, enabled)
    }

    pub fn register_with_options(
        &self,
        registry: Registry,
        yaml_edits: bool,
        files_allowed: bool,
    ) -> SessionId {
        self.register_with_volume(registry, yaml_edits, files_allowed, VolumePolicy::Disabled)
    }

    pub fn register_with_volume(
        &self,
        registry: Registry,
        yaml_edits: bool,
        files_allowed: bool,
        volume_policy: VolumePolicy,
    ) -> SessionId {
        let id = SessionId::new();
        self.owners.lock().unwrap().insert(
            id,
            Arc::new(Owner {
                registry,
                yaml_edits,
                files_allowed,
                volume_policy,
                file_slots: Arc::new(tokio::sync::Semaphore::new(2)),
                life: CancellationToken::new(),
                state: Arc::default(),
            }),
        );
        id
    }
    fn owner(&self, id: SessionId) -> KResult<Arc<Owner>> {
        self.owners
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or_else(expired)
    }
    /// Called by the host for session expiry or window close.
    pub fn expire(&self, id: SessionId) {
        if let Some(owner) = self.owners.lock().unwrap().remove(&id) {
            owner.life.cancel();
            if let Ok(local) = owner.registry.provider(ProviderKind::Kubeconfig) {
                local.oidc_expire();
            }
            self.clear(id, &mut owner.state.lock().unwrap());
        }
    }
    fn clear(&self, id: SessionId, state: &mut State) {
        state.selection.cancel();
        state.edit = None;
        state.volumes.disconnect();
        state.forwards = forwards::ForwardRegistry::default();
        state.active = None;
        state.files_enabled = None;
        state.connected = None;
        state.account = None;
        self.sessions.close_owner(id);
        state.shells.clear();
    }
    fn revoke(&self, id: SessionId, mode: Mode, account: AccountId, forgotten: bool) {
        for (&other, owner) in self.owners.lock().unwrap().iter() {
            if other == id || (mode != Mode::Hosted && owner.registry.mode() == mode) {
                for kind in owner.registry.providers() {
                    owner.registry.provider(kind).unwrap().evict(account);
                }
                let mut state = owner.state.lock().unwrap();
                state.accounts.entry(account).or_default().cancel();
                // Stop in-flight reads even on a partial failure, but let the
                // user retry Forget against the remaining profile reference.
                if !forgotten {
                    state.accounts.remove(&account);
                }
                if state.account == Some(account) {
                    self.clear(other, &mut state)
                }
            }
        }
    }
    fn cluster(
        &self,
        id: SessionId,
        owner: &Owner,
        connection: ConnectionId,
    ) -> KResult<(Cluster, CancellationToken)> {
        let state = owner.state.lock().unwrap();
        let token = self.sessions.get(id, connection)?.child_token();
        Ok((state.active.clone().ok_or_else(obsolete)?, token))
    }
}
