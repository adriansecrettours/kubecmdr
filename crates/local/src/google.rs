use crate::{GoogleReference, Keychain, Profile};
use kubecmdr_core::*;
use kubecmdr_google::*;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::watch,
    task::{JoinHandle, JoinSet},
    time::{timeout_at, Instant},
};

struct Verified {
    identity: Identity,
    refresh: String,
    path: Option<PathBuf>,
    client_id: String,
}
struct Pending {
    id: AttemptId,
    done: watch::Receiver<()>,
    task: JoinHandle<KResult<Verified>>,
}
impl Drop for Pending {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// One instance per window or browser session. A new attempt replaces the previous one.
pub struct GoogleLogin {
    profile: Profile,
    home: PathBuf,
    keychain: Arc<dyn Keychain>,
    api: Arc<dyn GoogleApi>,
    bundle: Option<&'static str>,
    pending: Mutex<Option<Pending>>,
}
impl GoogleLogin {
    pub fn new(
        profile: Profile,
        home: &Path,
        keychain: Arc<dyn Keychain>,
        api: Arc<dyn GoogleApi>,
    ) -> Self {
        Self {
            profile,
            home: home.into(),
            keychain,
            api,
            bundle: None,
            pending: Mutex::new(None),
        }
    }
    pub fn with_desktop_client(mut self, json: &'static str) -> Self {
        if matches!(self.profile, Profile::Desktop) {
            self.bundle = Some(json);
        }
        self
    }
    pub async fn begin(&self) -> KResult<LoginAttempt> {
        let client_path = self.profile.load(&self.home)?.oauth_client;
        let client = resolve_client(client_path.as_deref(), self.bundle)?;
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|_| invalid())?;
        let host = listener.local_addr().map_err(|_| invalid())?.to_string();
        let redirect = format!("http://{host}/callback");
        let Authorization {
            url,
            state,
            verifier,
        } = Authorization::new(&client.client_id, &redirect)?;
        let id = AttemptId::new();
        let deadline = Instant::now() + Duration::from_secs(300);
        let api = self.api.clone();
        let (signal, done) = watch::channel(());
        let task = tokio::spawn(async move {
            let _signal = signal;
            timeout_at(deadline, async move {
                let code = callback(listener, &host, &state).await?;
                let tokens = client
                    .exchange(api.as_ref(), &code, &redirect, &verifier)
                    .await?;
                let refresh = tokens
                    .refresh_token
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| {
                        AppError::new(
                            "offline_access",
                            "signIn",
                            "Sign in again and grant offline access.",
                            false,
                        )
                    })?;
                let identity = api.userinfo(&tokens.access_token).await?;
                identity.verify(None)?;
                Ok(Verified {
                    identity,
                    refresh,
                    path: client_path,
                    client_id: client.client_id,
                })
            })
            .await
            .map_err(|_| {
                AppError::new("timeout", "signIn", "Sign-in timed out. Try again.", true)
            })?
        });
        *self.pending.lock().unwrap() = Some(Pending { id, done, task });
        Ok(LoginAttempt { id, url })
    }
    fn take(&self, id: AttemptId) -> Option<Pending> {
        self.pending.lock().unwrap().take_if(|p| p.id == id)
    }
    pub async fn cancel(&self, id: AttemptId) {
        if let Some(mut pending) = self.take(id) {
            pending.task.abort();
            let _ = (&mut pending.task).await;
        }
    }
    pub async fn status(&self, id: AttemptId) -> KResult<Option<AccountRef>> {
        if !self
            .pending
            .lock()
            .unwrap()
            .as_ref()
            .filter(|p| p.id == id)
            .ok_or_else(invalid)?
            .task
            .is_finished()
        {
            return Ok(None);
        }
        self.finish(id).await.map(Some)
    }
    pub async fn finish(&self, id: AttemptId) -> KResult<AccountRef> {
        let mut done = self
            .pending
            .lock()
            .unwrap()
            .as_ref()
            .filter(|p| p.id == id)
            .ok_or_else(invalid)?
            .done
            .clone();
        // Sender drop wakes all waiters. Only the first can claim the result.
        let _ = done.changed().await;
        let mut pending = self.take(id).ok_or_else(invalid)?;
        let verified = (&mut pending.task).await.map_err(|_| invalid())??;
        self.save(verified)
    }
    fn save(&self, verified: Verified) -> KResult<AccountRef> {
        let _guard = self.profile.lock(&self.home)?;
        let mut refs = self.profile.load(&self.home)?;
        let subject = verified.identity.sub;
        if let Some(existing) = refs.accounts.iter().find(|r| {
            r.subject == subject
                && r.account.provider == ProviderKind::Google
                && r.path == verified.path
                && r.client_id.as_ref() == Some(&verified.client_id)
        }) {
            self.keychain
                .put(existing.account.id, verified.refresh.as_bytes())?;
            return Ok(existing.account.clone());
        }
        let account = AccountRef {
            id: AccountId::new(),
            label: verified
                .identity
                .email
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "Google account".into()),
            provider: ProviderKind::Google,
        };
        self.keychain.put(account.id, verified.refresh.as_bytes())?;
        refs.accounts.push(GoogleReference {
            subject,
            path: verified.path,
            client_id: Some(verified.client_id),
            account: account.clone(),
        });
        if let Err(e) = self.profile.save(&self.home, &refs) {
            self.keychain.delete(account.id)?;
            return Err(e);
        }
        Ok(account)
    }
}
fn invalid() -> AppError {
    AppError::new(
        "invalid_attempt",
        "signIn",
        "Could not complete local Google sign-in. Start again.",
        true,
    )
}
async fn callback(listener: TcpListener, host: &str, state: &str) -> KResult<String> {
    // Browsers can open idle sockets before sending the actual redirect.
    // Only the first completed request can consume this attempt.
    let mut pending = JoinSet::new();
    let (mut socket, code) = loop {
        tokio::select! {
            accepted = listener.accept(), if pending.len() < 8 => {
                let (mut socket, _) = accepted.map_err(|_| invalid())?;
                let host = host.to_owned();
                let state = state.to_owned();
                pending.spawn(async move {
                    tokio::time::timeout(Duration::from_secs(10), async move {
                        if socket.peek(&mut [0]).await.ok()? == 0 {
                            return None;
                        }
                        let code = read_code(&mut socket, &host, &state).await;
                        Some((socket, code))
                    }).await.ok().flatten()
                });
            }
            result = pending.join_next(), if !pending.is_empty() => {
                if let Some(Ok(Some(request))) = result {
                    break request;
                }
            }
        }
    };
    drop(listener);
    drop(pending);
    let status = if code.is_ok() {
        "200 OK"
    } else {
        "400 Bad Request"
    };
    let _=socket.write_all(format!("HTTP/1.1 {status}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nReturn to kubecmdr to check sign-in.").as_bytes()).await;
    code
}
async fn read_code(socket: &mut TcpStream, host: &str, state: &str) -> KResult<String> {
    let mut buf = [0; 16384];
    let mut size = 0;
    loop {
        let n = socket.read(&mut buf[size..]).await.map_err(|_| invalid())?;
        if n == 0 {
            return Err(invalid());
        }
        size += n;
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut request = httparse::Request::new(&mut headers);
        if request
            .parse(&buf[..size])
            .map_err(|_| invalid())?
            .is_partial()
        {
            continue;
        }
        let mut hosts = request
            .headers
            .iter()
            .filter(|h| h.name.eq_ignore_ascii_case("host"));
        if request.method != Some("GET")
            || hosts.next().map(|h| h.value) != Some(host.as_bytes())
            || hosts.next().is_some()
        {
            return Err(invalid());
        }
        let query = request
            .path
            .and_then(|s| s.strip_prefix("/callback?"))
            .ok_or_else(invalid)?;
        let mut seen = false;
        let mut code = None;
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            match k.as_ref() {
                "state" if !seen && v == state => seen = true,
                "code" if code.is_none() && !v.trim().is_empty() => code = Some(v.into_owned()),
                "state" | "code" | "error" => return Err(invalid()),
                _ => {}
            }
        }
        return code.filter(|_| seen).ok_or_else(invalid);
    }
}

// A saved path always wins, even if it is no longer readable.
pub(crate) fn resolve_client(path: Option<&Path>, bundle: Option<&str>) -> KResult<OAuthClient> {
    match path {
        Some(file) => OAuthClient::desktop(&std::fs::read(file).map_err(|_| missing_client())?),
        None => OAuthClient::desktop(bundle.ok_or_else(missing_client)?.as_bytes()),
    }
}
