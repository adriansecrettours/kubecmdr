use axum::{
    body::{to_bytes, Body},
    http::{HeaderMap, Request, StatusCode},
};
use kubecmdr_core::*;
use kubecmdr_engine::Engine;
use kubecmdr_server::{router, Access, WebMode};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

const ORIGIN: &str = "https://app.test";
struct Policy(SessionId);
impl Access for Policy {
    fn mode(&self) -> WebMode {
        WebMode::Hosted
    }
    fn origin(&self) -> &str {
        ORIGIN
    }
    fn authorize(&self, h: &HeaderMap) -> KResult<SessionId> {
        if h.get("authorization").is_some_and(|v| v == "Bearer test") {
            Ok(self.0)
        } else {
            Err(AppError::new("invalidSession", "session", "Denied", false))
        }
    }
    fn csrf(&self, id: SessionId, token: &str) -> bool {
        id == self.0 && token == "csrf"
    }
    fn lifetime(&self, _: SessionId) -> KResult<CancellationToken> {
        Ok(CancellationToken::new())
    }
    fn logout(&self, _: SessionId, _: &mut HeaderMap) {}
}
fn app() -> axum::Router {
    let engine = Arc::new(Engine::default());
    let id = engine.register(Registry::new(Mode::Hosted));
    router(engine, Arc::new(Policy(id)))
}
fn call(path: &str, body: &str) -> Request<Body> {
    Request::post(format!("/api/v1/{path}"))
        .header("host", "app.test")
        .header("origin", ORIGIN)
        .header("authorization", "Bearer test")
        .header("x-kubecmdr-csrf", "csrf")
        .header("content-type", "application/json")
        .body(Body::from(body.to_owned()))
        .unwrap()
}
#[tokio::test]
async fn authenticated_same_origin_only() {
    let req = || call("call", r#"{"type":"capabilities"}"#);
    let res = app().oneshot(req()).await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["cache-control"], "no-store");
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(
            &to_bytes(res.into_body(), 1024).await.unwrap()
        )
        .unwrap()["mode"],
        "hosted"
    );
    for (name, status) in [
        ("host", 403),
        ("origin", 403),
        ("authorization", 401),
        ("x-kubecmdr-csrf", 403),
    ] {
        let mut r = req();
        r.headers_mut()
            .insert(name, "https://other.test".parse().unwrap());
        let res = app().oneshot(r).await.unwrap();
        assert_eq!(res.status(), status);
        assert!(!res.headers().contains_key("access-control-allow-origin"));
        assert_eq!(res.headers()["cache-control"], "no-store");
    }
}
#[tokio::test]
async fn foreign_handles_denied() {
    let view = View {
        connection: ConnectionId::new(),
        resource: ResourceId::new(),
        namespace: None,
        generation: 1,
    };
    let body = serde_json::to_string(&Subscription::View { view }).unwrap();
    assert_eq!(
        app()
            .oneshot(call("subscribe", &body))
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
}
#[tokio::test]
async fn packaged_favicon_is_served_as_svg() {
    let html = include_str!("../../../dist/web/index.html");
    let path = html
        .split('"')
        .find(|part| part.starts_with("/assets/") && part.ends_with(".svg"))
        .expect("expected an external SVG favicon for the self-only image policy");
    let res = app()
        .oneshot(
            Request::get(path)
                .header("host", "app.test")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.headers()["content-type"], "image/svg+xml");
    assert_eq!(
        to_bytes(res.into_body(), 64 * 1024).await.unwrap().as_ref(),
        include_bytes!("../../../src/port-side.svg")
    );
}
#[tokio::test]
async fn embedded_assets() {
    for item in std::fs::read_dir("../../dist/web/assets").unwrap() {
        let path = item.unwrap().path();
        if path.extension().unwrap() == "wasm" {
            let res = app()
                .oneshot(
                    Request::get(format!(
                        "/assets/{}",
                        path.file_name().unwrap().to_str().unwrap()
                    ))
                    .header("host", "app.test")
                    .body(Body::empty())
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.headers()["content-type"], "application/wasm");
            assert!(res.headers()["content-security-policy"]
                .to_str()
                .unwrap()
                .contains("wasm-unsafe-eval"));
            assert!(to_bytes(res.into_body(), 1024 * 1024 * 8)
                .await
                .unwrap()
                .starts_with(b"\0asm"));
            return;
        }
    }
    panic!("missing wasm")
}
#[tokio::test]
async fn public_mode_is_server_selected() {
    let res = app()
        .oneshot(
            Request::get("/api/v1/mode?mode=localWeb")
                .header("host", "app.test")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(to_bytes(res.into_body(), 64).await.unwrap(), "\"hosted\"");
}
#[tokio::test]
async fn duplicate_headers_and_untrusted_fields_rejected() {
    let mut request = call("call", r#"{"type":"sources"}"#);
    request
        .headers_mut()
        .append("origin", ORIGIN.parse().unwrap());
    assert_eq!(app().oneshot(request).await.unwrap().status(), 403);
    let request = call(
        "call",
        r#"{"type":"kinds","connection":"00000000-0000-0000-0000-000000000000","session":"hidden"}"#,
    );
    let res = app().oneshot(request).await.unwrap();
    assert_eq!(res.status(), 400);
    assert!(
        !String::from_utf8_lossy(&to_bytes(res.into_body(), 1024).await.unwrap())
            .contains("hidden")
    );
}

#[tokio::test]
async fn yaml_route_guards() {
    const PATH: &str = "yaml/review";
    let review = serde_json::json!({"type":"reviewYaml","edit":EditId::new(),"yaml":"synthetic"});
    let request = || call(PATH, &review.to_string());
    assert_eq!(
        app()
            .oneshot(call(PATH, r#"{"type":"capabilities"}"#))
            .await
            .unwrap()
            .status(),
        400
    );
    assert_eq!(
        app()
            .oneshot(call(PATH, &"x".repeat(8 * 1024 * 1024 + 1)))
            .await
            .unwrap()
            .status(),
        413
    );
    for (name, value, status) in [
        ("authorization", "Bearer invalid", 401),
        ("x-kubecmdr-csrf", "invalid", 403),
        ("origin", "https://other.test", 403),
    ] {
        let mut req = call(PATH, "invalid json");
        req.headers_mut().insert(name, value.parse().unwrap());
        assert_eq!(app().oneshot(req).await.unwrap().status(), status);
    }
    for (name, status) in [
        ("origin", 403),
        ("authorization", 401),
        ("cookie", 401),
        ("x-kubecmdr-tab", 401),
        ("x-kubecmdr-csrf", 403),
    ] {
        let mut req = request();
        req.headers_mut().append(name, "duplicate".parse().unwrap());
        if !matches!(name, "origin" | "authorization" | "x-kubecmdr-csrf") {
            req.headers_mut().append(name, "duplicate".parse().unwrap());
        }
        let res = app().oneshot(req).await.unwrap();
        assert_eq!(res.status(), status, "{name}");
        assert_eq!(res.headers()["cache-control"], "no-store");
    }
    let mut extra = review.clone();
    extra["path"] = serde_json::json!("/synthetic");
    for (path, body) in [("call", review), (PATH, extra)] {
        assert_eq!(
            app()
                .oneshot(call(path, &body.to_string()))
                .await
                .unwrap()
                .status(),
            400
        );
    }
}

#[tokio::test]
async fn yaml_review_accepts_encoded_body_above_regular_limit() {
    let review = serde_json::json!({
        "type":"reviewYaml","edit":EditId::new(),"yaml":"x".repeat(64 * 1024),
    })
    .to_string();
    let res = app().oneshot(call("yaml/review", &review)).await.unwrap();
    assert_eq!(res.status(), 403);
    let response: serde_json::Value =
        serde_json::from_slice(&to_bytes(res.into_body(), 1024).await.unwrap()).unwrap();
    assert_eq!(response["code"], "editUnavailable");

    let capabilities = r#"{"type":"capabilities"}"#;
    let padding = " ".repeat(64 * 1024 - capabilities.len());
    let body = format!("{capabilities}{padding}");
    assert_eq!(
        app().oneshot(call("call", &body)).await.unwrap().status(),
        200
    );
    assert_eq!(
        app()
            .oneshot(call("call", &(body + " ")))
            .await
            .unwrap()
            .status(),
        400
    );

    let view = serde_json::json!({"type":"view","view":{
        "connection":ConnectionId::new(),"resource":ResourceId::new(),
        "namespace":null,"generation":1
    }})
    .to_string();
    let body = format!("{view}{}", " ".repeat(64 * 1024 - view.len()));
    assert_eq!(
        app()
            .oneshot(call("subscribe", &body))
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        app()
            .oneshot(call("subscribe", &(body + " ")))
            .await
            .unwrap()
            .status(),
        400
    );
}
