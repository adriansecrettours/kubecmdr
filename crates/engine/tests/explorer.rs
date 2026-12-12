use kubecmdr_core::*;
use kubecmdr_engine::Engine;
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
const CORE: &str = include_str!("../../../fixtures/cluster/core.json");
const POD: &str = r#"{"kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"old"},"spec":{"containers":[{"name":"sidecar"},{"name":"worker"}]}}"#;
const EVENTS: &str =
    r#"{"items":[{"involvedObject":{"uid":"old"}},{"involvedObject":{"uid":"new"}}]}"#;
#[derive(Clone)]
struct Fake(
    String,
    Vec<u8>,
    AccountId,
    Arc<std::sync::atomic::AtomicBool>,
);
#[async_trait::async_trait]
impl Provider for Fake {
    async fn resolve(&self, _: &Selection) -> KResult<Target> {
        Target::new(
            &self.0,
            Trust::CaPem(self.1.clone()),
            Auth::Credential(Arc::new(AccessToken::new("fake"))),
        )
    }
    async fn accounts(&self) -> KResult<Vec<AccountRef>> {
        Ok(vec![AccountRef {
            id: self.2,
            provider: ProviderKind::Google,
            label: "test".into(),
        }])
    }
    async fn forget(&self, _: AccountId) -> KResult<()> {
        if self.3.swap(false, std::sync::atomic::Ordering::SeqCst) {
            return Err(AppError::new("profile", "settings", "Try again.", true));
        }
        Ok(())
    }
}
impl Fake {
    fn register(&self, e: &Engine) -> SessionId {
        let mut r = Registry::new(Mode::LocalWeb);
        r.register(ProviderKind::Google, Arc::new(self.clone()))
            .unwrap();
        e.register(r)
    }
    fn connect(&self) -> Command {
        Command::Connect {
            selection: Selection::Google {
                account: self.2,
                project: "p".into(),
                location: "l".into(),
                cluster: "c".into(),
                endpoint: Endpoint::Dns,
            },
        }
    }
}
async fn server(script: Vec<(u16, &'static str)>) -> (Fake, Arc<Mutex<Vec<String>>>) {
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
    let provider = Fake(
        format!("https://{}", listener.local_addr().unwrap()),
        cert.cert.pem().into_bytes(),
        AccountId::new(),
        Arc::default(),
    );
    let trace = Arc::new(Mutex::new(Vec::new()));
    let requests = trace.clone();
    tokio::spawn(async move {
        let tls = TlsAcceptor::from(Arc::new(tls));
        for (status, body) in script {
            let (socket, _) = listener.accept().await.unwrap();
            let mut stream = BufReader::new(tls.accept(socket).await.unwrap());
            let mut line = String::new();
            stream.read_line(&mut line).await.unwrap();
            requests.lock().unwrap().push(line.clone());
            loop {
                line.clear();
                if stream.read_line(&mut line).await.unwrap() == 0 || line == "\r\n" {
                    break;
                }
            }
            if body == "follow" {
                stream
                    .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nhi\r\n")
                    .await
                    .unwrap();
                let observed = requests.clone();
                tokio::spawn(async move {
                    if !matches!(stream.read_line(&mut line).await, Ok(n) if n>0) {
                        observed.lock().unwrap().push("closed".into());
                    }
                });
                continue;
            }
            stream.write_all(format!("HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
            let _ = stream.shutdown().await;
        }
    });
    (provider, trace)
}
async fn select(e: &Engine, p: &Fake, id: SessionId) -> ObjectRef {
    let Reply::Connected { connection, .. } = e.call(id, p.connect()).await.unwrap() else {
        panic!()
    };
    let Reply::Kinds { kinds } = e.call(id, Command::Kinds { connection }).await.unwrap() else {
        panic!()
    };
    assert_eq!(kinds[0].section, "Workloads");
    ObjectRef {
        view: View {
            connection,
            resource: kinds[0].id,
            namespace: Some("prod".into()),
            generation: 9,
        },
        namespace: Some("prod".into()),
        name: "api".into(),
        uid: "old".into(),
    }
}
fn logs(object: &ObjectRef, container: &str) -> Subscription {
    Subscription::PodLogs {
        object: object.clone(),
        container: container.into(),
        follow: true,
    }
}
async fn stopped(feed: &mut Feed) {
    assert!(timeout(Duration::from_secs(1), feed.recv())
        .await
        .unwrap()
        .is_none())
}
#[tokio::test]
async fn logs_and_events_follow_selected_uid() {
    let (p, trace) = server(vec![
        (200, CORE),
        (200, "{}"),
        (200, POD),
        (200, EVENTS),
        (200, POD),
        (200, "hello 🌱"),
        (200, POD),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let object = select(&e, &p, id).await;
    let Reply::Details { yaml, .. } = e
        .call(
            id,
            Command::Details {
                object: object.clone(),
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    assert!(yaml.contains("name: worker"));
    let Reply::Events { events } = e
        .call(
            id,
            Command::Events {
                object: object.clone(),
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(events.len(), 1);
    assert!(events
        .iter()
        .all(|v| v["involvedObject"]["uid"] == object.uid));
    let mut feed = e.subscribe(id, logs(&object, "worker")).await.unwrap();
    let output = timeout(Duration::from_secs(2), async {
        let mut output = String::new();
        loop {
            let frame = feed.recv().await.unwrap().unwrap();
            assert_eq!(frame.generation, 9);
            match frame.payload {
                Payload::Log { chunk } => output.push_str(&chunk),
                Payload::End => break,
                other => panic!("Unexpected log frame: {other:?}"),
            }
        }
        output
    })
    .await
    .unwrap();
    assert_eq!(output, "hello 🌱");
    e.call(id, p.connect()).await.unwrap();
    stopped(&mut feed).await;
    let t = trace.lock().unwrap();
    assert!(t[3]
        .starts_with("GET /api/v1/namespaces/prod/events?fieldSelector=involvedObject.uid%3Dold "));
    assert!(t[5].starts_with(
        "GET /api/v1/namespaces/prod/pods/api/log?container=worker&tailLines=200&follow=true "
    ));
}

#[tokio::test]
async fn recreated_deleted_and_denied_reads_are_scoped() {
    const NEW: &str = r#"{"kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"new"}}"#;
    let (p, trace) = server(vec![
        (200, CORE),
        (200, "{}"),
        (403, "private"),
        (404, "private"),
        (200, NEW),
        (200, POD),
        (200, POD),
        (200, "wrong"),
        (200, NEW),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let object = select(&e, &p, id).await;
    let mut foreign = object.clone();
    foreign.namespace = Some("other".into());
    assert!(e.subscribe(id, logs(&foreign, "worker")).await.is_err());
    foreign = object.clone();
    foreign.name = "../secrets".into();
    assert!(e
        .call(id, Command::Details { object: foreign })
        .await
        .is_err());
    let err = e
        .call(
            id,
            Command::Events {
                object: object.clone(),
            },
        )
        .await
        .unwrap_err();
    assert_eq!(err.code, "forbidden");
    assert!(!err.message.contains("private"));
    assert_eq!(
        e.call(
            id,
            Command::Details {
                object: object.clone()
            }
        )
        .await
        .unwrap_err()
        .code,
        "notFound"
    );
    assert_eq!(
        e.subscribe(id, logs(&object, "worker"))
            .await
            .err()
            .unwrap()
            .code,
        "notFound"
    );
    assert_eq!(
        e.subscribe(id, logs(&object, "wrong"))
            .await
            .err()
            .unwrap()
            .code,
        "invalidResource"
    );
    assert_eq!(
        e.subscribe(id, logs(&object, "worker"))
            .await
            .err()
            .unwrap()
            .code,
        "notFound"
    );
    let trace = trace.lock().unwrap();
    assert_eq!(trace.len(), 9);
    assert_eq!(trace.iter().filter(|l| l.contains("/log?")).count(), 1);
    assert!(trace
        .iter()
        .all(|l| l.starts_with("GET ") && !l.contains("secrets")));
}
#[tokio::test]
async fn replacement_is_scoped_but_forget_cancels_both_local_tabs() {
    let (p, _) = server(vec![
        (200, CORE),
        (200, "{}"),
        (200, CORE),
        (200, "{}"),
        (200, CORE),
        (200, "{}"),
    ])
    .await;
    let e = Engine::default();
    let a = p.register(&e);
    let b = p.register(&e);
    let first = select(&e, &p, a).await;
    let second = select(&e, &p, b).await;
    assert!(e.subscribe(a, logs(&second, "worker")).await.is_err());
    assert!(e
        .call(
            a,
            Command::Disconnect {
                connection: second.view.connection
            }
        )
        .await
        .is_err());
    let newer = select(&e, &p, a).await;
    assert!(e
        .call(
            a,
            Command::Kinds {
                connection: first.view.connection
            }
        )
        .await
        .is_err());
    let watch = |object: ObjectRef| Subscription::View { view: object.view };
    let mut left = e.subscribe(a, watch(newer)).await.unwrap();
    let mut right = e.subscribe(b, watch(second)).await.unwrap();
    e.call(a, Command::Forget { account: p.2 }).await.unwrap();
    stopped(&mut left).await;
    stopped(&mut right).await;
    assert!(e.call(b, p.connect()).await.is_err());
}
#[tokio::test]
async fn disconnect_logout_and_expiry_stop_watches() {
    for action in 0..3 {
        let (p, _) = server(vec![(200, CORE), (200, "{}")]).await;
        let e = Engine::default();
        let id = p.register(&e);
        let object = select(&e, &p, id).await;
        let connection = object.view.connection;
        let mut feed = e
            .subscribe(id, Subscription::View { view: object.view })
            .await
            .unwrap();
        match action {
            0 => {
                e.call(id, Command::Disconnect { connection })
                    .await
                    .unwrap();
            }
            1 => {
                e.call(id, Command::Logout).await.unwrap();
            }
            _ => e.expire(id),
        }
        stopped(&mut feed).await;
        assert!(e.call(id, Command::Kinds { connection }).await.is_err());
        assert_eq!(e.call(id, Command::Capabilities).await.is_ok(), action == 0);
    }
}
#[tokio::test]
async fn mixed_exec_credentials_rejected_before_connection() {
    let local = Arc::new(kubecmdr_local::LocalSources::default());
    let source = local.add(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fixtures/local/mixed.yaml"
    ));
    let mut registry = Registry::new(Mode::Desktop);
    registry.register(ProviderKind::Kubeconfig, local).unwrap();
    let e = Engine::default();
    let owner = e.register(registry);
    let err = e
        .call(
            owner,
            Command::Connect {
                selection: Selection::Local {
                    source,
                    context: "test".into(),
                },
            },
        )
        .await
        .unwrap_err();
    assert_eq!(err.code, "unsupported_auth");
}

#[tokio::test]
async fn dropping_follow_closes_the_upstream_socket() {
    let (p, trace) = server(vec![
        (200, CORE),
        (200, "{}"),
        (200, POD),
        (200, "follow"),
        (200, POD),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let pod = select(&e, &p, id).await;
    let mut feed = e.subscribe(id, logs(&pod, "sidecar")).await.unwrap();
    let frame = timeout(Duration::from_secs(2), feed.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(matches!(frame.payload,Payload::Log{chunk} if chunk=="hi"));
    drop(feed);
    timeout(Duration::from_secs(2), async {
        while !trace.lock().unwrap().iter().any(|s| s == "closed") {
            tokio::task::yield_now().await
        }
    })
    .await
    .unwrap();
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn offline_choices_and_reconnect_with_fresh_source_ids() -> KResult<()> {
    use kubecmdr_local::{LocalHost, Profile};
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let host = LocalHost::new(Profile::Desktop, home)?;
    let engine = Engine::default();
    let id = engine.register(host.registry()?);
    host.add_kubeconfig(home.join("missing"))?;
    let file = home.join("config");
    std::fs::write(
        &file,
        "contexts:
- name: chosen
  context: {cluster: c, user: u, namespace: app}
clusters:
- name: c
  cluster: {server: https://fixture.invalid}
users:
- name: u
  user: {token: synthetic-private-value}",
    )
    .unwrap();
    let source = host.add_kubeconfig(file)?;
    let Reply::Sources { sources, .. } = engine.call(id, Command::Sources).await? else {
        panic!()
    };
    assert_eq!(sources.len(), 2);
    assert_eq!(sources[1].contexts[0].name, "chosen");
    let selection = Selection::Local {
        source,
        context: "chosen".into(),
    };
    let save = Command::SaveConnection {
        selection: selection.clone(),
        label: Some("Example".into()),
    };
    assert!(engine.call(id, save.clone()).await.is_err());
    engine.call(id, Command::Connect { selection }).await?;
    engine.call(id, save).await?;
    engine.expire(id);
    assert!(!std::fs::read_to_string(Profile::Desktop.path(home))
        .unwrap()
        .contains("synthetic-private-value"));
    let original = std::fs::read(home.join("config")).unwrap();
    std::fs::write(home.join("config"), "malformed").unwrap();
    let second = engine.register(LocalHost::new(Profile::Desktop, home)?.registry()?);
    let Reply::LocalChoices { saved, .. } = engine.call(second, Command::LocalChoices).await?
    else {
        panic!()
    };
    assert_eq!(saved[0].label, "Example");
    assert!(
        matches!(&saved[0].selection,Selection::Local{source:new,context} if *new!=source && context=="chosen")
    );
    assert!(engine
        .call(
            second,
            Command::Connect {
                selection: saved[0].selection.clone()
            }
        )
        .await
        .is_err());
    std::fs::write(home.join("config"), original).unwrap();
    let Reply::Connected { namespace, .. } = engine
        .call(
            second,
            Command::Connect {
                selection: saved[0].selection.clone(),
            },
        )
        .await?
    else {
        panic!()
    };
    assert_eq!(namespace, "app");
    Ok(())
}

#[tokio::test]
async fn forget_save_failure_cancels_active_bindings_and_allows_retry() {
    let (p, _) = server(vec![(200, CORE), (200, "{}")]).await;
    let e = Engine::default();
    let a = p.register(&e);
    let b = p.register(&e);
    let connection = select(&e, &p, b).await.view.connection;
    p.3.store(true, std::sync::atomic::Ordering::SeqCst);
    let forget = Command::Forget { account: p.2 };
    assert!(e.call(a, forget.clone()).await.is_err());
    assert!(e.call(b, Command::Kinds { connection }).await.is_err());
    assert!(matches!(e.call(a, forget).await, Ok(Reply::Forgotten)));
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn managing_trusted_contexts_requires_existing_references() -> KResult<()> {
    use kubecmdr_local::{LocalHost, Profile};
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let host = LocalHost::new(Profile::Desktop, home)?;
    let file = home.join("config");
    let config = "contexts:
- {name: one, context: {cluster: c, user: u}}
- {name: two, context: {cluster: c, user: u}}
- {name: three, context: {cluster: c, user: u}}
clusters:
- {name: c, cluster: {server: https://fixture.invalid}}
users:
- {name: u, user: {token: synthetic}}";
    std::fs::write(&file, config).unwrap();
    let source = host.add_kubeconfig(&file)?;
    let engine = Engine::default();
    let id = engine.register(host.registry()?);
    let select = |name: &str| Selection::Local {
        source,
        context: name.into(),
    };
    let edit = |name: &str, label: &str, context: Option<&str>| Command::EditConnection {
        selection: select(name),
        label: label.into(),
        context: context.map(str::to_string),
    };
    let remove = |name: &str| Command::RemoveConnection {
        selection: select(name),
    };
    for name in ["one", "two"] {
        let selection = select(name);
        engine
            .call(
                id,
                Command::Connect {
                    selection: selection.clone(),
                },
            )
            .await?;
        engine
            .call(
                id,
                Command::SaveConnection {
                    selection,
                    label: None,
                },
            )
            .await?;
    }
    for cmd in [
        edit("three", "Missing", None),
        remove("three"),
        edit("one", " ", None),
        edit("one", "a\nb", None),
        edit("one", &"x".repeat(257), None),
        edit("one", "Duplicate", Some("two")),
        edit("one", "Invalid", Some("unknown")),
    ] {
        assert!(engine.call(id, cmd).await.is_err());
    }
    engine
        .call(id, edit("one", " Stage ", Some("three")))
        .await?;
    assert!(engine.call(id, remove("one")).await.is_err());
    engine.call(id, remove("two")).await?;
    assert!(engine.call(id, remove("two")).await.is_err());
    let other = engine.register(host.registry()?);
    let Reply::LocalChoices { saved, .. } = engine.call(other, Command::LocalChoices).await? else {
        panic!()
    };
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0].label, "Stage");
    assert_eq!(saved[0].selection, select("three"));
    assert_eq!(std::fs::read_to_string(file).unwrap(), config);
    // Removing the reference leaves the original active selection intact.
    engine
        .call(
            id,
            Command::SaveConnection {
                selection: select("two"),
                label: None,
            },
        )
        .await?;
    Ok(())
}

#[tokio::test]
async fn cluster_info_requires_ownership_and_cancels_pending_list_on_drop() {
    let (p, trace) = server(vec![(200, CORE), (200, "{}"), (200, "follow")]).await;
    let e = Engine::default();
    let id = p.register(&e);
    let object = select(&e, &p, id).await;
    let request = Subscription::ClusterInfo {
        view: ClusterView {
            connection: object.view.connection,
            generation: 1,
        },
    };
    assert!(e.subscribe(p.register(&e), request.clone()).await.is_err());
    let feed = e.subscribe(id, request).await.unwrap();
    timeout(Duration::from_secs(2), async {
        while trace.lock().unwrap().len() < 3 {
            tokio::task::yield_now().await;
        }
        drop(feed);
        while !trace.lock().unwrap().iter().any(|r| r == "closed") {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
}
