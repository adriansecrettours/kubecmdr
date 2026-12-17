//! Loopback-only test server driven by scripts/check-image.mjs.
use crate::hosted::{Exchange, Hosted, HostedOptions};
use axum::{
    body::{to_bytes, Body},
    extract::ConnectInfo,
    http::{Request, StatusCode},
    response::Response,
    Router,
};
use kubecmdr_core::*;
use serde_json::Value;
use std::{future::IntoFuture, net::SocketAddr, sync::Arc, time::Duration};
use tower::ServiceExt;

mod identity;
#[path = "yaml.rs"]
mod yaml;

pub(crate) type ClusterFactory = Box<dyn Fn(Arc<dyn Provider>) -> Arc<dyn Provider> + Send + Sync>;

struct Cluster {
    port: u16,
    cert: Vec<u8>,
    identity: Arc<dyn Provider>,
}

#[async_trait::async_trait]
impl Provider for Cluster {
    async fn accounts(&self) -> KResult<Vec<AccountRef>> {
        self.identity.accounts().await
    }
    async fn resolve(&self, selection: &Selection) -> KResult<Target> {
        assert!(
            matches!(selection, Selection::Google { project, cluster, .. } if project == "allowed" && cluster == "demo")
        );
        Target::new(
            &format!("https://127.0.0.1:{}", self.port),
            Trust::CaPem(self.cert.clone()),
            Auth::Credential(Arc::new(AccessToken::new("synthetic"))),
        )
    }
}

fn hosted_cluster(port: u16, cert: Vec<u8>, allow_yaml_edits: bool) -> Arc<Hosted> {
    let dir = tempfile::tempdir().unwrap();
    let secret = dir.path().join("secret");
    std::fs::write(&secret, "synthetic").unwrap();
    let config = dir.path().join("hosted.toml");
    std::fs::write(
        &config,
        format!(
            r#"
listen="127.0.0.1:0"
origin="https://kubecmdr.example.org"
trusted_proxy="127.0.0.1"
client_id="example.apps.googleusercontent.com"
secret_file={}
emails=["alice@example.org","bob@example.org"]
projects=["allowed"]
endpoints=["example.gke.goog"]
allow_yaml_edits={allow_yaml_edits}
"#,
            toml::Value::String(secret.to_str().unwrap().into())
        ),
    )
    .unwrap();
    let mut host = Hosted::with_exchange(
        HostedOptions::load(&config).unwrap(),
        Arc::new(identity::TestGoogle),
    );
    Arc::get_mut(&mut host).unwrap().test_cluster = Some(Box::new(move |identity| {
        Arc::new(Cluster {
            port,
            cert: cert.clone(),
            identity,
        })
    }));
    host
}

#[tokio::test]
#[ignore = "requires scripts/check-image.mjs to supply the synthetic HTTPS cluster"]
async fn hosted_stream() {
    let port = std::env::var("TEST_CLUSTER_PORT").unwrap().parse().unwrap();
    let cert = std::env::var("TEST_CLUSTER_CERT").unwrap().into_bytes();
    let host = hosted_cluster(port, cert, false);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    println!("HOSTED_PORT={}", listener.local_addr().unwrap().port());
    let server = axum::serve(
        listener,
        host.router()
            .into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        tokio::task::spawn_blocking(|| std::io::stdin().read_line(&mut String::new()).unwrap())
            .await
            .unwrap();
    });
    tokio::time::timeout(Duration::from_secs(60), server.into_future())
        .await
        .unwrap()
        .unwrap();
}

async fn hosted_request(
    app: &Router,
    path: &str,
    cookie: &str,
    auth: &Value,
    body: Value,
) -> Response {
    let mut request = if path.starts_with("/oauth/callback") {
        Request::get(path)
    } else {
        Request::post(path).header("origin", "https://kubecmdr.example.org")
    }
    .header("host", "kubecmdr.example.org")
    .header("x-forwarded-proto", "https")
    .header("content-type", "application/json")
    .header("cookie", cookie)
    .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 4444))));
    if let Some(tab) = auth["tab"].as_str() {
        request = request
            .header("x-kubecmdr-tab", tab)
            .header("x-kubecmdr-csrf", auth["csrf"].as_str().unwrap());
    }
    app.clone()
        .oneshot(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap()
}

fn login_cookie(response: &Response) -> String {
    response.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .into()
}

async fn read_body(response: Response) -> Value {
    serde_json::from_slice(&to_bytes(response.into_body(), 65536).await.unwrap()).unwrap()
}

async fn login_tab(app: &Router) -> (String, Value) {
    let start = hosted_request(app, "/oauth/start", "", &Value::Null, Value::Null).await;
    assert_eq!(start.status(), StatusCode::OK);
    let browser = login_cookie(&start);
    let body = read_body(start).await;
    let url = url::Url::parse(body["url"].as_str().unwrap()).unwrap();
    let query: std::collections::HashMap<_, _> = url.query_pairs().collect();
    let callback = format!(
        "/oauth/callback?state={}&code=alice.{}",
        query["state"], query["nonce"]
    );
    let signed = hosted_request(app, &callback, &browser, &Value::Null, Value::Null).await;
    assert_eq!(signed.status(), StatusCode::SEE_OTHER);
    let cookie = login_cookie(&signed);
    let tab = hosted_request(app, "/api/v1/session", &cookie, &Value::Null, Value::Null).await;
    assert_eq!(tab.status(), StatusCode::OK);
    (cookie, read_body(tab).await)
}

async fn hosted_call(
    app: &Router,
    cookie: &str,
    auth: &Value,
    command: Command,
) -> Result<Reply, (StatusCode, Value)> {
    let path = if matches!(command, Command::ReviewYaml { .. }) {
        "/api/v1/yaml/review"
    } else {
        "/api/v1/call"
    };
    let response = hosted_request(
        app,
        path,
        cookie,
        auth,
        serde_json::to_value(command).unwrap(),
    )
    .await;
    let status = response.status();
    let body = read_body(response).await;
    if status.is_success() {
        Ok(serde_json::from_value(body).unwrap())
    } else {
        Err((status, body))
    }
}

#[tokio::test]
async fn hosted_yaml_round_trip() {
    for enabled in [false, true] {
        let cluster = yaml::deployment(false).await;
        let port = url::Url::parse(&cluster.endpoint).unwrap().port().unwrap();
        let app = hosted_cluster(port, cluster.ca.clone(), enabled).router();
        let (cookie, auth) = login_tab(&app).await;
        let call = |command| hosted_call(&app, &cookie, &auth, command);
        let Reply::Sources { accounts, .. } = call(Command::Sources).await.unwrap() else {
            panic!("Expected the hosted account");
        };
        let selection = Selection::Google {
            account: accounts[0].id,
            project: "allowed".into(),
            location: "zone".into(),
            cluster: "demo".into(),
            endpoint: Endpoint::Dns,
        };
        let result = yaml::round_trip(call, selection, &cluster).await;
        if enabled {
            yaml::assert_applied(result.unwrap(), &cluster);
        } else {
            let (status, error) = result.unwrap_err();
            assert_eq!(status, StatusCode::FORBIDDEN);
            assert_eq!(error["code"], "editUnavailable");
            assert!(cluster
                .trace
                .lock()
                .unwrap()
                .iter()
                .all(|request| request.method == "GET"));
        }
    }
}
