use axum::{
    body::{to_bytes, Body},
    extract::ConnectInfo,
    http::{HeaderMap, Request},
    response::Response,
    Router,
};
#[path = "support/identity.rs"]
mod identity;
use identity::TestGoogle;
use kubecmdr_core::*;
use kubecmdr_server::{
    hosted::{Exchange, Hosted, HostedOptions},
    Access,
};
use serde_json::{json, Value};
use std::{net::SocketAddr, sync::Arc, time::Duration};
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
    std::fs::write(
        &path,
        config.replace(
            "\"SECRET\"",
            &toml::Value::String(file.to_str().unwrap().into()).to_string(),
        ),
    )
    .unwrap();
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
        json!({"type":"editConnection","label":"Test","selection":{"type":"google","account":account,"project":"prod","location":"zone","cluster":"demo","endpoint":"dns"}}),
        json!({"type":"removeConnection","selection":{"type":"google","account":account,"project":"prod","location":"zone","cluster":"demo","endpoint":"dns"}}),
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

#[tokio::test(start_paused = true)]
async fn yaml_requires_hosted_opt_in_and_active_tab() {
    for enabled in [false, true] {
        let configured = if enabled {
            format!("{CONFIG}allow_yaml_edits = true\n")
        } else {
            CONFIG.into()
        };
        let app =
            Hosted::with_exchange(options(&configured).unwrap(), Arc::new(TestGoogle)).router();
        let key = cookie(&login(&app, "short").await);
        let auth = tab(&app, &key).await;
        let capabilities = data(
            send(
                &app,
                "/api/v1/call",
                &key,
                &auth,
                json!({"type":"capabilities"}),
            )
            .await,
        )
        .await;
        assert_eq!(capabilities["yamlEdits"], enabled);
        let review = || {
            send(
                &app,
                "/api/v1/yaml/review",
                &key,
                &auth,
                json!({"type":"reviewYaml","edit":EditId::new(),"yaml":"synthetic"}),
            )
        };
        let res = review().await;
        assert_eq!(res.status(), 403);
        let response: Value =
            serde_json::from_slice(&to_bytes(res.into_body(), 1024).await.unwrap()).unwrap();
        assert_eq!(
            response["code"],
            if enabled {
                "invalidConnection"
            } else {
                "editUnavailable"
            }
        );
        tokio::time::advance(Duration::from_secs(auth["remaining"].as_u64().unwrap() + 1)).await;
        assert_eq!(review().await.status(), 401);
    }
}

#[path = "../../engine/tests/support/files.rs"]
mod files;

struct Google(AccountId, String, Option<Vec<u8>>);
#[async_trait::async_trait]
impl Provider for Google {
    async fn accounts(&self) -> KResult<Vec<AccountRef>> {
        Ok(vec![AccountRef {
            id: self.0,
            provider: ProviderKind::Google,
            label: "test".into(),
        }])
    }
    async fn resolve(&self, _: &Selection) -> KResult<Target> {
        Target::new(
            &self.1,
            self.2.clone().map_or(Trust::System, Trust::CaPem),
            Auth::Credential(Arc::new(AccessToken::new("fake"))),
        )
    }
}
#[tokio::test]
async fn files_hosted_default() {
    struct Access {
        allowed: bool,
        enabled: bool,
    }
    let engine = kubecmdr_engine::Engine::default();
    let access = async |config: Option<&str>, enable| {
        let account = AccountId::new();
        let mut registry = Registry::new(Mode::Hosted);
        registry
            .register(
                ProviderKind::Google,
                Arc::new(Google(account, "https://example.gke.goog".into(), None)),
            )
            .unwrap();
        let id = match config {
            Some(config) => options(config).unwrap().register(&engine, registry),
            None => engine.register(registry),
        };
        let selection = Selection::Google {
            account,
            project: "allowed".into(),
            location: "zone".into(),
            cluster: "demo".into(),
            endpoint: Endpoint::Dns,
        };
        let Reply::Connected { connection, .. } = engine
            .call(id, Command::Connect { selection })
            .await
            .unwrap()
        else {
            panic!()
        };
        let Reply::FileAccess { allowed, enabled } = engine
            .call(id, Command::FileAccess { connection, enable })
            .await
            .unwrap()
        else {
            panic!()
        };
        Access { allowed, enabled }
    };
    assert!(!access(None, true).await.enabled);
    let default_access = access(Some(CONFIG), false).await;
    assert!(!default_access.allowed);
    let forced_enable = access(Some(CONFIG), true).await;
    assert!(!forced_enable.enabled);
    assert!(
        !access(Some(&format!("{CONFIG}allow_pod_files=false")), true)
            .await
            .allowed
    );
    let config = format!("{CONFIG}allow_pod_files=true");
    let opted_in = access(Some(&config), false).await;
    assert!(opted_in.allowed);
    assert!(!opted_in.enabled);
    assert!(access(Some(&config), true).await.enabled);
}

#[tokio::test]
async fn files_hosted_route() {
    // Use the shared HTTP routes with a single authenticated synthetic tab.
    struct Tab(SessionId, tokio_util::sync::CancellationToken);
    impl Access for Tab {
        fn mode(&self) -> kubecmdr_server::WebMode {
            kubecmdr_server::WebMode::Hosted
        }
        fn origin(&self) -> &str {
            "https://app.test"
        }
        fn authorize(&self, headers: &HeaderMap) -> KResult<SessionId> {
            assert_eq!(headers["x-kubecmdr-tab"], "test");
            Ok(self.0)
        }
        fn csrf(&self, id: SessionId, token: &str) -> bool {
            id == self.0 && token == "csrf"
        }
        fn lifetime(&self, _: SessionId) -> KResult<tokio_util::sync::CancellationToken> {
            Ok(self.1.clone())
        }
        fn logout(&self, _: SessionId, _: &mut HeaderMap) {
            self.1.cancel()
        }
    }
    let cluster = files::start().await;
    let engine = Arc::new(kubecmdr_engine::Engine::default());
    let account = AccountId::new();
    let mut registry = Registry::new(Mode::Hosted);
    registry
        .register(
            ProviderKind::Google,
            Arc::new(Google(
                account,
                cluster.endpoint.clone(),
                Some(cluster.ca.clone()),
            )),
        )
        .unwrap();
    let id = options(&format!("{CONFIG}allow_pod_files=true"))
        .unwrap()
        .register(&engine, registry);
    let app = kubecmdr_server::router(engine, Arc::new(Tab(id, Default::default())));
    let auth = json!({"tab":"test","csrf":"csrf"});
    let call = |cmd| send(&app, "/api/v1/call", "synthetic=test", &auth, cmd);
    let connected = data(call(json!({"type":"connect","selection":{"type":"google","account":account,"project":"allowed","location":"zone","cluster":"demo","endpoint":"dns"}})).await).await;
    let connection = &connected["connection"];
    let kinds = data(call(json!({"type":"kinds","connection":connection})).await).await;
    let subscribe = || {
        send(
            &app,
            "/api/v1/subscribe",
            "synthetic=test",
            &auth,
            json!({
                "type":"podFiles","action":"list","container":"worker","path":"/private",
                "object":{"view":{"connection":connection,"resource":kinds["kinds"][0]["id"],"generation":1},"name":"api","uid":"old","namespace":"prod"}
            }),
        )
    };
    assert_eq!(subscribe().await.status(), 403);
    let enabled =
        data(call(json!({"type":"fileAccess","connection":connection,"enable":true})).await).await;
    assert_eq!(enabled["enabled"], true);
    let response = subscribe().await;
    assert_eq!(response.headers()["cache-control"], "no-store");
    let reply = data(response).await;
    assert_eq!(reply["error"]["code"], "filesExecDenied");
    assert!(!reply.to_string().contains("private"));
    let pending = subscribe().await;
    assert_eq!(pending.status(), 200);
    files::wait_for_marker(&cluster.trace, "pending").await;
    assert_eq!(cluster.exec_count(), 2);
    data(call(json!({"type":"logout"})).await).await;
    assert_eq!(
        to_bytes(pending.into_body(), 1024).await.unwrap(),
        "{\"expired\":true}\n"
    );
    files::wait_for_marker(&cluster.trace, "closed").await;
    assert_eq!(subscribe().await.status(), 401);
}

#[test]
fn volume_window_only_exact_trusted_pairs() {
    use kubecmdr_engine::VolumePolicy;
    use kubecmdr_server::hosted::volume_policy;
    let id = "projects/allowed/locations/eu/clusters/prod@https://example.gke.goog";
    let rule = json!([{"cluster": id, "namespace": "orders"}]).to_string();
    let VolumePolicy::Hosted { allowlist, .. } = volume_policy(None, None).unwrap() else {
        panic!()
    };
    assert!(allowlist.is_empty());
    let VolumePolicy::Hosted { allowlist, .. } = volume_policy(None, Some(&rule)).unwrap() else {
        panic!()
    };
    assert!(allowlist.contains(&(id.into(), "orders".into())));
    assert!(!allowlist.contains(&(id.into(), "other".into())));
    for invalid in [
        rule.replace("orders", "*"),
        rule.replace("prod", "*"),
        rule.replace("https", "http"),
        rule.replace("example.gke.goog", "example.gke.goog/path"),
        "null".into(),
    ] {
        assert!(volume_policy(None, Some(&invalid)).is_err());
    }
    assert!(volume_policy(Some("busybox"), None).is_err());
}

#[tokio::test]
async fn secret_reveal_requires_owned_connection_and_never_caches() {
    let app = server().router();
    let c = cookie(&login(&app, "alice").await);
    let auth = tab(&app, &c).await;
    let command = json!({"type":"revealSecret","key":"token","resourceVersion":"7",
        "object":{"name":"api","namespace":"prod","uid":"old","view":{
            "connection":ConnectionId::new(),"resource":ResourceId::new(),"namespace":"prod","generation":1}}});
    let denied = send(&app, "/api/v1/call", &c, &auth, command).await;
    assert_eq!(denied.status(), 403);
    assert_eq!(denied.headers()["cache-control"], "no-store");
}

#[tokio::test]
async fn hosted_denies_forwarding_before_connection_lookup() {
    let app = server().router();
    let c = cookie(&login(&app, "alice").await);
    let auth = tab(&app, &c).await;
    let call = |cmd| send(&app, "/api/v1/call", &c, &auth, cmd);
    assert_eq!(
        data(call(json!({"type":"capabilities"})).await).await["portForwarding"],
        false
    );
    let connection = ConnectionId::new();
    for cmd in [
        json!({"type":"startForward","object":{"view":{"connection":connection,"resource":ResourceId::new(),"namespace":null,"generation":1},"namespace":"app","uid":"uid","name":"api"},"remote":80,"local":null,"scheme":"http"}),
        json!({"type":"listForwards","connection":connection}),
        json!({"type":"stopForward","connection":connection,"id":kubecmdr_core::ForwardId::new()}),
    ] {
        let res = call(cmd).await;
        assert_eq!(res.status(), 403);
        let body: Value =
            serde_json::from_slice(&to_bytes(res.into_body(), 65536).await.unwrap()).unwrap();
        assert_eq!(body["code"], "forwardUnsupported");
    }
}

#[tokio::test]
async fn shell_is_rejected_with_valid_hosted_auth() {
    let app = server().router();
    let cookie = cookie(&login(&app, "alice").await);
    let auth = tab(&app, &cookie).await;
    assert_eq!(
        send(
            &app,
            "/api/v1/call",
            &cookie,
            &auth,
            json!({"type":"sources"})
        )
        .await
        .status(),
        200
    );
    let connection = ConnectionId::new();
    let shell = SubscriptionId::new();
    for (path, body) in [
        (
            "/api/v1/subscribe",
            json!({"type":"podShell","container":"worker","object":{
                "view":{"connection":connection,"resource":ResourceId::new(),"namespace":"prod","generation":1},
                "namespace":"prod","name":"api","uid":"old"
            }}),
        ),
        (
            "/api/v1/call",
            json!({"type":"shellInput","connection":connection,"shell":shell,"data":"b2s="}),
        ),
        (
            "/api/v1/call",
            json!({"type":"shellResize","connection":connection,"shell":shell,"cols":80,"rows":24}),
        ),
        (
            "/api/v1/call",
            json!({"type":"shellClose","connection":connection,"shell":shell}),
        ),
    ] {
        let response = send(&app, path, &cookie, &auth, body).await;
        assert!(!response.status().is_success());
        assert_eq!(response.status(), 403);
        let body: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 65536).await.unwrap()).unwrap();
        assert_eq!(
            body["message"],
            "Container shells are available only in local sessions."
        );
    }
}

#[tokio::test]
async fn oidc_hosts_hosted_denies_local_commands() {
    let app = server().router();
    let cookie = cookie(&login(&app, "alice").await);
    let auth = tab(&app, &cookie).await;
    let source = SourceId::new();
    let attempt = AttemptId::new();
    for cmd in [
        json!({"type":"oidcInfo","source":source,"context":"team"}),
        json!({"type":"oidcSet","source":source,"expected":0,"share":true}),
        json!({"type":"oidcBegin","snapshot":"displayed","source":source,"context":"team"}),
        json!({"type":"oidcRetrySave","source":source,"context":"team"}),
        json!({"type":"oidcStatus","attempt":attempt}),
        json!({"type":"oidcCancel","attempt":attempt}),
    ] {
        assert_eq!(
            send(&app, "/api/v1/call", &cookie, &auth, cmd)
                .await
                .status(),
            403
        );
    }
}
