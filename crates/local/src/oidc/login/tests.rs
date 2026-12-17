use super::*;
use crate::{
    oidc::{
        client::tests::{signed, Fixture},
        credential::Renewals,
        store::{tests::Fake, Store},
        OidcBinding,
    },
    Profile,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use kubecmdr_core::{AttemptId, KResult};
use serde_json::json;
use std::{
    collections::HashMap,
    fs,
    sync::{Arc, Mutex},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};
use url::Url;

#[derive(Default)]
struct Capture(Mutex<Option<Url>>);
impl Browser for Capture {
    fn open(&self, url: &Url) -> KResult<()> {
        *self.0.lock().unwrap() = Some(url.clone());
        Ok(())
    }
}
struct Flow {
    f: Fixture,
    login: Login,
    browser: Arc<Capture>,
    keys: Arc<Fake>,
    renewals: Renewals,
}
type Params = HashMap<String, String>;
impl Flow {
    async fn new() -> Self {
        let mut f = Fixture::new().await;
        let path = &f.binding.registered_path;
        fs::write(
            path,
            format!(
                "{}\n        extra-scopes: groups,email\n        refresh-token: prior\n",
                fs::read_to_string(path).unwrap()
            ),
        )
        .unwrap();
        f.binding = OidcBinding::read(path, "team").unwrap().unwrap();
        let browser = Arc::new(Capture::default());
        let keys = Arc::new(Fake::default());
        let renewals = Renewals::new(Store::new(Profile::Desktop, f.home.path(), keys.clone()));
        let login = Login::new(renewals.clone(), browser.clone());
        Self {
            f,
            browser,
            keys,
            login,
            renewals,
        }
    }
    async fn start(&self) -> (AttemptId, Params) {
        let id = self.login.begin(self.f.binding.clone()).await.unwrap();
        let url = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(url) = self.browser.0.lock().unwrap().take() {
                    break url;
                }
                assert!(!self.login.status(id).await.unwrap());
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(url
            .as_str()
            .starts_with(&format!("{}/authorize?", self.f.binding.issuer)));
        let p: Params = url.query_pairs().into_owned().collect();
        let redirect = Url::parse(&p["redirect_uri"]).unwrap();
        assert_eq!(redirect.scheme(), "http");
        assert_eq!(redirect.host_str(), Some("127.0.0.1"));
        assert_eq!(redirect.path(), "/callback");
        assert!(redirect.port().is_some());
        assert_eq!(p["response_type"], "code");
        assert_eq!(p["code_challenge_method"], "S256");
        assert_eq!(p["scope"], "openid offline_access groups email");
        assert!(p["state"].len() >= 20 && p["nonce"].len() >= 20 && p["state"] != p["nonce"]);
        self.token(&p["nonce"]);
        (id, p)
    }
    fn token(&self, nonce: &str) {
        let now = chrono::Utc::now().timestamp();
        let claims = json!({"iss":self.f.binding.issuer,"aud":"test","sub":"bob","iat":now,"exp":now+3600,"nonce":nonce});
        self.f.replies.lock().unwrap().token = json!({"id_token":signed(&self.f.key,claims)});
    }
    async fn finish(&self, id: AttemptId) -> KResult<()> {
        tokio::time::timeout(std::time::Duration::from_secs(3), async {
            while !self.login.status(id).await? {
                tokio::task::yield_now().await;
            }
            Ok(())
        })
        .await
        .unwrap()
    }
    async fn pause_exchange(&self, p: &Params) -> tokio::sync::oneshot::Sender<()> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.f.replies.lock().unwrap().pause = Some(rx);
        callback(p, false).await;
        // The remaining-time test deliberately freezes Tokio's clock.
        // Bound this real loopback wait even when setup fails before the POST.
        let started = std::time::Instant::now();
        while self.f.replies.lock().unwrap().pause.is_some() {
            assert!(
                started.elapsed() < Duration::from_secs(5),
                "exchange never reached the issuer"
            );
            tokio::task::yield_now().await;
        }
        tx
    }
}
fn host(p: &Params) -> String {
    Url::parse(&p["redirect_uri"])
        .unwrap()
        .authority()
        .to_owned()
}
async fn callback(p: &Params, bad_host: bool) {
    let mut socket = TcpStream::connect(host(p)).await.unwrap();
    let h = if bad_host {
        "wrong.invalid".to_string()
    } else {
        host(p)
    };
    socket
        .write_all(
            format!(
                "GET /callback?code=one&state={} HTTP/1.1\r\nHost: {h}\r\n\r\n",
                p["state"]
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    socket.read_to_end(&mut vec![]).await.unwrap();
}

#[tokio::test]
async fn oidc_login_pkce_replay_and_no_refresh() {
    let flow = Flow::new().await;
    let (id, p) = flow.start().await;
    callback(&p, false).await;
    flow.finish(id).await.unwrap();
    assert!(TcpStream::connect(host(&p)).await.is_err());
    assert!(flow.login.status(id).await.is_err());
    let grant = flow.renewals.store.load(&flow.f.binding).unwrap();
    assert_eq!(grant.subject.as_deref(), Some("bob"));
    assert!(grant.refresh.is_none());
    assert!(flow.login.no_refresh(id).await);
    let r = flow.f.replies.lock().unwrap();
    let posts: Vec<_> = r
        .requests
        .iter()
        .filter(|s| s.starts_with("POST "))
        .collect();
    assert_eq!(posts.len(), 1);
    let form: Params =
        url::form_urlencoded::parse(posts[0].split_once("\r\n\r\n").unwrap().1.as_bytes())
            .into_owned()
            .collect();
    assert_eq!(form["redirect_uri"], p["redirect_uri"]);
    assert_eq!(form["grant_type"], "authorization_code");
    assert_eq!(form["code"], "one");
    assert_eq!(
        URL_SAFE_NO_PAD.encode(ring::digest::digest(
            &ring::digest::SHA256,
            form["code_verifier"].as_bytes()
        )),
        p["code_challenge"]
    );
}

#[tokio::test]
async fn oidc_login_rejects_bad_host_state_nonce_redirect() {
    let flow = Flow::new().await;
    for case in ["host", "state", "nonce", "redirect", "no_id"] {
        let (id, mut p) = flow.start().await;
        match case {
            "state" => {
                p.insert("state".into(), "mismatch".into());
            }
            "nonce" => flow.token("mismatch"),
            "redirect" => flow.f.replies.lock().unwrap().status = 307,
            "no_id" => {
                let mut r = flow.f.replies.lock().unwrap();
                r.status = 200;
                r.token = json!({"refresh_token":"unused"});
            }
            _ => (),
        }
        callback(&p, case == "host").await;
        let err = flow.finish(id).await.unwrap_err();
        assert_eq!(
            err.code,
            if case == "redirect" {
                "oidcIssuer"
            } else {
                "oidcLogin"
            }
        );
        assert!(flow.keys.items.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn oidc_login_cancel_and_replace() {
    let flow = Flow::new().await;
    let (old, a) = flow.start().await;
    let (id, b) = flow.start().await;
    for field in ["state", "nonce", "code_challenge"] {
        assert_ne!(a[field], b[field]);
    }
    assert!(flow.login.status(old).await.is_err());
    assert!(TcpStream::connect(host(&a)).await.is_err());
    let resume = flow.pause_exchange(&b).await;
    flow.login.cancel(id).await.unwrap();
    let _ = resume.send(());
    assert!(flow.login.status(id).await.is_err());
    assert!(flow.keys.items.lock().unwrap().is_empty());
}

#[tokio::test]
async fn oidc_login_source_change_during_exchange() {
    let flow = Flow::new().await;
    let (id, p) = flow.start().await;
    let resume = flow.pause_exchange(&p).await;
    let path = &flow.f.binding.registered_path;
    fs::write(
        path,
        fs::read_to_string(path)
            .unwrap()
            .replace("cluster.invalid", "other.invalid"),
    )
    .unwrap();
    resume.send(()).unwrap();
    assert!(flow.finish(id).await.is_err());
    assert!(flow.keys.items.lock().unwrap().is_empty());
}

#[tokio::test]
async fn oidc_login_generation_changed() {
    let flow = Flow::new().await;
    let (id, p) = flow.start().await;
    flow.renewals
        .store
        .save_private(
            &flow.f.binding,
            &crate::oidc::store::Grant {
                refresh: Some("other".into()),
                ..Default::default()
            },
        )
        .unwrap();
    callback(&p, false).await;
    assert!(flow.finish(id).await.is_err());
    assert!(flow
        .f
        .replies
        .lock()
        .unwrap()
        .requests
        .iter()
        .all(|s| !s.starts_with("POST ")));
}

#[tokio::test]
async fn oidc_login_unavailable_browser() {
    assert!(SystemBrowser
        .open(&Url::parse("http://issuer.invalid").unwrap())
        .is_err());
    struct Unavailable;
    impl Browser for Unavailable {
        fn open(&self, _: &Url) -> KResult<()> {
            Err(kubecmdr_core::AppError::new(
                "failure",
                "test",
                "sensitive",
                false,
            ))
        }
    }
    let mut flow = Flow::new().await;
    flow.login = Login::new(flow.renewals.clone(), Arc::new(Unavailable));
    let id = flow.login.begin(flow.f.binding.clone()).await.unwrap();
    let err = flow.finish(id).await.unwrap_err();
    assert_eq!(err.code, "oidcBrowser");
    assert!(!err.message.contains("sensitive"));
}

#[tokio::test]
async fn oidc_login_expires_at_300s() {
    let flow = Flow::new().await;
    let (id, p) = flow.start().await;
    tokio::time::pause();
    tokio::time::advance(std::time::Duration::from_secs(299)).await;
    assert!(!flow.login.status(id).await.unwrap());
    tokio::time::advance(std::time::Duration::from_secs(1)).await;
    tokio::time::resume();
    assert_eq!(flow.finish(id).await.unwrap_err().code, "timeout");
    assert!(TcpStream::connect(host(&p)).await.is_err());
}

#[tokio::test]
async fn oidc_login_exchange_uses_remaining_time() {
    let flow = Flow::new().await;
    let (id, p) = flow.start().await;
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(298)).await;
    // Keep virtual time from auto-advancing while waiting on local TLS.
    let ticking = tokio::spawn(async {
        loop {
            tokio::task::yield_now().await;
        }
    });
    let resume = flow.pause_exchange(&p).await;
    ticking.abort();
    tokio::time::advance(Duration::from_secs(2)).await;
    tokio::time::resume();
    assert_eq!(flow.finish(id).await.unwrap_err().code, "timeout");
    let _ = resume.send(());
    assert!(flow.keys.items.lock().unwrap().is_empty());
}

#[tokio::test]
async fn oidc_login_external_reload_uses_registered_source() {
    use kubecmdr_core::{Auth, Provider, Selection};
    let flow = Flow::new().await;
    let sources = crate::LocalSources::with_renewals(flow.f.home.path(), flow.renewals.clone());
    let path = &flow.f.binding.registered_path;
    let selection = Selection::Local {
        source: sources.add(path),
        context: "team".into(),
    };
    let (id, p) = flow.start().await;
    flow.login.cancel_all().await;
    assert!(flow.login.status(id).await.is_err());
    assert!(TcpStream::connect(host(&p)).await.is_err());
    let token = flow.f.replies.lock().unwrap().token["id_token"]
        .as_str()
        .unwrap()
        .to_owned();
    fs::write(
        path,
        fs::read_to_string(path)
            .unwrap()
            .replace("refresh-token: prior", &format!("id-token: {token}")),
    )
    .unwrap();
    let Auth::Credential(credential) = sources.resolve(&selection).await.unwrap().auth else {
        panic!()
    };
    assert_eq!(credential.token().await.unwrap().expose(), token);
    assert!(flow
        .f
        .replies
        .lock()
        .unwrap()
        .requests
        .iter()
        .all(|s| !s.starts_with("POST ")));
}

#[tokio::test]
async fn oidc_cancel_during_discovery_prevents_browser_launch() {
    let flow = Flow::new().await;
    let (resume, pause) = tokio::sync::oneshot::channel();
    flow.f.replies.lock().unwrap().pause = Some(pause);
    tokio::time::timeout(Duration::from_secs(5), async {
        let id = flow.login.begin(flow.f.binding.clone()).await.unwrap();
        while flow.f.replies.lock().unwrap().pause.is_some() {
            tokio::task::yield_now().await;
        }
        assert!(!flow.login.status(id).await.unwrap());
        flow.login.cancel_owned(id).await.unwrap();
        let _ = resume.send(());
        assert!(flow.login.status(id).await.is_err());
        assert!(flow.browser.0.lock().unwrap().is_none());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn oidc_blocked_browser_does_not_hold_owner_mutex() {
    struct Blocked {
        opened: tokio::sync::Notify,
        release: Mutex<std::sync::mpsc::Receiver<()>>,
    }
    impl Browser for Blocked {
        fn open(&self, _: &Url) -> KResult<()> {
            self.opened.notify_one();
            let _ = self
                .release
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(5));
            Ok(())
        }
    }
    let flow = Flow::new().await;
    let (release, rx) = std::sync::mpsc::channel();
    let browser = Arc::new(Blocked {
        opened: tokio::sync::Notify::new(),
        release: Mutex::new(rx),
    });
    let login = Login::new(flow.renewals, browser.clone());
    let id = login.begin(flow.f.binding).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), browser.opened.notified())
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(1), login.cancel_owned(id))
        .await
        .unwrap()
        .unwrap();
    release.send(()).unwrap();
    assert!(login.status(id).await.is_err());
}
