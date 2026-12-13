#[path = "../../../cluster/tests/support/forward.rs"]
mod forward;
use super::*;
use forward::{server, Reply, Trace};
use kubecmdr_core::{ConnectionId, ObjectRef, View};
use std::sync::{
    atomic::{AtomicU16, Ordering::SeqCst},
    Arc,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::advance,
};

const POD: &str = r#"{"apiVersion":"v1","kind":"Pod","metadata":{"name":"api","namespace":"app","uid":"original"},"spec":{"containers":[{"ports":[{"containerPort":80}]}]},"status":{"phase":"Running"}}"#;

async fn fixture(
    upgrade: impl Fn(&AtomicU16) -> Reply + Send + Sync + 'static,
) -> (Cluster, ForwardTarget, Arc<AtomicU16>, Trace) {
    let state = Arc::new(AtomicU16::new(200));
    let response = state.clone();
    let (target, trace) = server(move |path| match path {
        "/api/v1" => Reply::Http(
            200,
            r#"{"resources":[{"name":"pods","kind":"Pod","namespaced":true,"verbs":["list"]}]}"#
                .into(),
        ),
        "/apis" => Reply::Http(200, r#"{"groups":[]}"#.into()),
        "/api/v1/namespaces/app/pods/api" => match response.load(SeqCst) {
            200 => Reply::Http(200, POD.into()),
            0 => Reply::Stall,
            1 => Reply::Truncated,
            2 => Reply::Http(200, "{".into()),
            201 => Reply::Http(200, POD.replace("original", "replacement")),
            code => Reply::Http(code, "SENTINEL".into()),
        },
        _ => upgrade(&response),
    })
    .await;
    let cluster = Cluster::new(target).unwrap();
    let object = ObjectRef {
        view: View {
            connection: ConnectionId::new(),
            resource: cluster.kinds().await.unwrap()[0].id,
            namespace: None,
            generation: 1,
        },
        name: "api".into(),
        namespace: Some("app".into()),
        uid: "original".into(),
    };
    let dest = cluster.resolve_forward(&object, 80).await.unwrap();
    (cluster, dest, state, trace)
}

async fn echo(stream: &mut TcpStream, data: &[u8; 3]) -> [u8; 3] {
    stream.write_all(data).await.unwrap();
    let mut out = [0; 3];
    stream.read_exact(&mut out).await.unwrap();
    out
}

async fn closed(stream: &mut TcpStream) {
    assert!(matches!(stream.read(&mut [0]).await, Ok(0) | Err(_)));
}

#[tokio::test]
async fn forward_listener_drains_and_releases() {
    let (cluster, target, _, trace) = fixture(|_| Reply::Echo).await;
    let cancel = CancellationToken::new();
    assert!(
        prepare(cluster.clone(), target.clone(), Some(0), cancel.clone())
            .await
            .is_err()
    );
    let listener = prepare(cluster.clone(), target.clone(), None, cancel.clone())
        .await
        .unwrap();
    let bound = listener.socket.local_addr().unwrap();
    assert_eq!(bound.ip(), std::net::Ipv4Addr::LOCALHOST);
    assert_eq!(bound.port(), listener.port());
    assert!(prepare(cluster, target, Some(bound.port()), cancel.clone())
        .await
        .is_err());
    assert!(trace.received().is_empty());
    let task = tokio::spawn(listener.run(watch::channel(LinkState::Active).0));
    let mut one = TcpStream::connect(bound).await.unwrap();
    let mut two = TcpStream::connect(bound).await.unwrap();
    let (a, b) = tokio::join!(echo(&mut one, b"one"), echo(&mut two, b"two"));
    assert_eq!([a, b], [*b"one", *b"two"]);
    assert_eq!(
        trace
            .paths()
            .iter()
            .filter(|p| p.contains("/portforward"))
            .count(),
        2
    );
    drop(one);
    assert_eq!(echo(&mut two, b"two").await, *b"two");
    cancel.cancel();
    task.await.unwrap().unwrap();
    closed(&mut two).await;
    assert!(TcpListener::bind(bound).await.is_ok());
}

#[tokio::test]
async fn failed_upgrade_releases_port() {
    let (cluster, target, _, _) = fixture(|_| Reply::Http(403, "SENTINEL".into())).await;
    let bound = TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap()
        .local_addr()
        .unwrap();
    let err = prepare(
        cluster,
        target,
        Some(bound.port()),
        CancellationToken::new(),
    )
    .await
    .err()
    .unwrap();
    assert_eq!(err.code, "forbidden");
    assert!(TcpListener::bind(bound).await.is_ok());
}

#[tokio::test]
async fn stale_idle_channel_is_replaced() {
    let calls = AtomicU16::new(0);
    let (cluster, target, _, _) = fixture(move |_| {
        if calls.fetch_add(1, SeqCst) == 0 {
            Reply::Close
        } else {
            Reply::Echo
        }
    })
    .await;
    let cancel = CancellationToken::new();
    let listener = prepare(cluster, target, None, cancel.clone())
        .await
        .unwrap();
    timeout(Duration::from_secs(3), async {
        while listener.warm.as_ref().unwrap().healthy() {
            tokio::task::yield_now().await
        }
    })
    .await
    .unwrap();
    let mut client = TcpStream::connect(("127.0.0.1", listener.port()))
        .await
        .unwrap();
    let task = tokio::spawn(listener.run(watch::channel(LinkState::Active).0));
    assert_eq!(echo(&mut client, b"new").await, *b"new");
    cancel.cancel();
    task.await.unwrap().unwrap();
}

// Prevent paused Tokio from auto-advancing through timers while waiting for real TLS I/O.
async fn manual_clock(test: impl std::future::Future<Output = ()>) {
    tokio::time::pause();
    tokio::select! {
        _ = test => {},
        _ = async {
            let start = std::time::Instant::now();
            while start.elapsed() < Duration::from_secs(5) {
                tokio::task::yield_now().await;
            }
        } => panic!("test stalled"),
    }
    tokio::time::resume();
}

#[tokio::test]
async fn transient_recovery_and_absolute_deadline() {
    let (cluster, target, state, _) = fixture(|_| Reply::Echo).await;
    let listener = prepare(cluster, target, None, CancellationToken::new())
        .await
        .unwrap();
    let addr = ("127.0.0.1", listener.port());
    let (tx, mut rx) = watch::channel(LinkState::Active);
    manual_clock(async {
        let task = tokio::spawn(listener.run(tx));
        let mut client = TcpStream::connect(addr).await.unwrap();
        assert_eq!(echo(&mut client, b"old").await, *b"old");
        state.store(503, SeqCst);
        advance(Duration::from_millis(10001)).await;
        rx.wait_for(|s| *s == LinkState::Reconnecting)
            .await
            .unwrap();
        closed(&mut TcpStream::connect(addr).await.unwrap()).await;
        assert_eq!(echo(&mut client, b"old").await, *b"old");
        state.store(200, SeqCst);
        advance(Duration::from_secs(29)).await;
        rx.wait_for(|s| *s == LinkState::Active).await.unwrap();
        assert_eq!(
            echo(&mut TcpStream::connect(addr).await.unwrap(), b"new").await,
            *b"new"
        );
        state.store(503, SeqCst);
        advance(Duration::from_millis(10001)).await;
        rx.wait_for(|s| *s == LinkState::Reconnecting)
            .await
            .unwrap();
        state.store(0, SeqCst);
        advance(Duration::from_secs(29)).await;
        assert_eq!(echo(&mut client, b"old").await, *b"old");
        advance(Duration::from_millis(1001)).await;
        assert_eq!(task.await.unwrap().unwrap_err().code, "forwardTimeout");
        closed(&mut client).await;
    })
    .await;
}

#[tokio::test]
async fn idle_terminal_failure_is_immediate() {
    for code in [403, 404, 201, 2] {
        let (cluster, target, state, _) = fixture(|_| Reply::Echo).await;
        let listener = prepare(cluster, target, None, CancellationToken::new())
            .await
            .unwrap();
        manual_clock(async {
            let task = tokio::spawn(listener.run(watch::channel(LinkState::Active).0));
            tokio::task::yield_now().await;
            state.store(code, SeqCst);
            advance(Duration::from_millis(10001)).await;
            let error = task.await.unwrap().unwrap_err();
            assert!(!error.retryable && !error.message.contains("SENTINEL"));
        })
        .await;
    }
}

#[tokio::test]
async fn replacement_during_upgrade_cannot_receive_client_bytes() {
    let calls = AtomicU16::new(0);
    let (cluster, target, _, trace) = fixture(move |state| {
        if calls.fetch_add(1, SeqCst) == 1 {
            state.store(201, SeqCst);
        }
        Reply::Echo
    })
    .await;
    let listener = prepare(cluster, target, None, CancellationToken::new())
        .await
        .unwrap();
    let addr = ("127.0.0.1", listener.port());
    let task = tokio::spawn(listener.run(watch::channel(LinkState::Active).0));
    let mut client = TcpStream::connect(addr).await.unwrap();
    assert_eq!(echo(&mut client, b"old").await, *b"old");
    let mut next = TcpStream::connect(addr).await.unwrap();
    next.write_all(b"private").await.unwrap();
    assert_eq!(task.await.unwrap().unwrap_err().code, "forwardTarget");
    assert_eq!(trace.received(), b"old");
    closed(&mut client).await;
}

#[tokio::test]
async fn stalled_upgrade_can_be_cancelled() {
    let (cluster, target, _, trace) = fixture(|_| Reply::Stall).await;
    let cancel = CancellationToken::new();
    let task = tokio::spawn(prepare(cluster, target, None, cancel.clone()));
    timeout(Duration::from_secs(3), async {
        while !trace.paths().iter().any(|p| p.contains("/portforward")) {
            tokio::task::yield_now().await;
        }
        cancel.cancel();
        assert_eq!(task.await.unwrap().err().unwrap().code, "invalidConnection");
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn limit_counts_pending_and_established_clients() {
    let (cluster, target, state, trace) = fixture(|_| Reply::Echo).await;
    let cancel = CancellationToken::new();
    let listener = prepare(cluster, target, None, cancel.clone())
        .await
        .unwrap();
    let addr = ("127.0.0.1", listener.port());
    let task = tokio::spawn(listener.run(watch::channel(LinkState::Active).0));
    let mut first = TcpStream::connect(addr).await.unwrap();
    assert_eq!(echo(&mut first, b"old").await, *b"old");
    let before = trace.paths().len();
    state.store(0, SeqCst);
    let mut clients = Vec::new();
    for _ in 1..32 {
        clients.push(TcpStream::connect(addr).await.unwrap());
    }
    timeout(Duration::from_secs(3), async {
        while trace.paths().len() < before + 31 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(echo(&mut first, b"old").await, *b"old");
    let mut extra = TcpStream::connect(addr).await.unwrap();
    timeout(Duration::from_secs(3), closed(&mut extra))
        .await
        .unwrap();
    cancel.cancel();
    task.await.unwrap().unwrap();
    for client in &mut clients {
        closed(client).await;
    }
    closed(&mut first).await;
}

#[tokio::test]
async fn setup_timeout_and_retry_cadence() {
    let (cluster, target, state, trace) = fixture(|_| Reply::Echo).await;
    let cancel = CancellationToken::new();
    let listener = prepare(cluster, target, None, cancel.clone())
        .await
        .unwrap();
    let addr = ("127.0.0.1", listener.port());
    let (tx, mut rx) = watch::channel(LinkState::Active);
    manual_clock(async {
        let task = tokio::spawn(listener.run(tx));
        let before = trace.paths().len();
        state.store(0, SeqCst);
        let mut client = TcpStream::connect(addr).await.unwrap();
        while trace.paths().len() == before {
            tokio::task::yield_now().await;
        }
        advance(Duration::from_secs(9)).await;
        assert_eq!(*rx.borrow(), LinkState::Active);
        advance(Duration::from_millis(1001)).await;
        rx.wait_for(|s| *s == LinkState::Reconnecting)
            .await
            .unwrap();
        closed(&mut client).await;
        state.store(200, SeqCst);
        advance(Duration::from_secs(1)).await;
        assert_eq!(*rx.borrow(), LinkState::Reconnecting);
        advance(Duration::from_millis(1001)).await;
        rx.wait_for(|s| *s == LinkState::Active).await.unwrap();
        cancel.cancel();
        task.await.unwrap().unwrap();
    })
    .await;
}

#[tokio::test]
async fn truncated_body_preserves_streams_until_recovery() {
    let (cluster, target, state, _) = fixture(|_| Reply::Echo).await;
    let cancel = CancellationToken::new();
    let listener = prepare(cluster, target, None, cancel.clone())
        .await
        .unwrap();
    let addr = ("127.0.0.1", listener.port());
    let (tx, mut rx) = watch::channel(LinkState::Active);
    manual_clock(async {
        let task = tokio::spawn(listener.run(tx));
        let mut old = TcpStream::connect(addr).await.unwrap();
        assert_eq!(echo(&mut old, b"old").await, *b"old");
        state.store(1, SeqCst);
        advance(MONITOR + Duration::from_millis(1)).await;
        rx.wait_for(|s| *s == LinkState::Reconnecting)
            .await
            .unwrap();
        assert_eq!(echo(&mut old, b"old").await, *b"old");
        state.store(200, SeqCst);
        advance(RETRY + Duration::from_millis(1)).await;
        rx.wait_for(|s| *s == LinkState::Active).await.unwrap();
        cancel.cancel();
        task.await.unwrap().unwrap();
    })
    .await;
}

#[tokio::test]
async fn recovery_retries_upgrade_and_keeps_warm_channel_or_times_out() {
    for recover in [true, false] {
        let upgrades = Arc::new(AtomicU16::new(0));
        let count = upgrades.clone();
        let (cluster, target, _, _) = fixture(move |_| match count.fetch_add(1, SeqCst) {
            0 => Reply::Echo,
            3 if recover => Reply::Echo,
            _ => Reply::Http(503, "SENTINEL".into()),
        })
        .await;
        let cancel = CancellationToken::new();
        let listener = prepare(cluster, target, None, cancel.clone())
            .await
            .unwrap();
        let addr = ("127.0.0.1", listener.port());
        let (tx, mut rx) = watch::channel(LinkState::Active);
        manual_clock(async {
            let task = tokio::spawn(listener.run(tx));
            let mut old = TcpStream::connect(addr).await.unwrap();
            assert_eq!(echo(&mut old, b"old").await, *b"old");
            closed(&mut TcpStream::connect(addr).await.unwrap()).await;
            rx.wait_for(|s| *s == LinkState::Reconnecting)
                .await
                .unwrap();
            advance(Duration::from_secs(3)).await;
            while upgrades.load(SeqCst) < 3 {
                assert_eq!(*rx.borrow(), LinkState::Reconnecting);
                tokio::task::yield_now().await;
            }
            assert_eq!(echo(&mut old, b"old").await, *b"old");
            closed(&mut TcpStream::connect(addr).await.unwrap()).await;
            advance(Duration::from_secs(26)).await;
            if recover {
                rx.wait_for(|s| *s == LinkState::Active).await.unwrap();
                assert_eq!(
                    echo(&mut TcpStream::connect(addr).await.unwrap(), b"new").await,
                    *b"new"
                );
                assert_eq!(upgrades.load(SeqCst), 4);
                cancel.cancel();
                task.await.unwrap().unwrap();
            } else {
                while upgrades.load(SeqCst) < 4 {
                    tokio::task::yield_now().await;
                }
                advance(Duration::from_millis(1001)).await;
                assert_eq!(task.await.unwrap().unwrap_err().code, "forwardTimeout");
                closed(&mut old).await;
            }
        })
        .await;
    }
}
