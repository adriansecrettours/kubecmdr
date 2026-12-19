use std::sync::{Arc, Mutex};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    time::{timeout, Duration},
};
use tokio_rustls::{
    rustls::{self, pki_types::PrivatePkcs8KeyDer, ServerConfig},
    TlsAcceptor,
};
pub const CORE: &str = include_str!("../../../../fixtures/cluster/core.json");
pub const RUNNING: &str = r#"{"kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"old"},"spec":{"containers":[{"name":"worker"}]},"status":{"containerStatuses":[{"name":"worker","containerID":"id1","state":{"running":{}},"restartCount":0}]}}"#;

fn test_tls() -> (TlsAcceptor, Vec<u8>) {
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
    (
        TlsAcceptor::from(Arc::new(tls)),
        cert.cert.pem().into_bytes(),
    )
}

pub struct Cluster {
    pub endpoint: String,
    pub ca: Vec<u8>,
    pub trace: Arc<Mutex<Vec<String>>>,
}

pub async fn server(script: Vec<(u16, &str)>) -> Cluster {
    let script: Vec<_> = script.into_iter().map(|(s, b)| (s, b.to_owned())).collect();
    let (tls, ca) = test_tls();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("https://{}", listener.local_addr().unwrap());
    let trace = Arc::new(Mutex::new(Vec::new()));
    let requests = trace.clone();
    tokio::spawn(async move {
        for (status, body) in script {
            let (socket, _) = listener.accept().await.unwrap();
            if body == "bad-ca" {
                if test_tls().0.accept(socket).await.is_err() {
                    requests.lock().unwrap().push("rejected".into());
                }
                continue;
            }
            let tls_stream = tls.accept(socket).await.unwrap();
            let mut stream = BufReader::new(tls_stream);
            let mut key = String::new();
            let mut authenticated = false;
            let mut line = String::new();
            stream.read_line(&mut line).await.unwrap();
            requests.lock().unwrap().push(line.clone());
            loop {
                line.clear();
                if stream.read_line(&mut line).await.unwrap() == 0 || line == "\r\n" {
                    break;
                }
                if let Some((name, value)) = line.split_once(':') {
                    if name.eq_ignore_ascii_case("sec-websocket-key") {
                        key = value.trim().to_owned();
                    }
                    if name.eq_ignore_ascii_case("authorization") {
                        authenticated = value.trim() == "Bearer fake";
                    }
                }
            }
            if status == 101 {
                assert!(authenticated && !key.is_empty());
                let accept =
                    tokio_tungstenite::tungstenite::handshake::derive_accept_key(key.as_bytes());
                stream.write_all(format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: v4.channel.k8s.io\r\nSec-WebSocket-Accept: {accept}\r\n\r\n").as_bytes()).await.unwrap();
                if body != "pending" {
                    // Short, unmasked server binary frames, then Close.
                    for (channel, data) in [(1, body.as_str()), (3, r#"{"status":"Success"}"#)] {
                        assert!(data.len() < 125);
                        stream
                            .write_all(&[0x82, data.len() as u8 + 1, channel])
                            .await
                            .unwrap();
                        stream.write_all(data.as_bytes()).await.unwrap();
                    }
                    let _ = stream.write_all(&[0x88, 0]).await;
                    continue;
                }
                requests.lock().unwrap().push("pending".into());
            }
            if body == "follow" {
                stream
                    .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nhi\r\n")
                    .await
                    .unwrap();
            }
            if body == "follow" || body == "pending" {
                let observed = requests.clone();
                tokio::spawn(async move {
                    if !matches!(stream.read_line(&mut line).await, Ok(n) if n>0) {
                        observed.lock().unwrap().push("closed".into());
                    }
                });
                continue;
            }
            stream.write_all(format!("HTTP/1.1 {status} Test\r\nDate: Sat, 19 Dec 2026 14:32:08 GMT\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
            let _ = stream.shutdown().await;
        }
    });
    Cluster {
        endpoint,
        ca,
        trace,
    }
}
pub async fn wait_for_marker(trace: &Mutex<Vec<String>>, marker: &str) {
    timeout(Duration::from_secs(2), async {
        while !trace.lock().unwrap().iter().any(|r| r == marker) {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
}
