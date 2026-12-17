use super::{
    client::{login_required, OidcClient},
    store::{Grant, LockedStore, SavePlan, Store},
    BindingKey, OidcBinding,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use kubecmdr_core::{
    AccessToken, AppError, Auth, BindingGeneration, Credential, KResult, OidcState, Target, Trust,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
    time::Duration,
};
use tokio::sync::watch;

#[cfg(test)]
mod tests;

const BUDGET: Duration = Duration::from_secs(45);

fn temporary() -> AppError {
    AppError::new(
        "oidcTemporary",
        "credentials",
        "OIDC renewal did not finish. Try again.",
        true,
    )
}
pub(super) fn changed() -> AppError {
    AppError::new(
        "oidcBindingChanged",
        "credentials",
        "Connection settings changed. Reconnect to continue.",
        false,
    )
}
fn unsaved() -> AppError {
    AppError::new(
        "oidcUnsaved",
        "credentials",
        "New credentials are only in memory. Retry saving before closing kubecmdr.",
        true,
    )
}

#[async_trait::async_trait]
trait IssuerApi: Send + Sync {
    fn now(&self) -> u64;
    async fn rotate(&self, b: &OidcBinding, previous: &Grant) -> KResult<Grant>;
}
struct Provider;
#[async_trait::async_trait]
impl IssuerApi for Provider {
    fn now(&self) -> u64 {
        chrono::Utc::now().timestamp() as u64
    }
    async fn rotate(&self, b: &OidcBinding, previous: &Grant) -> KResult<Grant> {
        OidcClient::discover(b).await?.refresh(previous).await
    }
}

// Imported JWTs are only scheduling hints. Kubernetes authenticates the token.
fn renewal_time(id: &str, acquired: Option<u64>) -> Option<u64> {
    #[derive(serde::Deserialize)]
    struct Header {
        alg: String,
    }
    #[derive(serde::Deserialize)]
    struct Claims {
        exp: u64,
    }
    let mut parts = id.split('.');
    let header: Header =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts.next()?).ok()?).ok()?;
    let Claims { exp } =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts.next()?).ok()?).ok()?;
    if header.alg.is_empty()
        || header.alg == "none"
        || URL_SAFE_NO_PAD.decode(parts.next()?).ok()?.is_empty()
        || parts.next().is_some()
    {
        return None;
    }
    let early = exp.saturating_sub(60);
    Some(match acquired {
        Some(start) if start < exp => early.max(start + (exp - start).div_ceil(2)),
        _ => early,
    })
}

pub(super) fn reread(b: &OidcBinding) -> KResult<OidcBinding> {
    let fresh = OidcBinding::read(&b.registered_path, &b.context)?.ok_or_else(changed)?;
    if fresh.key != b.key
        || fresh.target != b.target
        || fresh.namespace != b.namespace
        || fresh.issuer != b.issuer
        || fresh.client_id != b.client_id
        || fresh.client_secret != b.client_secret
        || fresh.issuer_ca != b.issuer_ca
        || fresh.scopes != b.scopes
    {
        return Err(changed());
    }
    Ok(fresh)
}

#[derive(Clone)]
struct Pending {
    binding: OidcBinding,
    login: bool,
    generation: String,
    grant: Grant,
}

type Generation = [u8; 32];
fn generation(id: &str) -> Generation {
    ring::digest::digest(&ring::digest::SHA256, id.as_bytes())
        .as_ref()
        .try_into()
        .unwrap()
}

// A subject is scoped to its exact issuer. These imported claims only
// restrict reuse. If either is unknown, require the exact same token.
#[derive(PartialEq)]
enum Identity {
    Subject { issuer: String, subject: String },
    Opaque(Generation),
}
fn identity(id: &str, issuer: &str) -> Identity {
    #[derive(serde::Deserialize)]
    struct Hint {
        iss: String,
        sub: String,
    }
    let hint = id
        .split('.')
        .nth(1)
        .and_then(|part| URL_SAFE_NO_PAD.decode(part).ok())
        .and_then(|bytes| serde_json::from_slice::<Hint>(&bytes).ok());
    match hint {
        Some(Hint { iss, sub })
            if iss == issuer && !sub.is_empty() && renewal_time(id, None).is_some() =>
        {
            Identity::Subject {
                issuer: iss,
                subject: sub,
            }
        }
        _ => Identity::Opaque(generation(id)),
    }
}
struct Bound {
    issuer: String,
    identity: Identity,
    generation: BindingGeneration,
}
#[derive(Default)]
struct State {
    active: Vec<Weak<Bound>>,
    login_required: Option<(Option<Generation>, Option<Generation>)>,
    current: Option<Generation>,
    rejected: bool,
    pending: Option<Pending>,
    flight: Option<watch::Receiver<Option<KResult<AccessToken>>>>,
}

fn fingerprint(grant: &Grant) -> (Option<Generation>, Option<Generation>) {
    (
        grant.id.as_deref().map(generation),
        grant.refresh.as_deref().map(generation),
    )
}

impl State {
    // Called while the file lock orders observations across requests and login.
    fn observe(&mut self, issuer: &str, grant: &Grant) {
        let next = grant.id.as_deref().map(|id| identity(id, issuer));
        self.active.retain(|weak| {
            let Some(bound) = weak.upgrade() else {
                return false;
            };
            if bound.issuer != issuer || Some(&bound.identity) != next.as_ref() {
                bound.generation.cancel();
            }
            !bound.generation.is_cancelled()
        });
        if self.login_required != Some(fingerprint(grant)) {
            self.login_required = None;
        }
    }
}

#[derive(Clone)]
pub(crate) struct Renewals {
    pub(crate) store: Store,
    issuer: Arc<dyn IssuerApi>,
    states: Arc<Mutex<HashMap<BindingKey, State>>>,
}

pub(super) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> KResult<T> + Send + 'static,
) -> KResult<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| temporary())?
}

impl Renewals {
    pub(crate) fn new(store: Store) -> Self {
        Self::with_issuer(store, Arc::new(Provider))
    }
    fn with_issuer(store: Store, issuer: Arc<dyn IssuerApi>) -> Self {
        Self {
            store,
            issuer,
            states: Arc::default(),
        }
    }

    pub(crate) async fn connect(&self, b: OidcBinding) -> KResult<Target> {
        let credential = self.credential(b.clone());
        let token = credential.token().await?;
        let bound = Arc::new(Bound {
            issuer: b.issuer.clone(),
            identity: identity(token.expose(), &b.issuer),
            generation: BindingGeneration::new(),
        });
        let mut states = self.states.lock().unwrap();
        let state = states.entry(b.key.clone()).or_default();
        if state.current != Some(generation(token.expose())) || state.rejected {
            return Err(changed());
        }
        state.active.push(Arc::downgrade(&bound));
        drop(states);
        let auth = Arc::new(Guarded {
            credential,
            bound: bound.clone(),
        });
        let trust = b
            .target
            .ca
            .clone()
            .map(Trust::CaPem)
            .unwrap_or(Trust::System);
        let mut target = Target::new(&b.target.server, trust, Auth::Credential(auth.clone()))?;
        target.namespace = b.namespace.clone();
        target.oidc = true;
        target.bind_generation(&bound.generation);
        let stop = target.child_token();
        let weak = Arc::downgrade(&auth);
        let service = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _=stop.cancelled()=>break,
                    _=tokio::time::sleep(Duration::from_secs(2))=>{}
                }
                let Some(auth) = weak.upgrade() else { break };
                let service = service.clone();
                let b = b.clone();
                // No discovery or renewal from this watcher. A concurrent
                // exchange owns the file and will publish its own observation.
                if blocking(move || {
                    reread(&b)?;
                    if let Some(lock) = service.store.try_lock(&b.key.path)? {
                        let grant = lock.load(&reread(&b)?)?;
                        service
                            .states
                            .lock()
                            .unwrap()
                            .entry(b.key)
                            .or_default()
                            .observe(&b.issuer, &grant);
                    }
                    Ok(())
                })
                .await
                .is_err()
                {
                    auth.bound.generation.cancel();
                    break;
                }
            }
        });
        Ok(target)
    }

    // The file lock serializes observations and saves. Never hold the
    // in-memory map lock across a Keychain call.
    fn pending_current(&self, lock: &LockedStore, b: &OidcBinding) -> KResult<bool> {
        let prior = {
            let states = self.states.lock().unwrap();
            let Some(pending) = states.get(&b.key).and_then(|state| state.pending.as_ref()) else {
                return Ok(false);
            };
            (pending.binding.id_token == b.id_token
                && pending.binding.refresh_token == b.refresh_token)
                .then(|| pending.generation.clone())
        };
        if let Some(generation) = prior {
            if generation == lock.generation(&b.key)? {
                return Ok(true);
            }
        }
        // An external replacement or a completed shared rename wins.
        self.states.lock().unwrap().get_mut(&b.key).unwrap().pending = None;
        Ok(false)
    }

    pub(super) fn status(&self, b: &OidcBinding) -> KResult<OidcState> {
        let lock = self.store.lock(&b.key.path)?;
        let b = reread(b)?;
        // A denied Keychain read must not hide a rotation held in memory.
        if self.pending_current(&lock, &b).unwrap_or(true) {
            return Ok(OidcState::Unsaved);
        }
        let grant = lock.load(&b)?;
        let mut states = self.states.lock().unwrap();
        let state = states.entry(b.key).or_default();
        state.observe(&b.issuer, &grant);
        let usable = grant.id.as_deref().is_some_and(|id| {
            !(state.current == Some(generation(id)) && state.rejected)
                && renewal_time(id, grant.acquired).is_some_and(|due| self.issuer.now() < due)
        });
        let refresh = grant.refresh.as_ref().is_some_and(|s| !s.trim().is_empty());
        Ok(
            if grant.recovery || state.login_required.is_some() || (!usable && !refresh) {
                OidcState::Login
            } else if !refresh {
                OidcState::NoRefresh
            } else {
                OidcState::Ready
            },
        )
    }

    pub(crate) fn credential(&self, b: OidcBinding) -> Arc<dyn Credential> {
        Arc::new(LocalCredential {
            service: self.clone(),
            binding: b,
        })
    }

    pub(super) async fn lock(&self, key: &BindingKey) -> KResult<LockedStore> {
        loop {
            let store = self.store.clone();
            let path = key.path.clone();
            if let Some(lock) = blocking(move || store.try_lock(&path)).await? {
                return Ok(lock);
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    // One leader per named user. The receiver lives in the map even if every
    // request is cancelled, so a reconnect can join an outstanding exchange.
    async fn token(&self, b: &OidcBinding, deadline: tokio::time::Instant) -> KResult<AccessToken> {
        loop {
            let (mut result, leader) = {
                let mut states = self.states.lock().unwrap();
                let state = states.entry(b.key.clone()).or_default();
                if let Some(rx) = &state.flight {
                    (rx.clone(), false)
                } else {
                    let (tx, rx) = watch::channel(None);
                    state.flight = Some(rx.clone());
                    let service = self.clone();
                    let binding = b.clone();
                    tokio::spawn(async move {
                        let answer = tokio::time::timeout_at(deadline, service.renew(&binding))
                            .await
                            .unwrap_or_else(|_| Err(temporary()));
                        let mut states = service.states.lock().unwrap();
                        states.get_mut(&binding.key).unwrap().flight = None;
                        tx.send_replace(Some(answer));
                    });
                    (rx, true)
                }
            };
            result.changed().await.map_err(|_| temporary())?;
            let token = result.borrow().clone().ok_or_else(temporary)??;
            if leader {
                return Ok(token);
            }
            // A follower may use a different context, including a target that
            // was never enrolled. Check its own binding before releasing a token.
            let lock = self.lock(&b.key).await?;
            let b = b.clone();
            let service = self.clone();
            if let Some(token) = blocking(move || {
                let fresh = reread(&b)?;
                let grant = lock.load(&fresh)?;
                service.usable(&lock, &fresh, &grant)
            })
            .await?
            {
                return Ok(token);
            }
            // A 401 can reject the selected generation before publication.
            // Join or start the next renewal under the same request deadline.
        }
    }

    fn usable(
        &self,
        lock: &LockedStore,
        b: &OidcBinding,
        grant: &Grant,
    ) -> KResult<Option<AccessToken>> {
        if self.pending_current(lock, b)? {
            return Err(unsaved());
        }
        let mut states = self.states.lock().unwrap();
        let state = states.entry(b.key.clone()).or_default();
        state.observe(&b.issuer, grant);
        if grant.recovery || state.login_required.is_some() {
            return Err(login_required());
        }
        let Some(id) = grant.id.as_deref() else {
            return Ok(None);
        };
        let current = Some(generation(id));
        if state.current != current {
            state.current = current;
            state.rejected = false;
        }
        if !state.rejected
            && renewal_time(id, grant.acquired).is_some_and(|due| self.issuer.now() < due)
        {
            return Ok(Some(AccessToken::new(id)));
        }
        Ok(None)
    }

    async fn renew(&self, b: &OidcBinding) -> KResult<AccessToken> {
        let lock = self.lock(&b.key).await?;
        let b = b.clone();
        let service = self.clone();
        enum Prepared {
            Ready(AccessToken),
            Exchange(Box<(LockedStore, OidcBinding, Grant, SavePlan)>),
        }
        let prepared = blocking(move || {
            let fresh = reread(&b)?;
            let previous = lock.load(&fresh)?;
            if let Some(token) = service.usable(&lock, &fresh, &previous)? {
                return Ok(Prepared::Ready(token));
            }
            if previous
                .refresh
                .as_deref()
                .is_none_or(|s| s.trim().is_empty())
            {
                return Err(login_required());
            }
            let plan = lock.preflight(&fresh)?;
            Ok(Prepared::Exchange(Box::new((lock, fresh, previous, plan))))
        })
        .await?;
        let (lock, b, previous, plan) = match prepared {
            Prepared::Exchange(work) => *work,
            Prepared::Ready(token) => return Ok(token),
        };
        let grant = self.issuer.rotate(&b, &previous).await.map_err(|error| {
            if error.code == "oidcLogin" {
                self.states
                    .lock()
                    .unwrap()
                    .entry(b.key.clone())
                    .or_default()
                    .login_required = Some(fingerprint(&previous));
            }
            error
        })?;
        let service = self.clone();
        // Keep ownership of the lock and rotation together in the blocking
        // job. A waiter timeout cannot interrupt a save after issuance.
        blocking(move || {
            service.save(&lock, &b, &grant, &plan, false)?;
            let id = grant
                .id
                .filter(|_| !grant.recovery)
                .ok_or_else(login_required)?;
            let mut states = service.states.lock().unwrap();
            let state = states.entry(b.key).or_default();
            state.current = Some(generation(&id));
            state.rejected = false;
            Ok(AccessToken::new(id))
        })
        .await
    }

    pub(crate) fn save_login(
        &self,
        lock: &LockedStore,
        b: &OidcBinding,
        grant: &Grant,
        plan: &SavePlan,
    ) -> KResult<()> {
        self.save(lock, b, grant, plan, true)
    }

    fn save(
        &self,
        lock: &LockedStore,
        b: &OidcBinding,
        grant: &Grant,
        plan: &SavePlan,
        login: bool,
    ) -> KResult<()> {
        let result = if !login {
            lock.persist(b, grant, plan)
        } else {
            lock.persist_login(b, grant, plan)
        };
        let mut states = self.states.lock().unwrap();
        let state = states.entry(b.key.clone()).or_default();
        if result.is_ok() {
            state.observe(&b.issuer, grant);
            state.current = grant.id.as_deref().map(generation);
            state.rejected = false;
            state.login_required = None;
        }
        state.pending = result.is_err().then(|| Pending {
            binding: b.clone(),
            login,
            generation: plan.generation.clone(),
            grant: grant.clone(),
        });
        result.map_err(|_| unsaved())
    }

    pub(crate) async fn retry_save(&self, key: &BindingKey) -> KResult<()> {
        let key = key.clone();
        tokio::time::timeout(BUDGET, async {
            let lock = self.lock(&key).await?;
            let service = self.clone();
            blocking(move || {
                let Some(pending) = service
                    .states
                    .lock()
                    .unwrap()
                    .get(&key)
                    .and_then(|s| s.pending.clone())
                else {
                    return Ok(());
                };
                let b = reread(&pending.binding)?;
                if b != pending.binding {
                    if b.id_token == pending.grant.id && b.refresh_token == pending.grant.refresh {
                        lock.load(&b)?;
                        service
                            .states
                            .lock()
                            .unwrap()
                            .get_mut(&key)
                            .unwrap()
                            .pending = None;
                        return Ok(());
                    }
                    return Err(changed());
                }
                let plan = lock.preflight(&b)?;
                if plan.generation != pending.generation {
                    return Err(changed());
                }
                service.save(&lock, &b, &pending.grant, &plan, pending.login)
            })
            .await
        })
        .await
        .map_err(|_| temporary())?
    }
}

struct LocalCredential {
    service: Renewals,
    binding: OidcBinding,
}

#[async_trait::async_trait]
impl Credential for LocalCredential {
    async fn token(&self) -> KResult<AccessToken> {
        let deadline = tokio::time::Instant::now() + BUDGET;
        tokio::time::timeout_at(deadline, self.service.token(&self.binding, deadline))
            .await
            .map_err(|_| temporary())?
    }
    async fn invalidate(&self, rejected: &AccessToken) {
        let mut states = self.service.states.lock().unwrap();
        if let Some(state) = states.get_mut(&self.binding.key) {
            if state.current == Some(generation(rejected.expose())) {
                state.rejected = true;
            }
        }
    }
}

struct Guarded {
    credential: Arc<dyn Credential>,
    bound: Arc<Bound>,
}
#[async_trait::async_trait]
impl Credential for Guarded {
    async fn token(&self) -> KResult<AccessToken> {
        if self.bound.generation.is_cancelled() {
            return Err(changed());
        }
        match self.credential.token().await {
            Ok(token)
                if identity(token.expose(), &self.bound.issuer) == self.bound.identity
                    && !self.bound.generation.is_cancelled() =>
            {
                Ok(token)
            }
            Ok(_) => {
                self.bound.generation.cancel();
                Err(changed())
            }
            Err(error) => {
                if matches!(
                    error.code.as_str(),
                    "invalid_config" | "unsupported_auth" | "oidcBindingChanged"
                ) {
                    self.bound.generation.cancel();
                }
                Err(error)
            }
        }
    }
    async fn invalidate(&self, rejected: &AccessToken) {
        self.credential.invalidate(rejected).await
    }
}
