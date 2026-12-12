use serde_json::Value;
use std::sync::{Arc, Mutex};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};
use tokio_rustls::{
    rustls::{self, pki_types::PrivatePkcs8KeyDer, ServerConfig},
    TlsAcceptor,
};

pub struct Request {
    pub method: String,
    pub path: String,
    pub content_type: String,
    pub body: Value,
}

pub type Trace = Arc<Mutex<Vec<Request>>>;
pub type Reply = (u16, String);

pub struct Server {
    pub endpoint: String,
    pub ca: Vec<u8>,
    pub trace: Trace,
}

impl Server {
    pub async fn start(
        mut respond: impl FnMut(&Request) -> Option<Reply> + Send + 'static,
    ) -> Self {
        Self::start_with_length(move |request| {
            respond(request).map(|reply| {
                let length = reply.1.len();
                (reply, length)
            })
        })
        .await
    }

    pub async fn start_with_length(
        mut respond: impl FnMut(&Request) -> Option<(Reply, usize)> + Send + 'static,
    ) -> Self {
        let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
        #[allow(deprecated)] // Test server uses the same ring provider as kube-rs.
        let config =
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
        let endpoint = format!("https://{}", listener.local_addr().unwrap());
        let ca = cert.cert.pem().into_bytes();
        let trace: Trace = Arc::default();
        let requests = trace.clone();
        tokio::spawn(async move {
            let tls = TlsAcceptor::from(Arc::new(config));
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
                let mut content_type = String::new();
                let mut length = 0;
                let mut chunked = false;
                loop {
                    line.clear();
                    assert_ne!(stream.read_line(&mut line).await.unwrap(), 0);
                    if line == "\r\n" {
                        break;
                    }
                    let (name, value) = line.split_once(':').unwrap();
                    match name.to_ascii_lowercase().as_str() {
                        "content-type" => content_type = value.trim().to_owned(),
                        "content-length" => length = value.trim().parse().unwrap(),
                        "transfer-encoding" => {
                            chunked = value.trim().eq_ignore_ascii_case("chunked")
                        }
                        _ => {}
                    }
                }
                let mut bytes = vec![0; length];
                if chunked {
                    loop {
                        line.clear();
                        assert_ne!(stream.read_line(&mut line).await.unwrap(), 0);
                        let size = line.trim_end().split(';').next().unwrap();
                        let size = usize::from_str_radix(size, 16).unwrap();
                        if size == 0 {
                            loop {
                                line.clear();
                                assert_ne!(stream.read_line(&mut line).await.unwrap(), 0);
                                if line == "\r\n" {
                                    break;
                                }
                            }
                            break;
                        }
                        let offset = bytes.len();
                        bytes.resize(offset + size, 0);
                        stream.read_exact(&mut bytes[offset..]).await.unwrap();
                        let mut delimiter = [0; 2];
                        stream.read_exact(&mut delimiter).await.unwrap();
                        assert_eq!(&delimiter, b"\r\n");
                    }
                } else {
                    stream.read_exact(&mut bytes).await.unwrap();
                }
                let request = Request {
                    method,
                    path,
                    content_type,
                    body: if bytes.is_empty() {
                        Value::Null
                    } else {
                        serde_json::from_slice(&bytes).unwrap()
                    },
                };
                let reply = respond(&request);
                requests.lock().unwrap().push(request);
                if let Some(((status, body), length)) = reply {
                    let location = if status == 302 {
                        "Location: /forbidden\r\n"
                    } else {
                        ""
                    };
                    let _ = stream
                        .write_all(
                            format!(
                                "HTTP/1.1 {status} Test\r\n{location}Content-Type: application/json\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{body}"
                            )
                            .as_bytes(),
                        )
                        .await;
                }
                let _ = stream.shutdown().await;
            }
        });
        Self {
            endpoint,
            ca,
            trace,
        }
    }

    pub async fn scripted(script: impl IntoIterator<Item = Reply>) -> Self {
        let mut replies = script.into_iter().collect::<Vec<_>>().into_iter();
        Self::start(move |_| replies.next()).await
    }
}
