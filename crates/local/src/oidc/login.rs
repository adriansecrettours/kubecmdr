use super::{
    client::{login_required, OidcClient},
    credential::{blocking, Renewals},
    file::conflict,
    OidcBinding,
};
use kubecmdr_core::{AppError, AttemptId, BindingGeneration, KResult};
use openidconnect::{CsrfToken, Nonce, PkceCodeChallenge};
use std::{sync::Arc, time::Duration};
use tokio::{
    net::TcpListener,
    sync::Mutex,
    task::JoinHandle,
    time::{timeout_at, Instant},
};
use url::Url;

pub trait Browser: Send + Sync {
    fn open(&self, url: &Url) -> KResult<()>;
}

pub(crate) struct SystemBrowser;

fn unavailable() -> AppError {
    AppError::new(
        "oidcBrowser",
        "signIn",
        "Could not open browser sign-in. Renew externally and reload kubeconfig.",
        false,
    )
}

impl Browser for SystemBrowser {
    fn open(&self, url: &Url) -> KResult<()> {
        if url.scheme() != "https"
            || !url.has_host()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
        {
            return Err(unavailable());
        }
        Self::launch(url)
    }
}

impl SystemBrowser {
    #[cfg(target_os = "macos")]
    fn launch(url: &Url) -> KResult<()> {
        use std::{ffi::c_void, ptr};
        #[link(name = "CoreFoundation", kind = "framework")]
        extern "C" {
            fn CFURLCreateWithBytes(
                allocator: *const c_void,
                bytes: *const u8,
                len: isize,
                encoding: u32,
                base: *const c_void,
            ) -> *const c_void;
            fn CFRelease(value: *const c_void);
        }
        #[link(name = "CoreServices", kind = "framework")]
        extern "C" {
            fn LSOpenCFURLRef(url: *const c_void, launched: *mut *const c_void) -> i32;
        }
        let bytes = url.as_str().as_bytes();
        // SAFETY: bytes lives through creation of a retained CFURL. Launch
        // Services borrows the URL, then we release our sole reference.
        unsafe {
            let url = CFURLCreateWithBytes(
                ptr::null(),
                bytes.as_ptr(),
                bytes.len() as isize,
                0x08000100,
                ptr::null(),
            );
            if url.is_null() {
                return Err(unavailable());
            }
            let status = LSOpenCFURLRef(url, ptr::null_mut());
            CFRelease(url);
            if status != 0 {
                return Err(unavailable());
            }
        }
        Ok(())
    }
    #[cfg(windows)]
    fn launch(url: &Url) -> KResult<()> {
        use std::ptr;
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

        let target: Vec<_> = url.as_str().encode_utf16().chain([0]).collect();
        // SAFETY: both strings are terminated and live through the call.
        // Pass the URL as the document, without a command or arguments.
        let result = unsafe {
            ShellExecuteW(
                ptr::null_mut(),
                windows_sys::w!("open"),
                target.as_ptr(),
                ptr::null(),
                ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if result as isize <= 32 {
            return Err(unavailable());
        }
        Ok(())
    }
}

#[test]
fn oidc_browser_rejects_unsafe_urls_before_launch() {
    for value in [
        "http://example.invalid/",
        "file:///test",
        "custom:login",
        "https://user@example.invalid",
        "https://example.invalid/#fragment",
    ] {
        let error = SystemBrowser.open(&Url::parse(value).unwrap()).unwrap_err();
        assert_eq!(error.code, "oidcBrowser");
    }
}

fn expired() -> AppError {
    AppError::new("timeout", "signIn", "Sign-in timed out. Try again.", true)
}

struct Pending {
    cancelled: BindingGeneration,
    id: AttemptId,
    task: Option<JoinHandle<KResult<bool>>>,
}
impl Drop for Pending {
    fn drop(&mut self) {
        self.cancelled.cancel();
        if let Some(task) = &self.task {
            task.abort();
        }
    }
}

#[derive(Default)]
struct State {
    pending: Option<Pending>,
    no_refresh: Option<AttemptId>,
}

/// One controller per owner. Only the current attempt may enter the commit.
pub(crate) struct Login {
    renewals: Renewals,
    browser: Arc<dyn Browser>,
    state: Arc<Mutex<State>>,
    life: BindingGeneration,
}

impl Login {
    pub(crate) fn new(renewals: Renewals, browser: Arc<dyn Browser>) -> Self {
        Self {
            renewals,
            browser,
            state: Arc::default(),
            life: BindingGeneration::new(),
        }
    }

    #[cfg(test)]
    pub(crate) async fn begin(&self, b: OidcBinding) -> KResult<AttemptId> {
        self.begin_selected(b, BindingGeneration::new()).await
    }

    pub(super) async fn begin_selected(
        &self,
        b: OidcBinding,
        epoch: BindingGeneration,
    ) -> KResult<AttemptId> {
        let id = AttemptId::new();
        let deadline = Instant::now() + Duration::from_secs(300);
        let mut state = self.state.lock().await;
        if epoch.is_cancelled() || self.life.is_cancelled() {
            return Err(login_required());
        }
        let work = Attempt {
            owner: Arc::downgrade(&self.state),
            service: self.renewals.clone(),
            browser: self.browser.clone(),
            life: self.life.clone(),
            cancelled: epoch.child_token(),
        };
        let cancelled = work.cancelled.clone();
        let task = tokio::spawn(async move {
            timeout_at(deadline, work.launch(b, id, deadline))
                .await
                .unwrap_or_else(|_| Err(expired()))
        });
        state.pending = Some(Pending {
            id,
            task: Some(task),
            cancelled,
        });
        Ok(id)
    }

    pub(crate) async fn status(&self, id: AttemptId) -> KResult<bool> {
        let mut state = self.state.lock().await;
        let pending = state
            .pending
            .as_mut()
            .filter(|p| p.id == id)
            .ok_or_else(login_required)?;
        if !pending.task.as_ref().is_some_and(JoinHandle::is_finished) {
            return Ok(false);
        }
        let task = pending.task.take().ok_or_else(login_required)?;
        state.pending = None;
        let missing = task.await.map_err(|_| login_required())??;
        state.no_refresh = missing.then_some(id);
        Ok(true)
    }

    #[cfg(test)]
    pub(crate) async fn no_refresh(&self, id: AttemptId) -> bool {
        self.state.lock().await.no_refresh == Some(id)
    }

    #[cfg(test)]
    pub(crate) async fn cancel(&self, id: AttemptId) -> KResult<()> {
        let pending = self.state.lock().await.pending.take_if(|p| p.id == id);
        stop(pending).await;
        Ok(())
    }

    pub(super) async fn cancel_owned(&self, id: AttemptId) -> KResult<()> {
        let pending = self
            .state
            .lock()
            .await
            .pending
            .take_if(|p| p.id == id)
            .ok_or_else(login_required)?;
        stop(Some(pending)).await;
        Ok(())
    }

    pub(super) fn expire(&self) {
        self.life.cancel();
        if let Ok(mut state) = self.state.try_lock() {
            state.pending.take();
        }
    }

    pub(crate) async fn cancel_all(&self) {
        let pending = self.state.lock().await.pending.take();
        stop(pending).await;
    }
}

struct Attempt {
    owner: std::sync::Weak<Mutex<State>>,
    service: Renewals,
    browser: Arc<dyn Browser>,
    life: BindingGeneration,
    cancelled: BindingGeneration,
}

impl Attempt {
    async fn launch(self, b: OidcBinding, id: AttemptId, deadline: Instant) -> KResult<bool> {
        let Self {
            owner,
            service,
            browser,
            life,
            cancelled,
        } = self;
        let store = service.store.clone();
        let (b, generation) = blocking(move || {
            check_binding(&b)?;
            let generation = store.generation(&b.key)?;
            Ok((b, generation))
        })
        .await?;
        let client = OidcClient::discover(&b).await?;
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|_| unavailable())?;
        let host = listener
            .local_addr()
            .map_err(|_| unavailable())?
            .to_string();
        let redirect = format!("http://{host}/callback");
        let csrf = CsrfToken::new_random();
        let nonce = Nonce::new_random();
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        let url = client.authorize(&redirect, csrf.secret(), &nonce, &challenge, &b.scopes)?;
        // A queued blocking job can outlive its task. Check the binding and
        // cancellation again immediately before handing off to Launch Services.
        let launch_life = life.clone();
        let b = blocking(move || {
            check_binding(&b)?;
            if cancelled.is_cancelled() || launch_life.is_cancelled() || Instant::now() >= deadline
            {
                return Err(login_required());
            }
            browser.open(&url).map_err(|_| unavailable())?;
            Ok(b)
        })
        .await?;
        let code = tokio::select! {
            _ = life.cancelled()=>return Err(login_required()),
            result = crate::callback::callback(listener, &host, csrf.secret()) => {
                result.map_err(|_| login_required())?
            }
            error = source_change(&b) => return Err(error),
        };
        let lock = service.lock(&b.key).await?;
        let (lock, b, plan) = blocking(move || {
            let plan = lock.preflight(&b)?;
            if plan.generation != generation {
                return Err(conflict());
            }
            Ok((lock, b, plan))
        })
        .await?;
        let grant = client
            .login(&code, &redirect, verifier.secret(), &nonce)
            .await?;

        blocking(move || {
            check_binding(&b)?;
            if lock.generation(&b.key)? != plan.generation {
                return Err(conflict());
            }
            let state = owner.upgrade().ok_or_else(login_required)?;
            // Serialize commit with cancel and replacement, including when
            // spawn_blocking has already started and cannot be aborted.
            let guard = state.blocking_lock();
            if life.is_cancelled() || guard.pending.as_ref().map(|p| p.id) != Some(id) {
                return Err(login_required());
            }
            if Instant::now() >= deadline {
                return Err(expired());
            }
            service.save_login(&lock, &b, &grant, &plan)?;
            Ok(grant.refresh.is_none())
        })
        .await
    }
}

async fn stop(pending: Option<Pending>) {
    if let Some(task) = pending.and_then(|mut p| p.task.take()) {
        task.abort();
        let _ = task.await;
    }
}

fn check_binding(b: &OidcBinding) -> KResult<()> {
    if OidcBinding::read(&b.registered_path, &b.context)?.as_ref() != Some(b) {
        return Err(conflict());
    }
    Ok(())
}

async fn source_change(b: &OidcBinding) -> AppError {
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let binding = b.clone();
        if let Err(e) = blocking(move || check_binding(&binding)).await {
            return e;
        }
    }
}

#[cfg(test)]
mod tests;
