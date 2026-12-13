#[path = "support/forward.rs"]
mod forward;
use forward::{serve, server, Reply};
use kubecmdr_cluster::{Cluster, ForwardTarget};
use kubecmdr_core::*;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::{timeout, Duration},
};

fn destination() -> ForwardTarget {
    ForwardTarget {
        source: ObjectRef {
            view: View {
                connection: ConnectionId::new(),
                resource: ResourceId::new(),
                namespace: None,
                generation: 1,
            },
            name: "web".into(),
            namespace: Some("ns".into()),
            uid: "svc-id".into(),
        },
        kind: "Service".into(),
        remote: 80,
        pod_name: "web-a".into(),
        pod_uid: "pod-id".into(),
        pod_port: 8080,
    }
}

struct Rotate(AtomicUsize);
#[async_trait::async_trait]
impl Credential for Rotate {
    async fn token(&self) -> KResult<AccessToken> {
        Ok(AccessToken::new(
            match self.0.fetch_add(1, Ordering::SeqCst) {
                0 => "first",
                1 => "expired",
                3 => "fresh",
                _ => panic!("unexpected token request"),
            },
        ))
    }
    async fn invalidate(&self, rejected: &AccessToken) {
        assert_eq!(rejected.expose(), "expired");
        assert_eq!(self.0.fetch_add(1, Ordering::SeqCst), 2);
    }
}

async fn pair() -> (TcpStream, TcpStream) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = TcpStream::connect(listener.local_addr().unwrap())
        .await
        .unwrap();
    (client, listener.accept().await.unwrap().0)
}

async fn until(mut done: impl FnMut() -> bool) {
    timeout(Duration::from_secs(3), async {
        while !done() {
            tokio::task::yield_now().await
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn forward_channel_refreshes_before_relay() {
    let calls = AtomicUsize::new(0);
    let (target, trace) = serve(
        Some(Arc::new(Rotate(AtomicUsize::new(0)))),
        false,
        move |_| match calls.fetch_add(1, Ordering::SeqCst) {
            1 => Reply::Http(401, "SENTINEL".into()),
            _ => Reply::Echo,
        },
    )
    .await;
    let cluster = Cluster::new(target).unwrap();
    let first = cluster.open_forward(&destination()).await.unwrap();
    assert!(first.healthy());
    let channel = cluster.open_forward(&destination()).await.unwrap();
    assert_eq!(trace.tokens(), ["first", "expired", "fresh"]);
    assert_eq!(
        trace.paths(),
        ["/api/v1/namespaces/ns/pods/web-a/portforward?&ports=8080"; 3]
    );
    assert!(trace.received().is_empty());
    let (mut client, socket) = pair().await;
    let relay = tokio::spawn(channel.relay(socket));
    client.write_all(b"once").await.unwrap();
    let mut bytes = [0; 4];
    timeout(Duration::from_secs(3), client.read_exact(&mut bytes))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(&bytes, b"once");
    assert_eq!(trace.received(), b"once");
    drop(first);
    relay.abort();
    assert!(relay.await.unwrap_err().is_cancelled());
    until(|| trace.closed() == 2).await;
    assert_eq!(client.read(&mut bytes).await.unwrap(), 0);
}

#[tokio::test]
async fn verifies_both_tls_identities() {
    let (target, trace) = serve(None, false, |_| Reply::Echo).await;
    let cluster = Cluster::new(target).unwrap();
    let channel = cluster.open_forward(&destination()).await.unwrap();
    assert!(channel.healthy());
    assert_eq!(trace.tokens(), [""]);
    let (target, trace) = serve(None, true, |_| Reply::Echo).await;
    let error = Cluster::new(target)
        .unwrap()
        .open_forward(&destination())
        .await
        .err()
        .unwrap();
    assert_eq!(error.code, "tls");
    assert!(trace.paths().is_empty());
}

#[tokio::test]
async fn classifies_upgrade_failures_without_echoing_secrets() {
    for (status, code, attempts) in [
        (401, "unauthorized", 2),
        (403, "forbidden", 1),
        (426, "forwardUpgrade", 1),
        (503, "unavailable", 1),
    ] {
        let (target, trace) = serve(
            Some(Arc::new(AccessToken::new("SECRET"))),
            false,
            move |_| Reply::Http(status, "SENTINEL".into()),
        )
        .await;
        let error = Cluster::new(target)
            .unwrap()
            .open_forward(&destination())
            .await
            .err()
            .unwrap();
        assert_eq!(error.code, code);
        assert_eq!(error.retryable, status == 503);
        assert_eq!(trace.paths().len(), attempts);
        assert!(!format!("{error:?}").contains("SENTINEL"));
        assert!(!format!("{error:?}").contains("SECRET"));
    }
}

#[tokio::test]
async fn idle_channel_detects_remote_close_and_errors() {
    for close in [true, false] {
        let (target, trace) =
            server(move |_| if close { Reply::Close } else { Reply::Error }).await;
        let channel = Cluster::new(target)
            .unwrap()
            .open_forward(&destination())
            .await
            .unwrap();
        until(|| !channel.healthy()).await;
        assert!(!channel.healthy());
        drop(channel);
        until(|| trace.closed() == 1).await;
    }
}

#[tokio::test]
async fn server_error_interrupts_relay_and_is_redacted() {
    let (target, _) = server(|_| Reply::Error).await;
    let channel = Cluster::new(target)
        .unwrap()
        .open_forward(&destination())
        .await
        .unwrap();
    let (_client, socket) = pair().await;
    let error = timeout(Duration::from_secs(3), channel.relay(socket))
        .await
        .unwrap()
        .unwrap_err();
    assert_eq!(error.code, "forwardStream");
    assert!(!format!("{error:?}").contains("SENTINEL"));
}

#[tokio::test]
async fn rejects_path_components_before_opening_a_channel() {
    let (target, trace) = server(|_| Reply::Echo).await;
    let cluster = Cluster::new(target).unwrap();
    let mut pod = destination();
    pod.pod_name = "../other".into();
    assert!(cluster.open_forward(&pod).await.is_err());
    let mut ns = destination();
    ns.source.namespace = Some("ns?extra".into());
    assert!(cluster.open_forward(&ns).await.is_err());
    assert!(trace.paths().is_empty());
}

#[tokio::test]
async fn idle_channel_discards_greeting_followed_by_close() {
    let (target, _) = server(|_| Reply::Greeting {
        bytes: b"hello".to_vec(),
        close: true,
    })
    .await;
    let channel = Cluster::new(target)
        .unwrap()
        .open_forward(&destination())
        .await
        .unwrap();
    until(|| !channel.healthy()).await;
    assert!(!channel.healthy());
}

#[tokio::test]
async fn idle_channel_discards_full_greeting_buffer() {
    let (target, _) = server(|_| Reply::Greeting {
        bytes: vec![42; 8192],
        close: false,
    })
    .await;
    let channel = Cluster::new(target)
        .unwrap()
        .open_forward(&destination())
        .await
        .unwrap();
    until(|| !channel.healthy()).await;
    assert!(!channel.healthy());
}

#[tokio::test]
async fn live_greeting_precedes_echo_exactly_once() {
    let (target, trace) = server(|_| Reply::Greeting {
        bytes: b"hello".to_vec(),
        close: false,
    })
    .await;
    let channel = Cluster::new(target)
        .unwrap()
        .open_forward(&destination())
        .await
        .unwrap();
    for _ in 0..10 {
        tokio::task::yield_now().await;
        assert!(channel.healthy());
    }
    let (mut client, socket) = pair().await;
    let relay = tokio::spawn(channel.relay(socket));
    client.write_all(b"ping").await.unwrap();
    let mut bytes = [0; 9];
    timeout(Duration::from_secs(3), client.read_exact(&mut bytes))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(&bytes, b"helloping");
    assert_eq!(trace.received(), b"ping");
    relay.abort();
}

#[tokio::test]
async fn closing_session_cancels_stalled_upgrade_and_live_relay() {
    let (target, trace) = server({
        let calls = AtomicUsize::new(0);
        move |_| {
            if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                Reply::Echo
            } else {
                Reply::Stall
            }
        }
    })
    .await;
    let sessions = Sessions::default();
    let owner = SessionId::new();
    let connection = sessions.open(owner, Arc::into_inner(target).unwrap());
    let cluster = Cluster::new(sessions.get(owner, connection).unwrap()).unwrap();
    let channel = cluster.open_forward(&destination()).await.unwrap();
    let (mut client, socket) = pair().await;
    let relay = tokio::spawn(channel.relay(socket));
    client.write_all(b"live").await.unwrap();
    let mut bytes = [0; 4];
    timeout(Duration::from_secs(3), client.read_exact(&mut bytes))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(&bytes, b"live");
    let opening = tokio::spawn(async move { cluster.open_forward(&destination()).await });
    until(|| trace.paths().len() == 2).await;
    sessions.close_owner(owner);
    timeout(Duration::from_secs(3), async {
        assert!(opening.await.unwrap().is_err());
        assert!(relay.await.unwrap().is_err());
        assert_eq!(client.read(&mut bytes).await.unwrap(), 0);
    })
    .await
    .unwrap();
    until(|| trace.closed() == 1).await;
}
