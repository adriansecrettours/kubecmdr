use async_trait::async_trait;
use kubecmdr_core::*;
use kubecmdr_google::*;
use kubecmdr_local::*;
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};
use url::Url;
#[derive(Default)]
struct Fake {
    exchanges: AtomicUsize,
    writes: AtomicUsize,
    empty_subject: AtomicBool,
    fail: bool,
}
#[async_trait]
impl GoogleApi for Fake {
    async fn token(&self, form: &[(&str, &str)]) -> KResult<Tokens> {
        assert!(form.contains(&("code", "one")));
        assert!(form
            .iter()
            .any(|(k, v)| *k == "code_verifier" && v.len() >= 43));
        self.exchanges.fetch_add(1, Ordering::SeqCst);
        Ok(Tokens {
            access_token: "access".into(),
            refresh_token: Some("refresh".into()),
            expires_in: 3600,
        })
    }
    async fn userinfo(&self, access: &str) -> KResult<Identity> {
        assert_eq!(access, "access");
        Ok(Identity {
            sub: if self.empty_subject.load(Ordering::SeqCst) {
                String::new()
            } else {
                "google-1".into()
            },
            email: Some("a@example.test".into()),
        })
    }
}
impl Keychain for Fake {
    fn put(&self, _: AccountId, value: &[u8]) -> KResult<()> {
        assert_eq!(value, b"refresh");
        self.writes.fetch_add(1, Ordering::SeqCst);
        if self.fail {
            return Err(AppError::new("keychain", "save", "failed", false));
        }
        Ok(())
    }
    fn get(&self, _: AccountId) -> KResult<Vec<u8>> {
        unreachable!()
    }
    fn delete(&self, _: AccountId) -> KResult<()> {
        unreachable!()
    }
}
fn setup(fail: bool) -> (tempfile::TempDir, GoogleLogin, Arc<Fake>) {
    let dir = tempfile::tempdir().unwrap();
    let client = dir.path().join("client.json");
    std::fs::write(
        &client,
        r#"{"installed":{"client_id":"test","client_secret":"private"}}"#,
    )
    .unwrap();
    Profile::Desktop
        .save(
            dir.path(),
            &References {
                oauth_client: Some(client),
                ..Default::default()
            },
        )
        .unwrap();
    let fake = Arc::new(Fake {
        fail,
        ..Default::default()
    });
    let login = GoogleLogin::new(Profile::Desktop, dir.path(), fake.clone(), fake.clone());
    (dir, login, fake)
}
fn param(a: &LoginAttempt, name: &str) -> String {
    Url::parse(&a.url)
        .unwrap()
        .query_pairs()
        .find(|(k, _)| k == name)
        .unwrap()
        .1
        .into_owned()
}
fn address(a: &LoginAttempt) -> String {
    Url::parse(&param(a, "redirect_uri"))
        .unwrap()
        .authority()
        .to_owned()
}
async fn callback(a: &LoginAttempt, state: &str) {
    let addr = address(a);
    let mut s = TcpStream::connect(&addr).await.unwrap();
    s.write_all(
        format!("GET /callback?code=one&state={state} HTTP/1.1\r\nHost: {addr}\r\n\r\n").as_bytes(),
    )
    .await
    .unwrap();
    let mut reply = String::new();
    s.read_to_string(&mut reply).await.unwrap();
    assert!(!reply.contains(state));
}
#[tokio::test]
async fn callback_state_is_single_use() {
    let (dir, login, fake) = setup(false);
    let a = login.begin().await.unwrap();
    assert!(!a.url.contains("private"));
    callback(&a, &param(&a, "state")).await;
    let result = login.finish(a.id).await.unwrap();
    let refs = Profile::Desktop.load(dir.path()).unwrap();
    let first = &refs.accounts[0];
    assert_eq!(first.subject, "google-1");
    assert_eq!(first.account.id, result.id);
    assert_eq!(result.label, "a@example.test");
    assert!(!serde_json::to_string(&result).unwrap().contains("google-1"));
    let replay = login.finish(a.id).await;
    assert!(replay.is_err());
    let token_exchanges = fake.exchanges.load(Ordering::SeqCst);
    assert_eq!(token_exchanges, 1);
    let listener_closed = TcpStream::connect(address(&a)).await.is_err();
    assert!(listener_closed);
}
#[tokio::test]
async fn mismatch_and_failed_keychain_leave_no_account() {
    let (dir, login, fake) = setup(true);
    let a = login.begin().await.unwrap();
    callback(&a, "wrong").await;
    assert!(login.finish(a.id).await.is_err());
    assert_eq!(fake.exchanges.load(Ordering::SeqCst), 0);
    let a = login.begin().await.unwrap();
    callback(&a, &param(&a, "state")).await;
    assert_eq!(login.finish(a.id).await.unwrap_err().code, "keychain");
    assert!(Profile::Desktop
        .load(dir.path())
        .unwrap()
        .accounts
        .is_empty());
}
#[tokio::test(start_paused = true)]
async fn timeout_cancel_and_missing_client() {
    let (dir, login, _) = setup(false);
    let a = login.begin().await.unwrap();
    login.cancel(a.id).await;
    assert!(TcpStream::connect(address(&a)).await.is_err());
    let a = login.begin().await.unwrap();
    tokio::time::advance(std::time::Duration::from_secs(301)).await;
    assert_eq!(login.finish(a.id).await.unwrap_err().code, "timeout");
    assert!(TcpStream::connect(address(&a)).await.is_err());
    Profile::Desktop
        .save(dir.path(), &References::default())
        .unwrap();
    assert_eq!(login.begin().await.unwrap_err().code, "missing_client");
}

#[tokio::test]
async fn unverified_subject_prevents_keychain_write() {
    let (_dir, login, fake) = setup(false);
    fake.empty_subject.store(true, Ordering::SeqCst);
    let a = login.begin().await.unwrap();
    assert!(login.status(a.id).await.unwrap().is_none());
    callback(&a, &param(&a, "state")).await;
    assert_eq!(
        login.finish(a.id).await.unwrap_err().code,
        "identity_unverified"
    );
    assert_eq!(fake.writes.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn idle_preconnection_does_not_claim_callback() {
    let (_dir, login, fake) = setup(false);
    let a = login.begin().await.unwrap();
    let _idle = TcpStream::connect(address(&a)).await.unwrap();
    tokio::task::yield_now().await;
    tokio::time::timeout(
        std::time::Duration::from_secs(2),
        callback(&a, &param(&a, "state")),
    )
    .await
    .unwrap();
    login.finish(a.id).await.unwrap();
    assert_eq!(fake.exchanges.load(Ordering::SeqCst), 1);
    assert!(TcpStream::connect(address(&a)).await.is_err());
}

#[tokio::test]
async fn bundle_is_desktop_only_and_never_replaces_a_broken_override() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Arc::new(Fake::default());
    let login = |profile| {
        GoogleLogin::new(profile, dir.path(), fake.clone(), fake.clone()).with_desktop_client(
            r#"{"installed":{"client_id":"bundled","client_secret":"example"}}"#,
        )
    };
    assert!(login(Profile::LocalServer).begin().await.is_err());
    let desktop = login(Profile::Desktop);
    let a = desktop.begin().await.unwrap();
    assert_eq!(param(&a, "client_id"), "bundled");
    callback(&a, &param(&a, "state")).await;
    desktop.finish(a.id).await.unwrap();
    let mut refs = Profile::Desktop.load(dir.path()).unwrap();
    assert!(refs.accounts[0].path.is_none());
    let file = dir.path().join("custom.json");
    std::fs::write(
        &file,
        r#"{"installed":{"client_id":"custom","client_secret":"example"}}"#,
    )
    .unwrap();
    refs.oauth_client = Some(file.clone());
    Profile::Desktop.save(dir.path(), &refs).unwrap();
    let a = desktop.begin().await.unwrap();
    assert_eq!(param(&a, "client_id"), "custom");
    desktop.cancel(a.id).await;
    std::fs::remove_file(file).unwrap();
    assert!(desktop.begin().await.is_err());
}
