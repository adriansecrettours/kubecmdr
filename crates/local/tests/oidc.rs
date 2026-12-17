#![cfg(any(target_os = "macos", windows))]
#[path = "support/oidc.rs"]
mod oidc;
use kubecmdr_local::Profile;
use oidc::Fixture;

#[tokio::test]
async fn oidc_hosts_profiles_do_not_share_private_rotations() {
    let f = Fixture::new().await;
    for profile in [Profile::Desktop, Profile::LocalServer, Profile::Desktop] {
        let registry = f.host(profile).registry().unwrap();
        let local = registry
            .provider(kubecmdr_core::ProviderKind::Kubeconfig)
            .unwrap();
        let source = local.sources().await.unwrap()[0].id;
        local
            .resolve(&kubecmdr_core::Selection::Local {
                source,
                context: "team".into(),
            })
            .await
            .unwrap();
    }
    assert_eq!(f.grants(), 2);
    f.check_private();
}
