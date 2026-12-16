use kubecmdr_core::*;
use kubecmdr_local::*;
use std::path::Path;

#[tokio::test]
async fn mixed_token_and_exec_is_rejected() {
    let path = Path::new("../../fixtures/local/mixed.yaml");
    let before = std::fs::read(path).unwrap();
    let local = LocalSources::default();
    let source = local.add(path);
    let mut client_creations = 0;
    let err = local
        .resolve(&Selection::Local {
            source,
            context: "test".into(),
        })
        .await
        .map(|_| client_creations += 1)
        .unwrap_err();
    assert_eq!(err.code, "unsupported_auth");
    assert_eq!(client_creations, 0);
    assert_eq!(before, std::fs::read(path).unwrap());
}

use base64::{engine::general_purpose::STANDARD, Engine};
use std::fs;

async fn resolve(dir: &Path, user: &str, cluster: &str) -> KResult<Target> {
    let path = dir.join("fixture");
    let yaml = format!(
        "contexts:
- name: chosen
  context: {{cluster: c, user: u, namespace: app}}
- name: other
  context: {{cluster: c, user: other}}
clusters:
- name: c
  cluster: {{server: https://fixture.invalid, {cluster}}}
users:
- name: u
  user: {{{user}}}
- name: other
  user: {{exec: {{command: never-run}}}}
current-context: other"
    );
    fs::write(&path, yaml).unwrap();
    let local = LocalSources::default();
    let source = local.add(path);
    local
        .resolve(&Selection::Local {
            source,
            context: "chosen".into(),
        })
        .await
}

#[tokio::test]
async fn missing_default_static_bearer_and_namespace() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    assert!(LocalSources::for_home(home)
        .sources()
        .await
        .unwrap()
        .is_empty());
    fs::create_dir(home.join(".kube")).unwrap();
    fs::write(
        home.join(".kube/config"),
        include_str!("../../../fixtures/local/mixed.yaml")
            .replace("    exec: {command: never-run}", ""),
    )
    .unwrap();
    let local = LocalSources::for_home(home);
    let sources = local.sources().await.unwrap();
    assert!(!serde_json::to_string(&sources)
        .unwrap()
        .contains("fake-only"));
    assert_eq!(sources[0].contexts[0].namespace, "default");
    let target = local
        .resolve(&Selection::Local {
            source: sources[0].id,
            context: "test".into(),
        })
        .await
        .unwrap();
    assert_eq!(target.namespace, "default");
    let Auth::Credential(cred) = target.auth else {
        panic!()
    };
    assert_eq!(cred.token().await.unwrap().expose(), "fake-only");
    assert!(local.contexts(SourceId::new()).is_err());
    assert_eq!(
        resolve(home, "token: synthetic", "")
            .await
            .unwrap()
            .namespace,
        "app"
    );
}

#[tokio::test]
async fn embedded_and_relative_certificates() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let pair = rcgen::generate_simple_self_signed(vec!["fixture.invalid".into()]).unwrap();
    let cert = pair.cert.pem();
    let key = pair.signing_key.serialize_pem();
    fs::write(dir.join("cert"), &cert).unwrap();
    fs::write(dir.join("key"), &key).unwrap();
    let c = STANDARD.encode(&cert);
    let k = STANDARD.encode(&key);
    let relative = "client-certificate: cert, client-key: key";
    for t in [
        resolve(dir, relative, "certificate-authority: cert")
            .await
            .unwrap(),
        resolve(
            dir,
            &format!("client-certificate-data: {c}, client-key-data: {k}"),
            &format!("certificate-authority-data: {c}"),
        )
        .await
        .unwrap(),
    ] {
        assert!(matches!(t.trust,Trust::CaPem(c) if c==cert.as_bytes()));
        assert!(
            matches!(t.auth,Auth::ClientIdentity{certificate_pem,key_pem} if certificate_pem==cert.as_bytes()&&key_pem==key.as_bytes())
        );
    }
    fs::write(
        dir.join("key"),
        rcgen::KeyPair::generate().unwrap().serialize_pem(),
    )
    .unwrap();
    assert!(resolve(dir, relative, "").await.is_err());
}

#[tokio::test]
async fn insecure_or_invalid_material_is_rejected() {
    let tmp = tempfile::tempdir().unwrap();
    for cluster in [
        "insecure-skip-tls-verify: true",
        "certificate-authority-data: YmFk",
        "certificate-authority: missing",
        "proxy-url: https://fixture.invalid",
    ] {
        assert!(resolve(tmp.path(), "token: synthetic", cluster)
            .await
            .is_err());
    }
    for auth in [
        "auth-provider: {name: gcp}",
        "exec: null",
        "tokenFile: missing",
        "client-key: missing",
    ] {
        let err = resolve(tmp.path(), &format!("token: synthetic, {auth}"), "")
            .await
            .err()
            .unwrap();
        assert_eq!(err.code, "unsupported_auth");
    }
}

#[test]
fn isolated_profiles_only_persist_references() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    let path = home.join("source");
    fs::write(&path, "synthetic-private-value").unwrap();
    let d = Profile::Desktop;
    let s = Profile::LocalServer;
    assert_ne!(d.path(home), s.path(home));
    assert_ne!(d.service(), s.service());
    d.save(
        home,
        &References {
            kubeconfigs: vec![path.clone()],
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(d.load(home).unwrap().kubeconfigs, vec![path]);
    assert!(s.load(home).unwrap().kubeconfigs.is_empty());
    assert!(!fs::read_to_string(d.path(home))
        .unwrap()
        .contains("synthetic-private-value"));
}

#[tokio::test]
async fn oidc_binding_listing_never_contacts_issuer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config");
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    fs::write(
        &path,
        format!(
            "contexts: [{{name: team, context: {{cluster: c, user: u}}}}]
clusters: [{{name: c, cluster: {{server: https://cluster.invalid}}}}]
users:
- name: u
  user:
    auth-provider:
      name: oidc
      config:
        idp-issuer-url: https://{}
        client-id: test
        client-secret: synthetic-private",
            listener.local_addr().unwrap()
        ),
    )
    .unwrap();
    let local = LocalSources::default();
    local.add(path);
    let list = local.sources().await.unwrap();
    assert_eq!(list[0].contexts[0].name, "team");
    assert!(!serde_json::to_string(&list)
        .unwrap()
        .contains("synthetic-private"));
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}
