use kubecmdr_cluster::Cluster;
use kubecmdr_core::*;
use kubecmdr_model::Change;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    time::{timeout, Duration},
};
use tokio_rustls::{
    rustls::{pki_types::PrivatePkcs8KeyDer, ServerConfig},
    TlsAcceptor,
};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
struct Tokens(AtomicUsize);
#[async_trait::async_trait]
impl Credential for Tokens {
    async fn token(&self) -> KResult<AccessToken> {
        Ok(AccessToken::new(format!(
            "fake{}",
            self.0.load(Ordering::SeqCst)
        )))
    }
    async fn invalidate(&self, rejected: &AccessToken) {
        assert_eq!(rejected.expose(), "fake0");
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

struct Request {
    method: String,
    path: String,
    bearer: String,
}
type Trace = Arc<Mutex<Vec<Request>>>;
const CORE: &str = include_str!("../../../fixtures/cluster/core.json");
const FIRST: &str =
    r#"{"metadata":{"resourceVersion":"rv-a"},"items":[{"metadata":{"name":"old","uid":"1"}}]}"#;
const SECOND: &str = r#"{"metadata":{"resourceVersion":"rv-b"},"items":[]}"#;

async fn server(script: Vec<(u16, &'static str)>) -> (Cluster, Trace) {
    let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
    #[allow(deprecated)] // Test server uses the same ring provider as kube-rs.
    let tls =
        ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![cert.cert.der().clone()],
                PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der()).into(),
            )
            .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let target = Target::new(
        &format!("https://{}", listener.local_addr().unwrap()),
        Trust::CaPem(cert.cert.pem().into_bytes()),
        Auth::Credential(Arc::new(Tokens::default())),
    )
    .unwrap();
    let trace: Trace = Arc::default();
    let requests = trace.clone();
    tokio::spawn(async move {
        let tls = TlsAcceptor::from(Arc::new(tls));
        let mut replies = script.into_iter();
        while let Ok((socket, _)) = listener.accept().await {
            let mut stream = BufReader::new(tls.accept(socket).await.unwrap());
            let mut line = String::new();
            stream.read_line(&mut line).await.unwrap();
            let mut parts = line.split_whitespace();
            let method = parts.next().unwrap().to_string();
            let path = parts.next().unwrap().to_string();
            let mut bearer = String::new();
            loop {
                line.clear();
                if stream.read_line(&mut line).await.unwrap() == 0 || line == "\r\n" {
                    break;
                }
                if line.to_lowercase().starts_with("authorization:") {
                    bearer = line.split_whitespace().last().unwrap().to_owned();
                }
            }
            requests.lock().unwrap().push(Request {
                method,
                path,
                bearer,
            });
            let Some((status, body)) = replies.next() else {
                break;
            };
            stream.write_all(format!("HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
            stream.shutdown().await.unwrap();
        }
    });
    (Cluster::new(Arc::new(target)).unwrap(), trace)
}
fn view(resource: ResourceId) -> View {
    View {
        connection: ConnectionId::new(),
        resource,
        namespace: None,
        generation: 7,
    }
}
async fn next(feed: &mut Feed) -> KResult<Payload> {
    timeout(Duration::from_secs(3), feed.recv())
        .await
        .unwrap()
        .unwrap()
        .map(|frame| {
            assert_eq!(frame.generation, 7);
            frame.payload
        })
}

#[tokio::test]
async fn expired_watch_relists_without_stale_rows() {
    let (cluster, requests) = server(vec![
        (401, ""),
        (200, CORE),
        (403, ""),
        (200, FIRST),
        (200, r#"{"type":"ERROR","object":{"code":410}}"#),
        (200, SECOND),
        (403, ""),
    ])
    .await;
    let kinds = cluster.kinds().await.unwrap();
    assert_eq!(kinds.len(), 2);
    let mut selected = view(kinds.iter().find(|k| k.kind == "Pod").unwrap().id);
    selected.namespace = Some("test".into());
    let mut feed = cluster
        .watch(selected, CancellationToken::new())
        .await
        .unwrap();
    let mut snapshots = vec![];
    let mut statuses = vec![];
    while let Some(frame) = timeout(Duration::from_secs(3), feed.recv()).await.unwrap() {
        match frame.unwrap().payload {
            Payload::Change {
                change: Change::Snapshot { objects, .. },
            } => snapshots.push(objects),
            Payload::Status { message } => statuses.push(message),
            _ => {}
        }
    }
    assert_eq!(snapshots.len(), 2);
    assert_eq!(snapshots[0].len(), 1);
    assert!(snapshots[1].is_empty());
    assert!(statuses.iter().any(|s| s.contains("stale")));
    assert!(statuses.iter().any(|s| s.contains("refresh")));
    let trace = requests.lock().unwrap();
    let versions: Vec<_> = trace
        .iter()
        .filter_map(|r| {
            r.path
                .split_once("resourceVersion=")
                .map(|(_, rv)| rv.split('&').next().unwrap())
        })
        .collect();
    assert_eq!(versions, ["rv-a", "rv-b"]);
    assert!(trace.iter().all(|request| request.method == "GET"));
    assert_eq!(
        trace.iter().filter(|r| r.path.contains("secret")).count(),
        0
    );
    assert_eq!(trace[0].bearer, "fake0");
    assert!(trace[1..].iter().all(|r| r.bearer == "fake1"));
    assert!(trace[3..]
        .iter()
        .all(|r| r.path.starts_with("/api/v1/namespaces/test/pods?")));
}

#[tokio::test]
async fn scoped_lists_and_denials() {
    let groups = r#"{"groups":[{"name":"example.org","preferredVersion":{"version":"v1"}}]}"#;
    let custom =
        r#"{"resources":[{"name":"widgets","kind":"Widget","namespaced":true,"verbs":["list"]}]}"#;
    let first = r#"{"metadata":{"resourceVersion":"rv-a","continue":"a&b"},"items":[{}]}"#;
    let (cluster, trace) = server(vec![
        (200, CORE),
        (200, groups),
        (200, custom),
        (200, first),
        (200, FIRST),
        (200, SECOND),
        (403, ""),
        (401, ""),
        (401, ""),
    ])
    .await;
    let kinds = cluster.kinds().await.unwrap();
    let id = |name: &str| kinds.iter().find(|k| k.kind == name).unwrap().id;
    let pods = id("Pod");
    let nodes = id("Node");
    let widgets = id("Widget");
    let token = CancellationToken::new;
    for (resource, ns) in [
        (ResourceId::new(), None),
        (nodes, Some("dev")),
        (pods, Some("../secrets")),
        (pods, Some("prod%2fexec")),
    ] {
        let mut selected = view(resource);
        selected.namespace = ns.map(str::to_owned);
        assert!(cluster.watch(selected, token()).await.is_err());
    }
    assert_eq!(trace.lock().unwrap().len(), 3);
    let mut feed = cluster.watch(view(nodes), token()).await.unwrap();
    assert!(
        matches!(next(&mut feed).await.unwrap(),Payload::Change{change:Change::Snapshot{objects,..}} if objects.len()==2)
    );
    let mut feed = cluster.watch(view(widgets), token()).await.unwrap();
    assert!(matches!(
        next(&mut feed).await.unwrap(),
        Payload::Change { .. }
    ));
    let mut selected = view(pods);
    selected.namespace = Some("private".into());
    let mut feed = cluster.watch(selected, token()).await.unwrap();
    assert_eq!(next(&mut feed).await.unwrap_err().code, "forbidden");
    let mut feed = cluster.watch(view(pods), token()).await.unwrap();
    assert_eq!(next(&mut feed).await.unwrap_err().code, "unauthorized");
    let trace = trace.lock().unwrap();
    assert_eq!(trace.len(), 9);
    assert_eq!(trace[3].path, "/api/v1/nodes?limit=500");
    assert_eq!(trace[4].path, "/api/v1/nodes?limit=500&continue=a%26b");
    assert_eq!(trace[5].path, "/apis/example.org/v1/widgets?limit=500");
    assert_eq!(trace[6].path, "/api/v1/namespaces/private/pods?limit=500");
    assert_eq!(trace[7].path, "/api/v1/pods?limit=500");
}

#[tokio::test]
async fn interrupted_watch_resumes_from_bookmark_and_cancels_in_backoff() {
    let changes = r#"{"type":"ADDED","object":{"metadata":{"resourceVersion":"1","name":"pod","uid":"old"}}}
{"type":"DELETED","object":{"metadata":{"resourceVersion":"2","name":"pod","uid":"old"}}}
{"type":"BOOKMARK","object":{"metadata":{"resourceVersion":"opaque&rv"}}}
"#;
    let (cluster, trace) = server(vec![
        (200, CORE),
        (403, ""),
        (200, SECOND),
        (200, changes),
        (503, ""),
    ])
    .await;
    let kinds = cluster.kinds().await.unwrap();
    let token = CancellationToken::new();
    let mut feed = cluster
        .watch(view(kinds[0].id), token.clone())
        .await
        .unwrap();
    let mut stale = 0;
    let mut updates = vec![];
    while stale < 2 {
        match next(&mut feed).await.unwrap() {
            Payload::Change { change } => updates.push(change),
            Payload::Status { message } if message.contains("stale") => stale += 1,
            _ => {}
        }
    }
    token.cancel();
    assert!(feed.recv().await.is_none());
    tokio::time::sleep(Duration::from_millis(450)).await;
    assert!(
        matches!(&updates[..],[Change::Snapshot{..},Change::Upsert{..},Change::Delete{uid,..}] if uid=="old")
    );
    let trace = trace.lock().unwrap();
    assert_eq!(trace.len(), 5);
    assert!(trace[4].path.contains("resourceVersion=opaque%26rv"));
}
