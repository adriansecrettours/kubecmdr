use futures_util::{SinkExt, StreamExt};
use std::sync::Arc;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    sync::{mpsc, Notify},
};
use tokio_rustls::{
    rustls::{self, pki_types::PrivatePkcs8KeyDer, ServerConfig},
    TlsAcceptor,
};
use tokio_tungstenite::{
    tungstenite::{handshake::derive_accept_key, protocol::Role, Message},
    WebSocketStream,
};

const CORE: &str = include_str!("core.json");
const POD_PATH: &str = "/api/v1/namespaces/prod/pods/api";
const POD: &str = r#"{"apiVersion":"v1","kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"old"},"spec":{"containers":[{"name":"worker"}]},"status":{"containerStatuses":[{"name":"worker","containerID":"containerd://original","state":{"running":{}}}]}}"#;

#[derive(Clone, Copy)]
pub enum Tty {
    Echo,
    BlockVerification,
    Flood,
    MissingShell,
    Disconnect,
}

pub struct Api {
    pub endpoint: String,
    pub cert: String,
    pub verifying: Arc<Notify>,
    pub opened: mpsc::UnboundedReceiver<usize>,
    pub closed: mpsc::UnboundedReceiver<usize>,
    pub received: mpsc::UnboundedReceiver<(usize, Vec<u8>)>,
}

pub async fn start(shells: Vec<Tty>) -> Api {
    let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
    #[allow(deprecated)]
    let tls = TlsAcceptor::from(Arc::new(
        ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![cert.cert.der().clone()],
                PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der()).into(),
            )
            .unwrap(),
    ));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("https://{}", listener.local_addr().unwrap());
    let verifying = Arc::<Notify>::default();
    let check = verifying.clone();
    let (opened_tx, opened) = mpsc::unbounded_channel();
    let (closed_tx, closed) = mpsc::unbounded_channel();
    let (received_tx, received) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut shells = shells.into_iter().enumerate();
        let mut block_verification = false;
        while let Ok((socket, _)) = listener.accept().await {
            let Ok(stream) = tls.accept(socket).await else {
                continue;
            };
            let mut stream = BufReader::new(stream);
            let mut line = String::new();
            if stream.read_line(&mut line).await.unwrap() == 0 {
                continue;
            }
            let path = line.split_whitespace().nth(1).unwrap().to_owned();
            let mut key = String::new();
            loop {
                line.clear();
                if stream.read_line(&mut line).await.unwrap() == 0 || line == "\r\n" {
                    break;
                }
                if let Some((name, value)) = line.split_once(':') {
                    if name.eq_ignore_ascii_case("sec-websocket-key") {
                        key = value.trim().into();
                    }
                }
            }

            let body = match path.as_str() {
                "/api/v1" => CORE,
                "/apis" => "{}",
                POD_PATH if block_verification => {
                    block_verification = false;
                    stream
                        .write_all(
                            b"HTTP/1.1 200 Test\r\nContent-Length: 100\r\n\r\nprivate-marker",
                        )
                        .await
                        .unwrap();
                    check.notify_one();
                    tokio::spawn(async move {
                        let _ = stream.read_u8().await;
                    });
                    continue;
                }
                POD_PATH => POD,
                _ if path.starts_with(&format!("{POD_PATH}/exec?")) => {
                    let (id, behavior) = shells.next().expect("unexpected second exec attempt");
                    block_verification = matches!(behavior, Tty::BlockVerification);
                    let accept = derive_accept_key(key.as_bytes());
                    stream.write_all(format!(
                        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: {accept}\r\nSec-WebSocket-Protocol: v5.channel.k8s.io\r\n\r\n"
                    ).as_bytes()).await.unwrap();
                    opened_tx.send(id).ok();
                    let closed = closed_tx.clone();
                    let received = received_tx.clone();
                    tokio::spawn(async move {
                        let mut ws =
                            WebSocketStream::from_raw_socket(stream, Role::Server, None).await;
                        if matches!(behavior, Tty::Flood) {
                            let mut output = vec![b'x'; 16 * 1024 + 1];
                            output[0] = 1;
                            while ws.send(Message::binary(output.clone())).await.is_ok() {}
                        } else if matches!(behavior, Tty::MissingShell) {
                            ws.send(Message::binary(b"\x03{\"status\":\"Failure\",\"reason\":\"InternalError\",\"message\":\"private-marker\"}".to_vec())).await.unwrap();
                        } else if !matches!(behavior, Tty::Disconnect) {
                            while let Some(Ok(message)) = ws.next().await {
                                let Message::Binary(frame) = message else {
                                    continue;
                                };
                                received.send((id, frame.to_vec())).ok();
                                if frame[0] != 0 {
                                    continue;
                                }
                                if &frame[1..] == b"exit" {
                                    for frame in [
                                        b"\x01\x1b[".as_slice(),
                                        b"\x0131m\xf0\x9f",
                                        b"\x01\x8c\xb1",
                                        b"\x03{\"status\":\"Success\"}",
                                    ] {
                                        ws.send(Message::binary(frame.to_vec())).await.unwrap();
                                    }
                                    break;
                                }
                                let mut output = frame.to_vec();
                                output[0] = 1;
                                ws.send(Message::binary(output)).await.unwrap();
                            }
                        }
                        closed.send(id).ok();
                    });
                    continue;
                }
                _ => panic!("unexpected fixture request {path}"),
            };
            stream
                .write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            let _ = stream.shutdown().await;
        }
    });
    Api {
        endpoint,
        cert: cert.cert.pem(),
        verifying,
        opened,
        closed,
        received,
    }
}
