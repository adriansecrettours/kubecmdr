use super::*;
pub use kubecmdr_cluster::volume::HelperImage;
use kubecmdr_cluster::volume::{self as cluster, Inspection, ReadOp, VolumeSession};
use std::collections::HashSet;
use tokio::time::{Duration, Instant};

#[derive(Clone, Default)]
pub enum VolumePolicy {
    #[default]
    Disabled,
    Local {
        image: HelperImage,
    },
    Hosted {
        image: HelperImage,
        /// Exact (GKE resource path @ resolved HTTPS endpoint, namespace).
        allowlist: HashSet<(String, String)>,
    },
}

fn denied() -> AppError {
    AppError::new(
        "volumePolicy",
        "browseVolume",
        "Volume browsing is disabled for this cluster or namespace.",
        false,
    )
}

fn stale() -> AppError {
    AppError::new(
        "volumeExpired",
        "browseVolume",
        "Volume authorization unavailable. Open Browse Files again.",
        false,
    )
}

impl Owner {
    fn authorize(
        &self,
        state: &State,
        target: &Target,
        ns: Option<&str>,
    ) -> KResult<(String, HelperImage)> {
        let endpoint = target.endpoint().as_str().trim_end_matches('/');
        match (&self.volume_policy, self.registry.mode()) {
            (VolumePolicy::Local { image }, Mode::LocalWeb | Mode::Desktop) => {
                Ok((endpoint.to_owned(), image.clone()))
            }
            (VolumePolicy::Hosted { image, allowlist }, Mode::Hosted) => {
                // GKE validates this full resource path on resolve. Include the
                // actual endpoint too, since private IPs can overlap across projects.
                let Some((
                    Selection::Google {
                        project,
                        location,
                        cluster,
                        ..
                    },
                    _,
                )) = &state.connected
                else {
                    return Err(denied());
                };
                let identity = format!(
                    "projects/{project}/locations/{location}/clusters/{cluster}@{endpoint}"
                );
                if !allowlist.iter().any(|(name, namespace)| {
                    name == &identity && ns.is_none_or(|ns| ns == namespace)
                }) {
                    return Err(denied());
                }
                Ok((identity, image.clone()))
            }
            _ => Err(denied()),
        }
    }
}

struct Pending {
    checked: Inspection,
    expires: Instant,
}

impl Pending {
    fn new(checked: Inspection, seconds: u64) -> Self {
        Self {
            checked,
            expires: Instant::now() + Duration::from_secs(seconds),
        }
    }
    fn valid(&self) -> bool {
        Instant::now() < self.expires
    }
}

const WEB_LEASE: Duration = Duration::from_secs(20);

// An idle HTTP stream can remain writable after the browser is gone.
// Only a fresh acknowledgement from the attached web window renews it.
fn web_lease(life: CancellationToken) -> tokio::sync::watch::Sender<Instant> {
    let (tx, mut rx) = tokio::sync::watch::channel(Instant::now() + WEB_LEASE);
    tokio::spawn(async move {
        loop {
            let deadline = *rx.borrow_and_update();
            tokio::select! {
                biased;
                _ = life.cancelled() => return,
                changed = rx.changed() => if changed.is_err() { return },
                _ = tokio::time::sleep_until(deadline) => {
                    life.cancel();
                    return;
                }
            }
        }
    });
    tx
}

struct Running {
    lease: Option<tokio::sync::watch::Sender<Instant>>,
    connection: ConnectionId,
    generation: u64,
    pv_uid: String,
    life: CancellationToken,
    reads: CancellationToken,
    session: Option<Arc<VolumeSession>>,
}

// This receiver carries only the cleanup result, never a session or cluster.
// The original authenticated owner can still learn which Job needs attention
// after every access capability has been revoked on disconnect.
type CleanupResult = tokio::sync::watch::Receiver<Option<(Instant, Cleanup)>>;
#[derive(Default)]
pub(super) struct Volumes {
    offers: HashMap<String, Pending>,
    tickets: HashMap<String, Pending>,
    handles: HashMap<String, Pending>,
    running: HashMap<String, Running>,
    results: HashMap<String, CleanupResult>,
}

impl Volumes {
    pub(super) fn disconnect(&mut self) {
        self.offers.clear();
        self.tickets.clear();
        self.handles.clear();
        for (_, running) in self.running.drain() {
            running.life.cancel();
        }
        self.prune();
    }

    fn prune(&mut self) {
        self.offers.retain(|_, p| p.valid());
        self.tickets.retain(|_, p| p.valid());
        self.handles.retain(|_, p| p.valid());
        self.results.retain(|_, result| match &*result.borrow() {
            Some((expires, _)) => Instant::now() < *expires,
            None => result.has_changed().is_ok(),
        });
        self.running
            .retain(|_, r| r.session.is_some() || !r.life.is_cancelled());
    }
    fn reserved(&self, pv_uid: &str) -> bool {
        self.tickets
            .values()
            .chain(self.handles.values())
            .any(|p| p.checked.placement.pv_uid == pv_uid)
            || self.running.values().any(|r| {
                r.pv_uid == pv_uid
                    && r.session
                        .as_ref()
                        .is_none_or(|s| s.status().borrow().cleanup.is_none())
            })
    }
}

impl Engine {
    pub(super) async fn inspect_volume(
        &self,
        id: SessionId,
        owner: &Owner,
        object: ObjectRef,
        create_priority: bool,
        recovery_namespace: Option<&str>,
    ) -> KResult<Reply> {
        let connection = object.view.connection;
        let (cluster, cancel) = self.cluster(id, owner, connection)?;
        let target = self.sessions.get(id, connection)?;
        let hosted = owner.registry.mode() == Mode::Hosted;
        owner.authorize(
            &owner.state.lock().unwrap(),
            &target,
            object.namespace.as_deref(),
        )?;
        if hosted && (create_priority || recovery_namespace.is_some()) {
            return Err(denied());
        }
        let inspect = || {
            cluster.inspect_volume_authorized(&object, recovery_namespace, |ns, temporary_claim| {
                if hosted && temporary_claim {
                    return Err(AppError::new(
                        "volumePolicy",
                        "inspectVolume",
                        "Released volumes can only be browsed in local web or desktop mode.",
                        false,
                    ));
                }
                let state = owner.state.lock().unwrap();
                self.sessions.get(id, connection)?;
                owner.authorize(&state, &target, Some(ns))?;
                Ok(())
            })
        };
        let preflight = async {
            let missing = match inspect().await {
                Err(e) if e.code == "volumePriorityMissing" => e,
                result => return result,
            };
            if hosted || !cluster.can_create_browser_priority().await? {
                return Err(AppError::new("volumePriorityRequired","browseVolume",
                    "The kubecmdr-volume-browser PriorityClass is missing. Ask the cluster operator to create it with value -1, globalDefault false and preemptionPolicy Never.",false));
            }
            if !create_priority {
                return Err(missing);
            }
            self.sessions.get(id, connection)?;
            cluster.create_browser_priority().await?;
            inspect().await
        };
        let checked = tokio::select! {
            biased;
            _=cancel.cancelled()=>return Err(obsolete()),
            checked=preflight=>checked?,
        };
        let mut state = owner.state.lock().unwrap();
        self.sessions.get(id, connection)?;
        let p = &checked.placement;
        let (cluster, image) = owner.authorize(&state, &target, Some(&p.namespace))?;
        let token = volume_capability();
        let offer = VolumeOffer {
            offer: token.clone().into(),
            cluster,
            namespace: p.namespace.clone(),
            claim: p.claim.clone(),
            claim_uid: p.claim_uid.clone(),
            pv: p.pv.clone(),
            pv_uid: p.pv_uid.clone(),
            mode: p.modes.iter().cloned().collect::<Vec<_>>().join(", "),
            consumers: p.consumer_names.iter().cloned().collect(),
            image: image.as_str().to_owned(),
            can_extend: checked.can_extend,
            hosted,
            temporary_claim: checked.temporary_claim(),
        };
        state.volumes.prune();
        state
            .volumes
            .offers
            .insert(token, Pending::new(checked, 60));
        Ok(Reply::VolumeOffer { offer })
    }

    pub(super) fn confirm_volume(
        &self,
        id: SessionId,
        owner: &Owner,
        offer: &str,
        trusted: bool,
        confirm_rebind: bool,
    ) -> KResult<Reply> {
        let mut state = owner.state.lock().unwrap();
        state.volumes.prune();
        let checked = state
            .volumes
            .offers
            .remove(offer)
            .ok_or_else(stale)?
            .checked;
        let target = self.sessions.get(id, checked.object.view.connection)?;
        owner.authorize(&state, &target, Some(&checked.placement.namespace))?;
        if owner.registry.mode() != Mode::Hosted && !trusted {
            return Err(AppError::new(
                "volumeTrust",
                "startVolume",
                "Confirm trusted storage, writers and admission controls.",
                false,
            ));
        }
        if checked.temporary_claim() && owner.registry.mode() == Mode::Hosted {
            return Err(denied());
        }
        if checked.temporary_claim() && !confirm_rebind {
            return Err(AppError::new(
                "volumeRebind",
                "startVolume",
                "Confirm replacing the released volume’s claimRef with a temporary PVC.",
                false,
            ));
        }
        if state.volumes.reserved(&checked.placement.pv_uid) {
            return Err(AppError::new(
                "volumeBusy",
                "startVolume",
                "A volume browser already owns this claim.",
                false,
            ));
        }
        let ticket = volume_capability();
        state
            .volumes
            .tickets
            .insert(ticket.clone(), Pending::new(checked, 30));
        Ok(Reply::VolumeStarted {
            ticket: ticket.into(),
        })
    }

    pub(super) fn claim_volume(
        &self,
        id: SessionId,
        owner: &Owner,
        ticket: &str,
    ) -> KResult<Reply> {
        let mut state = owner.state.lock().unwrap();
        state.volumes.prune();
        let checked = state
            .volumes
            .tickets
            .remove(ticket)
            .ok_or_else(stale)?
            .checked;
        self.sessions.get(id, checked.object.view.connection)?;
        let handle = volume_capability();
        state
            .volumes
            .handles
            .insert(handle.clone(), Pending::new(checked, 10));
        Ok(Reply::VolumeClaimed {
            handle: handle.into(),
        })
    }

    pub(super) async fn attach_volume(
        &self,
        id: SessionId,
        owner: &Arc<Owner>,
        handle: &str,
    ) -> KResult<Feed> {
        // No work is dispatched for a blocked popup or abandoned ticket.
        // Consume the window's private capability exactly once for status.
        let (cluster, checked, image, life, reads, result_tx) = {
            let mut state = owner.state.lock().unwrap();
            state.volumes.prune();
            let checked = state
                .volumes
                .handles
                .remove(handle)
                .ok_or_else(stale)?
                .checked;
            let connection = checked.object.view.connection;
            let target = self.sessions.get(id, connection)?;
            let (_, image) =
                owner.authorize(&state, &target, Some(&checked.placement.namespace))?;
            let cluster = state.active.clone().ok_or_else(obsolete)?;
            let life = target.child_token();
            let reads = life.child_token();
            state.volumes.running.insert(
                handle.to_owned(),
                Running {
                    lease: matches!(owner.registry.mode(), Mode::LocalWeb | Mode::Hosted)
                        .then(|| web_lease(life.clone())),
                    connection,
                    generation: checked.object.view.generation,
                    pv_uid: checked.placement.pv_uid.clone(),
                    life: life.clone(),
                    reads: reads.clone(),
                    session: None,
                },
            );
            let (result_tx, result_rx) = tokio::sync::watch::channel(None);
            state.volumes.results.insert(handle.to_owned(), result_rx);
            (cluster, checked, image, life, reads, result_tx)
        };
        let generation = checked.object.view.generation;
        let (tx, feed) = Feed::channel(life.clone());
        let session = Arc::new(cluster.start_volume(checked, image, life.clone()).await?);
        // A concurrent disconnect may already have drained running. Still
        // supervise the cancelled session to completion for its result.
        if let Some(running) = owner.state.lock().unwrap().volumes.running.get_mut(handle) {
            running.session = Some(session.clone());
        }
        let owner = Arc::downgrade(owner);
        let handle = handle.to_owned();
        tokio::spawn(async move {
            let result = supervise(session, tx, life, reads, generation).await;
            let expires = Instant::now() + Duration::from_secs(60);
            result_tx.send_replace(Some((expires, result)));
            if let Some(owner) = owner.upgrade() {
                owner.state.lock().unwrap().volumes.running.remove(&handle);
            }
        });
        Ok(feed)
    }

    fn volume_access(
        &self,
        id: SessionId,
        state: &State,
        handle: &str,
    ) -> KResult<(u64, Arc<VolumeSession>, CancellationToken)> {
        let r = state.volumes.running.get(handle).ok_or_else(stale)?;
        self.sessions.get(id, r.connection)?;
        let session = r.session.clone().ok_or_else(stale)?;
        if r.reads.is_cancelled() || session.status().borrow().phase != "ready" {
            return Err(stale());
        }
        Ok((r.generation, session, r.reads.child_token()))
    }

    pub(super) fn volume_read(
        &self,
        id: SessionId,
        owner: &Owner,
        handle: &str,
        path: Redacted<String>,
        action: VolumeAction,
    ) -> KResult<Feed> {
        let state = owner.state.lock().unwrap();
        let (generation, session, cancel) = self.volume_access(id, &state, handle)?;
        let op = match action {
            VolumeAction::List => ReadOp::List,
            VolumeAction::Preview => ReadOp::Preview,
        };
        Ok(state.active.as_ref().ok_or_else(obsolete)?.snapshot_feed(
            generation,
            cancel,
            async move {
                let result = session.read(op, path.as_str()).await?;
                Ok(Payload::VolumeRead {
                    result: result.into(),
                })
            },
        ))
    }

    pub(super) fn ack_volume(&self, id: SessionId, owner: &Owner, handle: &str) -> KResult<Reply> {
        let state = owner.state.lock().unwrap();
        let running = state.volumes.running.get(handle).ok_or_else(stale)?;
        self.sessions.get(id, running.connection)?;
        let lease = running.lease.as_ref().ok_or_else(stale)?;
        let now = Instant::now();
        if running.reads.is_cancelled() || now >= *lease.borrow() {
            return Err(stale());
        }
        lease.send(now + WEB_LEASE).map_err(|_| stale())?;
        Ok(Reply::VolumeAcknowledged)
    }

    pub(super) async fn extend_volume(
        &self,
        id: SessionId,
        owner: &Owner,
        handle: &str,
    ) -> KResult<Reply> {
        let (_, session, cancel) = self.volume_access(id, &owner.state.lock().unwrap(), handle)?;
        tokio::select! {
            biased;
            _=cancel.cancelled()=>Err(stale()),
            result=session.extend()=>Ok(Reply::VolumeExtended{remaining:result?}),
        }
    }

    pub(super) async fn end_volume(
        &self,
        id: SessionId,
        owner: &Owner,
        handle: &str,
    ) -> KResult<Reply> {
        let (session, mut result) = {
            let mut state = owner.state.lock().unwrap();
            state.volumes.prune();
            if state
                .volumes
                .handles
                .remove(handle)
                .is_some_and(|p| p.valid())
            {
                return Ok(Reply::VolumeEnded {
                    cleanup: Cleanup::Released,
                });
            }
            let result = state.volumes.results.get(handle).ok_or_else(stale)?.clone();
            let session = if let Some(r) = state.volumes.running.get(handle) {
                self.sessions.get(id, r.connection)?;
                r.reads.cancel();
                if r.session.is_none() {
                    r.life.cancel();
                }
                r.session.clone()
            } else {
                None
            };
            (session, result)
        };
        let cleanup = if let Some(session) = session {
            cleanup(session.close().await)
        } else {
            loop {
                if let Some((_, cleanup)) = result.borrow_and_update().clone() {
                    break cleanup;
                }
                result.changed().await.map_err(|_| stale())?;
            }
        };
        Ok(Reply::VolumeEnded { cleanup })
    }
}

fn cleanup(value: cluster::Cleanup) -> Cleanup {
    match value {
        cluster::Cleanup::Released => Cleanup::Released,
        cluster::Cleanup::Pending { namespace, name } => Cleanup::Pending { namespace, name },
    }
}

// Independently retain the supervisor through teardown even after owner
// expiry. A blocked status consumer cannot keep renewing indefinitely.
async fn supervise(
    session: Arc<VolumeSession>,
    tx: tokio::sync::mpsc::Sender<KResult<Frame>>,
    life: CancellationToken,
    reads: CancellationToken,
    generation: u64,
) -> Cleanup {
    let subscription = SubscriptionId::new();
    let mut sequence = 0;
    let mut emit = |payload| {
        sequence += 1;
        if tx
            .try_send(Ok(Frame {
                generation,
                subscription,
                sequence,
                payload,
            }))
            .is_err()
        {
            life.cancel();
        }
    };
    let mut status = session.status();
    let mut last = String::new();
    eprintln!("Volume browser starting");
    loop {
        let current = status.borrow_and_update().clone();
        let terminal = current.phase == "ended";
        if terminal || current.phase == "ending" {
            reads.cancel()
        }
        let mut send = |phase: &str, cleanup: Option<Cleanup>| {
            emit(Payload::VolumeStatus {
                status: VolumeStatus {
                    phase: phase.to_owned(),
                    remaining: current.remaining,
                    reason: current.reason.clone(),
                    cleanup,
                },
            });
        };
        // A watch receiver may coalesce rapid startup or teardown transitions.
        if last.is_empty() && current.phase != "starting" {
            send("starting", None)
        }
        if terminal && last != "ending" {
            send("ending", None)
        }
        send(&current.phase, current.cleanup.map(cleanup));
        last = current.phase;
        if terminal || status.changed().await.is_err() {
            break;
        }
    }
    reads.cancel();
    let result = session.close().await;
    eprintln!("Volume browser ended, cleanup {result:?}");
    emit(Payload::End);
    cleanup(result)
}
