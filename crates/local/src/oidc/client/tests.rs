use super::*;
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use ring::signature::{Ed25519KeyPair, KeyPair};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};
use tokio_rustls::TlsAcceptor;

pub(in crate::oidc) struct Replies {
    pub(in crate::oidc) pause: Option<tokio::sync::oneshot::Receiver<()>>,
    discovery: Value,
    keys: Value,
    pub(in crate::oidc) token: Value,
    pub(in crate::oidc) status: u16,
    pub(in crate::oidc) requests: Vec<String>,
}

pub(in crate::oidc) struct Fixture {
    pub(in crate::oidc) home: tempfile::TempDir,
    pub(in crate::oidc) binding: OidcBinding,
    pub(in crate::oidc) replies: Arc<Mutex<Replies>>,
    pub(in crate::oidc) key: Ed25519KeyPair,
}

pub(in crate::oidc) fn signed(key: &Ed25519KeyPair, claims: Value) -> String {
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"EdDSA","kid":"one"}"#);
    let payload = URL_SAFE_NO_PAD.encode(claims.to_string());
    let data = format!("{header}.{payload}");
    format!(
        "{data}.{}",
        URL_SAFE_NO_PAD.encode(key.sign(data.as_bytes()))
    )
}

impl Fixture {
    pub(in crate::oidc) async fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let issuer = format!("https://{}/tenant", listener.local_addr().unwrap());
        let tls = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
        #[allow(deprecated)] // Match the workspace ring TLS backend in the test server.
        let config = rustls::ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![tls.cert.der().clone()],
            rustls::pki_types::PrivatePkcs8KeyDer::from(tls.signing_key.serialize_der()).into(),
        )
        .unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(config));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        std::fs::write(dir.path().join("issuer"), tls.cert.pem()).unwrap();
        std::fs::write(
            dir.path().join("cluster"),
            rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()])
                .unwrap()
                .cert
                .pem(),
        )
        .unwrap();
        std::fs::write(
            &path,
            format!(
                "contexts:
- {{name: team, context: {{cluster: a, user: u}}}}
clusters:
- {{name: a, cluster: {{server: https://cluster.invalid, certificate-authority: cluster}}}}
users:
- name: u
  user:
    auth-provider:
      name: oidc
      config:
        idp-issuer-url: {issuer}
        client-id: test
        idp-certificate-authority: issuer"
            ),
        )
        .unwrap();
        let binding = OidcBinding::read(&path, "team").unwrap().unwrap();
        let key = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
        let replies = Arc::new(Mutex::new(Replies {
            pause: None,
            discovery: json!({"issuer":issuer,"authorization_endpoint":format!("{issuer}/authorize"),
                "token_endpoint":format!("{issuer}/token"),"jwks_uri":format!("{issuer}/keys"),
                "id_token_signing_alg_values_supported":["EdDSA"],
                "token_endpoint_auth_methods_supported":["none","client_secret_basic","client_secret_post"]}),
            keys: json!({"keys":[{"kty":"OKP","crv":"Ed25519","kid":"one","x":URL_SAFE_NO_PAD.encode(key.public_key().as_ref())}]}),
            token: json!({"access_token":"unused","refresh_token":"rotated"}),
            status: 200,
            requests: vec![],
        }));
        let server = replies.clone();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let Ok(mut stream) = acceptor.accept(socket).await else {
                    continue;
                };
                let mut buf = vec![0; 16384];
                let mut n = 0;
                let request = loop {
                    let Ok(count) = stream.read(&mut buf[n..]).await else {
                        return;
                    };
                    if count == 0 {
                        return;
                    }
                    n += count;
                    let raw = std::str::from_utf8(&buf[..n]).unwrap();
                    let Some((headers, body)) = raw.split_once("\r\n\r\n") else {
                        continue;
                    };
                    let size = headers
                        .to_ascii_lowercase()
                        .lines()
                        .find_map(|s| s.strip_prefix("content-length: "))
                        .unwrap_or("0")
                        .parse::<usize>()
                        .unwrap();
                    if body.len() >= size {
                        break raw.to_owned();
                    }
                };
                let (status, body) = {
                    let mut r = server.lock().unwrap();
                    r.requests.push(request.clone());
                    match request.split_whitespace().nth(1).unwrap() {
                        "/tenant/.well-known/openid-configuration" => {
                            (200, r.discovery.to_string())
                        }
                        "/tenant/keys" => (200, r.keys.to_string()),
                        "/tenant/token" => (r.status, r.token.to_string()),
                        _ => (404, String::new()),
                    }
                };
                {
                    let pause = server.lock().unwrap().pause.take();
                    if let Some(resume) = pause {
                        let _ = resume.await;
                    }
                }
                let reply=format!("HTTP/1.1 {status} fixture\r\nLocation: /redirect\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len());
                let _ = stream.write_all(reply.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });
        Self {
            home: dir,
            binding,
            replies,
            key,
        }
    }
    fn claims(&self) -> Value {
        json!({"iss":self.binding.issuer,"aud":"test","sub":"alice","iat":900,"exp":1100})
    }
    async fn client(&self) -> KResult<OidcClient> {
        OidcClient::discover_with(&self.binding, transport(&self.binding)?, || {
            chrono::DateTime::from_timestamp(1000, 0).unwrap()
        })
        .await
    }
}

fn previous() -> Grant {
    Grant {
        refresh: Some("prior".into()),
        ..Grant::default()
    }
}

#[tokio::test]
async fn oidc_client_tls_discovery() {
    let mut f = Fixture::new().await;
    OidcClient::discover(&f.binding).await.unwrap();
    let ca = f.binding.issuer_ca.take();
    f.binding.issuer_ca = f.binding.target.ca.clone();
    assert_eq!(
        OidcClient::discover(&f.binding).await.err().unwrap().code,
        "oidcIssuer"
    );
    f.binding.issuer_ca = ca;
    for (field, bad) in [
        ("issuer", format!("{}/", f.binding.issuer)),
        ("token_endpoint", "http://issuer.invalid".into()),
        ("jwks_uri", "https://user@issuer.invalid".into()),
        (
            "authorization_endpoint",
            "https://issuer.invalid/#bad".into(),
        ),
    ] {
        let old = f.replies.lock().unwrap().discovery[field].take();
        f.replies.lock().unwrap().discovery[field] = json!(bad);
        assert!(f.client().await.is_err());
        f.replies.lock().unwrap().discovery[field] = old;
    }
    f.replies.lock().unwrap().keys = json!({"keys":[]});
    assert!(f.client().await.is_err());
}

#[tokio::test]
async fn oidc_client_auth_and_rotation() {
    let mut f = Fixture::new().await;
    for method in ["none", "client_secret_basic", "client_secret_post"] {
        f.binding.client_secret = (method != "none").then(|| "synthetic".into());
        f.replies.lock().unwrap().discovery["token_endpoint_auth_methods_supported"] =
            json!([method]);
        let c = f.client().await.unwrap();
        let prior = Grant {
            id: Some(signed(&f.key, f.claims())),
            ..previous()
        };
        let no_id = c.refresh(&prior).await.unwrap();
        assert_eq!(no_id.subject.as_deref(), Some("alice"));
        assert!(no_id.recovery && no_id.id.is_none());
        assert_eq!(no_id.refresh.as_deref(), Some("rotated"));
        let request = f.replies.lock().unwrap().requests.last().unwrap().clone();
        assert!(
            request.starts_with("POST /tenant/token ")
                && request.contains("refresh_token=prior")
                && request.contains("grant_type=refresh_token")
        );
        if method == "client_secret_basic" {
            assert!(
                request.contains(&format!("Basic {}", STANDARD.encode("test:synthetic")))
                    && !request.contains("client_secret=")
            );
        } else {
            assert!(request.contains("client_id=test"));
            assert_eq!(
                request.contains("client_secret=synthetic"),
                method == "client_secret_post"
            );
        }
    }
    f.binding.client_secret = None;
    assert!(f.client().await.is_err());
}

#[tokio::test]
async fn oidc_client_validation() {
    let f = Fixture::new().await;
    let c = f.client().await.unwrap();
    let id = signed(&f.key, f.claims());
    f.replies.lock().unwrap().token = json!({"id_token":id,"access_token":"unused"});
    let next = c.refresh(&previous()).await.unwrap();
    assert_eq!(next.refresh, previous().refresh);
    assert_eq!(next.id, Some(id));
    assert_eq!(next.subject.as_deref(), Some("alice"));
    assert_eq!(next.acquired, Some(1000));
    let mut multi = f.claims();
    multi["aud"] = json!(["test", "other"]);
    multi["azp"] = json!("test");
    f.replies.lock().unwrap().token =
        json!({"id_token":signed(&f.key,multi),"refresh_token":"rotated"});
    let rotated = c.refresh(&next).await.unwrap();
    assert_eq!(rotated.refresh.as_deref(), Some("rotated"));
    assert!(!rotated.recovery);
    for (field, value) in [
        ("iss", json!("https://wrong.invalid")),
        ("aud", json!("wrong")),
        ("aud", json!(["test", "other"])),
        ("azp", json!("other")),
        ("sub", json!("bob")),
        ("exp", json!(1000)),
    ] {
        let mut claims = f.claims();
        claims[field] = value;
        f.replies.lock().unwrap().token = json!({"id_token":signed(&f.key,claims)});
        assert!(c.refresh(&next).await.is_err(), "{field}");
    }
    let mut expired = f.claims();
    expired["exp"] = json!(800);
    expired["sub"] = json!("bob");
    let imported = Grant {
        id: Some(signed(&f.key, expired)),
        ..previous()
    };
    f.replies.lock().unwrap().token = json!({"id_token":next.id});
    assert!(c.refresh(&imported).await.is_err());
    f.replies.lock().unwrap().discovery["id_token_signing_alg_values_supported"] = json!(["RS256"]);
    assert!(f.client().await.is_err());
    let wrong = Ed25519KeyPair::from_seed_unchecked(&[8; 32]).unwrap();
    f.replies.lock().unwrap().token = json!({"id_token":signed(&wrong,f.claims())});
    assert!(c.refresh(&next).await.is_err());
}

#[tokio::test]
async fn oidc_client_errors_and_redirect() {
    let f = Fixture::new().await;
    let c = f.client().await.unwrap();
    for (status, code) in [
        (400, "oidcLogin"),
        (503, "oidcTemporary"),
        (307, "oidcIssuer"),
    ] {
        f.replies.lock().unwrap().status = status;
        f.replies.lock().unwrap().token =
            json!({"error":"invalid_grant","error_description":"sensitive"});
        let error = c.refresh(&previous()).await.err().unwrap();
        assert_eq!(error.code, code);
        assert!(!format!("{error:?}").contains("sensitive"));
        assert_eq!(error.retryable, status == 503);
    }
    assert_eq!(f.replies.lock().unwrap().requests.len(), 5);
}

#[tokio::test]
async fn oidc_client_rejects_unusable_keys_before_exchange() {
    let f = Fixture::new().await;
    let x = URL_SAFE_NO_PAD.encode(f.key.public_key().as_ref());
    for (alg, key) in [
        ("RS256", json!({"kty": "RSA"})),
        ("PS256", json!({"kty": "RSA", "e":"AQAB"})),
        ("RS256", json!({"kty": "RSA", "n":"AQAB"})),
        ("EdDSA", json!({"kty": "OKP","crv":"Ed25519"})),
        ("EdDSA", json!({"kty": "OKP","crv":"P-256","x":x})),
        ("ES256", json!({"kty": "EC","crv":"P-256","x":x})),
        ("ES384", json!({"kty": "EC","crv":"P-256","x":x,"y":x})),
        ("ES256", json!({"kty": "EC","crv":"P-256","x":x,"y":x})),
    ] {
        f.replies.lock().unwrap().discovery["id_token_signing_alg_values_supported"] = json!([alg]);
        f.replies.lock().unwrap().keys = json!({"keys":[key]});
        assert_eq!(
            f.client().await.err().map(|e| e.code).as_deref(),
            Some("oidcIssuer"),
            "{alg}"
        );
    }
    assert!(f
        .replies
        .lock()
        .unwrap()
        .requests
        .iter()
        .all(|r| r.starts_with("GET ")));
}

#[tokio::test]
async fn oidc_client_accepts_usable_rsa_and_ec_keys() {
    use ring::{
        rand::SystemRandom,
        signature::{EcdsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING},
    };
    let f = Fixture::new().await;
    let rng = SystemRandom::new();
    let alg = &ECDSA_P256_SHA256_FIXED_SIGNING;
    let pkcs8 = EcdsaKeyPair::generate_pkcs8(alg, &rng).unwrap();
    let key = EcdsaKeyPair::from_pkcs8(alg, pkcs8.as_ref(), &rng).unwrap();
    let point = key.public_key().as_ref();
    let ec = json!({"kty":"EC","crv":"P-256","x":URL_SAFE_NO_PAD.encode(&point[1..33]),"y":URL_SAFE_NO_PAD.encode(&point[33..])});
    f.replies.lock().unwrap().keys = json!({"keys":[ec]});
    f.replies.lock().unwrap().discovery["id_token_signing_alg_values_supported"] = json!(["ES384"]);
    assert!(f.client().await.is_err());
    f.replies.lock().unwrap().discovery["id_token_signing_alg_values_supported"] = json!(["ES256"]);
    f.client().await.unwrap();

    let mut modulus = [0u8; 256];
    ring::rand::SecureRandom::fill(&rng, &mut modulus).unwrap();
    modulus[0] |= 128;
    modulus[255] |= 1;
    f.replies.lock().unwrap().keys = json!({"keys":[{"kty":"RSA"},{"kty":"RSA","n":URL_SAFE_NO_PAD.encode(modulus),"e":"AQAB"}]});
    f.replies.lock().unwrap().discovery["id_token_signing_alg_values_supported"] = json!(["RS256"]);
    f.client().await.unwrap();
}

#[tokio::test]
async fn oidc_client_disallows_unadvertised_algorithm_after_discovery() {
    use openidconnect::{ClaimsVerificationError, SignatureVerificationError};
    let f = Fixture::new().await;
    let client = f.client().await.unwrap();
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256","kid":"one"}"#);
    let id = signed(&f.key, f.claims());
    let parsed: CoreIdToken = format!("{header}.{}", id.split_once('.').unwrap().1)
        .parse()
        .unwrap();
    assert!(matches!(
        parsed.claims(&client.verifier, |_: Option<&Nonce>| Ok(())),
        Err(ClaimsVerificationError::SignatureVerification(
            SignatureVerificationError::DisallowedAlg(_)
        ))
    ));
}

#[test]
fn rsa_key_validation_preserves_modulus_and_exponent_limits() {
    for (bytes, first, exponent, valid) in [
        (256, 0x80, "AQAB", true),
        (512, 0x80, "AQAB", true),
        (256, 0x7f, "AQAB", false),
        (513, 0x01, "AQAB", false),
        (256, 0x80, "Ag", false),
        (256, 0x80, "AgAAAAE", false),
    ] {
        let mut n = vec![0xff; bytes];
        n[0] = first;
        let key = serde_json::from_value(json!({
            "kty": "RSA", "n": URL_SAFE_NO_PAD.encode(n), "e": exponent
        }))
        .unwrap();
        assert_eq!(
            usable_key(&key, &CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha256),
            valid
        );
    }
}
