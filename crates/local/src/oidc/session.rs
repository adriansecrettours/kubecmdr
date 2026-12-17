use super::{
    credential::{blocking, Renewals},
    file::SharedFile,
    login::{Browser, Login},
    OidcBinding,
};
use crate::{config::invalid, LocalSources};
use kubecmdr_core::*;
use std::sync::{Arc, Mutex};

/// The file registry and rotations belong to the profile. A browser attempt
/// and the connection whose recovery state we display belong to one owner.
pub(crate) struct LocalOidc {
    sources: Arc<LocalSources>,
    service: Renewals,
    login: Login,
    snapshots: ring::hmac::Key,
    selection: Mutex<SelectionState>,
}

#[derive(Default)]
struct SelectionState {
    epoch: BindingGeneration,
    active: Option<(Selection, BindingGeneration)>,
}
impl LocalOidc {
    pub(crate) fn new(sources: Arc<LocalSources>, browser: Arc<dyn Browser>) -> Self {
        let service = sources
            .renewals
            .clone()
            .expect("local host supplies renewals");
        Self {
            sources,
            snapshots: ring::hmac::Key::generate(
                ring::hmac::HMAC_SHA256,
                &ring::rand::SystemRandom::new(),
            )
            .expect("owner randomness"),
            login: Login::new(service.clone(), browser),
            service,
            selection: Mutex::default(),
        }
    }
    fn binding(&self, source: SourceId, context: &str) -> KResult<OidcBinding> {
        OidcBinding::read(&self.sources.path(source)?, context)?.ok_or_else(invalid)
    }
}

#[async_trait::async_trait]
impl Provider for LocalOidc {
    async fn sources(&self) -> KResult<Vec<Source>> {
        self.sources.sources().await
    }
    async fn resolve(&self, selection: &Selection) -> KResult<Target> {
        let epoch = self.selection.lock().unwrap().epoch.clone();
        let target = self.sources.resolve(selection).await?;
        let mut current = self.selection.lock().unwrap();
        if epoch.is_cancelled() {
            return Err(super::credential::changed());
        }
        current.active = target
            .oidc
            .then(|| (selection.clone(), target.child_token()));
        Ok(target)
    }
    async fn oidc_info(&self, source: SourceId, context: &str) -> KResult<Reply> {
        let path = self.sources.path(source)?;
        let service = self.service.clone();
        let snapshots = self.snapshots.clone();
        let selection = Selection::Local {
            source,
            context: context.into(),
        };
        let signal = self
            .selection
            .lock()
            .unwrap()
            .active
            .as_ref()
            .filter(|(s, _)| s == &selection)
            .map(|(_, signal)| signal.clone());
        let context = context.to_owned();
        blocking(move || {
            let revoked = || signal.as_ref().is_some_and(BindingGeneration::is_cancelled);
            let b = match OidcBinding::read(&path, &context) {
                Ok(Some(b)) => b,
                Err(e) if signal.is_none() => return Err(e),
                _ => {
                    return Ok(Reply::OidcInfo {
                        eligible: false,
                        snapshot: None,
                        revoked: signal.is_some(),
                        share: false,
                        revision: 0,
                        reason: None,
                        issuer: None,
                        state: if signal.is_some() {
                            OidcState::Reconnect
                        } else {
                            OidcState::None
                        },
                    });
                }
            };
            let (share, revision) = service.store.preference(&b.key.path)?;
            let reason = SharedFile::inspect(&service.store.home, &path)
                .and_then(|file| file.check_layout(&b))
                .err()
                .map(|e| e.message);
            let mut state = match service.status(&b) {
                Err(e) if e.code == "oidcBindingChanged" => OidcState::Login,
                Err(_) if revoked() => OidcState::Reconnect,
                result => result?,
            };
            if revoked() && !matches!(state, OidcState::Unsaved | OidcState::Login) {
                state = OidcState::Reconnect;
            }
            Ok(Reply::OidcInfo {
                eligible: reason.is_none(),
                snapshot: Some(super::store::snapshot(&snapshots, source, &b)?),
                revoked: revoked(),
                share,
                revision,
                reason,
                issuer: Some(b.issuer),
                state,
            })
        })
        .await
    }
    async fn oidc_set(&self, source: SourceId, expected: u64, share: bool) -> KResult<()> {
        let sources = self.sources.clone();
        let store = self.service.store.clone();
        blocking(move || {
            let path = sources.path(source)?;
            let mut found = None;
            for context in sources.contexts(source)? {
                // Unrelated contexts can use unsupported providers.
                if let Ok(Some(b)) = OidcBinding::read(&path, &context.name) {
                    if share {
                        SharedFile::inspect(&store.home, &path)?.preflight(&b)?;
                    }
                    found = Some(b.key.path);
                }
            }
            store.set(&found.ok_or_else(invalid)?, expected, share)?;
            Ok(())
        })
        .await
    }
    async fn oidc_begin(
        &self,
        source: SourceId,
        context: &str,
        snapshot: &str,
    ) -> KResult<AttemptId> {
        let epoch = self.selection.lock().unwrap().epoch.clone();
        let path = self.sources.path(source)?;
        let context = context.to_owned();
        let b = blocking(move || OidcBinding::read(&path, &context)?.ok_or_else(invalid)).await?;
        if super::store::snapshot(&self.snapshots, source, &b)? != snapshot {
            return Err(super::file::conflict());
        }
        self.login.begin_selected(b, epoch).await
    }
    async fn oidc_status(&self, attempt: AttemptId) -> KResult<bool> {
        self.login.status(attempt).await
    }
    async fn oidc_cancel(&self, attempt: AttemptId) -> KResult<()> {
        self.login.cancel_owned(attempt).await
    }
    async fn oidc_retry_save(&self, source: SourceId, context: &str) -> KResult<()> {
        self.service
            .retry_save(&self.binding(source, context)?.key)
            .await
    }
    async fn oidc_reset(&self) {
        {
            let mut selection = self.selection.lock().unwrap();
            selection.epoch.cancel();
            *selection = SelectionState::default();
        }
        self.login.cancel_all().await;
    }
    fn oidc_expire(&self) {
        self.login.expire();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::oidc::login::SystemBrowser;
    use crate::{
        oidc::store::{tests::Fake, Store},
        Profile,
    };
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use std::fs;

    fn jwt(user: &str, exp: u64) -> String {
        issued_jwt(user, exp, Some("https://issuer.invalid"))
    }
    fn issued_jwt(user: &str, exp: u64, issuer: Option<&str>) -> String {
        let mut claims = serde_json::json!({"sub":user,"exp":exp});
        if let Some(issuer) = issuer {
            claims["iss"] = issuer.into();
        }
        format!(
            "{}.{}.c2ln",
            URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#),
            URL_SAFE_NO_PAD.encode(claims.to_string())
        )
    }
    fn fixture() -> (tempfile::TempDir, Arc<LocalSources>, SourceId) {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join(".kube/config");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let service = Renewals::new(Store::new(
            Profile::Desktop,
            home.path(),
            Arc::new(Fake::default()),
        ));
        let sources = Arc::new(LocalSources::with_renewals(home.path(), service));
        let id = sources.add(path);
        (home, sources, id)
    }
    fn write(home: &tempfile::TempDir, user: &str, exp: u64) {
        fs::write(
            home.path().join(".kube/config"),
            format!(
                "contexts:
- {{name: ctx, context: {{cluster: a, user: u}}}}
clusters:
- {{name: a, cluster: {{server: https://a.invalid, certificate-authority: ca}}}}
users:
- name: u
  user:
    auth-provider:
      name: oidc
      config:
        idp-issuer-url: https://issuer.invalid
        client-id: test
        id-token: {}",
                jwt(user, exp)
            ),
        )
        .unwrap();
    }
    fn replace_ca(home: &tempfile::TempDir) {
        fs::write(
            home.path().join(".kube/ca"),
            rcgen::generate_simple_self_signed(vec!["a.invalid".into()])
                .unwrap()
                .cert
                .pem(),
        )
        .unwrap();
    }

    #[tokio::test]
    async fn oidc_owner_unsaved_login_survives_failed_private_save() {
        let (home, sources, source) = fixture();
        replace_ca(&home);
        write(&home, "a", 4000000000);
        let keys = Arc::new(Fake::default());
        let service = Renewals::new(Store::new(Profile::Desktop, home.path(), keys.clone()));
        let b = OidcBinding::read(&sources.path(source).unwrap(), "ctx")
            .unwrap()
            .unwrap();
        let lock = service.store.lock(&b.key.path).unwrap();
        let plan = lock.preflight(&b).unwrap();
        *keys.fail_after.lock().unwrap() = Some(0);
        let grant = super::super::store::Grant {
            id: Some(jwt("b", 4000000001)),
            ..Default::default()
        };
        assert!(service.save_login(&lock, &b, &grant, &plan).is_err());
        drop(lock);
        assert_eq!(service.status(&b).unwrap(), OidcState::Unsaved);
        *keys.fail_after.lock().unwrap() = None;
        service.retry_save(&b.key).await.unwrap();
        assert_eq!(service.status(&b).unwrap(), OidcState::NoRefresh);
    }

    #[tokio::test]
    async fn oidc_owner_changed_or_missing_issuer_revokes_sessions() {
        for issuer in [None, Some("https://other.invalid")] {
            let (home, sources, source) = fixture();
            replace_ca(&home);
            write(&home, "a", 4000000000);
            let owner = LocalOidc::new(sources.clone(), Arc::new(SystemBrowser));
            let other = LocalOidc::new(sources, Arc::new(SystemBrowser));
            let sel = Selection::Local {
                source,
                context: "ctx".into(),
            };
            let first = owner.resolve(&sel).await.unwrap();
            let second = other.resolve(&sel).await.unwrap();
            let Auth::Credential(cred) = &first.auth else {
                panic!()
            };
            let path = home.path().join(".kube/config");
            let replace = |prior: &str, next: &str| {
                fs::write(
                    &path,
                    fs::read_to_string(&path).unwrap().replace(prior, next),
                )
                .unwrap();
            };
            let replacement = issued_jwt("a", 4000000001, issuer);
            replace(&jwt("a", 4000000000), &replacement);
            assert!(cred.token().await.is_err());
            assert!(first.child_token().is_cancelled());
            assert!(second.child_token().is_cancelled());

            // An unverifiable imported identity can reuse only this exact token.
            let opaque = owner.resolve(&sel).await.unwrap();
            let Auth::Credential(cred) = &opaque.auth else {
                panic!()
            };
            assert_eq!(cred.token().await.unwrap().expose(), replacement);
            replace(&replacement, &issued_jwt("a", 4000000002, issuer));
            assert!(cred.token().await.is_err());
            assert!(opaque.child_token().is_cancelled());
        }
    }

    #[tokio::test]
    async fn oidc_owner_identity_guard_and_idle_trust_change() {
        let (home, sources, source) = fixture();
        replace_ca(&home);
        write(&home, "a", 4000000000);
        let first = LocalOidc::new(sources.clone(), Arc::new(SystemBrowser));
        let second = LocalOidc::new(sources, Arc::new(SystemBrowser));
        let sel = Selection::Local {
            source,
            context: "ctx".into(),
        };
        let t = first.resolve(&sel).await.unwrap();
        let u = second.resolve(&sel).await.unwrap();
        let Auth::Credential(c) = &t.auth else {
            panic!()
        };
        write(&home, "a", 4000000001);
        assert_eq!(c.token().await.unwrap().expose(), jwt("a", 4000000001));
        assert!(!u.child_token().is_cancelled());
        write(&home, "b", 4000000002);
        assert!(c.token().await.is_err());
        assert!(t.child_token().is_cancelled());
        assert!(u.child_token().is_cancelled());
        assert!(matches!(
            second.oidc_info(source, "ctx").await.unwrap(),
            Reply::OidcInfo {
                state: OidcState::Reconnect,
                ..
            }
        ));
        let replaced = second.resolve(&sel).await.unwrap();
        let file = home.path().join(".kube/config");
        let text = fs::read_to_string(&file).unwrap();
        fs::write(
            &file,
            format!(
                "{}    token: synthetic",
                text.split("    auth-provider:").next().unwrap()
            ),
        )
        .unwrap();
        // The first status read can beat the observer after a file replacement.
        assert!(replaced.oidc);
        assert!(matches!(
            second.oidc_info(source, "ctx").await.unwrap(),
            Reply::OidcInfo {
                state: OidcState::Reconnect,
                ..
            }
        ));
        let Auth::Credential(cred) = &replaced.auth else {
            panic!()
        };
        assert!(cred.token().await.is_err());
        assert!(matches!(
            second.oidc_info(source, "ctx").await.unwrap(),
            Reply::OidcInfo {
                state: OidcState::Reconnect,
                ..
            }
        ));
        write(&home, "b", 4000000002);
        let v = second.resolve(&sel).await.unwrap();
        replace_ca(&home);
        tokio::time::timeout(
            std::time::Duration::from_secs(5),
            v.child_token().cancelled(),
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn oidc_active_poll_does_not_create_kubeconfig_siblings() {
        let (home, sources, source) = fixture();
        replace_ca(&home);
        write(&home, "a", 4000000000);
        let owner = LocalOidc::new(sources, Arc::new(SystemBrowser));
        let _target = owner
            .resolve(&Selection::Local {
                source,
                context: "ctx".into(),
            })
            .await
            .unwrap();
        let mut options = fs::File::options();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::{
                FILE_FLAG_BACKUP_SEMANTICS, FILE_READ_ATTRIBUTES, FILE_WRITE_ATTRIBUTES,
            };
            options
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
                .access_mode(FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES);
        }
        let dir = options.open(home.path().join(".kube")).unwrap();
        dir.set_modified(std::time::UNIX_EPOCH).unwrap();
        assert!(matches!(
            owner.oidc_info(source, "ctx").await.unwrap(),
            Reply::OidcInfo {
                revoked: false,
                eligible: true,
                ..
            }
        ));
        assert_eq!(
            dir.metadata().unwrap().modified().unwrap(),
            std::time::UNIX_EPOCH
        );

        write(&home, "b", 1);
        assert!(matches!(
            owner.oidc_info(source, "ctx").await.unwrap(),
            Reply::OidcInfo {
                revoked: true,
                state: OidcState::Login,
                ..
            }
        ));
    }

    #[tokio::test]
    async fn oidc_begin_rejects_stale_and_foreign_snapshots() {
        let (home, sources, source) = fixture();
        replace_ca(&home);
        write(&home, "a", 1);
        let owner = LocalOidc::new(sources.clone(), Arc::new(SystemBrowser));
        let other = LocalOidc::new(sources, Arc::new(SystemBrowser));
        let Reply::OidcInfo {
            snapshot: Some(snapshot),
            ..
        } = owner.oidc_info(source, "ctx").await.unwrap()
        else {
            panic!()
        };
        assert_eq!(
            other
                .oidc_begin(source, "ctx", &snapshot)
                .await
                .unwrap_err()
                .code,
            "oidcFileChanged"
        );
        let path = home.path().join(".kube/config");
        let original = fs::read_to_string(&path).unwrap();
        for changed in [
            original.replace("issuer.invalid", "other.invalid"),
            original.replace("client-id: test", "client-id: other"),
        ] {
            fs::write(&path, changed).unwrap();
            assert_eq!(
                owner
                    .oidc_begin(source, "ctx", &snapshot)
                    .await
                    .unwrap_err()
                    .code,
                "oidcFileChanged"
            );
        }
    }

    #[tokio::test]
    async fn oidc_owner_recovery_and_stale_preference() {
        let (home, sources, source) = fixture();
        replace_ca(&home);
        write(&home, "a", 1);
        let owner = LocalOidc::new(sources, Arc::new(SystemBrowser));
        assert!(owner.oidc_info(SourceId::new(), "ctx").await.is_err());
        assert!(owner
            .oidc_begin(source, "https://other.invalid", "unknown")
            .await
            .is_err());
        assert!(owner
            .resolve(&Selection::Local {
                source,
                context: "ctx".into()
            })
            .await
            .is_err());
        assert!(matches!(
            owner.oidc_info(source, "ctx").await.unwrap(),
            Reply::OidcInfo {
                state: OidcState::Login,
                revision: 0,
                eligible: true,
                ..
            }
        ));
        owner.oidc_set(source, 0, true).await.unwrap();
        assert_eq!(
            owner.oidc_set(source, 0, false).await.unwrap_err().code,
            "oidcConsentChanged"
        );
        let dir = home.path().join(".kube");
        fs::hard_link(dir.join("config"), dir.join("alias")).unwrap();
        assert!(matches!(
            owner.oidc_info(source, "ctx").await.unwrap(),
            Reply::OidcInfo {
                share: true,
                eligible: false,
                ..
            }
        ));
        owner.oidc_set(source, 1, false).await.unwrap();
        assert!(matches!(
            owner.oidc_info(source, "ctx").await.unwrap(),
            Reply::OidcInfo {
                share: false,
                eligible: false,
                ..
            }
        ));
        assert!(owner.oidc_cancel(AttemptId::new()).await.is_err());
    }
}
