use kubecmdr_cluster::Cluster;
use kubecmdr_core::*;
use kubecmdr_model::Change;
use serde_json::{json, Value};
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
    fixture_server(script, false).await
}
async fn fixture_server(script: Vec<(u16, &'static str)>, wrong_ca: bool) -> (Cluster, Trace) {
    let mut replies = script.into_iter();
    routed_server(wrong_ca, move |_| replies.next()).await
}

async fn routed_server(
    wrong_ca: bool,
    mut respond: impl FnMut(&str) -> Option<(u16, &'static str)> + Send + 'static,
) -> (Cluster, Trace) {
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
        Trust::CaPem(
            if wrong_ca {
                rcgen::generate_simple_self_signed(vec!["other.test".into()])
                    .unwrap()
                    .cert
                    .pem()
            } else {
                cert.cert.pem()
            }
            .into_bytes(),
        ),
        Auth::Credential(Arc::new(Tokens::default())),
    )
    .unwrap();
    let trace: Trace = Arc::default();
    let requests = trace.clone();
    tokio::spawn(async move {
        let tls = TlsAcceptor::from(Arc::new(tls));
        while let Ok((socket, _)) = listener.accept().await {
            let Ok(stream) = tls.accept(socket).await else {
                continue;
            };
            let mut stream = BufReader::new(stream);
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
            let reply = respond(&path);
            requests.lock().unwrap().push(Request {
                method,
                path,
                bearer,
            });
            let Some((status, body)) = reply else {
                break;
            };
            if status == 0 {
                std::future::pending::<()>().await;
            }
            let location = if status == 302 {
                "Location: /forbidden\r\n"
            } else {
                ""
            };
            stream.write_all(format!("HTTP/1.1 {status} Test\r\n{location}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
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

#[tokio::test]
async fn verifies_tls_and_refuses_redirects() {
    let (cluster, trace) = fixture_server(vec![], true).await;
    assert_eq!(cluster.kinds().await.unwrap_err().code, "tls");
    assert!(trace.lock().unwrap().is_empty());
    let endpoint = TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap()
        .local_addr()
        .unwrap();
    let target = Target::new(
        &format!("https://{endpoint}"),
        Trust::System,
        Auth::Credential(Arc::new(Tokens::default())),
    )
    .unwrap();
    let cluster = Cluster::new(Arc::new(target)).unwrap();
    assert_eq!(cluster.kinds().await.unwrap_err().code, "network");
    let (cluster, trace) = server(vec![(302, ""), (403, "")]).await;
    assert_eq!(cluster.kinds().await.unwrap_err().code, "rejected");
    assert_eq!(
        trace
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.path.as_str())
            .collect::<Vec<_>>(),
        ["/api/v1", "/apis"]
    );
}

#[tokio::test]
async fn list_and_watch_use_discovered_type_for_health() {
    use kubecmdr_model::{reduce, rows, Query, State};
    let (cluster,_) = server(vec![
        (200,CORE),
        (200,r#"{"groups":[{"name":"apps","preferredVersion":{"version":"v1"}}]}"#),
        (200,r#"{"resources":[{"name":"deployments","kind":"Deployment","namespaced":true,"verbs":["list"]}]}"#),
        (200,r#"{"kind":"DeploymentList","metadata":{"resourceVersion":"x"},"items":[{"metadata":{"name":"api","uid":"d"},"spec":{"replicas":3},"status":{"availableReplicas":1}}]}"#),
        (200,r#"{"kind":"PodList","metadata":{"resourceVersion":"y"},"items":[{"metadata":{"name":"pod","uid":"p"},"status":{"phase":"Running","containerStatuses":[{"restartCount":4,"state":{"waiting":{"reason":"CrashLoopBackOff"}}}]}}]}"#),
        (200,r#"{"type":"MODIFIED","object":{"metadata":{"name":"pod","uid":"p","resourceVersion":"z"},"status":{"containerStatuses":[{"ready":true,"restartCount":5}]}}}"#)
    ]).await;
    let kinds = cluster.kinds().await.unwrap();
    for (name, expected, ready, restarts) in [
        ("Deployment", "Progressing", "1/3", None),
        ("Pod", "CrashLoopBackOff", "0/1", Some(4)),
    ] {
        let mut feed = cluster
            .watch(
                view(kinds.iter().find(|k| k.kind == name).unwrap().id),
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let Payload::Change { change } = next(&mut feed).await.unwrap() else {
            panic!()
        };
        let mut state = State::default();
        reduce(&mut state, change);
        let row = rows(&state, &Query::default()).remove(0);
        assert_eq!(row.status, expected);
        assert_eq!(row.ready.as_deref(), Some(ready));
        assert_eq!(row.restarts, restarts);
        if name == "Pod" {
            assert!(matches!(
                next(&mut feed).await.unwrap(),
                Payload::Status { .. }
            ));
            let Payload::Change { change } = next(&mut feed).await.unwrap() else {
                panic!()
            };
            reduce(&mut state, change);
            assert_eq!(rows(&state, &Query::default())[0].restarts, Some(5));
        }
    }
}

#[tokio::test]
async fn cyclic_pagination_fails_without_emitting_partial_data() {
    let a = r#"{"metadata":{"resourceVersion":"v","continue":"a"},"items":[]}"#;
    let b = r#"{"metadata":{"resourceVersion":"v","continue":"b"},"items":[]}"#;
    let (cluster, trace) = server(vec![
        (200, CORE),
        (403, ""),
        (200, a),
        (200, b),
        (200, a),
        (200, SECOND),
    ])
    .await;
    let kind = cluster.kinds().await.unwrap().remove(0);
    let mut feed = cluster
        .watch(view(kind.id), CancellationToken::new())
        .await
        .unwrap();
    let error = next(&mut feed).await.unwrap_err();
    assert_eq!(error.code, "invalidResponse");
    assert!(!error.retryable);
    assert_eq!(trace.lock().unwrap().len(), 5);
}

#[tokio::test]
async fn combined_watch_scopes_versions_relist_and_cancellation() {
    const DEV: &str = r#"{"metadata":{"resourceVersion":"dev-a"},"items":[{"metadata":{"name":"api","namespace":"dev","uid":"1"}}]}"#;
    const OPS: &str = r#"{"metadata":{"resourceVersion":"ops-b"},"items":[{"metadata":{"name":"api","namespace":"ops","uid":"2"}}]}"#;
    const OPS2: &str = r#"{"metadata":{"resourceVersion":"ops-c"},"items":[{"metadata":{"name":"new","namespace":"ops","uid":"3"}}]}"#;
    let mut expired = false;
    const EVENTS: &str = r#"{"type":"ADDED","object":{"metadata":{"name":"worker","uid":"4","namespace":"ops","resourceVersion":"ops-d"}}}
{"type":"ERROR","object":{"code":410}}"#;
    let (cluster, trace) = routed_server(false, move |path| {
        Some(match path {
            "/api/v1" => (200, CORE),
            "/apis" => (403, ""),
            "/api/v1/namespaces/dev/pods?limit=500" => (200, DEV),
            "/api/v1/namespaces/ops/pods?limit=500" => (200, if expired { OPS2 } else { OPS }),
            p if p.starts_with("/api/v1/namespaces/ops/pods?watch=true")
                && p.contains("resourceVersion=ops-b") =>
            {
                expired = true;
                (200, EVENTS)
            }
            p if p.starts_with("/api/v1/namespaces/dev/pods?watch=true")
                && p.contains("resourceVersion=dev-a") =>
            {
                (200, "")
            }
            _ => (403, ""),
        })
    })
    .await;
    let kinds = cluster.kinds().await.unwrap();
    let token = CancellationToken::new();
    let mut feed = cluster
        .watch_namespaces(
            view(kinds[0].id),
            vec!["dev".into(), "ops".into()],
            token.clone(),
        )
        .await
        .unwrap();
    let mut snapshots = vec![];
    let mut names = vec![];
    let mut sequence = 0;
    while snapshots.len() < 2 {
        let frame = timeout(Duration::from_secs(3), feed.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        sequence += 1;
        assert_eq!(frame.sequence, sequence);
        if let Payload::Change { change } = frame.payload {
            match change {
                Change::Snapshot { objects, .. } => snapshots.push(
                    objects
                        .iter()
                        .map(|o| o["metadata"]["uid"].as_str().unwrap().to_string())
                        .collect::<Vec<_>>(),
                ),
                Change::Upsert { object, .. } => {
                    names.push(object["metadata"]["name"].as_str().unwrap().to_string())
                }
                _ => panic!(),
            }
        }
    }
    assert_eq!(snapshots, [["1", "2"], ["1", "3"]]);
    assert_eq!(names, ["worker"]);
    token.cancel();
    assert!(feed.recv().await.is_none());
    assert!(trace
        .lock()
        .unwrap()
        .iter()
        .skip(2)
        .all(|r| r.path.starts_with("/api/v1/namespaces/")));
}

#[tokio::test]
async fn combined_watch_validates_before_reading_and_filters_large_selections() {
    let items = r#"{"metadata":{"resourceVersion":"rv"},"items":[{"metadata":{"namespace":"dev-3","name":"shown","uid":"a"}},{"metadata":{"namespace":"other","name":"hidden","uid":"b"}}]}"#;
    let events = r#"{"type":"ADDED","object":{"metadata":{"namespace":"other","resourceVersion":"1","name":"hidden","uid":"c"}}}
{"type":"DELETED","object":{"metadata":{"namespace":"dev-3","resourceVersion":"2","name":"shown","uid":"a"}}}"#;
    let (cluster, trace) = server(vec![
        (200, CORE),
        (403, ""),
        (403, ""),
        (200, items),
        (200, events),
    ])
    .await;
    let kinds = cluster.kinds().await.unwrap();
    let pods = view(kinds[0].id);
    let token = CancellationToken::new;
    for (v, ns) in [
        (pods.clone(), "../bad"),
        (pods.clone(), "dev"),
        (view(kinds[1].id), "qa"),
    ] {
        assert!(cluster
            .watch_namespaces(v, vec!["dev".into(), ns.into()], token())
            .await
            .is_err());
    }
    assert_eq!(trace.lock().unwrap().len(), 2);
    let mut feed = cluster
        .watch_namespaces(pods.clone(), vec!["dev".into(), "qa".into()], token())
        .await
        .unwrap();
    let err = next(&mut feed).await.unwrap_err();
    assert_eq!(err.code, "forbidden");
    assert!(err.message.contains("dev"));
    let mut feed = cluster
        .watch_namespaces(pods, (0..12).map(|i| format!("dev-{i}")).collect(), token())
        .await
        .unwrap();
    assert!(
        matches!(next(&mut feed).await.unwrap(), Payload::Change{change:Change::Snapshot{objects,..}} if objects.len()==1 && objects[0]["metadata"]["uid"]=="a")
    );
    assert!(matches!(
        next(&mut feed).await.unwrap(),
        Payload::Status { .. }
    ));
    assert!(
        matches!(next(&mut feed).await.unwrap(),Payload::Change{change:Change::Delete{uid,..}} if uid=="a")
    );
    let requests = trace.lock().unwrap();
    assert_eq!(requests[3].path, "/api/v1/pods?limit=500");
    assert!(requests[4].path.starts_with("/api/v1/pods?watch=true"));
}

#[tokio::test]
async fn combined_watch_denial_keeps_the_snapshot_for_manual_refresh() {
    let (cluster, _) = server(vec![
        (200, CORE),
        (403, ""),
        (200, SECOND),
        (200, SECOND),
        (403, ""),
        (403, ""),
    ])
    .await;
    let kind = cluster.kinds().await.unwrap().remove(0);
    let mut feed = cluster
        .watch_namespaces(
            view(kind.id),
            vec!["dev".into(), "qa".into()],
            CancellationToken::new(),
        )
        .await
        .unwrap();
    assert!(matches!(
        next(&mut feed).await.unwrap(),
        Payload::Change {
            change: Change::Snapshot { .. }
        }
    ));
    assert!(
        matches!(next(&mut feed).await.unwrap(), Payload::Status{message} if message.contains("denied") && message.contains("manual refresh") && (message.contains("dev") || message.contains("qa")))
    );
    assert!(matches!(next(&mut feed).await.unwrap(), Payload::End));
}

#[tokio::test]
async fn expired_pagination_restarts_the_group_before_the_first_snapshot() {
    let (cluster, trace) = server(vec![
        (200, CORE),
        (403, ""),
        (200, SECOND),
        (410, ""),
        (200, SECOND),
        (200, SECOND),
        (403, ""),
    ])
    .await;
    let kind = cluster.kinds().await.unwrap().remove(0);
    let mut feed = cluster
        .watch_namespaces(
            view(kind.id),
            vec!["dev".into(), "qa".into()],
            CancellationToken::new(),
        )
        .await
        .unwrap();
    assert!(matches!(
        next(&mut feed).await.unwrap(),
        Payload::Change {
            change: Change::Snapshot { .. }
        }
    ));
    let trace = trace.lock().unwrap();
    assert_eq!(trace[2].path, trace[4].path);
    assert_eq!(trace[3].path, trace[5].path);
}

const METRICS_GROUP: &str =
    r#"{"groups":[{"name":"metrics.k8s.io","preferredVersion":{"version":"v1beta1"}}]}"#;
const METRICS_API: &str =
    r#"{"resources":[{"name":"nodes","kind":"NodeMetrics","namespaced":false,"verbs":["list"]}]}"#;
const NODE_A: &str = r#"{"items":[{"metadata":{"name":"a"},"status":{"conditions":[{"type":"Ready","status":"True"}],"allocatable":{"cpu":"3750m","memory":"4194304Ki"}}}]}"#;
const SAMPLE_A: &str = r#"{"items":[{"metadata":{"name":"a"},"timestamp":"2026-02-01T04:05:06Z","usage":{"cpu":"125000000n","memory":"1536Mi"}}]}"#;

#[tokio::test]
async fn cluster_info_joins_paginated_metrics_without_resource_versions_or_uids() {
    let (cluster, requests) = routed_server(false, |path| Some(match path {
        "/api/v1" => (200, CORE),
        "/apis" => (200, METRICS_GROUP),
        "/apis/metrics.k8s.io/v1beta1" => (200, METRICS_API),
        "/api/v1/nodes?limit=500" => (200, r#"{"metadata":{"continue":"next&1"},"items":[{"metadata":{"name":"b"},"status":{"allocatable":{"cpu":"2","memory":"4Gi"}}}]}"#),
        "/api/v1/nodes?limit=500&continue=next%261" => (200, NODE_A),
        "/apis/metrics.k8s.io/v1beta1/nodes?limit=500" => (200, r#"{"metadata":{"continue":"more"},"items":[{"metadata":{"name":"gone"}},{"metadata":{"name":"b"},"usage":{"cpu":"1500u","memory":"invalid"}}]}"#),
        "/apis/metrics.k8s.io/v1beta1/nodes?limit=500&continue=more" => (200, SAMPLE_A),
        _ => (404, ""),
    })).await;
    cluster.kinds().await.unwrap();
    assert_eq!(requests.lock().unwrap().len(), 3);
    let mut feed = cluster.cluster_info(7, CancellationToken::new());
    let Payload::ClusterInfo {
        nodes,
        nodes_error,
        metrics_error,
    } = next(&mut feed).await.unwrap()
    else {
        panic!()
    };
    assert!(nodes_error.is_none() && metrics_error.is_none());
    assert_eq!(nodes.len(), 2);
    assert_eq!(nodes[0].name, "a");
    assert_eq!(nodes[0].ready, Some(true));
    assert_eq!(nodes[0].allocatable_cpu, Some(3.75));
    assert_eq!(nodes[0].allocatable_memory, Some(4.));
    assert_eq!(nodes[0].cpu, Some(0.125));
    assert_eq!(nodes[0].memory, Some(1.5));
    assert_eq!(nodes[0].timestamp.as_deref(), Some("2026-02-01T04:05:06Z"));
    assert_eq!(nodes[1].ready, None);
    assert_eq!(nodes[1].allocatable_cpu, Some(2.));
    assert_eq!(nodes[1].allocatable_memory, Some(4.));
    assert_eq!(nodes[1].cpu, Some(0.0015));
    assert_eq!(nodes[1].memory, None);
    assert!(matches!(next(&mut feed).await.unwrap(), Payload::End));
    assert_eq!(requests.lock().unwrap().len(), 7);
}

#[tokio::test]
async fn cluster_info_keeps_each_source_when_the_other_is_denied_or_unavailable() {
    for (core, metrics, expected) in [
        (403, 200, "forbidden"),
        (200, 403, "forbidden"),
        (200, 404, "notFound"),
        (200, 0, "notFound"),
        (200, 410, "invalidResponse"),
    ] {
        let (cluster, _) = routed_server(false, move |path| {
            Some(match path {
                "/api/v1" => (200, CORE),
                "/apis" if metrics == 0 => (200, "{}"),
                "/apis" => (200, METRICS_GROUP),
                "/apis/metrics.k8s.io/v1beta1" => (200, METRICS_API),
                "/api/v1/nodes?limit=500" => (core, NODE_A),
                _ if metrics == 410 => (200, r#"{"metadata":{"continue":"again"},"items":[]}"#),
                _ => (metrics, SAMPLE_A),
            })
        })
        .await;
        cluster.kinds().await.unwrap();
        let mut feed = cluster.cluster_info(7, CancellationToken::new());
        let Payload::ClusterInfo {
            nodes,
            nodes_error,
            metrics_error,
        } = next(&mut feed).await.unwrap()
        else {
            panic!()
        };
        assert_eq!(nodes_error.as_deref(), (core != 200).then_some(expected));
        assert_eq!(
            metrics_error.as_deref(),
            (metrics != 200).then_some(expected)
        );
        assert_eq!(nodes.len(), 1);
        assert_eq!(nodes[0].ready, (core == 200).then_some(true));
        assert_eq!(nodes[0].cpu, (metrics == 200).then_some(0.125));
    }
}

#[tokio::test]
async fn cluster_info_preserves_discovery_denials_and_keeps_metrics_out_of_the_resource_picker() {
    for (core, metrics) in [(403, 200), (200, 403)] {
        let (cluster, _) = server(vec![
            (core, CORE),
            (200, METRICS_GROUP),
            (metrics, METRICS_API),
            (200, if core == 200 { NODE_A } else { SAMPLE_A }),
        ])
        .await;
        assert!(cluster
            .kinds()
            .await
            .unwrap()
            .iter()
            .all(|k| k.group != "metrics.k8s.io"));
        let mut feed = cluster.cluster_info(7, CancellationToken::new());
        let Payload::ClusterInfo {
            nodes,
            nodes_error,
            metrics_error,
        } = next(&mut feed).await.unwrap()
        else {
            panic!()
        };
        assert_eq!(nodes_error.as_deref(), (core == 403).then_some("forbidden"));
        assert_eq!(
            metrics_error.as_deref(),
            (metrics == 403).then_some("forbidden")
        );
        assert_eq!(nodes.len(), 1);
    }
}

const POD_PAGE: &str = r#"{"metadata":{"continue":"next"},"items":[{"metadata":{"uid":"first","name":"private"},"spec":{"nodeName":"n","containers":[{"resources":{"requests":{"cpu":"250m"}}}]},"status":{"phase":"Pending"}}]}"#;

async fn workload_body(cluster: &Cluster) -> Value {
    let mut feed = cluster.workloads(7, CancellationToken::new());
    let body = serde_json::to_value(next(&mut feed).await.unwrap()).unwrap();
    assert!(matches!(next(&mut feed).await.unwrap(), Payload::End));
    assert!(feed.recv().await.is_none());
    body
}

#[tokio::test]
async fn workloads_discard_failed_pages() {
    let (cluster, trace) = routed_server(false, |path| Some(match path {
        "/api/v1" => (200, CORE),
        "/apis" => (200, r#"{"groups":[{"name":"custom.example","preferredVersion":{"version":"v1"}},{"name":"batch","preferredVersion":{"version":"v1"}}]}"#),
        "/apis/custom.example/v1" => (200, CORE),
        "/apis/batch/v1" => (200, r#"{"resources":[{"name":"jobs","kind":"Job","namespaced":true,"verbs":["list"]}]}"#),
        "/api/v1/pods?limit=500" => (200, POD_PAGE),
        "/api/v1/pods?limit=500&continue=next" => (403, ""),
        "/apis/batch/v1/jobs?limit=500" => (200, SECOND),
        _ => (404, ""),
    })).await;
    let body = workload_body(&cluster).await;
    assert_eq!(body["type"], "workloads");
    assert_eq!(body["charts"].as_array().unwrap().len(), 7);
    assert_eq!(body["charts"][0]["error"], "forbidden");
    assert_eq!(body["charts"][0]["counts"], json!({}));
    assert!(body["allocations"].is_null());
    assert!(body["charts"][5]["error"].is_null());
    assert_eq!(body["charts"][5]["counts"], json!({}));
    assert_eq!(body["charts"][1]["error"], "notFound");
    assert!(body["charts"][1]["resource"].is_null());
    assert_eq!(trace.lock().unwrap().len(), 7);
}

#[tokio::test]
async fn workloads_combine_pages_once_and_isolate_denied_controllers() {
    let (cluster, trace) = routed_server(false, |path| Some(match path {
        "/api/v1" => (200, CORE),
        "/apis" => (200, r#"{"groups":[{"name":"apps","preferredVersion":{"version":"v1"}}]}"#),
        "/apis/apps/v1" => (200, r#"{"resources":[{"name":"deployments","kind":"Deployment","namespaced":true,"verbs":["list"]}]}"#),
        "/api/v1/pods?limit=500" => (200, POD_PAGE),
        "/api/v1/pods?limit=500&continue=next" => (200, r#"{"items":[{"metadata":{"uid":"second","name":"b"},"spec":{"nodeName":"n","containers":[{"resources":{"requests":{"cpu":"500m"}}}]},"status":{"phase":"Pending"}}]}"#),
        "/apis/apps/v1/deployments?limit=500" => (403, ""),
        _ => (404, ""),
    })).await;
    let pod = cluster
        .kinds()
        .await
        .unwrap()
        .into_iter()
        .find(|k| k.kind == "Pod")
        .unwrap();
    let body = workload_body(&cluster).await;
    assert_eq!(
        body["charts"][0],
        json!({"kind":"Pod","resource":pod.id,"counts":{"pending":2},"error":null})
    );
    assert_eq!(body["allocations"]["n"]["cpu"]["requested"], 0.75);
    assert_eq!(body["charts"][1]["error"], "forbidden");
    assert!(!body.to_string().contains("private"));
    assert_eq!(trace.lock().unwrap().len(), 6);
}

#[tokio::test]
async fn workloads_reject_repeated_cursors_duplicate_uids_and_malformed_pages() {
    for page in [
        r#"{"metadata":{"continue":"next"},"items":[]}"#,
        r#"{"items":[{"metadata":{"uid":"first"}}]}"#,
        r#"{"items":{}}"#,
        r#"{"items":[{"kind":"Job","apiVersion":"batch/v1","metadata":{"uid":"other"}}]}"#,
        r#"{"items":[{"kind":123,"metadata":{"uid":"other"}}]}"#,
        r#"{"items":[{"apiVersion":{},"metadata":{"uid":"other"}}]}"#,
    ] {
        let (cluster, _) =
            server(vec![(200, CORE), (200, "{}"), (200, POD_PAGE), (200, page)]).await;
        let body = workload_body(&cluster).await;
        assert_eq!(body["charts"][0]["error"], "invalidResponse", "{page}");
        assert_eq!(body["charts"][0]["counts"], json!({}));
        assert!(body["allocations"].is_null());
    }
}

#[tokio::test]
async fn workloads_discard_totals_when_final_page_reports_remaining_items() {
    let page = r#"{"metadata":{"remainingItemCount":1,"continue":""},"items":[]}"#;
    let (cluster, _) = server(vec![(200, CORE), (200, "{}"), (200, POD_PAGE), (200, page)]).await;
    let body = workload_body(&cluster).await;
    assert_eq!(body["charts"][0]["error"], "invalidResponse");
    assert_eq!(body["charts"][0]["counts"], json!({}));
    assert!(body["allocations"].is_null());
}

#[tokio::test]
async fn workloads_time_out_an_unresponsive_list() {
    let (cluster, trace) = server(vec![(200, CORE), (200, "{}"), (0, "")]).await;
    cluster.kinds().await.unwrap();
    let mut feed = cluster.workloads(7, CancellationToken::new());
    timeout(Duration::from_secs(2), async {
        while trace.lock().unwrap().len() < 3 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(10)).await;
    let body = serde_json::to_value(next(&mut feed).await.unwrap()).unwrap();
    assert_eq!(body["charts"][0]["error"], "network");
    assert!(body["allocations"].is_null());
}

#[tokio::test]
async fn workloads_never_fall_back_to_custom_pods() {
    let (cluster, trace) = server(vec![
        (200, r#"{"resources":[]}"#),
        (
            200,
            r#"{"groups":[{"name":"custom.example","preferredVersion":{"version":"v1"}}]}"#,
        ),
        (200, CORE),
    ])
    .await;
    let body = workload_body(&cluster).await;
    assert_eq!(
        body["charts"][0],
        json!({"kind":"Pod","resource":null,"counts":{},"error":"notFound"})
    );
    assert!(body["allocations"].is_null());
    assert_eq!(trace.lock().unwrap().len(), 3);
}
