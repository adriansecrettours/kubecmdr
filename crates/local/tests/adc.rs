use kubecmdr_core::*;
use kubecmdr_google::*;
use kubecmdr_local::*;
use std::{fs, sync::Arc};

const USER: &str = include_str!("../../../fixtures/adc/user.json");
struct Fake;
#[async_trait::async_trait]
impl GoogleApi for Fake {
    async fn token(&self, form: &[(&str, &str)]) -> KResult<Tokens> {
        assert_eq!(form.len(), 4);
        let name = form.iter().find(|f| f.0 == "refresh_token").unwrap().1;
        Ok(Tokens {
            access_token: name.into(),
            refresh_token: None,
            expires_in: 3600,
        })
    }
    async fn userinfo(&self, access: &str) -> KResult<Identity> {
        if access == "offline" {
            return Err(AppError::new("down", "identity", "offline", true));
        }
        Ok(Identity {
            sub: access.into(),
            email: Some("same@example.invalid".into()),
        })
    }
}
#[tokio::test]
async fn replaced_file_stops_before_discovery() {
    let home = tempfile::tempdir().unwrap();
    let path = home.path().join("chosen");
    fs::write(&path, USER).unwrap();
    let source = AdcSource::resolve(home.path(), Some(path.clone()), None, Arc::new(Fake));
    let original = source.verified(None).await.unwrap();
    let replacement_bytes = USER.replace("alice", "bob").into_bytes();
    fs::write(&path, &replacement_bytes).unwrap();
    let mut gke_calls = 0;
    let result = source
        .load(Some(original.subject))
        .await
        .inspect(|_| gke_calls += 1);
    let disk_after = fs::read(&path).unwrap();
    assert_eq!(result.unwrap_err().code, "identity_changed");
    assert_eq!(gke_calls, 0);
    assert_eq!(disk_after, replacement_bytes);
}

#[tokio::test]
async fn finder_default_and_verified_grant() {
    let home = tempfile::tempdir().unwrap();
    let source = AdcSource::resolve(home.path(), None, None, Arc::new(Fake));
    let path = home
        .path()
        .join(".config/gcloud/application_default_credentials.json");
    assert_eq!(source.path(), path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, USER).unwrap();
    let grant = source.verified(Some("alice".into())).await.unwrap();
    assert_eq!(grant.quota_project.as_deref(), Some("demo-quota"));
    assert_eq!(grant.account.provider, ProviderKind::Adc);
    assert_eq!(grant.tokens.access_token, "alice");
    assert_eq!(grant.refresh_token, "alice");
}

#[tokio::test]
async fn invalid_explicit_never_uses_environment() {
    let home = tempfile::tempdir().unwrap();
    let env = home.path().join("env");
    fs::write(&env, USER).unwrap();
    let chosen = home.path().join("chosen");
    let source = AdcSource::resolve(
        home.path(),
        Some(chosen.clone()),
        Some(env.clone()),
        Arc::new(Fake),
    );
    assert_eq!(source.path(), chosen);
    assert_eq!(source.load(None).await.unwrap_err().code, "invalid_adc");
    fs::write(chosen, "{}").unwrap();
    assert_eq!(source.load(None).await.unwrap_err().code, "invalid_adc");
    let other = AdcSource::resolve(home.path(), None, Some(env.clone()), Arc::new(Fake));
    assert_eq!(other.path(), env);
    other.load(None).await.unwrap();
}

#[tokio::test]
async fn unavailable_userinfo_blocks_access() {
    let home = tempfile::tempdir().unwrap();
    let path = home.path().join("offline");
    fs::write(&path, USER.replace("alice", "offline")).unwrap();
    let source = AdcSource::resolve(home.path(), Some(path), None, Arc::new(Fake));
    assert_eq!(
        source.load(Some("alice".into())).await.unwrap_err().code,
        "identity_unverified"
    );
}

#[tokio::test]
async fn unsupported_types_and_invalid_quota_are_rejected() {
    let home = tempfile::tempdir().unwrap();
    let path = home.path().join("file");
    let source = AdcSource::resolve(home.path(), Some(path.clone()), None, Arc::new(Fake));
    for kind in [
        "service_account",
        "external_account",
        "impersonated_service_account",
    ] {
        fs::write(&path, USER.replace("authorized_user", kind)).unwrap();
        assert_eq!(source.load(None).await.unwrap_err().code, "unsupported_adc");
    }
    fs::write(&path, USER.replace("demo-quota", "bad quota")).unwrap();
    assert_eq!(source.load(None).await.unwrap_err().code, "invalid_adc");
}
