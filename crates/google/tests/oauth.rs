use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use kubecmdr_google::*;
use ring::digest::{digest, SHA256};
use url::Url;
#[test]
fn offline_pkce() {
    let a = Authorization::new("client", "http://127.0.0.1:8080/callback").unwrap();
    let url = Url::parse(&a.url).unwrap();
    let pairs = url
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(pairs["scope"],"openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/cloud-platform.read-only https://www.googleapis.com/auth/container.read-only https://www.googleapis.com/auth/monitoring.read");
    assert_eq!(pairs["access_type"], "offline");
    assert_eq!(pairs["code_challenge_method"], "S256");
    assert_eq!(
        pairs["code_challenge"],
        URL_SAFE_NO_PAD.encode(digest(&SHA256, a.verifier.as_bytes()))
    );
    assert_ne!(
        pairs["state"],
        Authorization::new("client", "http://127.0.0.1:8080/callback")
            .unwrap()
            .state
    );
}
#[test]
fn subject_is_required_and_bound() {
    assert!(Identity {
        sub: String::new(),
        email: None
    }
    .verify(None)
    .is_err());
    assert_eq!(
        Identity {
            sub: "other".into(),
            email: None
        }
        .verify(Some("first"))
        .unwrap_err()
        .code,
        "identity_changed"
    );
}
