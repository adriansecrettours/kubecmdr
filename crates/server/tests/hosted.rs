use axum::{
    body::{to_bytes, Body},
    extract::ConnectInfo,
    http::{HeaderMap, Request},
    response::Response,
    Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use kubecmdr_core::*;
use kubecmdr_server::{
    hosted::{Exchange, Hosted, HostedOptions},
    Access,
};
use rsa::{
    sha2::{Digest, Sha256},
    traits::PublicKeyParts,
    Pkcs1v15Sign, RsaPrivateKey,
};
use serde_json::{json, Value};
use std::{
    net::SocketAddr,
    sync::{Arc, OnceLock},
    time::{Duration, SystemTime},
};
use tower::ServiceExt;
use url::Url;

const CONFIG: &str = r#"
listen="127.0.0.1:8080"
origin="https://app.test"
trusted_proxy="127.0.0.1"
client_id="example.apps.googleusercontent.com"
secret_file="SECRET"
emails=["alice@example.org","bob@example.org"]
projects=["allowed"]
endpoints=["example.gke.goog"]
"#;
fn options(config: &str) -> KResult<HostedOptions> {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("client");
    std::fs::write(&file, "synthetic").unwrap();
    let path = dir.path().join("config");
    std::fs::write(&path, config.replace("SECRET", file.to_str().unwrap())).unwrap();
    HostedOptions::load(&path)
}
#[test]
fn config_fails_closed() {
    options(CONFIG).unwrap();
    for line in CONFIG.lines().filter(|s| !s.is_empty()) {
        assert!(options(&CONFIG.replace(line, "")).is_err());
    }
    for (old, new) in [
        ("https", "http"),
        ("app.test", "app.test/path"),
        ("SECRET", "missing"),
        ("example.gke.goog", "*"),
        ("allowed", "*"),
        ("alice@example.org", "*"),
    ] {
        assert!(options(&CONFIG.replace(old, new)).is_err());
    }
}
struct TestGoogle;
#[async_trait::async_trait]
impl Exchange for TestGoogle {
    async fn exchange(&self, code: &str, _verifier: &str) -> KResult<(Value, Value)> {
        static KEY: OnceLock<RsaPrivateKey> = OnceLock::new();
        let key = KEY.get_or_init(|| RsaPrivateKey::new(&mut rand::rngs::OsRng, 2048).unwrap());
        let (who, nonce) = code.split_once('.').unwrap();
        let now = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let mut claims = json!({
            "iss":"https://accounts.google.com", "sub":who,
            "email":format!("{who}@example.org"), "email_verified":true,
            "aud":"example.apps.googleusercontent.com", "exp":now+3600,
            "iat":now, "nonce":nonce
        });
        match who {
            "short" => claims["email"] = json!("alice@example.org"),
            "unverified" => {
                claims["email"] = json!("alice@example.org");
                claims["email_verified"] = json!(false)
            }
            "iss" | "nonce" | "aud" | "exp" | "signature" => {
                claims["email"] = json!("alice@example.org");
                if who == "exp" {
                    claims[who] = json!(1)
                } else if who != "signature" {
                    claims[who] = json!("https://wrong.test")
                }
            }
            _ => {}
        }
        let payload = format!(
            "{}.{}",
            B64.encode(br#"{"alg":"RS256","kid":"test"}"#),
            B64.encode(claims.to_string())
        );
        let mut sig = key
            .sign(Pkcs1v15Sign::new::<Sha256>(), &Sha256::digest(&payload))
            .unwrap();
        if who == "signature" {
            sig[0] ^= 1
        }
        Ok((
            json!({
                "id_token":format!("{payload}.{}",B64.encode(sig)),
                "access_token":"synthetic", "expires_in":3600,
                "refresh_token":(who!="short").then_some("synthetic")
            }),
            json!({"keys":[{
                "kty":"RSA","use":"sig","alg":"RS256","kid":"test",
                "n":B64.encode(key.n().to_bytes_be()),"e":B64.encode(key.e().to_bytes_be())
            }]}),
        ))
    }
}
fn server() -> Arc<Hosted> {
    Hosted::with_exchange(options(CONFIG).unwrap(), Arc::new(TestGoogle))
}
fn headers(cookie: &str, auth: &Value) -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert("cookie", cookie.parse().unwrap());
    for name in ["tab", "csrf"] {
        if let Some(token) = auth[name].as_str() {
            let k = if name == "tab" {
                "x-kubecmdr-tab"
            } else {
                "x-kubecmdr-csrf"
            };
            h.insert(k, token.parse().unwrap());
        }
    }
    h
}
async fn send(app: &Router, path: &str, cookie: &str, auth: &Value, body: Value) -> Response {
    let mut req = if path.starts_with("/oauth/callback") {
        Request::get(path)
    } else {
        Request::post(path).header("origin", "https://app.test")
    }
    .header("host", "app.test")
    .header("x-forwarded-proto", "https")
    .header("content-type", "application/json")
    .extension(ConnectInfo("127.0.0.1:4444".parse::<SocketAddr>().unwrap()))
    .body(Body::from(body.to_string()))
    .unwrap();
    req.headers_mut().extend(headers(cookie, auth));
    app.clone().oneshot(req).await.unwrap()
}
async fn data(r: Response) -> Value {
    assert_eq!(r.status(), 200);
    serde_json::from_slice(&to_bytes(r.into_body(), 65536).await.unwrap()).unwrap()
}
fn cookie(r: &Response) -> String {
    let v = r.headers()["set-cookie"].to_str().unwrap();
    for s in ["__Host-", "Secure", "HttpOnly", "SameSite=Lax", "Path=/"] {
        assert!(v.contains(s))
    }
    v.split(';').next().unwrap().into()
}
async fn login(app: &Router, who: &str) -> Response {
    let r = send(app, "/oauth/start", "", &Value::Null, Value::Null).await;
    let browser = cookie(&r);
    let url = Url::parse(data(r).await["url"].as_str().unwrap()).unwrap();
    let q = url
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(q["redirect_uri"], "https://app.test/oauth/callback");
    let path = format!(
        "/oauth/callback?state={}&code={who}.{}",
        q["state"], q["nonce"]
    );
    let callback = |c| send(app, &path, c, &Value::Null, Value::Null);
    assert_eq!(callback("wrong=test").await.status(), 403);
    let res = callback(&browser).await;
    if res.status() == 303 {
        assert_ne!(cookie(&res), browser);
    }
    assert_eq!(callback(&browser).await.status(), 403);
    res
}
#[tokio::test]
async fn oidc_denials() {
    let app = server().router();
    for who in [
        "eve",
        "unverified",
        "iss",
        "aud",
        "nonce",
        "signature",
        "exp",
    ] {
        assert_eq!(login(&app, who).await.status(), 403, "{who}");
    }
}
async fn tab(app: &Router, c: &str) -> Value {
    data(send(app, "/api/v1/session", c, &Value::Null, Value::Null).await).await
}
#[tokio::test(start_paused = true)]
async fn expired_and_foreign_streams_are_denied() {
    let hosted = server();
    let app = hosted.router();
    let signed = login(&app, "alice").await;
    assert_eq!(signed.status(), 303);
    let a = cookie(&signed);
    assert!(a.starts_with("__Host-kubecmdr="));
    let b = cookie(&login(&app, "bob").await);
    let x = tab(&app, &a).await;
    let y = tab(&app, &a).await;
    let z = tab(&app, &b).await;
    assert_ne!(x["tab"], y["tab"]);
    assert_ne!(x["csrf"], z["csrf"]);
    let bad = json!({"tab":x["tab"],"csrf":z["csrf"]});
    let call = |c, t, v| send(&app, "/api/v1/call", c, t, v);
    let sources = json!({"type":"sources"});
    let alice = data(call(&a, &x, sources.clone()).await).await;
    let account = &alice["accounts"][0]["id"];
    assert_eq!(alice["accounts"][0]["label"], "alice@example.org");
    assert_eq!(call(&b, &x, sources.clone()).await.status(), 401);
    assert_eq!(call(&a, &bad, sources.clone()).await.status(), 403);
    for cmd in [
        json!({"type":"localChoices"}),
        json!({"type":"connect","selection":{"type":"local","source":SourceId::new(),"context":"demo"}}),
        json!({"type":"clusters","account":account,"project":"blocked"}),
        json!({"type":"connect","selection":{"type":"google","account":account,"project":"blocked","location":"zone","cluster":"demo","endpoint":"dns"}}),
    ] {
        assert_eq!(call(&a, &x, cmd).await.status(), 403);
    }
    assert_eq!(
        call(&b, &z, json!({"type":"projects","account":account}))
            .await
            .status(),
        403
    );
    let view = json!({"type":"view","view":{
        "connection":ConnectionId::new(),"resource":ResourceId::new(),
        "namespace":null,"generation":1
    }});
    let foreign = send(&app, "/api/v1/subscribe", &b, &z, view).await;
    assert_eq!(foreign.status(), 403);
    assert_eq!(
        send(&server().router(), "/api/v1/call", &a, &x, sources.clone())
            .await
            .status(),
        401
    );
    let lives = [&x, &y].map(|t| {
        hosted
            .lifetime(hosted.authorize(&headers(&a, t)).unwrap())
            .unwrap()
    });
    let sibling = tab(&app, &b).await;
    let logout = call(&b, &z, json!({"type":"logout"})).await;
    assert!(logout.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .contains("Max-Age=0"));
    assert_eq!(call(&b, &sibling, sources.clone()).await.status(), 401);
    tokio::time::advance(Duration::from_secs(8 * 3600 - 1)).await;
    assert_eq!(call(&a, &y, sources.clone()).await.status(), 200);
    tokio::time::advance(Duration::from_secs(1)).await;
    tokio::task::yield_now().await;
    assert!(lives.iter().all(|l| l.is_cancelled()));
    assert_eq!(call(&a, &x, sources).await.status(), 401);
    assert_eq!(
        send(&app, "/api/v1/session", &a, &Value::Null, Value::Null)
            .await
            .status(),
        401
    );
}
#[tokio::test]
async fn requires_trusted_tls_proxy() {
    let app = server().router();
    for (peer, proto) in [
        ("127.0.0.2:1", "https"),
        ("127.0.0.1:1", "http"),
        ("127.0.0.1:1", "https,http"),
    ] {
        let request = Request::get("/api/v1/mode")
            .header("host", "app.test")
            .header("x-forwarded-proto", proto)
            .extension(ConnectInfo(peer.parse::<SocketAddr>().unwrap()))
            .body(Body::empty())
            .unwrap();
        assert_eq!(app.clone().oneshot(request).await.unwrap().status(), 403)
    }
}
#[tokio::test(start_paused = true)]
async fn closing_one_tab_preserves_sibling_until_nonrenewable_grant_expires() {
    let app = server().router();
    let key = cookie(&login(&app, "short").await);
    let x = tab(&app, &key).await;
    let y = tab(&app, &key).await;
    assert_eq!(
        send(&app, "/api/v1/close", &key, &x, Value::Null)
            .await
            .status(),
        204
    );
    let call = |t| send(&app, "/api/v1/call", &key, t, json!({"type":"sources"}));
    assert_eq!(call(&x).await.status(), 401);
    assert_eq!(call(&y).await.status(), 200);
    tokio::time::advance(Duration::from_secs(3600)).await;
    assert_eq!(call(&y).await.status(), 401);
}
