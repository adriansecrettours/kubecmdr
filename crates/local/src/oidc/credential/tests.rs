use super::*;
use crate::{oidc::store::tests::Fake, LocalSources, Profile};
use kubecmdr_core::{Auth, Provider, Selection};
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use tokio::sync::Notify;

fn jwt(exp: u64) -> String {
    format!(
        "{}.{}.c2ln",
        URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#),
        URL_SAFE_NO_PAD.encode(format!(
            r#"{{"exp":{exp},"sub":"person","iss":"https://issuer.invalid"}}"#
        ))
    )
}

#[derive(Default)]
struct Issuer {
    now: AtomicU64,
    calls: AtomicU64,
    started: Notify,
    proceed: Notify,
    mode: &'static str,
}

#[async_trait::async_trait]
impl IssuerApi for Issuer {
    fn now(&self) -> u64 {
        self.now.load(SeqCst)
    }
    async fn rotate(&self, _: &OidcBinding, _: &Grant) -> KResult<Grant> {
        self.calls.fetch_add(1, SeqCst);
        self.started.notify_one();
        match self.mode {
            "pause" => self.proceed.notified().await,
            "error" => return Err(temporary()),
            "reject" => return Err(login_required()),
            _ => {}
        }
        Ok(Grant {
            acquired: Some(self.now()),
            id: (self.mode != "no-id").then(|| jwt(self.now() + 30)),
            refresh: Some("rotated".into()),
            recovery: self.mode == "no-id",
            ..Grant::default()
        })
    }
}

struct Fixture {
    _home: tempfile::TempDir,
    issuer: Arc<Issuer>,
    keys: Arc<Fake>,
    binding: OidcBinding,
    service: Renewals,
}
impl Fixture {
    fn new(id: &str, mode: &'static str) -> Self {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join(".kube/config");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            format!(
                "contexts:
- {{name: one, context: {{cluster: a, user: u}}}}
- {{name: two, context: {{cluster: b, user: u}}}}
clusters:
- {{name: a, cluster: {{server: https://one.invalid}}}}
- {{name: b, cluster: {{server: https://two.invalid}}}}
users:
- name: u
  user:
    auth-provider:
      name: oidc
      config:
        idp-issuer-url: https://issuer.invalid
        client-id: test
        id-token: {id}
        refresh-token: imported"
            ),
        )
        .unwrap();
        let binding = OidcBinding::read(&path, "one").unwrap().unwrap();
        let issuer = Arc::new(Issuer {
            mode,
            now: AtomicU64::new(1000),
            ..Issuer::default()
        });
        let keys = Arc::new(Fake::default());
        let store = Store::new(Profile::Desktop, home.path(), keys.clone());
        let service = Renewals::with_issuer(store, issuer.clone());
        Self {
            _home: home,
            issuer,
            keys,
            binding,
            service,
        }
    }
    fn restart(&self) -> Renewals {
        Renewals::with_issuer(self.service.store.clone(), self.issuer.clone())
    }
    fn credential(&self) -> Arc<dyn Credential> {
        self.service.credential(self.binding.clone())
    }
    fn calls(&self) -> u64 {
        self.issuer.calls.load(SeqCst)
    }
    fn edit(&self, before: &str, after: &str) {
        let path = &self.binding.registered_path;
        std::fs::write(
            path,
            std::fs::read_to_string(path)
                .unwrap()
                .replace(before, after),
        )
        .unwrap()
    }
}

#[tokio::test]
async fn oidc_rejected_grant_waits_for_changed_credentials() {
    let f = Fixture::new("malformed", "reject");
    for _ in 0..3 {
        assert_eq!(
            f.credential().token().await.err().unwrap().code,
            "oidcLogin"
        );
        assert_eq!(
            f.service.status(&f.binding).unwrap(),
            kubecmdr_core::OidcState::Login
        );
    }
    assert_eq!(f.calls(), 1);
    f.edit("imported", "replacement");
    assert_eq!(
        f.credential().token().await.err().unwrap().code,
        "oidcLogin"
    );
    assert_eq!(f.calls(), 2);
}

#[tokio::test]
async fn oidc_renew_schedule_and_restart() {
    for shared in [false, true] {
        let f = Fixture::new(&jwt(1061), "");
        if shared {
            f.service.store.set(&f.binding.key.path, 0, true).unwrap();
        }
        let c = f.credential();
        assert_eq!(c.token().await.unwrap().expose(), jwt(1061));
        assert_eq!(f.calls(), 0);
        f.issuer.now.store(1001, SeqCst);
        assert_eq!(c.token().await.unwrap().expose(), jwt(1031));
        assert_eq!(f.calls(), 1);
        let c = f.restart().credential(f.binding.clone());
        f.issuer.now.store(1015, SeqCst);
        c.token().await.unwrap();
        assert_eq!(f.calls(), 1);
        f.issuer.now.store(1016, SeqCst);
        c.token().await.unwrap();
        assert_eq!(f.calls(), 2);
    }
}

#[tokio::test]
async fn oidc_renew_rejected_and_stale_invalidation() {
    let f = Fixture::new(&jwt(2000), "");
    let c = f.credential();
    let old = c.token().await.unwrap();
    c.invalidate(&old).await;
    let new = c.token().await.unwrap();
    assert_eq!(new.expose(), jwt(1030));
    c.invalidate(&new).await;
    c.invalidate(&old).await;
    f.issuer.now.store(1001, SeqCst);
    assert_eq!(c.token().await.unwrap().expose(), jwt(1031));
    c.invalidate(&old).await;
    c.token().await.unwrap();
    assert_eq!(f.calls(), 2);
}

#[tokio::test]
async fn oidc_renew_multiple_contexts_errors_and_locks() {
    for mode in ["error", ""] {
        let f = Fixture::new("malformed", mode);
        let other = OidcBinding::read(&f.binding.registered_path, "two")
            .unwrap()
            .unwrap();
        let a = f.credential();
        let b = f.service.credential(other);
        let (one, two) = tokio::join!(a.token(), b.token());
        assert_eq!(one.is_err(), mode == "error");
        assert_eq!(two.is_err(), mode == "error");
        assert_eq!(f.calls(), 1);
    }
    let f = Fixture::new("bad", "");
    let a = f.credential();
    let b = f.restart().credential(f.binding.clone());
    let (one, two) = tokio::join!(a.token(), b.token());
    assert_eq!(one.unwrap().expose(), two.unwrap().expose());
    assert_eq!(f.calls(), 1);
}

#[tokio::test]
async fn oidc_renew_cancel_last_waiter() {
    let f = Fixture::new("bad", "pause");
    let c = f.credential();
    let task = tokio::spawn(async move { c.token().await });
    tokio::time::timeout(Duration::from_secs(5), f.issuer.started.notified())
        .await
        .expect("renewal did not reach the synthetic issuer");
    task.abort();
    assert!(task.await.is_err());
    f.issuer.proceed.notify_one();
    let c = f.restart().credential(f.binding.clone());
    tokio::time::timeout(Duration::from_secs(3), c.token())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(f.calls(), 1);
    assert_eq!(
        f.service.store.load(&f.binding).unwrap().refresh.as_deref(),
        Some("rotated")
    );
}

#[tokio::test]
async fn oidc_renew_retry_save_and_no_id() {
    for mode in ["", "no-id"] {
        let f = Fixture::new("bad", mode);
        *f.keys.fail_after.lock().unwrap() = Some(0);
        let c = f.credential();
        for _ in 0..2 {
            assert_eq!(c.token().await.err().unwrap().code, "oidcUnsaved");
        }
        *f.keys.fail_after.lock().unwrap() = None;
        f.service.retry_save(&f.binding.key).await.unwrap();
        let c = f.restart().credential(f.binding.clone());
        assert_eq!(
            c.token().await.err().map(|e| e.code),
            (mode == "no-id").then(|| "oidcLogin".into())
        );
        assert_eq!(f.calls(), 1);
        assert_eq!(
            f.service.store.load(&f.binding).unwrap().refresh.as_deref(),
            Some("rotated")
        );
    }
}

#[tokio::test]
async fn oidc_renew_external_change_and_target_check() {
    let f = Fixture::new(&jwt(2000), "");
    let sources = LocalSources::with_renewals(f._home.path(), f.service.clone());
    let source = sources.add(f.binding.registered_path.clone());
    let target = sources
        .resolve(&Selection::Local {
            source,
            context: "one".into(),
        })
        .await
        .unwrap();
    let Auth::Credential(c) = target.auth else {
        panic!()
    };
    f.edit(&jwt(2000), &jwt(3000));
    assert_eq!(c.token().await.unwrap().expose(), jwt(3000));
    f.edit("one.invalid", "changed.invalid");
    assert_eq!(c.token().await.err().unwrap().code, "oidcBindingChanged");
    assert_eq!(f.calls(), 0);
}

#[tokio::test]
async fn oidc_renew_bounded_exchange() {
    let f = Fixture::new("bad", "pause");
    let c = f.credential();
    let task = tokio::spawn(async move { c.token().await });
    tokio::time::timeout(Duration::from_secs(5), f.issuer.started.notified())
        .await
        .expect("renewal did not reach the synthetic issuer");
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(45)).await;
    tokio::task::yield_now().await;
    assert!(task.is_finished());
    assert_eq!(task.await.unwrap().err().unwrap().code, "oidcTemporary");
}

#[tokio::test]
async fn oidc_renew_login_retry_does_not_overwrite_newer_login() {
    for concurrent in [false, true] {
        let f = Fixture::new("bad", "");
        let grant = Grant {
            id: Some(jwt(2000)),
            ..Grant::default()
        };
        {
            let lock = f.service.store.lock(&f.binding.key.path).unwrap();
            let plan = lock.preflight(&f.binding).unwrap();
            *f.keys.fail_after.lock().unwrap() = Some(0);
            assert_eq!(
                f.service
                    .save_login(&lock, &f.binding, &grant, &plan)
                    .unwrap_err()
                    .code,
                "oidcUnsaved"
            );
        }
        *f.keys.fail_after.lock().unwrap() = None;
        if concurrent {
            f.service
                .store
                .persist(
                    &f.binding,
                    &Grant {
                        id: Some(jwt(3000)),
                        ..Grant::default()
                    },
                )
                .unwrap();
        }
        assert_eq!(
            f.service.retry_save(&f.binding.key).await.is_err(),
            concurrent
        );
        assert_eq!(
            f.credential().token().await.unwrap().expose(),
            jwt(if concurrent { 3000 } else { 2000 })
        );
        assert_eq!(f.calls(), 0);
    }
}

#[tokio::test]
async fn oidc_renew_shared_recovery_survives_restart() {
    let f = Fixture::new("bad", "no-id");
    f.service.store.set(&f.binding.key.path, 0, true).unwrap();
    assert_eq!(
        f.credential().token().await.err().unwrap().code,
        "oidcLogin"
    );
    let disk = reread(&f.binding).unwrap();
    assert!(disk.id_token.is_none());
    assert_eq!(disk.refresh_token.as_deref(), Some("rotated"));
    assert_eq!(
        f.restart()
            .credential(disk)
            .token()
            .await
            .err()
            .unwrap()
            .code,
        "oidcLogin"
    );
    assert_eq!(f.calls(), 1);
}

#[tokio::test]
async fn oidc_renew_rejected_while_leader_publishes() {
    let f = Fixture::new(&jwt(2000), "");
    let c = f.credential();
    let rejected = c.token().await.unwrap();

    // Hold publication between the leader's selection and delivery to waiters.
    let (tx, rx) = watch::channel(None);
    let set_flight = |flight| {
        f.service
            .states
            .lock()
            .unwrap()
            .get_mut(&f.binding.key)
            .unwrap()
            .flight = flight;
    };
    set_flight(Some(rx));
    let selected = f.service.renew(&f.binding).await.unwrap();
    assert_eq!(selected.expose(), rejected.expose());
    c.invalidate(&rejected).await;

    let mut retry = c.token();
    tokio::select! {
        biased;
        _ = &mut retry => panic!("retry did not wait for the in-flight result"),
        _ = std::future::ready(()) => {}
    }
    assert_eq!(tx.receiver_count(), 2);
    set_flight(None);
    tx.send_replace(Some(Ok(selected)));
    assert_eq!(retry.await.unwrap().expose(), jwt(1030));
    assert_eq!(f.calls(), 1);
}

#[tokio::test]
async fn oidc_owner_unsaved_superseded_by_new_source_or_private_grant() {
    for external in [true, false] {
        let f = Fixture::new("bad", "");
        *f.keys.fail_after.lock().unwrap() = Some(0);
        let c = f.credential();
        assert_eq!(c.token().await.err().unwrap().code, "oidcUnsaved");
        *f.keys.fail_after.lock().unwrap() = None;
        assert_eq!(f.service.status(&f.binding).unwrap(), OidcState::Unsaved);
        if external {
            f.edit("id-token: bad", &format!("id-token: {}", jwt(2000)));
        } else {
            f.service
                .store
                .persist(
                    &f.binding,
                    &Grant {
                        id: Some(jwt(2000)),
                        refresh: Some("other".into()),
                        ..Grant::default()
                    },
                )
                .unwrap();
        }
        assert_eq!(f.service.status(&f.binding).unwrap(), OidcState::Ready);
        f.service.retry_save(&f.binding.key).await.unwrap();
        assert_eq!(c.token().await.unwrap().expose(), jwt(2000));
        assert_eq!(f.calls(), 1);
    }
}

#[tokio::test]
async fn oidc_owner_denied_keychain_keeps_unsaved_rotation() {
    let f = Fixture::new("bad", "");
    f.service
        .store
        .persist(
            &f.binding,
            &Grant {
                id: Some(jwt(1000)),
                refresh: Some("old".into()),
                ..Grant::default()
            },
        )
        .unwrap();
    *f.keys.fail_after.lock().unwrap() = Some(0);
    assert_eq!(
        f.credential().token().await.err().unwrap().code,
        "oidcUnsaved"
    );
    *f.keys.denied.lock().unwrap() = true;
    assert!(f.service.store.generation(&f.binding.key).is_err());
    assert_eq!(f.service.status(&f.binding).unwrap(), OidcState::Unsaved);
    *f.keys.denied.lock().unwrap() = false;
    *f.keys.fail_after.lock().unwrap() = None;
    f.service.retry_save(&f.binding.key).await.unwrap();
    assert_eq!(f.credential().token().await.unwrap().expose(), jwt(1030));
    assert_eq!(f.calls(), 1);
}
