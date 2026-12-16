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

async fn routed_server<B: AsRef<str> + Send>(
    wrong_ca: bool,
    mut respond: impl FnMut(&str) -> Option<(u16, B)> + Send + 'static,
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
                // Keep the stalled socket open without blocking sibling requests.
                tokio::spawn(async move {
                    let mut line = String::new();
                    let _ = stream.read_line(&mut line).await;
                });
                continue;
            }
            let body = body.as_ref();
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

const SECRET_CORE: &str = r#"{"resources":[
    {"name":"secrets","kind":"Secret","namespaced":true,"verbs":["list","watch"]},
    {"name":"secrets","kind":"Pod","namespaced":true,"verbs":["list"]},
    {"name":"secrets","kind":"Secret","namespaced":false,"verbs":["list"]},
    {"name":"pods","kind":"Secret","namespaced":true,"verbs":["list"]},
    {"name":"secrets/status","kind":"Secret","namespaced":true,"verbs":["list"]}
]}"#;

#[tokio::test]
async fn secret_stream_projects_pages_changes_and_expired_relist() {
    let (cluster, trace) = server(vec![
        (200, SECRET_CORE),
        (200, "{}"),
        (200, r#"{"metadata":{"resourceVersion":"1","continue":"next"},"items":[
            {"metadata":{"name":"api","namespace":"ns1","uid":"a","resourceVersion":"1","annotations":{"last":"SENTINEL"},"managedFields":["SENTINEL"]},"data":{"username":"U0VOVElORUw=","password":"U0VOVElORUw="},"type":"Opaque"},
            {"metadata":{"name":"other","namespace":"outside","uid":"b","resourceVersion":"1"},"data":{"hidden":"U0VOVElORUw="}}
        ]}"#),
        (200, r#"{"metadata":{"resourceVersion":"1"},"items":[
            {"metadata":{"name":"db","namespace":"ns2","uid":"c","resourceVersion":"1"},"stringData":{"hidden":"SENTINEL"},"data":{"username":"U0VOVElORUw=","password":"U0VOVElORUw="}}
        ]}"#),
        (200, r#"{"type":"ADDED","object":{"metadata":{"name":"new","namespace":"ns3","uid":"d","resourceVersion":"2"},"data":{"username":"U0VOVElORUw=","password":"U0VOVElORUw="}}}
{"type":"MODIFIED","object":{"metadata":{"name":"new","namespace":"ns3","uid":"d","resourceVersion":"3","annotations":{"last":"SENTINEL"}},"data":{"password":"U0VOVElORUw=","username":"U0VOVElORUw="}}}
{"type":"DELETED","object":{"metadata":{"name":"new","namespace":"ns3","uid":"d","resourceVersion":"4"},"data":{"password":"U0VOVElORUw="}}}
{"type":"BOOKMARK","object":{"metadata":{"resourceVersion":"5","annotations":{"last":"SENTINEL"}}}}"#),
        (410, "SENTINEL"),
        (200, r#"{"metadata":{"resourceVersion":"6"},"items":[
            {"metadata":{"name":"api","namespace":"ns1","uid":"e","resourceVersion":"6","creationTimestamp":"today","annotations":{"last":"SENTINEL"}},"type":"Opaque","data":{"password":"U0VOVElORUw=","username":"U0VOVElORUw="},"extra":"SENTINEL"}
        ]}"#),
        (403, "SENTINEL"),
    ]).await;
    let kinds = cluster.kinds().await.unwrap();
    assert_eq!(kinds.len(), 1);
    let selected = view(kinds[0].id);
    assert!(cluster
        .watch_namespaces(
            selected.clone(),
            vec!["ok".into(), "bad.ns".into()],
            CancellationToken::new()
        )
        .await
        .is_err());
    let mut feed = cluster
        .watch_namespaces(
            selected,
            (1..=9).map(|i| format!("ns{i}")).collect(),
            CancellationToken::new(),
        )
        .await
        .unwrap();
    let mut versions = vec![];
    loop {
        let payload = next(&mut feed).await.unwrap();
        let serialized = serde_json::to_string(&payload).unwrap();
        assert!(!serialized.contains("SENTINEL") && !serialized.contains("U0VOVElORUw="));
        let check = |object: &Value| {
            assert_eq!(object["kind"], "Secret");
            assert_eq!(object["apiVersion"], "v1");
            assert_eq!(object["keys"], json!(["password", "username"]));
            assert!(object.get("data").is_none());
            assert!(object["metadata"].get("annotations").is_none());
        };
        match payload {
            Payload::Change {
                change:
                    Change::Snapshot {
                        resource_version,
                        objects,
                        ..
                    },
            } => {
                objects.iter().for_each(check);
                if resource_version == "1" {
                    assert_eq!(objects.len(), 2);
                } else {
                    assert_eq!(
                        objects,
                        vec![
                            json!({"apiVersion":"v1","kind":"Secret","metadata":{"name":"api","namespace":"ns1","uid":"e","resourceVersion":"6","creationTimestamp":"today"},"keys":["password","username"],"type":"Opaque"})
                        ]
                    );
                }
                versions.push(resource_version);
            }
            Payload::Change {
                change:
                    Change::Upsert {
                        resource_version,
                        object,
                        ..
                    },
            } => {
                check(&object);
                versions.push(resource_version);
            }
            Payload::Change {
                change:
                    Change::Delete {
                        resource_version,
                        uid,
                        ..
                    },
            } => {
                assert_eq!(uid, "d");
                versions.push(resource_version);
            }
            Payload::Status { .. } => (),
            Payload::End => break,
            _ => panic!(),
        }
    }
    assert_eq!(versions, ["1", "2", "3", "4", "6"]);
    let requests = trace.lock().unwrap();
    assert!(requests[3].path.contains("continue=next"));
    assert!(requests[5].path.contains("resourceVersion=5"));
    assert!(requests[7].path.contains("resourceVersion=6"));
}

#[tokio::test]
async fn secret_stream_rejects_malformed_fields_and_denials_safely() {
    let (cluster,trace) = server(vec![
        (200, SECRET_CORE),
        (200, "{}"),
        (200,r#"{"metadata":{"resourceVersion":"1"},"items":[{"metadata":{"name":"api","uid":"a","namespace":"prod","resourceVersion":"1","creationTimestamp":{"value":"SENTINEL"}}}]}"#),
        (200,r#"{"metadata":{"resourceVersion":"1"},"items":[{"metadata":{"name":"api","uid":"a","namespace":"prod","resourceVersion":"1"},"type":{"value":"SENTINEL"}}]}"#),
        (403,"SENTINEL"),
    ]).await;
    let mut selected = view(cluster.kinds().await.unwrap()[0].id);
    selected.namespace = Some("prod".into());
    for code in ["invalidResponse", "invalidResponse", "forbidden"] {
        let mut feed = cluster
            .watch(selected.clone(), CancellationToken::new())
            .await
            .unwrap();
        let err = next(&mut feed).await.err().unwrap();
        assert_eq!(err.code, code);
        assert!(!err.message.contains("SENTINEL"));
    }
    assert!(trace.lock().unwrap()[2]
        .path
        .starts_with("/api/v1/namespaces/prod/secrets?"));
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
    assert_eq!(kinds.len(), 3);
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

#[tokio::test]
async fn flux_summary_resolves_sources_and_isolates_incomplete_lists() {
    let (cluster,trace)=routed_server(false, |path| Some(match path.split('?').next().unwrap(){
        "/api/v1" => (200,CORE),
        "/apis" => (200,r#"{"groups":[
            {"name":"source.toolkit.fluxcd.io","preferredVersion":{"version":"v1"}},
            {"name":"kustomize.toolkit.fluxcd.io","preferredVersion":{"version":"v1"}},
            {"name":"helm.toolkit.fluxcd.io","preferredVersion":{"version":"v2"}}]}"#),
        "/apis/source.toolkit.fluxcd.io/v1" => (200,r#"{"resources":[
            {"name":"gitrepositories","kind":"GitRepository","namespaced":true,"verbs":["list"]},
            {"name":"helmrepositories","kind":"HelmRepository","namespaced":true,"verbs":["list"]},
            {"name":"ocirepositories","kind":"OCIRepository","namespaced":true,"verbs":["list"]},
            {"name":"buckets","kind":"Bucket","namespaced":true,"verbs":["list"]},
            {"name":"helmcharts","kind":"HelmChart","namespaced":true,"verbs":["list"]}]}"#),
        "/apis/kustomize.toolkit.fluxcd.io/v1" => (200,r#"{"resources":[{"name":"kustomizations","kind":"Kustomization","namespaced":true,"verbs":["list"]}]}"#),
        "/apis/helm.toolkit.fluxcd.io/v2" => (200,r#"{"resources":[{"name":"helmreleases","kind":"HelmRelease","namespaced":true,"verbs":["list"]}]}"#),
        "/apis/source.toolkit.fluxcd.io/v1/gitrepositories" => (200,r#"{"items":[
            {"metadata":{"namespace":"app","name":"git","uid":"local"}},
            {"metadata":{"namespace":"other","name":"git","uid":"other-ns-git"},"status":{"artifact":{"revision":"main"}}},
            {"metadata":{"namespace":"app","name":"git","uid":"local"}}]}"#),
        "/apis/source.toolkit.fluxcd.io/v1/helmrepositories" => (200,r#"{"items":[{"metadata":{"namespace":"app","name":"charts","uid":"repo"}}]}"#),
        "/apis/source.toolkit.fluxcd.io/v1/ocirepositories" => (200,r#"{"items":[{"metadata":{"namespace":"app","name":"oci","uid":"oci"}}]}"#),
        "/apis/source.toolkit.fluxcd.io/v1/buckets" => (403,"private"),
        "/apis/source.toolkit.fluxcd.io/v1/helmcharts" => (200,r#"{"items":[],"metadata":{"continue":"loop"}}"#),
        "/apis/kustomize.toolkit.fluxcd.io/v1/kustomizations" => (200,r#"{"items":[
            {"metadata":{"namespace":"app","name":"sync","uid":"sync"},"spec":{"sourceRef":{"kind":"GitRepository","name":"git","namespace":"other"}},"status":{"lastAppliedRevision":"abc"}},
            {"metadata":{"namespace":"app","name":"missing","uid":"missing"},"spec":{"sourceRef":{"kind":"Bucket","name":"bucket"}}}]}"#),
        "/apis/helm.toolkit.fluxcd.io/v2/helmreleases" => (200,r#"{"items":[
            {"metadata":{"namespace":"app","name":"release","uid":"release"},"spec":{"suspend":true,"chart":{"spec":{"sourceRef":{"kind":"HelmRepository","name":"charts"}}},"chartRef":{"kind":"OCIRepository","name":"oci"}},"status":{"lastAttemptedRevision":"42"}}]}"#),
        _ => (404,"{}")
    })).await;
    let mut feed = cluster.flux(7, None, CancellationToken::new());
    let Payload::Flux { snapshot } = next(&mut feed).await.unwrap() else {
        panic!()
    };
    let source_uid = &snapshot.edges.iter().find(|e| e.to == "sync").unwrap().from;
    assert_eq!(source_uid, "other-ns-git");
    let chart_parents = snapshot
        .edges
        .iter()
        .filter(|e| e.to == "release")
        .map(|e| e.from.as_str())
        .collect::<Vec<_>>();
    assert_eq!(chart_parents, ["repo", "oci"]);
    let unique_count = snapshot.nodes.len();
    assert_eq!(unique_count, 7);
    let partial = snapshot.issues.iter().any(|i| i.reason == "forbidden");
    assert!(partial);
    assert!(snapshot.issues.iter().any(|i| i.label == "HelmChart"));
    assert!(snapshot
        .issues
        .iter()
        .any(|i| i.parent.as_deref() == Some("missing")));
    let node = |uid: &str| snapshot.nodes.iter().find(|n| n.row.uid == uid).unwrap();
    assert_eq!(node("release").row.status, "Suspended");
    assert_eq!(node("release").revision.as_deref(), Some("Attempted: 42"));
    assert_eq!(node("sync").revision.as_deref(), Some("Applied: abc"));
    assert_eq!(
        node("other-ns-git").revision.as_deref(),
        Some("Artifact: main")
    );
    let requests = trace.lock().unwrap();
    assert_eq!(
        requests
            .iter()
            .filter(|r| r.path.contains("/helmcharts"))
            .count(),
        2
    );
    let child_reads = requests
        .iter()
        .filter(|r| r.path.contains("/pods") || r.path.contains("/namespaces/"))
        .count();
    assert_eq!(child_reads, 0);
}

#[tokio::test]
async fn flux_summary_cancels_pending_discovery() {
    let (cluster, trace) = server(vec![(0, "")]).await;
    let cancel = CancellationToken::new();
    let mut feed = cluster.flux(7, None, cancel.clone());
    timeout(Duration::from_secs(2), async {
        while trace.lock().unwrap().is_empty() {
            tokio::task::yield_now().await;
        }
        cancel.cancel();
        assert!(feed.recv().await.is_none());
    })
    .await
    .unwrap();
}

const FLUX_GROUP: &str =
    r#"{"groups":[{"name":"source.toolkit.fluxcd.io","preferredVersion":{"version":"v1"}}]}"#;

#[tokio::test]
async fn flux_summary_preserves_completed_siblings_at_deadline() {
    let (cluster, trace) = routed_server(false, |path| Some(match path.split('?').next().unwrap() {
        "/api/v1" => (200, CORE),
        "/apis" => (200, FLUX_GROUP),
        "/apis/source.toolkit.fluxcd.io/v1" => (200, r#"{"resources":[
            {"name":"buckets","kind":"Bucket","namespaced":true,"verbs":["list"]},
            {"name":"gitrepositories","kind":"GitRepository","namespaced":true,"verbs":["list"]}]}"#),
        "/apis/source.toolkit.fluxcd.io/v1/buckets" => (0, ""),
        "/apis/source.toolkit.fluxcd.io/v1/gitrepositories" => (200, r#"{"items":[{"metadata":{"namespace":"app","name":"git","uid":"git"}}]}"#),
        _ => (404, "{}"),
    })).await;
    let mut feed = cluster.flux(7, None, CancellationToken::new());
    timeout(Duration::from_secs(2), async {
        while trace.lock().unwrap().len() < 5 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(25)).await;
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(20)).await;
    let Payload::Flux { snapshot } = next(&mut feed).await.unwrap() else {
        panic!()
    };
    assert_eq!(snapshot.nodes[0].row.uid, "git");
    assert_eq!(snapshot.issues.len(), 1);
    assert_eq!(snapshot.issues[0].label, "Bucket");
    assert_eq!(snapshot.issues[0].reason, "timeout");
}

#[tokio::test]
async fn flux_summary_reports_failed_group_discovery_even_when_cached() {
    for cached in [false, true] {
        let (cluster, _) = server(vec![(200, CORE), (200, FLUX_GROUP), (403, "private")]).await;
        if cached {
            cluster.kinds().await.unwrap();
        }
        let mut feed = cluster.flux(7, None, CancellationToken::new());
        let Payload::Flux { snapshot } = next(&mut feed).await.unwrap() else {
            panic!()
        };
        assert_eq!(snapshot.issues.len(), 1);
        assert_eq!(snapshot.issues[0].label, "source.toolkit.fluxcd.io");
        assert_eq!(snapshot.issues[0].reason, "forbidden");
    }
}

#[tokio::test]
async fn flux_summary_caps_cold_discovery_without_changing_normal_discovery() {
    const GROUPS: &str = r#"{"groups":[
        {"name":"one","preferredVersion":{"version":"v1"}},
        {"name":"two","preferredVersion":{"version":"v1"}},
        {"name":"three","preferredVersion":{"version":"v1"}},
        {"name":"four","preferredVersion":{"version":"v1"}},
        {"name":"five","preferredVersion":{"version":"v1"}},
        {"name":"six","preferredVersion":{"version":"v1"}}]}"#;
    for (flux, limit) in [(true, 4), (false, 6)] {
        let (cluster, trace) = routed_server(false, |path| {
            Some(match path {
                "/api/v1" => (200, CORE),
                "/apis" => (200, GROUPS),
                _ => (0, ""),
            })
        })
        .await;
        let pending = tokio::spawn(async move {
            if flux {
                let mut feed = cluster.flux(7, None, CancellationToken::new());
                let _ = feed.recv().await;
            } else {
                let _ = cluster.kinds().await;
            }
        });
        let count = || {
            trace
                .lock()
                .unwrap()
                .iter()
                .filter(|r| r.path.starts_with("/apis/"))
                .count()
        };
        timeout(Duration::from_secs(2), async {
            while count() < limit {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(count(), limit);
        pending.abort();
    }
}

async fn branch_server() -> (Cluster, Trace) {
    routed_server(false, |path| Some(match path.split('?').next().unwrap(){
        "/api/v1" => (200,r#"{"resources":[
            {"name":"configmaps","kind":"ConfigMap","namespaced":true,"verbs":["list"]},
            {"name":"pods","kind":"Pod","namespaced":true,"verbs":["list"]},
            {"name":"services","kind":"Service","namespaced":true,"verbs":["list"]},
            {"name":"nodes","kind":"Node","namespaced":false,"verbs":["list"]},
            {"name":"secrets","kind":"Secret","namespaced":true,"verbs":["list"]}]}"#),
        "/apis" => (200,r#"{"groups":[
            {"name":"networking.k8s.io","preferredVersion":{"version":"v1"}},
            {"name":"apps","preferredVersion":{"version":"v1"}},
            {"name":"batch","preferredVersion":{"version":"v1"}},
            {"name":"kustomize.toolkit.fluxcd.io","preferredVersion":{"version":"v1"}},
            {"name":"helm.toolkit.fluxcd.io","preferredVersion":{"version":"v2"}}]}"#),
        "/apis/networking.k8s.io/v1" => (200,r#"{"resources":[{"name":"ingresses","kind":"Ingress","namespaced":true,"verbs":["list"]}]}"#),
        "/apis/helm.toolkit.fluxcd.io/v2/namespaces/app/helmreleases/expand" |
        "/apis/kustomize.toolkit.fluxcd.io/v1/namespaces/app/kustomizations/expand" => (200,r#"{
            "metadata":{"namespace":"app","uid":"current","name":"expand"},
            "status":{"inventory":{"entries":[
                {"id":"shop_web_apps_Deployment"},{"id":"shop_api__Service"},{"id":"shop_empty__Service"},
                {"id":"shop_good__Pod"},{"id":"shop_v2__ConfigMap"},{"id":"shop_denied__ConfigMap"},
                {"id":"shop_ing_networking.k8s.io_Ingress"},{"id":"shop_peer__ConfigMap"}]}}}"#),
        "/apis/apps/v1/namespaces/shop/deployments/web" => (200,r#"{
            "metadata":{"namespace":"shop","uid":"d","name":"web"},
            "spec":{"template":{"spec":{"volumes":[{"configMap":{"name":"v2"}},{"configMap":{"name":"denied"}}]}}}}"#),
        "/apis/apps/v1/namespaces/shop/replicasets" => (200,r#"{"items":[
            {"metadata":{"namespace":"shop","uid":"old","name":"old","ownerReferences":[{"controller":true,"uid":"d"}]},
             "spec":{"template":{"spec":{"volumes":[{"configMap":{"name":"v1"}}]}}}},
            {"metadata":{"namespace":"shop","uid":"gone","name":"gone","ownerReferences":[{"controller":true,"uid":"previous"}]}}]}"#),
        "/api/v1/namespaces/shop/pods" => (200,r#"{"items":[
            {"metadata":{"namespace":"shop","uid":"good","name":"good","labels":{"app":"web","tier":"api"},"ownerReferences":[{"controller":true,"uid":"old"}]}},
            {"metadata":{"namespace":"shop","uid":"bad","name":"bad","labels":{"app":"web","tier":"api"},"ownerReferences":[{"controller":true,"uid":"old"}]},
             "spec":{"volumes":[{"configMap":{"name":"v1"}}]},"status":{"containerStatuses":[{"state":{"waiting":{"reason":"CrashLoopBackOff"}}}]}},
            {"metadata":{"namespace":"shop","uid":"partial","name":"partial","labels":{"app":"web"}}},
            {"metadata":{"namespace":"shop","uid":"other","name":"other","labels":{"tier":"api"}}},
            {"metadata":{"namespace":"wrong","uid":"outside","name":"outside","labels":{"app":"web","tier":"api"}}},
            {"metadata":{"namespace":"shop","uid":"external","name":"external","labels":{"app":"web","tier":"api"}},
             "spec":{"volumes":[{"configMap":{"name":"deep"}}]}}]}"#),
        "/api/v1/namespaces/shop/pods/good" => (200,r#"{"metadata":{"namespace":"shop","uid":"good","name":"good","labels":{"app":"web","tier":"api"},"ownerReferences":[{"controller":true,"uid":"old"}]},
            "spec":{"volumes":[{"configMap":{"name":"denied"}},{"configMap":{"name":"v2"}}]}}"#),
        "/api/v1/namespaces/shop/services/api" => (200,r#"{"metadata":{"namespace":"shop","uid":"s","name":"api"},"spec":{"selector":{"app":"web","tier":"api"}}}"#),
        "/api/v1/namespaces/shop/services/empty" => (200,r#"{"metadata":{"namespace":"shop","uid":"e","name":"empty"},"spec":{"selector":{}}}"#),
        "/apis/networking.k8s.io/v1/namespaces/shop/ingresses/ing" => (200,r#"{"metadata":{"namespace":"shop","uid":"i","name":"ing"},"spec":{"defaultBackend":{"service":{"name":"api"}}}}"#),
        "/api/v1/namespaces/shop/configmaps/v2" => (200,r#"{"metadata":{"namespace":"shop","uid":"v2","name":"v2","ownerReferences":[{"controller":true,"uid":"peer"}]}}"#),
        "/api/v1/namespaces/shop/configmaps/peer" => (200,r#"{"metadata":{"namespace":"shop","uid":"peer","name":"peer","ownerReferences":[{"controller":true,"uid":"v2"}]}}"#),
        "/api/v1/namespaces/shop/configmaps/v1" => (200,r#"{"metadata":{"namespace":"shop","uid":"v1","name":"v1"}}"#),
        "/api/v1/namespaces/shop/configmaps/denied" => (403,""),
        p if p.ends_with("/partial-pods") => (200,r#"{"metadata":{"namespace":"app","uid":"current","name":"partial-pods"},"status":{"inventory":{"entries":[{"id":"restricted_api__Service"},{"id":"restricted_known__Pod"},{"id":"shop_good__Pod"}]}}}"#),
        "/api/v1/namespaces/restricted/services/api" => (200,r#"{"metadata":{"namespace":"restricted","uid":"s","name":"api"},"spec":{"selector":{"app":"web"}}}"#),
        "/api/v1/namespaces/restricted/pods/known" => (200,r#"{"metadata":{"namespace":"restricted","uid":"known","name":"known","labels":{"app":"web"}}}"#),
        "/api/v1/namespaces/restricted/pods" => (403,""),
        p if p.ends_with("/recovered") => (200,r#"{"metadata":{"namespace":"app","uid":"current","name":"recovered"},"status":{"inventory":{"entries":[{"id":"shop_api__Service"},{"id":"shop_external__Pod"}]}}}"#),
        "/api/v1/namespaces/shop/pods/external" => (403,""),
        "/api/v1/namespaces/shop/configmaps/deep" => (200,r#"{"metadata":{"namespace":"shop","uid":"deep","name":"deep"}}"#),
        p if p.ends_with("/stall") => (200,r#"{"metadata":{"namespace":"app","uid":"current","name":"stall"},"status":{"inventory":{"entries":[{"id":"stall_api__Service"},{"id":"stall_peer__Service"}]}}}"#),
        "/api/v1/namespaces/stall/services/api" => (200,r#"{"metadata":{"namespace":"stall","uid":"s","name":"api"},"spec":{"selector":{"app":"web"}}}"#),
        "/api/v1/namespaces/stall/services/peer" => (200,r#"{"metadata":{"namespace":"stall","uid":"peer","name":"peer"},"spec":{"selector":{"app":"web"}}}"#),
        "/api/v1/namespaces/stall/pods" if path.contains("continue=") => (0,""),
        "/api/v1/namespaces/stall/pods" => (200,r#"{"metadata":{"continue":"next"},"items":[{"metadata":{"namespace":"stall","uid":"p","name":"p","labels":{"app":"web"}}}]}"#),
        p if p.ends_with("/loop") => (200,r#"{"metadata":{"namespace":"app","uid":"current","name":"loop"},"status":{"inventory":{"entries":[{"id":"loop_api__Service"},{"id":"loop_api_apps_DaemonSet"},{"id":"loop_known__Pod"}]}}}"#),
        "/api/v1/namespaces/loop/pods/known" => (200,r#"{"metadata":{"namespace":"loop","uid":"known","name":"known","labels":{"app":"web"}}}"#),
        "/api/v1/namespaces/loop/services/api" => (200,r#"{"metadata":{"namespace":"loop","uid":"s","name":"api"},"spec":{"selector":{"app":"web"}}}"#),
        "/apis/apps/v1/namespaces/loop/daemonsets/api" => (200,r#"{"metadata":{"namespace":"loop","uid":"d","name":"api"}}"#),
        "/api/v1/namespaces/loop/pods" => (200,r#"{"metadata":{"continue":"same"},"items":[{"metadata":{"namespace":"loop","uid":"p","name":"p","labels":{"app":"web"},"ownerReferences":[{"controller":true,"uid":"d"}]}}]}"#),
        "/apis/apps/v1" => (200,r#"{"resources":[
            {"name":"deployments","kind":"Deployment","namespaced":true,"verbs":["list"]},
            {"name":"statefulsets","kind":"StatefulSet","namespaced":true,"verbs":["list"]},
            {"name":"daemonsets","kind":"DaemonSet","namespaced":true,"verbs":["list"]},
            {"name":"replicasets","kind":"ReplicaSet","namespaced":true,"verbs":["list"]}]}"#),
        "/apis/batch/v1" => (200,r#"{"resources":[
            {"name":"jobs","kind":"Job","namespaced":true,"verbs":["list"]},
            {"name":"cronjobs","kind":"CronJob","namespaced":true,"verbs":["list"]}]}"#),
        "/apis/kustomize.toolkit.fluxcd.io/v1" => (200,r#"{"resources":[{"name":"kustomizations","kind":"Kustomization","namespaced":true,"verbs":["list"]}]}"#),
        "/apis/helm.toolkit.fluxcd.io/v2" => (200,r#"{"resources":[{"name":"helmreleases","kind":"HelmRelease","namespaced":true,"verbs":["list"]}]}"#),
        "/apis/kustomize.toolkit.fluxcd.io/v1/namespaces/app/kustomizations/root" |
        "/apis/helm.toolkit.fluxcd.io/v2/namespaces/app/helmreleases/root" => (200,r#"{"metadata":{"namespace":"app","uid":"current","name":"root"},"status":{"inventory":{"entries":[
            {"id":"app_deploy_apps_Deployment","v":"v1beta1"},{"id":"app_service__Service"},{"id":"app_service__Service"},
            {"id":"app_private__Secret"},{"id":"app_missing__Service"},{"id":"app_denied__Service"},
            {"id":"app_bad__Service"},{"id":"app_nouid__Service"},{"id":"app_node__Node"},{"id":"_wrong__Service"},{"id":"malformed"}]}}}"#),
        "/apis/kustomize.toolkit.fluxcd.io/v1/namespaces/app/kustomizations/graph" => (200,r#"{
            "metadata":{"namespace":"app","uid":"current","name":"graph"},
            "status":{"conditions":[{"type":"Ready","status":"True"}],"inventory":{"entries":[
                {"id":"app_graph_kustomize.toolkit.fluxcd.io_Kustomization"},
                {"id":"app_nested_kustomize.toolkit.fluxcd.io_Kustomization"},
                {"id":"_node__Node"},{"id":"_node__Node"},{"id":"app_private__Secret"},
                {"id":"app_denied__Service"},{"id":"app_bad__Service"},{"id":"malformed"},{}]}}}"#),
        "/apis/kustomize.toolkit.fluxcd.io/v1/namespaces/app/kustomizations/nested" => (200,r#"{
            "metadata":{"namespace":"app","uid":"nested","name":"nested"},
            "spec":{"value":"private-value"},"status":{"inventory":{"entries":[{"id":"app_deep__Service"}]}}}"#),
        "/apis/apps/v1/namespaces/app/deployments/deploy" => (200,r#"{"metadata":{"name":"deploy","uid":"d","namespace":"app"}}"#),
        "/api/v1/namespaces/app/services/service" => (200,r#"{"metadata":{"name":"service","uid":"s","namespace":"app"}}"#),
        "/api/v1/namespaces/app/services/denied" => (403,"private"),
        "/api/v1/namespaces/app/services/bad" => (200,r#"{"metadata":{"name":"bad","uid":"b","namespace":"wrong"}}"#),
        "/api/v1/namespaces/app/services/nouid" => (200,r#"{"metadata":{"name":"nouid","namespace":"app"}}"#),
        "/api/v1/nodes/node" => (200,r#"{"metadata":{"name":"node","uid":"n","generation":2},"status":{"conditions":[{"type":"Ready","status":"True","observedGeneration":1}]}}"#),
        "/api/v1/namespaces/app/services/slow" => (0,""),
        p if p.ends_with("/cluster") => (200,r#"{"metadata":{"namespace":"app","uid":"current","name":"cluster"},"status":{"inventory":{"entries":[{"id":"_node__Node"},{"id":"app_slow__Service"}]}}}"#),
        p if p.ends_with("/absent") => (200,r#"{"metadata":{"namespace":"app","uid":"current","name":"absent"}}"#),
        p if p.ends_with("/empty") => (200,r#"{"metadata":{"namespace":"app","uid":"current","name":"empty"},"status":{"inventory":{"entries":[]}}}"#),
        p if p.ends_with("/remote") => (200,r#"{"metadata":{"namespace":"app","uid":"current","name":"remote"},"spec":{"kubeConfig":{}},"status":{"inventory":{"entries":[{"id":"app_remote__Service"}]}}}"#),
        p if p.ends_with("/root") => (200,r#"{"metadata":{"namespace":"app","uid":"current","name":"root"}}"#),
        "/api/v1/namespaces/app/pods" | "/apis/apps/v1/namespaces/app/replicasets" | "/apis/batch/v1/namespaces/app/jobs" => (200,r#"{"items":[
            {"metadata":{"namespace":"app","name":"missing-uid"}},
            {"metadata":{"namespace":"other","name":"foreign","uid":"foreign","ownerReferences":[{"uid":"current","controller":true}]}},
            {"metadata":{"namespace":"app","name":"pod-a","uid":"a","ownerReferences":[{"name":"root","uid":"current","controller":true}]}},
            {"metadata":{"namespace":"app","name":"old","uid":"b","ownerReferences":[{"name":"root","uid":"previous","controller":true}]}},
            {"metadata":{"namespace":"app","name":"other","uid":"c","ownerReferences":[{"uid":"current","controller":false}]}}]}"#),
        _ => (404,"missing"),
    })).await
}

async fn branch_object(cluster: &Cluster, kind: &str, name: &str, uid: &str) -> ObjectRef {
    let resource = cluster
        .kinds()
        .await
        .unwrap()
        .into_iter()
        .find(|k| k.kind == kind)
        .unwrap()
        .id;
    ObjectRef {
        view: view(resource),
        name: name.into(),
        namespace: Some("app".into()),
        uid: uid.into(),
    }
}

async fn branch_feed(cluster: &Cluster, kind: &str, name: &str, uid: &str) -> Feed {
    cluster.flux(
        7,
        Some(branch_object(cluster, kind, name, uid).await),
        CancellationToken::new(),
    )
}

#[tokio::test]
async fn flux_graph_inventory_preserves_siblings_and_omits_secrets_and_nested_reads() {
    let (cluster, trace) = branch_server().await;
    let root = branch_object(&cluster, "Kustomization", "graph", "current").await;
    let snapshot = cluster.flux_graph_snapshot(&root).await.unwrap();
    assert_eq!(snapshot.root.row.status, "Ready");
    assert_eq!(snapshot.nodes.len(), 2);
    assert!(snapshot
        .nodes
        .iter()
        .all(|n| n.scope == GraphScope::Applied));
    assert!(snapshot.nodes.iter().any(|n| n.node.row.uid == "nested"));
    assert!(snapshot
        .nodes
        .iter()
        .any(|n| n.node.row.uid == "n" && n.node.row.namespace.is_none()));
    assert!(snapshot.edges.is_empty());
    assert!(!snapshot.truncated);
    assert_eq!(snapshot.issues.len(), 5);
    for (label, reason) in [
        ("app_private__Secret", "secretOmitted"),
        ("app_denied__Service", "forbidden"),
        ("app_bad__Service", "invalidResponse"),
        ("malformed", "invalidResponse"),
        ("Inventory", "invalidResponse"),
    ] {
        assert!(snapshot
            .issues
            .iter()
            .any(|i| i.parent.as_deref() == Some("current")
                && i.label == label
                && i.reason == reason));
    }
    let wire = serde_json::to_string(&snapshot).unwrap();
    assert!(!wire.contains("private-value"));
    let trace = trace.lock().unwrap();
    let count = |s: &str| trace.iter().filter(|r| r.path.contains(s)).count();
    assert_eq!(count("/secrets"), 0);
    assert_eq!(count("/services/deep"), 0);
    assert_eq!(count("/nodes/node"), 1);
    assert_eq!(count("/kustomizations/graph"), 1);
}

#[tokio::test]
async fn flux_graph_inventory_checks_identity_and_distinguishes_empty_from_unavailable() {
    let (cluster, trace) = branch_server().await;
    for (name, reason) in [
        ("absent", Some("unavailable")),
        ("empty", None),
        ("remote", Some("remote")),
    ] {
        let root = branch_object(&cluster, "Kustomization", name, "current").await;
        let snapshot = cluster.flux_graph_snapshot(&root).await.unwrap();
        assert!(snapshot.nodes.is_empty());
        assert_eq!(snapshot.issues.first().map(|i| i.reason.as_str()), reason);
    }
    let wrong = branch_object(&cluster, "Deployment", "root", "current").await;
    assert!(cluster.flux_graph_snapshot(&wrong).await.is_err());
    let replaced = branch_object(&cluster, "Kustomization", "root", "old").await;
    assert_eq!(
        cluster
            .flux_graph_snapshot(&replaced)
            .await
            .unwrap_err()
            .code,
        "notFound"
    );
    assert!(!trace
        .lock()
        .unwrap()
        .iter()
        .any(|r| r.path.contains("/services/")));
}

#[tokio::test]
async fn flux_graph_helmrelease_resolves_inventory_and_pod_descendants() {
    let (cluster, _) = branch_server().await;
    let root = branch_object(&cluster, "HelmRelease", "expand", "current").await;
    let graph = cluster.flux_graph_snapshot(&root).await.unwrap();
    assert_eq!(graph.root.resource, root.view.resource);
    assert!(graph
        .nodes
        .iter()
        .any(|n| n.node.row.uid == "bad" && n.scope == GraphScope::Descendant));
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == "old" && e.to == "bad" && e.relation == GraphRelation::Owner));
    for (name, reason) in [("absent", "unavailable"), ("remote", "remote")] {
        let root = branch_object(&cluster, "HelmRelease", name, "current").await;
        let graph = cluster.flux_graph_snapshot(&root).await.unwrap();
        assert!(graph.nodes.is_empty());
        assert_eq!(graph.issues[0].reason, reason);
    }
}

#[tokio::test]
async fn flux_graph_expand_links_rollout_and_only_complete_selector_matches() {
    use GraphRelation::*;
    let (cluster, trace) = branch_server().await;
    let root = branch_object(&cluster, "Kustomization", "expand", "current").await;
    let graph = cluster.flux_graph_snapshot(&root).await.unwrap();
    let edges: Vec<_> = graph
        .edges
        .iter()
        .map(|e| (e.from.as_str(), e.to.as_str(), e.relation))
        .collect();
    assert_eq!(
        edges,
        [
            ("d", "old", Owner),
            ("d", "v2", Reads),
            ("good", "v2", Reads),
            ("i", "s", RoutesTo),
            ("old", "bad", Owner),
            ("old", "good", Owner),
            ("old", "v1", Reads),
            ("peer", "v2", Owner),
            ("s", "bad", Selects),
            ("s", "external", Selects),
            ("s", "good", Selects),
            ("v2", "peer", Owner)
        ]
    );
    assert_eq!(graph.nodes.len(), 11);
    let node = |uid: &str| graph.nodes.iter().find(|n| n.node.row.uid == uid).unwrap();
    assert_eq!(node("good").scope, GraphScope::Applied);
    assert_eq!(node("v2").scope, GraphScope::Applied);
    assert_eq!(node("bad").scope, GraphScope::Descendant);
    assert_eq!(node("bad").node.row.status, "CrashLoopBackOff");
    assert_eq!(node("external").scope, GraphScope::External);
    assert_eq!(node("v1").scope, GraphScope::External);
    for origin in ["current", "d", "good"] {
        assert!(graph
            .issues
            .iter()
            .any(|i| i.parent.as_deref() == Some(origin)
                && i.reason == "forbidden"
                && i.label.contains("denied")));
    }
    let trace = trace.lock().unwrap();
    let count = |path: &str| {
        trace
            .iter()
            .filter(|r| r.path.split('?').next().unwrap().ends_with(path))
            .count()
    };
    for suffix in [
        "/pods",
        "/configmaps/denied",
        "/configmaps/v2",
        "/services/api",
    ] {
        assert_eq!(count(suffix), 1, "{suffix}");
    }
    assert_eq!(count("/configmaps/deep"), 0);
}

#[tokio::test]
async fn flux_graph_selects_known_local_pods_when_list_denied() {
    let (cluster, _) = branch_server().await;
    let root = branch_object(&cluster, "Kustomization", "partial-pods", "current").await;
    let graph = cluster.flux_graph_snapshot(&root).await.unwrap();
    assert!(graph
        .issues
        .iter()
        .any(|issue| issue.parent.as_deref() == Some("s") && issue.reason == "forbidden"));
    let selected: Vec<_> = graph
        .edges
        .iter()
        .filter(|e| e.relation == GraphRelation::Selects)
        .map(|e| (e.from.as_str(), e.to.as_str()))
        .collect();
    assert_eq!(selected, [("s", "known")]);
}

#[tokio::test]
async fn flux_graph_recovers_applied_pod_and_its_references_from_list() {
    let (cluster, _) = branch_server().await;
    let root = branch_object(&cluster, "Kustomization", "recovered", "current").await;
    let graph = cluster.flux_graph_snapshot(&root).await.unwrap();
    let pod = graph
        .nodes
        .iter()
        .find(|n| n.node.row.uid == "external")
        .unwrap();
    assert_eq!(pod.scope, GraphScope::Applied);
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == "s" && e.to == "external" && e.relation == GraphRelation::Selects));
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == "external" && e.to == "deep" && e.relation == GraphRelation::Reads));
}

#[tokio::test]
async fn flux_graph_expand_keeps_partial_pages_and_reports_shared_cursor_failure() {
    let (cluster, trace) = branch_server().await;
    let root = branch_object(&cluster, "Kustomization", "loop", "current").await;
    let graph = cluster.flux_graph_snapshot(&root).await.unwrap();
    assert!(graph.truncated);
    assert_eq!(graph.edges.len(), 3);
    assert!(graph
        .edges
        .iter()
        .any(|e| e.from == "s" && e.to == "known" && e.relation == GraphRelation::Selects));
    for origin in ["s", "d"] {
        assert!(graph
            .issues
            .iter()
            .any(|i| i.parent.as_deref() == Some(origin)
                && i.label == "Pod"
                && i.reason == "incomplete"));
    }
    assert_eq!(
        trace
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.path.split('?').next().unwrap().ends_with("/loop/pods"))
            .count(),
        2
    );
}

#[tokio::test]
async fn flux_graph_transport_cancels_pending_continuation() {
    let (cluster, trace) = branch_server().await;
    let root = branch_object(&cluster, "Kustomization", "stall", "current").await;
    let cancel = CancellationToken::new();
    let mut feed = cluster.flux_graph(root, cancel.clone());
    timeout(Duration::from_secs(2), async {
        while !trace
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.path.contains("continue="))
        {
            tokio::task::yield_now().await;
        }
        cancel.cancel();
        assert!(feed.recv().await.is_none());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn flux_graph_expand_deadline_retains_completed_pages() {
    let (cluster, trace) = branch_server().await;
    let root = branch_object(&cluster, "Kustomization", "stall", "current").await;
    let task = tokio::spawn(async move { cluster.flux_graph_snapshot(&root).await.unwrap() });
    timeout(Duration::from_secs(2), async {
        while !trace
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.path.contains("continue="))
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(25)).await;
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(20)).await;
    let graph = task.await.unwrap();
    assert!(graph.truncated);
    for origin in ["s", "peer"] {
        assert!(graph
            .issues
            .iter()
            .any(|i| i.parent.as_deref() == Some(origin) && i.reason == "timeout"));
        assert!(graph.edges.iter().any(|e| e.from == origin && e.to == "p"));
    }
}

async fn branch_snapshot(cluster: &Cluster, kind: &str, name: &str) -> FluxSnapshot {
    let mut feed = branch_feed(cluster, kind, name, "current").await;
    let Payload::Flux { snapshot } = next(&mut feed).await.unwrap() else {
        panic!()
    };
    snapshot
}

#[tokio::test]
async fn flux_branch_validates_both_inventories_and_keeps_successes() {
    for kind in ["Kustomization", "HelmRelease"] {
        let (cluster, trace) = branch_server().await;
        let snapshot = branch_snapshot(&cluster, kind, "root").await;
        let inventory_children = snapshot
            .nodes
            .iter()
            .map(|n| n.row.name.as_str())
            .collect::<Vec<_>>();
        assert_eq!(inventory_children, ["deploy", "service"]);
        assert!(snapshot.nodes[0].expandable);
        assert_eq!(snapshot.nodes[1].row.status, "Unknown");
        assert_eq!(snapshot.edges.len(), 2);
        assert!(snapshot
            .edges
            .iter()
            .all(|e| e.from == "current" && e.relation == FluxRelation::Inventory));
        assert_eq!(snapshot.issues.len(), 8);
        for code in ["notFound", "forbidden", "invalidResponse"] {
            assert!(snapshot
                .issues
                .iter()
                .any(|i| i.reason == code && i.parent.as_deref() == Some("current")));
        }
        assert_eq!(
            branch_snapshot(&cluster, kind, "absent").await.issues[0].reason,
            "unavailable"
        );
        let remote = branch_snapshot(&cluster, kind, "remote").await;
        assert_eq!(remote.issues[0].reason, "remote");
        assert!(branch_snapshot(&cluster, kind, "empty")
            .await
            .issues
            .is_empty());
        let trace = trace.lock().unwrap();
        let count = |s: &str| trace.iter().filter(|r| r.path.contains(s)).count();
        let secret_reads = count("/secrets");
        let remote_reads = count("/services/remote");
        let wrong_namespace_reads = count("/app/nodes") + count("/v1/services");
        assert_eq!(secret_reads + remote_reads + wrong_namespace_reads, 0);
        assert_eq!(count("/services/service"), 1);
    }
}

#[tokio::test]
async fn flux_branch_checks_controller_uid_for_each_workload() {
    for (kind, child) in [
        ("Deployment", "/replicasets"),
        ("CronJob", "/jobs"),
        ("ReplicaSet", "/pods"),
        ("DaemonSet", "/pods"),
        ("StatefulSet", "/pods"),
        ("Job", "/pods"),
    ] {
        let (cluster, trace) = branch_server().await;
        let snapshot = branch_snapshot(&cluster, kind, "root").await;
        let owned_pods = snapshot
            .nodes
            .iter()
            .map(|n| n.row.name.as_str())
            .collect::<Vec<_>>();
        assert_eq!(owned_pods, ["pod-a"]);
        assert_eq!(snapshot.issues.len(), 2);
        assert!(snapshot
            .issues
            .iter()
            .all(|issue| issue.parent.as_deref() == Some("current")
                && issue.reason == "invalidResponse"));
        assert_eq!(snapshot.edges[0].relation, FluxRelation::Owner);
        assert_eq!(snapshot.nodes[0].expandable, child != "/pods");
        assert!(trace
            .lock()
            .unwrap()
            .last()
            .unwrap()
            .path
            .contains(&format!("/namespaces/app{child}?")));
        let before_replacement = trace.lock().unwrap().len();
        let replaced_parent =
            next(&mut branch_feed(&cluster, kind, "root", "previous").await).await;
        assert!(replaced_parent.is_err());
        assert_eq!(trace.lock().unwrap().len(), before_replacement + 1);
    }
}

#[tokio::test]
async fn flux_branch_keeps_cluster_scoped_sibling_when_another_times_out() {
    let (cluster, trace) = branch_server().await;
    let mut feed = branch_feed(&cluster, "HelmRelease", "cluster", "current").await;
    timeout(Duration::from_secs(2), async {
        while !trace
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.path.ends_with("/services/slow"))
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(25)).await;
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(20)).await;
    let Payload::Flux { snapshot } = next(&mut feed).await.unwrap() else {
        panic!()
    };
    assert_eq!(snapshot.nodes[0].row.uid, "n");
    assert_eq!(snapshot.nodes[0].row.status, "Unknown");
    assert_eq!(snapshot.issues[0].reason, "timeout");
}
const ROUTE_GROUP: &str =
    r#"{"groups":[{"name":"gateway.networking.k8s.io","preferredVersion":{"version":"v1"}}]}"#;
const ROUTE_API: &str = r#"{"resources":[{"name":"httproutes","kind":"HTTPRoute","namespaced":true,"verbs":["list"]},{"name":"gateways","kind":"Gateway","namespaced":true,"verbs":["list"]}]}"#;
#[tokio::test]
async fn routes_partial() {
    let (cluster,trace)=routed_server(false,|path|Some(match path.split('?').next().unwrap(){
"/api/v1"=>(200,CORE),"/apis"=>(200,ROUTE_GROUP),"/apis/gateway.networking.k8s.io/v1"=>(200,ROUTE_API),
p if p.ends_with("/shop/httproutes")&&path.contains("continue=")=>(200,r#"{"items":[{"metadata":{"namespace":"shop","name":"b","uid":"b"},"spec":{"parentRefs":[{"namespace":"edge","name":"public"}],"rules":[{}]}}]}"#),
p if p.ends_with("/shop/httproutes")=>(200,r#"{"metadata":{"continue":"next"},"items":[{"metadata":{"namespace":"shop","name":"a","uid":"a"},"spec":{"parentRefs":[{"namespace":"edge","name":"public"}],"rules":[{}]}}]}"#),
p if p.ends_with("/shop/gateways")=>(200,r#"{"items":[]}"#),
p if p.ends_with("/edge/gateways/public")=>(403,"private"),
_=>panic!("unexpected {path}")
})).await;
    let mut feed = cluster.routes(7, vec!["shop".into()], CancellationToken::new());
    let Payload::Routes { snapshot } = next(&mut feed).await.unwrap() else {
        panic!()
    };
    assert_eq!(snapshot.sources.len(), 2);
    assert_eq!(snapshot.issues.len(), 1);
    assert_eq!(
        trace
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.path.contains("gateways/public"))
            .count(),
        1
    );
}
#[tokio::test]
async fn routes_scope() {
    for size in [8, 9] {
        let (cluster, trace) = routed_server(false, |path| {
            Some(match path.split('?').next().unwrap() {
                "/api/v1" => (200, CORE),
                "/apis" => (200, ROUTE_GROUP),
                "/apis/gateway.networking.k8s.io/v1" => (200, ROUTE_API),
                _ => (200, r#"{"items":[]}"#),
            })
        })
        .await;
        let mut feed = cluster.routes(
            7,
            (0..size).map(|i| format!("ns{i}")).collect(),
            CancellationToken::new(),
        );
        let Payload::Routes { snapshot } = next(&mut feed).await.unwrap() else {
            panic!()
        };
        assert_eq!(snapshot.match_limit, 64000);
        assert_eq!(
            trace
                .lock()
                .unwrap()
                .iter()
                .filter(|r| r.path.contains("/httproutes"))
                .count(),
            if size == 8 { 8 } else { 1 }
        );
    }
}
#[tokio::test]
async fn routes_cancels_pending_discovery() {
    let (cluster, trace) = server(vec![(0, "")]).await;
    let cancel = CancellationToken::new();
    let mut feed = cluster.routes(7, vec![], cancel.clone());
    timeout(Duration::from_secs(2), async {
        while trace.lock().unwrap().is_empty() {
            tokio::task::yield_now().await;
        }
        cancel.cancel();
        assert!(feed.recv().await.is_none());
    })
    .await
    .unwrap();
}
#[tokio::test]
async fn routes_truncated() {
    let hosts = (0..257)
        .map(|i| format!("{i}.example.com"))
        .collect::<Vec<_>>();
    let matches = vec![json!({}); 250];
    let body:&'static str=Box::leak(json!({"items":[{},{"metadata":{"namespace":"other","name":"ignore","uid":"ignore"},"spec":{"rules":[{}]}},{"metadata":{"namespace":"ns1","name":"orders","uid":"uid"},"spec":{"hostnames":hosts,"rules":[{"matches":matches}]}}]}).to_string().into_boxed_str());
    let (cluster, _) = routed_server(false, move |path| {
        Some(match path.split('?').next().unwrap() {
            "/api/v1" => (200, CORE),
            "/apis" => (200, ROUTE_GROUP),
            "/apis/gateway.networking.k8s.io/v1" => (200, ROUTE_API),
            p if p.ends_with("/httproutes") => (200, body),
            _ => (403, "denied"),
        })
    })
    .await;
    let mut feed = cluster.routes(
        7,
        (0..9).map(|i| format!("ns{i}")).collect(),
        CancellationToken::new(),
    );
    let Payload::Routes { snapshot } = next(&mut feed).await.unwrap() else {
        panic!()
    };
    assert!(snapshot.truncated);
    assert_eq!(snapshot.sources.len(), 1);
    assert_eq!(snapshot.issues.len(), 2);
}
#[tokio::test]
async fn routes_discovery_error() {
    let (cluster, _) = server(vec![(200, CORE), (403, "private")]).await;
    let mut feed = cluster.routes(7, vec![], CancellationToken::new());
    let Payload::Routes { snapshot } = next(&mut feed).await.unwrap() else {
        panic!()
    };
    assert!(cluster.route_discovery_incomplete());
    assert!(!snapshot.issues.is_empty());
}
#[tokio::test]
async fn routes_large_selection_keeps_external_gateway() {
    let (cluster,_)=routed_server(false,|path|Some(match path.split('?').next().unwrap(){
"/api/v1"=>(200,CORE),"/apis"=>(200,ROUTE_GROUP),"/apis/gateway.networking.k8s.io/v1"=>(200,ROUTE_API),
p if p.ends_with("/httproutes")=>(200,r#"{"items":[{"metadata":{"namespace":"ns1","name":"orders","uid":"uid"},"spec":{"parentRefs":[{"namespace":"edge","name":"public"}],"rules":[{}]}}]}"#),
p if p.ends_with("/gateways")=>(200,r#"{"items":[{"metadata":{"namespace":"edge","name":"public","uid":"edge"},"spec":{"listeners":[{"name":"web","port":443,"protocol":"HTTPS"}]}}]}"#),
_=>panic!("unexpected {path}")
})).await;
    let mut feed = cluster.routes(
        7,
        (0..9).map(|i| format!("ns{i}")).collect(),
        CancellationToken::new(),
    );
    let Payload::Routes { snapshot } = next(&mut feed).await.unwrap() else {
        panic!()
    };
    assert!(snapshot.issues.is_empty());
    assert!(snapshot.sources[0].parents[0].gateway_known);
}

async fn forward_object(cluster: &Cluster, kind: &str, name: &str, uid: &str) -> ObjectRef {
    let resource = cluster
        .kinds()
        .await
        .unwrap()
        .into_iter()
        .find(|k| k.kind == kind)
        .unwrap()
        .id;
    ObjectRef {
        view: view(resource),
        name: name.into(),
        namespace: Some("app".into()),
        uid: uid.into(),
    }
}

const FORWARD_CORE: &str = r#"{"resources":[
    {"name":"pods","kind":"Pod","namespaced":true,"verbs":["list"]},
    {"name":"services","kind":"Service","namespaced":true,"verbs":["list"]},
    {"name":"other","kind":"Pod","namespaced":true,"verbs":["list"]}
]}"#;

fn forward_service() -> Value {
    json!({"apiVersion":"v1","kind":"Service","metadata":{"name":"api","namespace":"app","uid":"svc"},
        "spec":{"selector":{"example.org/app":"api"},"ports":[
            {"port":80,"protocol":"UDP","targetPort":53},
            {"port":80,"targetPort":"web","nodePort":30080}]}})
}

fn forward_pod(name: &str, ready: bool) -> Value {
    json!({"apiVersion":"v1","kind":"Pod",
        "metadata":{"name":name,"namespace":"app","uid":name,"deletionTimestamp":null,"labels":{"example.org/app":"api"}},
        "spec":{"containers":[{"ports":[{"name":"web","containerPort":8080}]}]},
        "status":{"phase":"Running","conditions":[{"type":"Ready","status":if ready {"True"} else {"False"}}]}})
}

async fn forward_server(replies: Vec<Value>) -> (Cluster, Trace) {
    let mut replies = replies.into_iter();
    let mut pages = 0;
    routed_server(false, move |path| match path {
        "/api/v1" => Some((200, FORWARD_CORE.to_owned())),
        "/apis" => Some((200, r#"{"groups":[]}"#.to_owned())),
        p if p.contains("/pods?") && pages >= 2 => Some((
            200,
            json!({"items":[forward_pod("api-a",true),forward_pod("api-b",false)]}).to_string(),
        )),
        _ => replies.next().map(|value| {
            if path.contains("/pods?") {
                pages += 1;
            }
            match value.as_u64() {
                Some(status) => (status as u16, "private upstream error".to_owned()),
                None => (200, value.to_string()),
            }
        }),
    })
    .await
}

#[tokio::test]
async fn forward_target_pins_ready_pod() {
    let svc = forward_service();
    let pinned = forward_pod("api-b", false);
    let mut replies = vec![
        svc.clone(),
        json!({"metadata":{"continue":"x+y"},"items":[forward_pod("api-c",true),forward_pod("api-a",false)]}),
        json!({"items":[forward_pod("api-b",true)]}),
        svc.clone(),
        pinned.clone(),
    ];
    for (field, value) in [
        ("/metadata/uid", json!("new")),
        ("/metadata/labels", json!({})),
        ("/metadata/deletionTimestamp", json!("now")),
        ("/spec/containers/0/ports/0/containerPort", json!(9090)),
        ("/status/phase", json!("Failed")),
    ] {
        let mut changed = pinned.clone();
        *changed
            .pointer_mut(field)
            .unwrap_or_else(|| panic!("{field}")) = value;
        replies.extend([svc.clone(), changed]);
    }
    let mut remapped = svc.clone();
    remapped["spec"]["ports"][1]["targetPort"] = json!(9090);
    replies.extend([remapped, pinned, json!(503), json!(403)]);
    let (cluster, trace) = forward_server(replies).await;
    let object = forward_object(&cluster, "Service", "api", "svc").await;
    let target = cluster.resolve_forward(&object, 80).await.unwrap();
    assert_eq!((&*target.pod_name, target.pod_port), ("api-b", 8080));
    cluster.recheck_forward(&target).await.unwrap();
    for _ in 0..6 {
        assert!(
            !cluster
                .recheck_forward(&target)
                .await
                .unwrap_err()
                .retryable
        );
    }
    for retryable in [true, false] {
        let error = cluster.recheck_forward(&target).await.unwrap_err();
        assert_eq!(error.retryable, retryable);
        assert!(!error.message.contains("private"));
    }
    let trace = trace.lock().unwrap();
    let pods: Vec<_> = trace.iter().filter(|r| r.path.contains("/pods")).collect();
    assert!(pods[0]
        .path
        .contains("labelSelector=example.org%2Fapp%3Dapi"));
    assert!(pods[1].path.contains("continue=x%2By"));
    assert_eq!(pods.len(), 9);
    assert!(pods[2..]
        .iter()
        .all(|r| r.path == "/api/v1/namespaces/app/pods/api-b"));
}

#[tokio::test]
async fn forward_target_service_rules() {
    let pod = forward_pod("api-b", true);
    let list = json!({"items":[pod]});
    for (mapping, expected) in [
        (json!({"port":80}), 80),
        (json!({"port":80,"targetPort":9090}), 9090),
    ] {
        let mut svc = forward_service();
        svc["spec"]["ports"][1] = mapping;
        let (cluster, _) = forward_server(vec![svc, list.clone()]).await;
        let object = forward_object(&cluster, "Service", "api", "svc").await;
        assert_eq!(
            cluster.resolve_forward(&object, 80).await.unwrap().pod_port,
            expected
        );
    }
    let mut ambiguous = pod.clone();
    ambiguous["spec"]["containers"][0]["ports"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name":"web","containerPort":8081}));
    for (field, value, remote, items) in [
        ("type", json!("ExternalName"), 80, list.clone()),
        ("selector", json!({}), 80, list.clone()),
        (
            "ports",
            json!([{"port":80,"protocol":"UDP"}]),
            80,
            list.clone(),
        ),
        ("ports", json!([{"port":80},{"port":80}]), 80, list.clone()),
        ("type", json!("NodePort"), 30080, list),
        (
            "type",
            json!("ClusterIP"),
            80,
            json!({"items":[forward_pod("api-a",false)]}),
        ),
        ("type", json!("ClusterIP"), 80, json!({"items":[ambiguous]})),
    ] {
        let mut svc = forward_service();
        svc["spec"][field] = value;
        let (cluster, _) = forward_server(vec![svc, items]).await;
        let object = forward_object(&cluster, "Service", "api", "svc").await;
        assert!(
            !cluster
                .resolve_forward(&object, remote)
                .await
                .unwrap_err()
                .retryable
        );
    }
}

#[tokio::test]
async fn forward_target_direct_pod_and_scope() {
    let mut pod = forward_pod("api", false);
    pod["spec"]["initContainers"] = json!([{"ports":[{"containerPort":8081}]}]);
    pod["spec"]["ephemeralContainers"] = json!([{"ports":[{"containerPort":8082}]}]);
    let mut replacement = pod.clone();
    replacement["metadata"]["uid"] = json!("new");
    let (cluster, trace) = forward_server(vec![pod.clone(), pod.clone(), pod, replacement]).await;
    let object = forward_object(&cluster, "Pod", "api", "api").await;
    let mut bad = object.clone();
    bad.view.namespace = Some("other".into());
    assert!(cluster.resolve_forward(&bad, 8080).await.is_err());
    bad = object.clone();
    bad.view.resource = cluster
        .kinds()
        .await
        .unwrap()
        .into_iter()
        .find(|k| k.plural == "other")
        .unwrap()
        .id;
    assert!(cluster.resolve_forward(&bad, 8080).await.is_err());
    assert_eq!(trace.lock().unwrap().len(), 2);
    for port in 8080..=8082 {
        let target = cluster.resolve_forward(&object, port).await.unwrap();
        assert_eq!(target.pod_port, port);
        if port == 8082 {
            assert!(
                !cluster
                    .recheck_forward(&target)
                    .await
                    .unwrap_err()
                    .retryable
            );
        }
    }
}

#[tokio::test]
async fn oidc_renew_get_retries_only_once_and_never_on_forbidden() {
    for (status, expected, code) in [(401, 2, "unauthorized"), (403, 1, "forbidden")] {
        let (cluster, trace) =
            server(vec![(200, CORE), (403, ""), (status, ""), (status, "")]).await;
        let pods = cluster
            .kinds()
            .await
            .unwrap()
            .into_iter()
            .find(|k| k.kind == "Pod")
            .unwrap();
        let mut feed = cluster
            .watch(view(pods.id), CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(next(&mut feed).await.unwrap_err().code, code);
        let trace = trace.lock().unwrap();
        let trace = &trace[2..];
        assert_eq!(trace.len(), expected);
        assert_eq!(trace[0].bearer, "fake0");
        if expected == 2 {
            assert_eq!(trace[1].bearer, "fake1");
        }
    }
}
