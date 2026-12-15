use super::*;
use futures_util::{SinkExt, StreamExt};
use kubecmdr_core::{AccessToken, ConnectionId, Credential, Target, Trust, View};
use serde_json::json;
use std::sync::{Arc, Mutex};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    sync::Notify,
};
use tokio_rustls::{
    rustls::{pki_types::PrivatePkcs8KeyDer, ServerConfig},
    TlsAcceptor,
};
use tokio_tungstenite::{
    tungstenite::{handshake::derive_accept_key, protocol::Role, Message},
    WebSocketStream,
};

const POD_PATH: &str = "/api/v1/namespaces/work/pods/api-0";
const CORE: &str = include_str!("../../../../../fixtures/cluster/core.json");

struct Tokens(Arc<Trace>);

#[async_trait::async_trait]
impl Credential for Tokens {
    async fn token(&self) -> KResult<AccessToken> {
        Ok(AccessToken::new("fake0"))
    }

    async fn invalidate(&self, rejected: &AccessToken) {
        assert_eq!(rejected.expose(), "fake0");
        *self.0.invalidations.lock().unwrap() += 1;
    }
}

struct Request {
    method: String,
    path: String,
    headers: http::HeaderMap,
}

#[derive(Default)]
struct Trace {
    invalidations: Mutex<usize>,
    requests: Mutex<Vec<Request>>,
    frames: Mutex<Vec<Vec<u8>>>,
    post_check: Notify,
    resize: Notify,
    socket_closed: Notify,
}

#[derive(Clone, Copy)]
enum Exec {
    Echo,
    Idle,
    MissingSh,
    Reject(u16),
}

async fn fixture(
    before: Value,
    after: Option<Value>,
    exec: Exec,
) -> (Cluster, ObjectRef, Arc<Trace>) {
    fixture_with_auth(before, after, exec, false).await
}

async fn fixture_with_auth(
    before: Value,
    after: Option<Value>,
    exec: Exec,
    oidc: bool,
) -> (Cluster, ObjectRef, Arc<Trace>) {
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
    let trace = Arc::<Trace>::default();
    let mut target = Target::new(
        &format!("https://{}", listener.local_addr().unwrap()),
        Trust::CaPem(cert.cert.pem().into_bytes()),
        Auth::Credential(Arc::new(Tokens(trace.clone()))),
    )
    .unwrap();
    target.oidc = oidc;
    let capture = trace.clone();
    tokio::spawn(async move {
        let tls = TlsAcceptor::from(Arc::new(tls));
        let mut pod_gets = 0;
        while let Ok((socket, _)) = listener.accept().await {
            let Ok(stream) = tls.accept(socket).await else {
                continue;
            };
            let mut stream = BufReader::new(stream);
            let mut line = String::new();
            if stream.read_line(&mut line).await.unwrap() == 0 {
                continue;
            }
            let mut parts = line.split_whitespace();
            let method = parts.next().unwrap().to_owned();
            let path = parts.next().unwrap().to_owned();
            let mut headers = http::HeaderMap::new();
            loop {
                line.clear();
                if stream.read_line(&mut line).await.unwrap() == 0 || line == "\r\n" {
                    break;
                }
                let (name, value) = line.split_once(':').unwrap();
                headers.insert(
                    name.parse::<http::HeaderName>().unwrap(),
                    value.trim().parse::<http::HeaderValue>().unwrap(),
                );
            }
            let key = headers.get("sec-websocket-key").cloned();
            capture.requests.lock().unwrap().push(Request {
                method,
                path: path.clone(),
                headers,
            });
            let (status, body) = match path.as_str() {
                "/api/v1" => (200, CORE.to_owned()),
                "/apis" => (200, "{}".to_owned()),
                POD_PATH => {
                    pod_gets += 1;
                    if pod_gets == 1 {
                        (200, before.to_string())
                    } else {
                        match &after {
                            Some(after) => (200, after.to_string()),
                            None => {
                                stream.write_all(
                                    b"HTTP/1.1 200 Test\r\nContent-Length: 100\r\n\r\nprivate-marker",
                                ).await.unwrap();
                                capture.post_check.notify_one();
                                tokio::spawn(async move {
                                    let _ = stream.read_u8().await;
                                });
                                continue;
                            }
                        }
                    }
                }
                _ if path.starts_with(&format!("{POD_PATH}/exec?")) => {
                    if let Exec::Reject(status) = exec {
                        (status, "private-marker".to_owned())
                    } else {
                        let accept = derive_accept_key(key.unwrap().as_bytes());
                        stream.write_all(format!(
                            "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: {accept}\r\nSec-WebSocket-Protocol: v5.channel.k8s.io\r\n\r\n"
                        ).as_bytes()).await.unwrap();
                        let capture = capture.clone();
                        tokio::spawn(async move {
                            let mut socket =
                                WebSocketStream::from_raw_socket(stream, Role::Server, None).await;
                            if matches!(exec, Exec::MissingSh) {
                                let mut status = vec![3];
                                status.extend_from_slice(br#"{"status":"Failure","reason":"InternalError","message":"private-marker: /bin/sh: no such file or directory"}"#);
                                socket.send(Message::binary(status)).await.unwrap();
                            }
                            while let Some(Ok(message)) = socket.next().await {
                                if let Message::Binary(frame) = message {
                                    capture.frames.lock().unwrap().push(frame.to_vec());
                                    if frame[0] == 4 {
                                        capture.resize.notify_one();
                                    }
                                    if matches!(exec, Exec::Echo) && frame[0] == 0 {
                                        for frame in [
                                            b"\x01\x1b[".as_slice(),
                                            b"\x0131m\xf0\x9f",
                                            b"\x01\x8c\xb1",
                                            b"\x03{\"status\":\"Success\"}",
                                        ] {
                                            socket
                                                .send(Message::binary(frame.to_vec()))
                                                .await
                                                .unwrap();
                                        }
                                    }
                                }
                            }
                            capture.socket_closed.notify_one();
                        });
                        continue;
                    }
                }
                _ => panic!("unexpected request path {path}"),
            };
            stream.write_all(format!(
                "HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()
            ).as_bytes()).await.unwrap();
            stream.shutdown().await.unwrap();
        }
    });
    let cluster = Cluster::new(Arc::new(target)).unwrap();
    let kind = cluster
        .kinds()
        .await
        .unwrap()
        .into_iter()
        .find(|k| k.kind == "Pod")
        .unwrap();
    let object = ObjectRef {
        view: View {
            connection: ConnectionId::new(),
            resource: kind.id,
            namespace: Some("work".into()),
            generation: 1,
        },
        name: "api-0".into(),
        namespace: Some("work".into()),
        uid: "old-pod".into(),
    };
    (cluster, object, trace)
}

fn pod(spec_group: &str, status_group: &str) -> Value {
    json!({
        "apiVersion": "v1",
        "kind": "Pod",
        "metadata": {"name":"api-0", "namespace":"work", "uid":"old-pod"},
        "spec": {(spec_group): [{"name":"helper"}, {"name":"sidecar"}]},
        "status": {(status_group): [{"name":"sidecar", "containerID":"containerd://original", "state":{"running":{}}}]},
    })
}

fn app_pod() -> Value {
    pod("containers", "containerStatuses")
}

fn error<T>(result: KResult<T>) -> kubecmdr_core::AppError {
    let Some(error) = result.err() else {
        panic!("expected a shell error");
    };
    assert!(!error.message.contains("private-marker"));
    error
}

const TEST_TIMEOUT: Duration = Duration::from_secs(3);

#[tokio::test]
async fn shell_target_and_tty() {
    let pod = app_pod();
    let (cluster, object, trace) = fixture(pod.clone(), Some(pod), Exec::Echo).await;
    let mut shell = cluster
        .open_shell(&object, "sidecar", CancellationToken::new())
        .await
        .unwrap();
    {
        let requests = trace.requests.lock().unwrap();
        let [before, upgrade, after] = &requests[2..] else {
            panic!("expected two GETs bracketing one exec upgrade");
        };
        assert_eq!((&*before.path, &*after.path), (POD_PATH, POD_PATH));
        assert!(requests.iter().all(|request| request.method == "GET"));
        assert_eq!(upgrade.headers["authorization"], "Bearer fake0");
        assert_eq!(upgrade.headers["upgrade"], "websocket");
        let (path, query) = upgrade.path.split_once('?').unwrap();
        assert_eq!(path, format!("{POD_PATH}/exec"));
        let query = url::form_urlencoded::parse(query.as_bytes()).collect::<Vec<_>>();
        let option = |name| {
            query
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.as_ref())
        };
        assert_eq!(option("container"), Some("sidecar"));
        let enabled = |name| option(name) == Some("true");
        let (tty, stdin, stdout, stderr) = (
            enabled("tty"),
            enabled("stdin"),
            enabled("stdout"),
            enabled("stderr"),
        );
        assert_eq!((tty, stdin, stdout, stderr), (true, true, true, false));
        let argv = query
            .iter()
            .filter(|(key, _)| key == "command")
            .map(|(_, value)| value.as_ref())
            .collect::<Vec<_>>();
        assert_eq!(
            argv,
            [
                "/bin/sh",
                "-c",
                "if command -v bash >/dev/null 2>&1; then exec bash -i; else exec /bin/sh -i; fi"
            ]
        );
    }
    shell
        .resize
        .send(TerminalSize {
            width: 90,
            height: 24,
        })
        .await
        .unwrap();
    // Wait for the resize frame before sending input, since input ends this fixture session.
    tokio::time::timeout(TEST_TIMEOUT, trace.resize.notified())
        .await
        .unwrap();
    shell.stdin.write_all(b"test input").await.unwrap();
    let mut output = Vec::new();
    tokio::time::timeout(TEST_TIMEOUT, shell.stdout.read_to_end(&mut output))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(output, b"\x1b[31m\xf0\x9f\x8c\xb1");
    assert_eq!(shell.exit.await.unwrap(), Some(0));
    let frames = trace.frames.lock().unwrap();
    assert_eq!(frames[0][0], 4);
    assert_eq!(&frames[0][1..], br#"{"Width":90,"Height":24}"#);
    assert_eq!(frames[1], b"\0test input");
}

#[tokio::test]
async fn shell_replacement_during_upgrade() {
    let first = app_pod();
    let mut new_pod = first.clone();
    new_pod["metadata"]["uid"] = json!("new-pod");
    let mut restarted = first.clone();
    restarted["status"]["containerStatuses"][0]["containerID"] = json!("containerd://restarted");
    let moved = pod("initContainers", "initContainerStatuses");
    for after in [new_pod, restarted, moved] {
        let (cluster, object, trace) = fixture(first.clone(), Some(after), Exec::Idle).await;
        let result = cluster
            .open_shell(&object, "sidecar", CancellationToken::new())
            .await;
        assert!(result.is_err());
        tokio::time::timeout(TEST_TIMEOUT, trace.socket_closed.notified())
            .await
            .unwrap();
        let stdin_bytes = trace
            .frames
            .lock()
            .unwrap()
            .iter()
            .filter(|frame| frame[0] == 0)
            .map(|frame| frame.len() - 1)
            .sum::<usize>();
        assert_eq!(stdin_bytes, 0);
        assert_eq!(trace.requests.lock().unwrap().len(), 5);
    }
}

#[tokio::test]
async fn shell_denials() {
    let cases = [
        ("/metadata/uid", json!("stale")),
        ("/spec/containers/1/name", json!("wrong")),
        ("/status/containerStatuses/0/state", json!({"waiting":{}})),
        (
            "/status/containerStatuses/0/state",
            json!({"terminated":{}}),
        ),
        ("/status/containerStatuses/0/containerID", Value::Null),
        ("/apiVersion", json!("other/v1")),
    ];
    for (field, value) in cases {
        let mut pod = app_pod();
        *pod.pointer_mut(field).unwrap() = value;
        let (cluster, object, trace) = fixture(pod, None, Exec::Idle).await;
        error(
            cluster
                .open_shell(&object, "sidecar", CancellationToken::new())
                .await,
        );
        let upgrades = trace
            .requests
            .lock()
            .unwrap()
            .iter()
            .filter(|request| request.headers.contains_key("upgrade"))
            .count();
        assert_eq!(upgrades, 0, "{field}");
    }
}

#[tokio::test]
async fn shell_init_and_ephemeral_membership() {
    for (spec, status) in [
        ("initContainers", "initContainerStatuses"),
        ("ephemeralContainers", "ephemeralContainerStatuses"),
    ] {
        let pod = pod(spec, status);
        let (cluster, object, trace) = fixture(pod.clone(), Some(pod), Exec::Idle).await;
        let shell = cluster
            .open_shell(&object, "sidecar", CancellationToken::new())
            .await
            .unwrap();
        drop(shell);
        tokio::time::timeout(TEST_TIMEOUT, trace.socket_closed.notified())
            .await
            .unwrap();
    }
    let (cluster, object, trace) =
        fixture(pod("initContainers", "containerStatuses"), None, Exec::Idle).await;
    error(
        cluster
            .open_shell(&object, "sidecar", CancellationToken::new())
            .await,
    );
    assert_eq!(trace.requests.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn oidc_renew_shell_upgrade_failure_is_sanitized_and_never_retried() {
    check_upgrade_failure(true).await;
}

#[tokio::test]
async fn shell_upgrade_failure_is_sanitized_and_never_retried() {
    check_upgrade_failure(false).await;
}

async fn check_upgrade_failure(oidc: bool) {
    for (status, code) in [(401, "unauthorized"), (403, "forbidden")] {
        let (cluster, object, trace) =
            fixture_with_auth(app_pod(), None, Exec::Reject(status), oidc).await;
        let error = error(
            cluster
                .open_shell(&object, "sidecar", CancellationToken::new())
                .await,
        );
        assert_eq!(error.code, code);
        assert_eq!(
            *trace.invalidations.lock().unwrap(),
            usize::from(oidc && status == 401)
        );
        assert_eq!(trace.requests.lock().unwrap().len(), 4);
    }
}

#[tokio::test]
async fn shell_missing_sh_is_sanitized() {
    let pod = app_pod();
    let (cluster, object, _) = fixture(pod.clone(), Some(pod), Exec::MissingSh).await;
    let shell = cluster
        .open_shell(&object, "sidecar", CancellationToken::new())
        .await
        .unwrap();
    let error = error(
        tokio::time::timeout(TEST_TIMEOUT, shell.exit)
            .await
            .unwrap(),
    );
    assert_eq!(error.code, "shellUnavailable");
}

#[tokio::test]
async fn shell_cancellation_during_post_check_closes_socket() {
    let (cluster, object, trace) = fixture(app_pod(), None, Exec::Idle).await;
    let cancel = CancellationToken::new();
    let token = cancel.clone();
    let open = tokio::spawn(async move { cluster.open_shell(&object, "sidecar", token).await });
    tokio::time::timeout(TEST_TIMEOUT, trace.post_check.notified())
        .await
        .unwrap();
    cancel.cancel();
    error(
        tokio::time::timeout(TEST_TIMEOUT, open)
            .await
            .unwrap()
            .unwrap(),
    );
    tokio::time::timeout(TEST_TIMEOUT, trace.socket_closed.notified())
        .await
        .unwrap();
    assert!(trace.frames.lock().unwrap().is_empty());
}

#[tokio::test]
async fn oidc_renew_mutation_never_replayed() {
    let (cluster, _, trace) = fixture_with_auth(app_pod(), None, Exec::Reject(401), true).await;
    let response = cluster
        .authenticated(false, || {
            Ok(http::Request::patch(format!("{POD_PATH}/exec?fixture"))
                .body(Body::empty())
                .unwrap())
        })
        .await;
    assert_eq!(response.unwrap().status(), 401);
    let requests = trace.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert_eq!(requests[2].method, "PATCH");
    assert_eq!(*trace.invalidations.lock().unwrap(), 1);
}

#[tokio::test]
async fn oidc_second_get_rejection_is_invalidated_without_another_retry() {
    let (cluster, _, trace) = fixture_with_auth(app_pod(), None, Exec::Reject(401), true).await;
    let response = cluster
        .authenticated(true, || {
            Ok(http::Request::get(format!("{POD_PATH}/exec?fixture"))
                .body(Body::empty())
                .unwrap())
        })
        .await;
    assert_eq!(response.unwrap().status(), 401);
    assert_eq!(trace.requests.lock().unwrap().len(), 4);
    assert_eq!(*trace.invalidations.lock().unwrap(), 2);
}
