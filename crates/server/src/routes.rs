use axum::{
    extract::{DefaultBodyLimit, FromRequest, Request, State},
    http::{HeaderMap, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use kubecmdr_core::{AppError, Command, KResult, Reply, SessionId, Subscription};
use kubecmdr_engine::Engine;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

pub enum WebMode {
    Local,
    Hosted,
}

/// Origin is operator configured (scheme + authority, no trailing slash).
/// Resolve each authenticated tab to its own server-issued engine owner.
pub trait Access: Send + Sync + 'static {
    fn mode(&self) -> WebMode;
    fn origin(&self) -> &str;
    fn authorize(&self, headers: &HeaderMap) -> KResult<SessionId>;
    fn csrf(&self, id: SessionId, token: &str) -> bool;
    /// Cancel on revocation and expire the engine owner, including sibling tabs on hosted logout.
    fn lifetime(&self, id: SessionId) -> KResult<CancellationToken>;
    fn logout(&self, id: SessionId, response: &mut HeaderMap);
}

fn single<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = h.get_all(name).iter();
    let first = values.next()?.to_str().ok()?;
    (values.next().is_none() && !first.is_empty()).then_some(first)
}

/// Apply also to mode-specific launch and authentication routes before merging.
pub fn protect(routes: Router, origin: &str) -> Router {
    routes.layer(middleware::from_fn_with_state(origin.to_owned(), guard))
}
async fn guard(State(origin): State<String>, req: Request, next: Next) -> Response {
    let h = req.headers();
    let host = origin
        .strip_prefix("https://")
        .or_else(|| origin.strip_prefix("http://"));
    let valid = host.is_some()
        && single(h, "host") == host
        && req
            .uri()
            .authority()
            .is_none_or(|a| Some(a.as_str()) == host)
        && ((matches!(*req.method(), Method::GET | Method::HEAD) && !h.contains_key("origin"))
            || single(h, "origin") == Some(origin.as_str()));
    let mut res = if valid {
        next.run(req).await
    } else {
        StatusCode::FORBIDDEN.into_response()
    };
    const CSP: &str = concat!(
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; ",
        "style-src 'self'; connect-src 'self'; img-src 'self'; ",
        "base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    );
    for (name, value) in [
        ("cache-control", "no-store"),
        ("referrer-policy", "same-origin"),
        ("x-content-type-options", "nosniff"),
        ("content-security-policy", CSP),
    ] {
        res.headers_mut().insert(name, value.parse().unwrap());
    }
    res
}
#[derive(Clone)]
struct Web {
    engine: Arc<Engine>,
    access: Arc<dyn Access>,
}
pub fn router(engine: Arc<Engine>, access: Arc<dyn Access>) -> Router {
    let routes = Router::new()
        .route("/", get(crate::assets::asset))
        .route("/index.html", get(crate::assets::asset))
        .route("/assets/{*path}", get(crate::assets::asset))
        .route("/api/v1/mode", get(mode))
        .route("/api/v1/call", post(call))
        .route("/api/v1/subscribe", post(subscribe))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .route(
            "/api/v1/yaml/review",
            post(review_yaml).layer(DefaultBodyLimit::max(8 * 1024 * 1024)),
        )
        .with_state(Web {
            engine,
            access: access.clone(),
        });
    protect(routes, access.origin())
}
// Public bootstrap metadata only. Never infer the authentication flow from the URL.
async fn mode(State(web): State<Web>) -> Json<&'static str> {
    Json(match web.access.mode() {
        WebMode::Local => "localWeb",
        WebMode::Hosted => "hosted",
    })
}

type Error = (StatusCode, Json<AppError>);
fn denied() -> Error {
    (
        StatusCode::UNAUTHORIZED,
        Json(AppError::new(
            "invalidSession",
            "session",
            "Sign in again or open a fresh link.",
            false,
        )),
    )
}
fn error(e: AppError) -> Error {
    if e.code == "invalidSession" {
        denied()
    } else {
        (StatusCode::FORBIDDEN, Json(e))
    }
}
impl Web {
    fn check(&self, h: &HeaderMap) -> Result<(SessionId, CancellationToken), Error> {
        for key in ["authorization", "cookie", "x-kubecmdr-tab"] {
            if h.contains_key(key) && single(h, key).is_none() {
                return Err(denied());
            }
        }
        let id = self.access.authorize(h).map_err(|_| denied())?;
        if !single(h, "x-kubecmdr-csrf").is_some_and(|s| self.access.csrf(id, s)) {
            return Err(error(AppError::new(
                "csrf",
                "session",
                "Request denied.",
                false,
            )));
        }
        let life = self.access.lifetime(id).map_err(|_| denied())?;
        if life.is_cancelled() {
            return Err(denied());
        }
        Ok((id, life))
    }
}
fn invalid_request(status: StatusCode) -> Error {
    (
        status,
        Json(AppError::new(
            "invalidRequest",
            "request",
            "Invalid request.",
            false,
        )),
    )
}
async fn call(State(web): State<Web>, req: Request) -> Result<Response, Error> {
    dispatch(web, req, false).await
}
async fn review_yaml(State(web): State<Web>, req: Request) -> Result<Response, Error> {
    dispatch(web, req, true).await
}
async fn dispatch(web: Web, req: Request, review_route: bool) -> Result<Response, Error> {
    let (id, life) = web.check(req.headers())?;
    let Json(cmd) = Json::<Command>::from_request(req, &()).await.map_err(|e| {
        let status = if review_route && e.status() == StatusCode::PAYLOAD_TOO_LARGE {
            StatusCode::PAYLOAD_TOO_LARGE
        } else {
            StatusCode::BAD_REQUEST
        };
        invalid_request(status)
    })?;
    if matches!(cmd, Command::ReviewYaml { .. }) != review_route {
        return Err(invalid_request(StatusCode::BAD_REQUEST));
    }
    let reply = tokio::select! {
        biased;
        _ = life.cancelled() => return Err(denied()),
        r = web.engine.call(id, cmd) => r.map_err(error)?,
    };
    let logout = matches!(reply, Reply::LoggedOut);
    let mut res = Json(reply).into_response();
    if logout {
        web.access.logout(id, res.headers_mut())
    }
    Ok(res)
}
async fn subscribe(State(web): State<Web>, req: Request) -> Result<Response, Error> {
    let (id, life) = web.check(req.headers())?;
    let Json(request) = Json::<Subscription>::from_request(req, &())
        .await
        .map_err(|_| invalid_request(StatusCode::BAD_REQUEST))?;
    let feed = tokio::select! {
        biased;
        _ = life.cancelled() => return Err(denied()),
        r = web.engine.subscribe(id, request) => r.map_err(error)?,
    };
    Ok(crate::stream::response(feed, life))
}
