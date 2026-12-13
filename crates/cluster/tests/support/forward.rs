// Shared by the cluster and engine integration tests.
#![allow(dead_code)]
use futures_util::{SinkExt, StreamExt};
use kubecmdr_core::*;
use std::sync::{Arc, Mutex};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};
use tokio_rustls::{
    rustls::{self, pki_types::PrivatePkcs8KeyDer, ServerConfig},
    TlsAcceptor,
};
use tokio_tungstenite::{
    tungstenite::{handshake::derive_accept_key, protocol::Role, Message},
    WebSocketStream,
};

pub enum Reply {
    Http(u16, String),
    Truncated,
    Echo,
    Greeting { bytes: Vec<u8>, close: bool },
    Error,
    Close,
    Stall,
}

#[derive(Default)]
struct Log {
    paths: Vec<String>,
    tokens: Vec<String>,
    received: Vec<u8>,
    closed: usize,
}

#[derive(Clone, Default)]
pub struct Trace(Arc<Mutex<Log>>);
impl Trace {
    pub fn paths(&self) -> Vec<String> {
        self.0.lock().unwrap().paths.clone()
    }
    pub fn tokens(&self) -> Vec<String> {
        self.0.lock().unwrap().tokens.clone()
    }
    pub fn received(&self) -> Vec<u8> {
        self.0.lock().unwrap().received.clone()
    }
    pub fn closed(&self) -> usize {
        self.0.lock().unwrap().closed
    }
}

pub async fn server(
    respond: impl Fn(&str) -> Reply + Send + Sync + 'static,
) -> (Arc<Target>, Trace) {
    serve(Some(Arc::new(AccessToken::new("fixture"))), false, respond).await
}

// None requires a verified client certificate instead of a bearer token.
pub async fn serve(
    credential: Option<Arc<dyn Credential>>,
    wrong_ca: bool,
    respond: impl Fn(&str) -> Reply + Send + Sync + 'static,
) -> (Arc<Target>, Trace) {
    let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
    #[allow(deprecated)] // Match the cluster client’s ring provider.
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = ServerConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .unwrap();
    let (builder, auth) = if let Some(token) = credential {
        (builder.with_no_client_auth(), Auth::Credential(token))
    } else {
        let client = rcgen::generate_simple_self_signed(vec!["client.test".into()]).unwrap();
        let mut roots = rustls::RootCertStore::empty();
        roots.add(client.cert.der().clone()).unwrap();
        let verifier =
            rustls::server::WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider)
                .build()
                .unwrap();
        (
            builder.with_client_cert_verifier(verifier),
            Auth::ClientIdentity {
                certificate_pem: client.cert.pem().into_bytes(),
                key_pem: client.signing_key.serialize_pem().into_bytes(),
            },
        )
    };
    let tls = builder
        .with_single_cert(
            vec![cert.cert.der().clone()],
            PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der()).into(),
        )
        .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ca = if wrong_ca {
        rcgen::generate_simple_self_signed(vec!["other.test".into()])
            .unwrap()
            .cert
            .pem()
    } else {
        cert.cert.pem()
    };
    let target = Target::new(
        &format!("https://{}", listener.local_addr().unwrap()),
        Trust::CaPem(ca.into_bytes()),
        auth,
    )
    .unwrap();
    let trace = Trace::default();
    let requests = trace.clone();
    let respond = Arc::new(respond);
    tokio::spawn(async move {
        let tls = TlsAcceptor::from(Arc::new(tls));
        while let Ok((socket, _)) = listener.accept().await {
            let (tls, requests, respond) = (tls.clone(), requests.clone(), respond.clone());
            tokio::spawn(async move {
                let Ok(stream) = tls.accept(socket).await else {
                    return;
                };
                let mut stream = BufReader::new(stream);
                let mut line = String::new();
                if stream.read_line(&mut line).await.is_err() {
                    return;
                }
                let Some(path) = line.split_whitespace().nth(1).map(String::from) else {
                    return;
                };
                let mut bearer = String::new();
                let mut key = String::new();
                loop {
                    line.clear();
                    if !matches!(stream.read_line(&mut line).await,Ok(n) if n>0) {
                        return;
                    }
                    if line == "\r\n" {
                        break;
                    }
                    if let Some((name, value)) = line.split_once(':') {
                        match name.to_ascii_lowercase().as_str() {
                            "authorization" => {
                                bearer = value.trim().strip_prefix("Bearer ").unwrap().into()
                            }
                            "sec-websocket-key" => key = value.trim().into(),
                            _ => {}
                        }
                    }
                }
                {
                    let mut log = requests.0.lock().unwrap();
                    log.paths.push(path.clone());
                    log.tokens.push(bearer);
                }
                let reply = respond(&path);
                match reply {
                    Reply::Http(status, body) => {
                        let response = format!(
                            "HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(response.as_bytes()).await;
                        let _ = stream.shutdown().await;
                        return;
                    }
                    Reply::Truncated => {
                        let _ = stream
                            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 42\r\n\r\n{")
                            .await;
                        let _ = stream.shutdown().await;
                        return;
                    }
                    Reply::Stall => {
                        let _ = stream.read_line(&mut line).await;
                        return;
                    }
                    _ => {}
                }
                let port = path.split_once("ports=").unwrap().1.parse::<u16>().unwrap();
                assert!(!key.is_empty());
                let accept = derive_accept_key(key.as_bytes());
                let upgrade = format!(
                    "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
                     Sec-WebSocket-Protocol: v4.channel.k8s.io\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
                );
                if stream.write_all(upgrade.as_bytes()).await.is_err() {
                    return;
                }
                let mut ws = WebSocketStream::from_raw_socket(stream, Role::Server, None).await;
                let [lo, hi] = port.to_le_bytes();
                for ch in [0, 1] {
                    let _ = ws.send(Message::binary(vec![ch, lo, hi])).await;
                }
                match reply {
                    Reply::Greeting { mut bytes, close } => {
                        bytes.insert(0, 0);
                        let _ = ws.send(Message::binary(bytes)).await;
                        if close {
                            let _ = ws.close(None).await;
                        }
                    }
                    Reply::Error => {
                        let _ = ws.send(Message::binary(b"\x01SENTINEL".to_vec())).await;
                    }
                    Reply::Close => {
                        let _ = ws.close(None).await;
                    }
                    _ => {}
                }
                while let Some(Ok(msg)) = ws.next().await {
                    if let Message::Binary(bytes) = msg {
                        assert_eq!(bytes[0], 0);
                        requests
                            .0
                            .lock()
                            .unwrap()
                            .received
                            .extend_from_slice(&bytes[1..]);
                        if ws.send(Message::Binary(bytes)).await.is_err() {
                            break;
                        }
                    }
                }
                requests.0.lock().unwrap().closed += 1;
            });
        }
    });
    (Arc::new(target), trace)
}
