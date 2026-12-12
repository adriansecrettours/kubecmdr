use async_trait::async_trait;
use kubecmdr_core::*;
use kubecmdr_google::*;
use kubecmdr_local::*;
use std::{
    fs,
    net::Ipv4Addr,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
        Arc,
    },
};
#[derive(Default)]
struct Fake {
    expect_quota: bool,
    refresh: AtomicUsize,
    clients: std::sync::Mutex<Vec<String>>,
    requests: AtomicUsize,
    deleted: AtomicBool,
    fail_save: std::sync::Mutex<Option<std::path::PathBuf>>,
}
impl Keychain for Fake {
    fn put(&self, _: AccountId, _: &[u8]) -> KResult<()> {
        unreachable!()
    }
    fn get(&self, _: AccountId) -> KResult<Vec<u8>> {
        if self.deleted.load(SeqCst) {
            return Err(AppError::new("keychain", "get", "gone", false));
        }
        Ok(b"private-grant".to_vec())
    }
    fn delete(&self, _: AccountId) -> KResult<()> {
        self.deleted.store(true, SeqCst);
        if let Some(path) = self.fail_save.lock().unwrap().take() {
            fs::rename(&path, path.with_extension("bak")).unwrap();
            fs::create_dir(path).unwrap();
        }
        Ok(())
    }
}
#[async_trait]
impl GoogleApi for Fake {
    async fn token(&self, form: &[(&str, &str)]) -> KResult<Tokens> {
        self.refresh.fetch_add(1, SeqCst);
        if let Some((_, id)) = form.iter().find(|(key, _)| *key == "client_id") {
            self.clients.lock().unwrap().push((*id).to_owned());
        }
        Ok(Tokens {
            access_token: form
                .iter()
                .find(|f| f.0 == "refresh_token")
                .unwrap()
                .1
                .into(),
            expires_in: 3600,
            refresh_token: None,
        })
    }
    async fn userinfo(&self, access: &str) -> KResult<Identity> {
        Ok(Identity {
            sub: if access == "private-grant" {
                "one"
            } else {
                "two"
            }
            .into(),
            email: None,
        })
    }
}
#[async_trait]
impl CloudApi for Fake {
    async fn get(
        &self,
        _: url::Url,
        _: &AccessToken,
        quota: Option<&str>,
    ) -> KResult<(u16, serde_json::Value)> {
        if self.expect_quota {
            assert_eq!(quota, Some("billing"))
        } else {
            assert_eq!(quota, None)
        }
        self.requests.fetch_add(1, SeqCst);
        Ok((200, serde_json::json!({})))
    }
    async fn private_route(&self, _: Ipv4Addr) -> bool {
        unreachable!()
    }
}
#[tokio::test]
async fn explicit_activation_and_verified_reopen() -> KResult<()> {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let api = Arc::new(Fake {
        expect_quota: true,
        ..Default::default()
    });
    let host = LocalHost::with_api(
        Profile::LocalServer,
        home,
        api.clone(),
        api.clone(),
        api.clone(),
    );
    let file = home.join("adc.json");
    let input = r#"{"type":"authorized_user","client_id":"test","client_secret":"private-secret","refresh_token":"private-grant","quota_project_id":"billing"}"#;
    fs::write(&file, input).unwrap();
    host.set_adc(&file)?;
    let registry = host.registry()?;
    let p = registry.provider(ProviderKind::Adc)?;
    assert!(p.activate_adc(SourceId::new()).await.is_err());
    let (adc, saved) = p.local_choices()?;
    assert!(saved.is_empty());
    assert_eq!(adc.label, file.display().to_string());
    assert_eq!(api.refresh.load(SeqCst), 0);
    let account = p.activate_adc(adc.id).await?.id;
    for _ in 0..2 {
        registry.account(account).await?.projects(account).await?;
    }
    assert_eq!(api.refresh.load(SeqCst), 1);
    let selection = Selection::Google {
        account,
        project: "prod".into(),
        location: "zone".into(),
        cluster: "api".into(),
        endpoint: Endpoint::Dns,
    };
    p.save_connection(&selection, Some("Live".into()))?;
    assert!(!fs::read_to_string(Profile::LocalServer.path(home))
        .unwrap()
        .contains("private-"));
    assert!(Profile::Desktop.load(home)?.accounts.is_empty());
    fs::write(&file, input.replace("private-grant", "other")).unwrap();
    let other = host.registry()?;
    let q = other.account(account).await?;
    let (_, saved) = q.local_choices()?;
    assert_eq!(saved[0].selection, selection);
    assert_eq!(saved[0].label, "Live");
    assert_eq!(api.refresh.load(SeqCst), 1);
    let before = api.requests.load(SeqCst);
    assert_eq!(
        registry
            .resolve(&saved[0].selection)
            .await
            .err()
            .unwrap()
            .code,
        "identity_changed"
    );
    assert_eq!(
        p.projects(account).await.unwrap_err().code,
        "identity_changed"
    );
    assert_eq!(
        p.clusters(account, "prod").await.unwrap_err().code,
        "identity_changed"
    );
    assert_eq!(api.requests.load(SeqCst), before);
    assert_eq!(
        q.projects(account).await.unwrap_err().code,
        "identity_changed"
    );
    assert_eq!(
        other.resolve(&selection).await.err().unwrap().code,
        "identity_changed"
    );
    assert_eq!(api.requests.load(SeqCst), 2);
    fs::write(&file, format!("{input} ")).unwrap();
    let refreshes = api.refresh.load(SeqCst);
    let (a, b) = tokio::join!(p.projects(account), p.projects(account));
    a?;
    b?;
    assert_eq!(api.refresh.load(SeqCst), refreshes + 1);
    q.forget(account).await?;
    assert!(registry.account(account).await.is_err());
    assert!(p.local_choices()?.1.is_empty());
    assert!(file.exists());
    Ok(())
}

#[tokio::test]
async fn oauth_grant_stays_with_original_client() -> KResult<()> {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let api = Arc::new(Fake::default());
    let host = LocalHost::with_api(
        Profile::Desktop,
        home,
        api.clone(),
        api.clone(),
        api.clone(),
    );
    let path = home.join("client.json");
    let input = r#"{"installed":{"client_id":"first","client_secret":"private-secret"}}"#;
    fs::write(&path, input).unwrap();
    let id = AccountId::new();
    Profile::Desktop.save(
        home,
        &References {
            accounts: vec![GoogleReference {
                account: AccountRef {
                    id,
                    label: "Example".into(),
                    provider: ProviderKind::Google,
                },
                subject: "one".into(),
                client_id: Some("first".into()),
                path: Some(path.clone()),
            }],
            ..Default::default()
        },
    )?;
    host.reset_oauth_client()?;
    let registry = host.registry()?;
    let p = registry.account(id).await?;
    let saved = Selection::Google {
        account: id,
        project: "prod".into(),
        location: "zone".into(),
        cluster: "demo".into(),
        endpoint: Endpoint::Dns,
    };
    p.save_connection(&saved, None)?;
    let mut other = saved.clone();
    if let Selection::Google { account, .. } = &mut other {
        *account = AccountId::new();
    }
    assert!(p.edit_connection(&other, "New".into(), None).is_err());
    assert!(p.remove_connection(&other).is_err());
    assert!(p
        .edit_connection(&saved, "New".into(), Some("change".into()))
        .is_err());
    p.edit_connection(&saved, "New".into(), None)?;
    assert_eq!(p.local_choices()?.1[0].label, "New");
    p.remove_connection(&saved)?;
    assert!(p.local_choices()?.1.is_empty());
    assert!(!api.deleted.load(SeqCst));
    let (a, b) = tokio::join!(p.projects(id), p.projects(id));
    a?;
    b?;
    assert_eq!(api.refresh.load(SeqCst), 1);
    fs::write(&path, input.replace("first", "second")).unwrap();
    assert!(host
        .registry()?
        .account(id)
        .await?
        .projects(id)
        .await
        .is_err());
    assert_eq!(api.refresh.load(SeqCst), 1);
    assert_eq!(api.requests.load(SeqCst), 2);

    fs::write(&path, input).unwrap();
    let profile = Profile::Desktop.path(home);
    *api.fail_save.lock().unwrap() = Some(profile.clone());
    assert!(p.forget(id).await.is_err());
    fs::remove_dir(&profile).unwrap();
    fs::rename(profile.with_extension("bak"), profile).unwrap();
    assert_eq!(p.projects(id).await.unwrap_err().code, "keychain");
    assert_eq!(api.requests.load(SeqCst), 2);
    p.forget(id).await?;
    assert!(registry.account(id).await.is_err());
    Ok(())
}

#[test]
fn concurrent_profile_edits_preserve_all_sources() {
    let dir = tempfile::tempdir().unwrap();
    let api = Arc::new(Fake::default());
    let host = LocalHost::with_api(
        Profile::LocalServer,
        dir.path(),
        api.clone(),
        api.clone(),
        api,
    );
    std::thread::scope(|s| {
        for i in 0..10 {
            let path = dir.path().join(i.to_string());
            let host = host.clone();
            s.spawn(move || host.add_kubeconfig(path).unwrap());
        }
    });
    assert_eq!(
        Profile::LocalServer
            .load(dir.path())
            .unwrap()
            .kubeconfigs
            .len(),
        10
    );
}

#[tokio::test]
async fn restore_uses_saved_origin_after_default_changes() -> KResult<()> {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let api = Arc::new(Fake::default());
    let restart = |json| {
        LocalHost::with_api(
            Profile::Desktop,
            home,
            api.clone(),
            api.clone(),
            api.clone(),
        )
        .with_desktop_client(json)
    };
    const BUNDLE: &str = r#"{"installed":{"client_id":"bundled","client_secret":"test"}}"#;
    const CUSTOM: &str = r#"{"installed":{"client_id":"custom","client_secret":"test"}}"#;
    let file = home.join("custom.json");
    fs::write(&file, CUSTOM).unwrap();
    let reference = |client: &str, path| GoogleReference {
        account: AccountRef {
            id: AccountId::new(),
            label: "Example".into(),
            provider: ProviderKind::Google,
        },
        subject: "one".into(),
        client_id: Some(client.into()),
        path,
    };
    let a = reference("bundled", None);
    let b = reference("custom", Some(file.clone()));
    let (first, second) = (a.account.id, b.account.id);
    Profile::Desktop.save(
        home,
        &References {
            accounts: vec![a, b],
            ..Default::default()
        },
    )?;
    let host = restart(BUNDLE);
    assert_eq!(host.oauth_status()?, (false, true, true));
    host.set_oauth_client(&file)?;
    assert_eq!(host.oauth_status()?, (true, true, true));
    assert!(restart(CUSTOM)
        .registry()?
        .account(first)
        .await?
        .projects(first)
        .await
        .is_err());
    assert_eq!(api.refresh.load(SeqCst), 0);
    restart(BUNDLE)
        .registry()?
        .account(first)
        .await?
        .projects(first)
        .await?;
    host.reset_oauth_client()?;
    restart(BUNDLE)
        .registry()?
        .account(second)
        .await?
        .projects(second)
        .await?;
    assert_eq!(api.refresh.load(SeqCst), 2);
    assert_eq!(*api.clients.lock().unwrap(), ["bundled", "custom"]);
    host.set_oauth_client(&file)?;
    fs::remove_file(&file).unwrap();
    assert_eq!(host.oauth_status()?, (true, false, true));
    assert!(host.set_oauth_client(&file).is_err());
    Ok(())
}
