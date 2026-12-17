mod history;
#[path = "support/volume.rs"]
mod volume_owner;
mod yaml;

use kubecmdr_core::*;
use kubecmdr_engine::Engine;
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use tokio::time::{timeout, Duration};
#[path = "support/cluster.rs"]
mod cluster;
use cluster::{wait_for_marker, CORE, RUNNING};
const POD: &str = r#"{"kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"old"},"spec":{"containers":[{"name":"sidecar"},{"name":"worker"}]}}"#;
const EVENTS: &str =
    r#"{"items":[{"involvedObject":{"uid":"old"}},{"involvedObject":{"uid":"new"}}]}"#;
#[derive(Clone)]
struct Fake(
    String,
    Vec<u8>,
    AccountId,
    Arc<std::sync::atomic::AtomicBool>,
    Option<Arc<dyn HistorySource>>,
);
#[async_trait::async_trait]
impl Provider for Fake {
    async fn resolve(&self, _: &Selection) -> KResult<Target> {
        let mut target = Target::new(
            &self.0,
            Trust::CaPem(self.1.clone()),
            Auth::Credential(Arc::new(AccessToken::new("fake"))),
        )?;
        target.history = self.4.clone();
        Ok(target)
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
async fn server(script: Vec<(u16, &str)>) -> (Fake, Arc<Mutex<Vec<String>>>) {
    let cluster = cluster::server(script).await;
    let provider = Fake(
        cluster.endpoint,
        cluster.ca,
        AccountId::new(),
        Arc::default(),
        None,
    );
    (provider, cluster.trace)
}
async fn select(e: &Engine, p: &Fake, id: SessionId) -> ObjectRef {
    let Reply::Connected { connection, .. } = e.call(id, p.connect()).await.unwrap() else {
        panic!()
    };
    let Reply::Kinds { kinds, .. } = e.call(id, Command::Kinds { connection }).await.unwrap()
    else {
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
        previous: false,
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
    enable_files(&e, id, &object).await;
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
    assert!(!trace.lock().unwrap().iter().any(|r| r.contains("/exec?")));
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

#[cfg(any(target_os = "macos", windows))]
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

#[cfg(any(target_os = "macos", windows))]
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
    check_snapshot_ownership_and_drop(|view| Subscription::ClusterInfo { view }).await;
}

#[tokio::test]
async fn workloads_require_ownership_and_cancel_pending_list_on_drop() {
    check_snapshot_ownership_and_drop(|view| Subscription::Workloads { view }).await;
}

async fn check_snapshot_ownership_and_drop(subscription: fn(ClusterView) -> Subscription) {
    let (p, trace) = server(vec![(200, CORE), (200, "{}"), (200, "follow")]).await;
    let e = Engine::default();
    let id = p.register(&e);
    let object = select(&e, &p, id).await;
    let request = subscription(ClusterView {
        connection: object.view.connection,
        generation: 1,
    });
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

const METRICS_GROUP: &str =
    r#"{"groups":[{"name":"metrics.k8s.io","preferredVersion":{"version":"v1beta1"}}]}"#;
const POD_API: &str =
    r#"{"resources":[{"name":"pods","kind":"PodMetrics","namespaced":true,"verbs":["get"]}]}"#;
const SAMPLE: &str = r#"{"apiVersion":"metrics.k8s.io/v1beta1","kind":"PodMetrics",
    "metadata":{"name":"api","namespace":"prod"},"timestamp":"2026-03-01T04:05:06Z",
    "containers":[{"name":"worker","usage":{"cpu":"125000000n","memory":"1536Mi"}},
                  {"name":"sidecar","usage":{"cpu":"invalid"}}]}"#;

fn metrics(object: &ObjectRef) -> Subscription {
    Subscription::PodMetrics {
        object: object.clone(),
    }
}

#[tokio::test]
async fn pod_metrics_get_only_is_a_scoped_one_shot() {
    let (p, trace) = server(vec![
        (200, CORE),
        (200, METRICS_GROUP),
        (200, POD_API),
        (200, POD),
        (200, SAMPLE),
        (200, POD),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let mut pod = select(&e, &p, id).await;
    assert!(e.subscribe(p.register(&e), metrics(&pod)).await.is_err());
    let Reply::Kinds { kinds, .. } = e
        .call(
            id,
            Command::Kinds {
                connection: pod.view.connection,
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    assert!(kinds.iter().all(|k| k.group != "metrics.k8s.io"));
    let mut wrong = pod.clone();
    wrong.view.resource = kinds.iter().find(|k| k.kind == "Node").unwrap().id;
    let mut foreign = pod.clone();
    foreign.namespace = Some("other".into());
    for object in [
        wrong,
        foreign,
        ObjectRef {
            uid: String::new(),
            ..pod.clone()
        },
        ObjectRef {
            name: "../secrets".into(),
            ..pod.clone()
        },
    ] {
        assert_eq!(
            e.subscribe(id, metrics(&object)).await.err().unwrap().code,
            "invalidResource"
        );
    }
    pod.view.namespace = None;
    let mut feed = e.subscribe(id, metrics(&pod)).await.unwrap();
    let first = feed.recv().await.unwrap().unwrap();
    assert_eq!((first.generation, first.sequence), (9, 1));
    let Payload::PodMetrics {
        timestamp,
        containers,
        partial,
    } = first.payload
    else {
        panic!()
    };
    assert_eq!(timestamp.as_deref(), Some("2026-03-01T04:05:06Z"));
    assert!(!partial);
    assert_eq!(containers.len(), 2);
    assert_eq!(containers[0].name, "worker");
    assert_eq!(
        (containers[0].cpu, containers[0].memory),
        (Some(0.125), Some(1.5))
    );
    assert_eq!(containers[1].name, "sidecar");
    assert_eq!((containers[1].cpu, containers[1].memory), (None, None));
    let last = feed.recv().await.unwrap().unwrap();
    assert_eq!(
        (last.subscription, last.generation, last.sequence),
        (first.subscription, 9, 2)
    );
    assert!(matches!(last.payload, Payload::End));
    stopped(&mut feed).await;
    let trace = trace.lock().unwrap();
    assert_eq!(trace.len(), 6);
    assert!(trace[3].starts_with("GET /api/v1/namespaces/prod/pods/api "));
    assert!(trace[4].starts_with("GET /apis/metrics.k8s.io/v1beta1/namespaces/prod/pods/api "));
    assert_eq!(trace[3], trace[5]);
}

#[tokio::test]
async fn pod_metrics_rejects_replacements_bad_samples_and_denials() {
    const NEW: &str = r#"{"kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"new"}}"#;
    const STALE: &str =
        r#"{"metadata":{"name":"api","namespace":"prod","uid":"new"},"containers":[]}"#;
    const FOREIGN: &str = r#"{"metadata":{"name":"api","namespace":"other"},"containers":[]}"#;
    const REPEAT: &str = r#"{"metadata":{"name":"api","namespace":"prod"},"containers":[{"name":"worker","usage":{}},{"name":"worker","usage":{}}]}"#;
    const STRAY: &str = r#"{"metadata":{"name":"api","namespace":"prod"},"containers":[{"name":"different","usage":{}}]}"#;
    let (p, trace) = server(vec![
        (200, CORE),
        (200, METRICS_GROUP),
        (200, POD_API),
        (200, NEW),
        (200, POD),
        (403, "private"),
        (200, POD),
        (200, SAMPLE),
        (200, NEW),
        (200, POD),
        (200, STALE),
        (200, POD),
        (200, FOREIGN),
        (200, POD),
        (200, REPEAT),
        (200, POD),
        (200, STRAY),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let pod = select(&e, &p, id).await;
    for code in [
        "notFound",
        "forbidden",
        "notFound",
        "notFound",
        "notFound",
        "invalidResponse",
        "invalidResponse",
    ] {
        let mut feed = e.subscribe(id, metrics(&pod)).await.unwrap();
        let err = feed.recv().await.unwrap().unwrap_err();
        assert_eq!(err.code, code);
        assert!(!err.message.contains("private"));
        stopped(&mut feed).await;
    }
    assert_eq!(trace.lock().unwrap().len(), 17);
}

#[tokio::test]
async fn pod_metrics_requires_get_discovery_and_preserves_denial() {
    const LIST_ONLY: &str =
        r#"{"resources":[{"name":"pods","kind":"PodMetrics","namespaced":true,"verbs":["list"]}]}"#;
    for (status, code) in [(200, "notFound"), (403, "forbidden")] {
        let (p, trace) = server(vec![(200, CORE), (200, METRICS_GROUP), (status, LIST_ONLY)]).await;
        let e = Engine::default();
        let id = p.register(&e);
        let pod = select(&e, &p, id).await;
        let mut feed = e.subscribe(id, metrics(&pod)).await.unwrap();
        assert_eq!(feed.recv().await.unwrap().unwrap_err().code, code);
        assert_eq!(trace.lock().unwrap().len(), 3);
    }
}

#[tokio::test]
async fn pod_metrics_cancellation_closes_pending_read() {
    let (p, trace) = server(vec![
        (200, CORE),
        (200, METRICS_GROUP),
        (200, POD_API),
        (200, POD),
        (200, "follow"),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let pod = select(&e, &p, id).await;
    let feed = e.subscribe(id, metrics(&pod)).await.unwrap();
    timeout(Duration::from_secs(2), async {
        while trace.lock().unwrap().len() < 5 {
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

#[tokio::test]
async fn pod_metrics_v1_rejects_uidless_data_older_than_the_pod() {
    const V1: &str =
        r#"{"groups":[{"name":"metrics.k8s.io","preferredVersion":{"version":"v1"}}]}"#;
    const CURRENT: &str = r#"{"kind":"Pod","apiVersion":"v1",
        "metadata":{"name":"api","namespace":"prod","uid":"old","creationTimestamp":"2026-03-01T04:05:06Z"},
        "spec":{"initContainers":[{"name":"init"}],"containers":[{"name":"worker"}]},
        "status":{"containerStatuses":[{"name":"worker","state":{"running":{}}}]}}"#;
    const EARLIER: &str = r#"{"apiVersion":"metrics.k8s.io/v1","timestamp":"2026-03-01T04:05:05Z",
        "metadata":{"name":"api","namespace":"prod"},"containers":[{"name":"init","usage":{"cpu":"0"}}]}"#;
    const VALID: &str = r#"{"apiVersion":"metrics.k8s.io/v1","timestamp":"2026-03-01T04:05:07Z",
        "metadata":{"name":"api","namespace":"prod","uid":"old"},"containers":[{"name":"init","usage":{"cpu":"0"}}]}"#;
    let (p, trace) = server(vec![
        (200, CORE),
        (200, V1),
        (200, POD_API),
        (200, CURRENT),
        (200, EARLIER),
        (200, CURRENT),
        (200, VALID),
        (200, CURRENT),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let pod = select(&e, &p, id).await;
    let mut stale = e.subscribe(id, metrics(&pod)).await.unwrap();
    assert_eq!(stale.recv().await.unwrap().unwrap_err().code, "notFound");
    let mut valid = e.subscribe(id, metrics(&pod)).await.unwrap();
    let Payload::PodMetrics {
        containers,
        partial,
        ..
    } = valid.recv().await.unwrap().unwrap().payload
    else {
        panic!()
    };
    assert_eq!(containers[0].cpu, Some(0.));
    assert!(partial);
    assert!(trace.lock().unwrap()[6]
        .starts_with("GET /apis/metrics.k8s.io/v1/namespaces/prod/pods/api "));
}

#[tokio::test]
async fn files_consent_is_connection_scoped() {
    let (p, _) = server(vec![]).await;
    let e = Engine::default();
    let a = p.register(&e);
    let b = p.register(&e);
    let connect = async |id| {
        let Reply::Connected { connection, .. } = e.call(id, p.connect()).await.unwrap() else {
            panic!()
        };
        connection
    };
    struct Access {
        enabled: bool,
    }
    let access = async |id, connection, enable| {
        let Reply::FileAccess { allowed, enabled } = e
            .call(id, Command::FileAccess { connection, enable })
            .await
            .unwrap()
        else {
            panic!()
        };
        assert!(allowed);
        Access { enabled }
    };
    let first = connect(a).await;
    assert!(!access(a, first, false).await.enabled);
    assert!(access(a, first, true).await.enabled);
    assert!(access(a, first, false).await.enabled);
    let second_session = access(b, connect(b).await, false).await;
    assert!(!second_session.enabled);
    let query = Command::FileAccess {
        connection: first,
        enable: false,
    };
    assert!(e.call(b, query.clone()).await.is_err());
    let reconnected = access(a, connect(a).await, false).await;
    assert!(!reconnected.enabled);
    assert!(e.call(a, query).await.is_err());
}

fn files(object: &ObjectRef) -> Subscription {
    Subscription::PodFiles {
        object: object.clone(),
        container: "worker".into(),
        path: "/".into(),
        action: FileAction::List,
    }
}

async fn enable_files(e: &Engine, id: SessionId, object: &ObjectRef) {
    assert!(matches!(
        e.call(
            id,
            Command::FileAccess {
                connection: object.view.connection,
                enable: true
            }
        )
        .await
        .unwrap(),
        Reply::FileAccess { enabled: true, .. }
    ));
}

async fn listing_result(current: &str) -> KResult<()> {
    let (p, trace) = server(vec![
        (200, CORE),
        (200, "{}"),
        (200, RUNNING),
        (101, "41ed\n"),
        (101, "81a4\x0012\x0017\x00/-a\nb\0"),
        (200, current),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let obj = select(&e, &p, id).await;
    enable_files(&e, id, &obj).await;
    let mut feed = e.subscribe(id, files(&obj)).await.unwrap();
    let frame = feed.recv().await.unwrap()?;
    assert_eq!((frame.sequence, frame.generation), (1, 9));
    assert!(
        matches!(frame.payload,Payload::PodFiles{result:FileResult::Listing{entries,partial:false}} if entries.len()==1 && entries[0].name=="-a\nb")
    );
    let end = feed.recv().await.unwrap().unwrap();
    assert_eq!(
        (end.sequence, end.generation, end.subscription),
        (2, 9, frame.subscription)
    );
    assert!(matches!(end.payload, Payload::End));
    stopped(&mut feed).await;
    let requests = trace.lock().unwrap();
    assert!(
        requests[3].contains("/pods/api/exec?container=worker")
            && requests[3].contains("command=stat")
    );
    assert!(requests[4].contains("command=find"));
    Ok(())
}

#[tokio::test]
async fn files_replacement() {
    listing_result(RUNNING).await.unwrap();
    let changed_uid = listing_result(&RUNNING.replace("old", "new")).await;
    let changed_id = listing_result(&RUNNING.replace("id1", "id2")).await;
    let changed_restart_count = listing_result(&RUNNING.replace(":0", ":1")).await;
    assert!(changed_uid.is_err());
    assert!(changed_id.is_err());
    assert!(changed_restart_count.is_err());
    assert_eq!(changed_uid.unwrap_err().code, "notFound");
    assert_eq!(changed_id.unwrap_err().code, "filesChanged");
    assert_eq!(changed_restart_count.unwrap_err().code, "filesChanged");
}

#[tokio::test]
async fn files_access() {
    let (p, trace) = server(vec![
        (200, CORE),
        (200, "{}"),
        (200, CORE),
        (200, "{}"),
        (200, POD),
        (200, RUNNING),
        (403, "private"),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let other = p.register(&e);
    let obj = select(&e, &p, id).await;
    let tab = select(&e, &p, other).await;
    let count = || {
        trace
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.contains("/exec?"))
            .count()
    };
    assert!(e.subscribe(id, files(&obj)).await.is_err());
    let disabled_exec_count = count();
    assert_eq!(disabled_exec_count, 0);
    enable_files(&e, id, &obj).await;
    assert!(e.subscribe(other, files(&tab)).await.is_err());
    enable_files(&e, other, &tab).await;
    assert!(e.subscribe(other, files(&obj)).await.is_err());
    let other_session_exec_count = count();
    assert_eq!(other_session_exec_count, 0);
    for code in ["filesStopped", "filesExecDenied"] {
        let mut feed = e.subscribe(id, files(&obj)).await.unwrap();
        let err = feed.recv().await.unwrap().unwrap_err();
        assert_eq!(err.code, code);
        assert!(!err.message.contains("private"));
        stopped(&mut feed).await;
        assert_eq!(count(), usize::from(code == "filesExecDenied"));
    }
}

#[tokio::test]
async fn files_cancel() {
    for drop_feed in [true, false] {
        let (p, trace) = server(vec![
            (200, CORE),
            (200, "{}"),
            (200, RUNNING),
            (101, "pending"),
        ])
        .await;
        let e = Engine::default();
        let id = p.register(&e);
        let obj = select(&e, &p, id).await;
        enable_files(&e, id, &obj).await;
        let mut feed = e.subscribe(id, files(&obj)).await.unwrap();
        wait_for_marker(&trace, "pending").await;
        if drop_feed {
            drop(feed);
        } else {
            e.expire(id);
            let late_frames = usize::from(feed.recv().await.is_some());
            assert_eq!(late_frames, 0);
        }
        wait_for_marker(&trace, "closed").await;
        let closed = trace.lock().unwrap().iter().any(|r| r == "closed");
        assert!(closed);
    }
}

#[tokio::test]
async fn files_deadline_and_limit() {
    let (p, trace) = server(vec![
        (200, CORE),
        (200, "{}"),
        (200, RUNNING),
        (101, "pending"),
        (200, POD),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let obj = select(&e, &p, id).await;
    enable_files(&e, id, &obj).await;
    let mut feed = e.subscribe(id, files(&obj)).await.unwrap();
    wait_for_marker(&trace, "pending").await;
    let second = e.subscribe(id, files(&obj)).await.unwrap();
    assert!(e.subscribe(id, files(&obj)).await.is_err());
    drop(second);
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(11)).await;
    assert_eq!(feed.recv().await.unwrap().unwrap_err().code, "filesTimeout");
    tokio::time::resume();
    wait_for_marker(&trace, "closed").await;
    assert!(e.subscribe(id, files(&obj)).await.is_ok());
}

#[tokio::test]
async fn files_bad_ca() {
    let (p, trace) = server(vec![
        (200, CORE),
        (200, "{}"),
        (200, RUNNING),
        (101, "bad-ca"),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let obj = select(&e, &p, id).await;
    enable_files(&e, id, &obj).await;
    let mut feed = e.subscribe(id, files(&obj)).await.unwrap();
    assert_eq!(feed.recv().await.unwrap().unwrap_err().code, "tls");
    wait_for_marker(&trace, "rejected").await;
    assert!(!trace.lock().unwrap().iter().any(|r| r.contains("/exec?")));
}

#[tokio::test]
async fn flux_graph_transport_checks_owner_and_returns_one_snapshot_then_end() {
    let (p, trace) = server(vec![
        (200, CORE),
        (200, r#"{"groups":[{"name":"kustomize.toolkit.fluxcd.io","preferredVersion":{"version":"v1"}}]}"#),
        (200, r#"{"resources":[{"name":"kustomizations","kind":"Kustomization","namespaced":true,"verbs":["list"]}]}"#),
        (200, r#"{"metadata":{"namespace":"prod","name":"checkout","uid":"current"},"status":{"inventory":{"entries":[]}}}"#),
    ]).await;
    let e = Engine::default();
    let id = p.register(&e);
    let Reply::Connected { connection, .. } = e.call(id, p.connect()).await.unwrap() else {
        panic!()
    };
    let Reply::Kinds { kinds, .. } = e.call(id, Command::Kinds { connection }).await.unwrap()
    else {
        panic!()
    };
    let resource = kinds.iter().find(|k| k.kind == "Kustomization").unwrap().id;
    let request = Subscription::FluxGraph {
        object: ObjectRef {
            view: View {
                connection,
                resource,
                namespace: Some("prod".into()),
                generation: 19,
            },
            namespace: Some("prod".into()),
            name: "checkout".into(),
            uid: "current".into(),
        },
    };
    assert!(e.subscribe(p.register(&e), request.clone()).await.is_err());
    assert_eq!(trace.lock().unwrap().len(), 3);
    let mut feed = e.subscribe(id, request).await.unwrap();
    let first = feed.recv().await.unwrap().unwrap();
    let Payload::FluxGraph { snapshot } = first.payload else {
        panic!()
    };
    assert_eq!(snapshot.root.row.uid, "current");
    assert_eq!((first.generation, first.sequence), (19, 1));
    let end = feed.recv().await.unwrap().unwrap();
    assert_eq!(end.subscription, first.subscription);
    assert_eq!((end.generation, end.sequence), (19, 2));
    assert!(matches!(end.payload, Payload::End));
    assert!(feed.recv().await.is_none());
    assert_eq!(trace.lock().unwrap().len(), 4);
}

#[tokio::test]
async fn flux_summary_checks_ownership_and_skips_unsupported_kinds() {
    let (p, trace) = server(vec![(200, CORE), (200, "{}"), (200, "follow")]).await;
    let e = Engine::default();
    let id = p.register(&e);
    let object = select(&e, &p, id).await;
    let view = ClusterView {
        connection: object.view.connection,
        generation: 1,
    };
    let request = Subscription::Flux {
        view: view.clone(),
        parent: None,
    };
    assert!(e.subscribe(p.register(&e), request.clone()).await.is_err());
    assert!(e
        .subscribe(
            id,
            Subscription::Flux {
                view,
                parent: Some(object.clone())
            }
        )
        .await
        .is_err());
    let mut branch = e
        .subscribe(
            id,
            Subscription::Flux {
                view: ClusterView {
                    connection: object.view.connection,
                    generation: object.view.generation,
                },
                parent: Some(object),
            },
        )
        .await
        .unwrap();
    // A Pod has no supported branch. Reject it before fetching its manifest.
    assert!(branch.recv().await.unwrap().is_err());
    assert_eq!(trace.lock().unwrap().len(), 2);
    let mut feed = e.subscribe(id, request).await.unwrap();
    assert!(matches!(
        feed.recv().await.unwrap().unwrap().payload,
        Payload::Flux { .. }
    ));
    assert_eq!(trace.lock().unwrap().len(), 2);
}

const LIST_PODS: &str =
    r#"{"resources":[{"name":"pods","kind":"PodMetrics","namespaced":true,"verbs":["list"]}]}"#;

#[tokio::test]
async fn scoped_usage_lists_once_per_page() {
    let a = format!(r#"{{"metadata":{{"continue":"next"}},"items":[{SAMPLE}]}}"#);
    let b = format!(r#"{{"items":[{}]}}"#, SAMPLE.replace("\"api\"", "\"web\""));
    let (p, trace) = server(vec![
        (200, CORE),
        (200, METRICS_GROUP),
        (200, LIST_PODS),
        (200, a.leak()),
        (200, b.leak()),
        (403, "{}"),
        (200, r#"{"metadata":{"continue":12},"items":[]}"#),
        (200, "follow"),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let view = select(&e, &p, id).await.view;
    let req = || Subscription::PodUsage { view: view.clone() };
    assert!(e.subscribe(p.register(&e), req()).await.is_err());
    let Reply::Kinds { kinds, .. } = e
        .call(
            id,
            Command::Kinds {
                connection: view.connection,
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    let mut wrong = view.clone();
    wrong.resource = kinds.iter().find(|k| k.kind == "Node").unwrap().id;
    assert!(e
        .subscribe(id, Subscription::PodUsage { view: wrong })
        .await
        .is_err());
    let mut feed = e.subscribe(id, req()).await.unwrap();
    let Payload::PodUsage { samples } = feed.recv().await.unwrap().unwrap().payload else {
        panic!()
    };
    assert_eq!(samples.len(), 2);
    assert_eq!(samples[0].containers[0].cpu, Some(0.125));
    {
        let paths = trace.lock().unwrap();
        assert_eq!(paths.len(), 5);
        assert!(paths[3..]
            .iter()
            .all(|p| p.starts_with("GET /apis/metrics.k8s.io/v1beta1/namespaces/prod/pods?")));
        assert!(paths[4].contains("continue=next"));
    }
    for _ in 0..2 {
        let mut feed = e.subscribe(id, req()).await.unwrap();
        assert!(feed.recv().await.unwrap().is_err());
    }
    let pending = e.subscribe(id, req()).await.unwrap();
    timeout(Duration::from_secs(2), async {
        while trace.lock().unwrap().len() < 8 {
            tokio::task::yield_now().await;
        }
        drop(pending);
        while !trace.lock().unwrap().iter().any(|r| r == "closed") {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn previous_logs_are_scoped() {
    let (p, trace) = server(vec![
        (200, CORE),
        (200, "{}"),
        (200, POD),
        (200, "previous"),
        (200, POD),
        (200, POD),
        (200, "wrong"),
        (
            200,
            r#"{"kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"new"}}"#,
        ),
    ])
    .await;
    let e = Engine::default();
    let id = p.register(&e);
    let object = select(&e, &p, id).await;
    let previous = |follow| Subscription::PodLogs {
        object: object.clone(),
        container: "worker".into(),
        follow,
        previous: true,
    };
    assert!(e.subscribe(id, previous(true)).await.is_err());
    assert_eq!(trace.lock().unwrap().len(), 2);
    let _feed = e.subscribe(id, previous(false)).await.unwrap();
    assert!(e.subscribe(id, previous(false)).await.is_err());
    assert!(trace.lock().unwrap().iter().any(
        |line| line.contains("/log?container=worker&tailLines=200&follow=false&previous=true ")
    ));
}

#[tokio::test]
async fn secret_stream_discovery_never_fetches_values_or_enables_generic_reads() {
    let (p, trace) = server(vec![
        (200, r#"{"resources":[{"name":"pods","kind":"Pod","namespaced":true,"verbs":["list"]},{"name":"secrets","kind":"Secret","namespaced":true,"verbs":["list","get","patch"]}]}"#),
        (200, r#"{"groups":[{"name":"example.org","preferredVersion":{"version":"v1"}}]}"#),
        (200, r#"{"resources":[{"name":"secrets","kind":"Secret","namespaced":true,"verbs":["list"]}]}"#),
        (200, r#"{"metadata":{"name":"api","namespace":"prod","uid":"old"},"spec":{"custom":true}}"#),
    ]).await;
    let e = Engine::default();
    let id = p.register(&e);
    let mut object = select(&e, &p, id).await;
    let Reply::Kinds { kinds, .. } = e
        .call(
            id,
            Command::Kinds {
                connection: object.view.connection,
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    let secret = kinds
        .iter()
        .find(|k| k.group.is_empty() && k.kind == "Secret")
        .unwrap();
    assert_eq!(secret.section, "Configuration");
    object.view.resource = secret.id;
    assert!(e
        .call(
            id,
            Command::Details {
                object: object.clone()
            }
        )
        .await
        .is_err());
    assert!(e
        .call(
            id,
            Command::Events {
                object: object.clone()
            }
        )
        .await
        .is_err());
    assert!(e.subscribe(id, logs(&object, "worker")).await.is_err());
    assert!(e
        .call(
            id,
            Command::BeginYaml {
                object: object.clone()
            }
        )
        .await
        .is_err());
    assert_eq!(trace.lock().unwrap().len(), 3);
    let custom = kinds.iter().find(|k| k.group == "example.org").unwrap();
    assert_eq!(custom.section, "generic");
    object.view.resource = custom.id;
    assert!(e.call(id, Command::Details { object }).await.is_ok());
    assert!(trace.lock().unwrap()[3]
        .starts_with("GET /apis/example.org/v1/namespaces/prod/secrets/api "));
}

#[tokio::test]
async fn configuration_navigation() {
    let registry = Registry::new(Mode::LocalWeb);
    let admission = "admissionregistration.k8s.io";
    for (group, kind) in [
        ("", "ConfigMap"),
        ("", "Secret"),
        ("", "ResourceQuota"),
        ("", "LimitRange"),
        ("autoscaling", "HorizontalPodAutoscaler"),
        ("autoscaling.k8s.io", "VerticalPodAutoscaler"),
        ("policy", "PodDisruptionBudget"),
        ("scheduling.k8s.io", "PriorityClass"),
        ("node.k8s.io", "RuntimeClass"),
        ("coordination.k8s.io", "Lease"),
        (admission, "MutatingWebhookConfiguration"),
        (admission, "ValidatingWebhookConfiguration"),
        (admission, "MutatingAdmissionPolicy"),
        (admission, "ValidatingAdmissionPolicy"),
        (admission, "MutatingAdmissionPolicyBinding"),
        (admission, "ValidatingAdmissionPolicyBinding"),
    ] {
        assert_eq!(
            registry.view(group, kind),
            "Configuration",
            "{group}/{kind}"
        );
        assert_eq!(registry.view("example.org", kind), "generic", "{kind}");
    }
    assert_eq!(registry.view("storage.k8s.io", "StorageClass"), "Storage");
    assert_eq!(
        registry.view("networking.k8s.io", "IngressClass"),
        "Network"
    );

    let (p, _) = server(vec![
        (200, CORE),
        (200, r#"{"groups":[{"name":"policy","preferredVersion":{"version":"v1"}}]}"#),
        (200, r#"{"resources":[{"name":"poddisruptionbudgets","kind":"PodDisruptionBudget","namespaced":true,"verbs":["list"]}]}"#),
    ]).await;
    let e = Engine::default();
    let id = p.register(&e);
    let Reply::Connected { connection, .. } = e.call(id, p.connect()).await.unwrap() else {
        panic!()
    };
    let Reply::Kinds { kinds, .. } = e.call(id, Command::Kinds { connection }).await.unwrap()
    else {
        panic!()
    };
    assert!(!kinds.iter().any(|k| k.kind == "VerticalPodAutoscaler"));
    let budgets: Vec<_> = kinds
        .iter()
        .filter(|k| k.kind == "PodDisruptionBudget")
        .collect();
    assert_eq!(budgets.len(), 1);
    assert_eq!(budgets[0].section, "Configuration");
}

#[tokio::test]
async fn secret_reveal_authorizes_and_checks_each_fresh_get() {
    const SECRET: &str = r#"{"apiVersion":"v1","kind":"Secret","metadata":{"name":"api","namespace":"prod","uid":"old","resourceVersion":"7"},"data":{"token":"U0VOVElORUw=","binary":"/w==","bad":"SENTINEL!","empty":""}}"#;
    let mut script = vec![(200, CORE), (200, r#"{"groups":[]}"#), (403, "SENTINEL")];
    script.extend([(200, SECRET); 8]);
    let (p, trace) = server(script).await;
    let engine = Engine::default();
    let id = p.register(&engine);
    let mut object = select(&engine, &p, id).await;
    let reveal = |object: &ObjectRef, version: &str, key: &str| Command::RevealSecret {
        object: object.clone(),
        resource_version: version.into(),
        key: key.into(),
    };
    assert!(engine
        .call(id, reveal(&object, "7", "token"))
        .await
        .is_err());
    let Reply::Kinds { kinds, .. } = engine
        .call(
            id,
            Command::Kinds {
                connection: object.view.connection,
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    object.view.resource = kinds.iter().find(|k| k.kind == "Secret").unwrap().id;
    assert!(engine
        .call(p.register(&engine), reveal(&object, "7", "token"))
        .await
        .is_err());
    for bad in [
        ObjectRef {
            namespace: None,
            ..object.clone()
        },
        ObjectRef {
            namespace: Some("dev".into()),
            ..object.clone()
        },
        ObjectRef {
            name: "../api".into(),
            ..object.clone()
        },
        ObjectRef {
            uid: String::new(),
            ..object.clone()
        },
    ] {
        assert!(engine.call(id, reveal(&bad, "7", "token")).await.is_err());
    }
    assert_eq!(trace.lock().unwrap().len(), 2);
    let replaced = ObjectRef {
        uid: "new".into(),
        ..object.clone()
    };
    let renamed = ObjectRef {
        name: "other".into(),
        ..object.clone()
    };
    for (cmd, code) in [
        (reveal(&object, "7", "token"), "forbidden"),
        (reveal(&replaced, "7", "token"), "notFound"),
        (reveal(&renamed, "7", "token"), "notFound"),
        (reveal(&object, "8", "token"), "notFound"),
        (reveal(&object, "7", "Token"), "notFound"),
        (reveal(&object, "7", "bad"), "invalidResponse"),
    ] {
        let err = engine.call(id, cmd).await.unwrap_err();
        assert_eq!(err.code, code);
        assert!(!format!("{err:?}").contains("SENTINEL"));
    }
    object.view.namespace = None;
    for (key, value, encoding) in [
        ("token", "SENTINEL", "utf8"),
        ("binary", "/w==", "base64"),
        ("empty", "", "utf8"),
    ] {
        let reply = engine.call(id, reveal(&object, "7", key)).await.unwrap();
        assert!(!format!("{reply:?}").contains("SENTINEL"));
        let Reply::SecretValue {
            value: actual,
            encoding: label,
        } = reply
        else {
            panic!()
        };
        assert_eq!((actual.as_str(), label.as_str()), (value, encoding));
    }
    let trace = trace.lock().unwrap();
    assert_eq!(trace.len(), 11);
    assert!(trace[2..]
        .iter()
        .all(|line| line.starts_with("GET /api/v1/namespaces/prod/secrets/")));
}
#[tokio::test]
async fn routes_ownership() {
    let (p, trace) = server(vec![(200, CORE), (200, "{}")]).await;
    let e = Engine::default();
    let id = p.register(&e);
    let object = select(&e, &p, id).await;
    let req = Subscription::Routes {
        view: ClusterView {
            connection: object.view.connection,
            generation: 7,
        },
        namespaces: vec![],
    };
    assert!(e.subscribe(p.register(&e), req.clone()).await.is_err());
    let mut feed = e.subscribe(id, req).await.unwrap();
    let first = feed.recv().await.unwrap().unwrap();
    assert_eq!(first.generation, 7);
    assert!(matches!(first.payload, Payload::Routes { .. }));
    assert!(matches!(
        feed.recv().await.unwrap().unwrap().payload,
        Payload::End
    ));
    assert_eq!(trace.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn restart_access_and_request() {
    const MALFORMED: &str = r#"{"status":{"allowed":true,"denied":null}}"#;
    const YES: &str = r#"{"status":{"allowed":true}}"#;
    use serde_json::json;
    let mut replies = [
        (200, CORE),
        (200, r#"{"groups":[{"name":"apps","preferredVersion":{"version":"v1"}}]}"#),
        (200, r#"{"resources":[{"name":"deployments","kind":"Deployment","namespaced":true,"verbs":["list","watch","patch"]}]}"#),
        (200, "{}"), (200, r#"{"status":{"allowed":false}}"#), (200, YES),
        (200, MALFORMED), (200, MALFORMED),
        (200, YES), (200, "{}"),
        (200, YES), (403, "{}"), (200, YES), (409, "{}"),
        (200, YES), (200, "echo-patch"), (200, YES), (200, "disconnect"),
    ].into_iter();
    let fixture = yaml::support::Server::start(move |request| {
        let (status, body) = replies.next()?;
        match body {
            "disconnect" => None,
            "echo-patch" => {
                let mut result = request.body.clone();
                result["metadata"]["name"] = json!("api");
                result["metadata"]["namespace"] = json!("prod");
                Some((status, result.to_string()))
            }
            _ => Some((status, body.into())),
        }
    })
    .await;
    let trace = fixture.trace;
    let p = Fake(
        fixture.endpoint,
        fixture.ca,
        AccountId::new(),
        Arc::default(),
        None,
    );
    let e = Engine::default();
    let id = p.register(&e);
    let mut object = select(&e, &p, id).await;
    let check = |o: &ObjectRef| Command::CheckDeploymentRestart { object: o.clone() };
    let Reply::Kinds { kinds, .. } = e
        .call(
            id,
            Command::Kinds {
                connection: object.view.connection,
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    object.view.resource = kinds.iter().find(|k| k.kind == "Pod").unwrap().id;
    assert!(e.call(id, check(&object)).await.is_err());
    object.view.resource = kinds.iter().find(|k| k.kind == "Deployment").unwrap().id;
    assert!(e.call(p.register(&e), check(&object)).await.is_err());
    let mut wrong = object.clone();
    wrong.namespace = Some("other".into());
    assert!(e.call(id, check(&wrong)).await.is_err());
    assert_eq!(trace.lock().unwrap().len(), 3);
    assert!(e.call(id, check(&object)).await.is_err());
    assert!(matches!(
        e.call(id, check(&object)).await,
        Ok(Reply::DeploymentRestartAccess { allowed: false })
    ));
    assert!(matches!(
        e.call(id, check(&object)).await,
        Ok(Reply::DeploymentRestartAccess { allowed: true })
    ));
    let restart = || Command::RestartDeployment {
        object: object.clone(),
    };
    assert_eq!(
        e.call(id, check(&object)).await.unwrap_err().code,
        "invalidResponse"
    );
    assert_eq!(
        e.call(id, restart()).await.unwrap_err().code,
        "invalidResponse"
    );
    assert_eq!(trace.lock().unwrap().len(), 8);
    assert_eq!(
        e.call(id, restart()).await.unwrap_err().code,
        "invalidResponse"
    );
    for success in [false, false, true, false] {
        assert_eq!(
            matches!(e.call(id, restart()).await, Ok(Reply::DeploymentRestarted)),
            success
        );
    }
    let log = trace.lock().unwrap();
    assert_eq!(log.len(), 18);
    assert_eq!(log.iter().filter(|r| r.method == "PATCH").count(), 5);
    for req in &log[3..] {
        if req.method == "POST" {
            assert_eq!(
                req.path,
                "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews"
            );
            assert_eq!(
                req.body["spec"]["resourceAttributes"],
                json!({
                    "verb":"patch", "name":"api", "namespace":"prod", "group":"apps",
                    "version":"v1", "resource":"deployments"
                })
            );
        } else {
            assert_eq!(req.method, "PATCH");
            assert_eq!(req.path, "/apis/apps/v1/namespaces/prod/deployments/api");
            assert_eq!(req.content_type, "application/merge-patch+json");
            let stamp = &req.body["spec"]["template"]["metadata"]["annotations"]
                ["kubectl.kubernetes.io/restartedAt"];
            assert!(stamp.as_str().unwrap().ends_with('Z'));
            assert_eq!(
                req.body,
                json!({"metadata":{"uid":"old"},
                "spec":{"template":{"metadata":{"annotations":{"kubectl.kubernetes.io/restartedAt":stamp}}}}})
            );
        }
    }
}

#[tokio::test]
async fn deployment_actions() {
    const YES: &str = r#"{"status":{"allowed":true}}"#;
    const NO: &str = r#"{"status":{"allowed":false}}"#;
    const SCALE: &str = r#"{"metadata":{"name":"api","namespace":"prod","uid":"old","resourceVersion":"42"},"spec":{"replicas":3}}"#;
    use serde_json::json;
    let mut replies = [
        (200, CORE),
        (200, r#"{"groups":[{"name":"apps","preferredVersion":{"version":"v1"}}]}"#),
        (200, r#"{"resources":[{"name":"deployments","kind":"Deployment","namespaced":true,"verbs":["list","watch"]}]}"#),
        (200, YES), (200, NO), (200, YES),
        (200, SCALE), (200, SCALE),
        (200, YES), (409, "{}"),
        (200, YES), (200, r#"{"metadata":{"name":"api","namespace":"prod","uid":"old","resourceVersion":"43"},"spec":{}}"#),
        (200, NO), (200, YES), (202, r#"{"kind":"Status","status":"Success"}"#),
    ].into_iter();
    let fixture = yaml::support::Server::start(move |_| {
        replies.next().map(|(status, body)| (status, body.into()))
    })
    .await;
    let trace = fixture.trace;
    let p = Fake(
        fixture.endpoint,
        fixture.ca,
        AccountId::new(),
        Arc::default(),
        None,
    );
    let e = Engine::default();
    let id = p.register(&e);
    let mut object = select(&e, &p, id).await;
    let Reply::Kinds { kinds, .. } = e
        .call(
            id,
            Command::Kinds {
                connection: object.view.connection,
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    object.view.resource = kinds.iter().find(|k| k.kind == "Deployment").unwrap().id;
    assert!(matches!(
        e.call(
            id,
            Command::CheckDeploymentScale {
                object: object.clone()
            }
        )
        .await,
        Ok(Reply::DeploymentScaleAccess { allowed: false })
    ));
    assert!(matches!(
        e.call(
            id,
            Command::CheckDeploymentDelete {
                object: object.clone()
            }
        )
        .await,
        Ok(Reply::DeploymentDeleteAccess { allowed: true })
    ));
    let mut wrong = object.clone();
    wrong.uid = "other".into();
    assert!(e
        .call(id, Command::ReadDeploymentScale { object: wrong })
        .await
        .is_err());
    let Reply::DeploymentScale {
        replicas,
        resource_version,
    } = e
        .call(
            id,
            Command::ReadDeploymentScale {
                object: object.clone(),
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!((replicas, resource_version.as_str()), (3, "42"));
    let scale = |replicas| Command::ScaleDeployment {
        object: object.clone(),
        replicas,
        resource_version: resource_version.clone(),
    };
    assert!(e.call(id, scale(-1)).await.is_err());
    assert_eq!(e.call(id, scale(0)).await.unwrap_err().code, "rejected");
    assert!(matches!(
        e.call(id, scale(0)).await,
        Ok(Reply::DeploymentScaled)
    ));
    let delete = || Command::DeleteDeployment {
        object: object.clone(),
    };
    assert_eq!(e.call(id, delete()).await.unwrap_err().code, "forbidden");
    assert!(matches!(
        e.call(id, delete()).await,
        Ok(Reply::DeploymentDeleted)
    ));
    let log = trace.lock().unwrap();
    assert_eq!(log.len(), 15);
    for (index, verb) in [
        (3, "get"),
        (4, "update"),
        (5, "delete"),
        (8, "update"),
        (10, "update"),
        (12, "delete"),
        (13, "delete"),
    ] {
        let req = &log[index];
        assert_eq!(req.method, "POST");
        assert_eq!(
            req.path,
            "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews"
        );
        let mut attributes = json!({"verb":verb,"group":"apps","version":"v1",
            "resource":"deployments","namespace":"prod","name":"api"});
        if verb != "delete" {
            attributes["subresource"] = json!("scale");
        }
        assert_eq!(req.body["spec"]["resourceAttributes"], attributes);
    }
    for i in [6, 7, 9, 11] {
        assert_eq!(
            log[i].path,
            "/apis/apps/v1/namespaces/prod/deployments/api/scale"
        );
        if i < 8 {
            assert_eq!(log[i].method, "GET");
        } else {
            assert_eq!(log[i].method, "PUT");
            assert_eq!(
                log[i].body,
                json!({"apiVersion":"autoscaling/v1","kind":"Scale",
                "metadata":{"name":"api","namespace":"prod","uid":"old","resourceVersion":"42"},
                "spec":{"replicas":0}})
            );
        }
    }
    assert_eq!(log[14].method, "DELETE");
    assert_eq!(
        log[14].path,
        "/apis/apps/v1/namespaces/prod/deployments/api"
    );
    assert_eq!(
        log[14].body,
        json!({"apiVersion":"v1","kind":"DeleteOptions",
        "preconditions":{"uid":"old"},"propagationPolicy":"Background"})
    );
}

#[path = "../../cluster/tests/support/forward.rs"]
mod forward_api;
use std::sync::atomic::{AtomicU16, Ordering::SeqCst};

async fn forwarding() -> (Fake, Arc<AtomicU16>, forward_api::Trace) {
    use forward_api::Reply::*;
    let status = Arc::new(AtomicU16::new(200));
    let state = status.clone();
    let (target, trace) = forward_api::server(move |path| match path {
        "/api/v1" => Http(200,CORE.into()),
        "/apis" => Http(200,r#"{"groups":[]}"#.into()),
        "/api/v1/namespaces/prod/pods/api" => match state.load(SeqCst) {
            0 => Stall,
            200 => Http(200,r#"{"apiVersion":"v1","kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"old"},"spec":{"containers":[{"ports":[{"containerPort":80}]}]},"status":{"phase":"Running"}}"#.into()),
            code => Http(code,"SENTINEL".into()),
        },
        _ => Echo,
    }).await;
    let Trust::CaPem(ca) = &target.trust else {
        panic!()
    };
    (
        Fake(
            target.endpoint().to_string(),
            ca.clone(),
            AccountId::new(),
            Arc::default(),
            None,
        ),
        status,
        trace,
    )
}

fn start(object: &ObjectRef) -> Command {
    Command::StartForward {
        object: object.clone(),
        remote: 80,
        local: None,
        scheme: Scheme::Http,
    }
}

#[tokio::test]
async fn forward_owner_rejects_stale_cleanup() {
    let e = Engine::default();
    let (p, status, trace) = forwarding().await;
    let id = p.register(&e);
    let first = select(&e, &p, id).await;
    status.store(0, SeqCst);
    let wait_for_request = |count| {
        let trace = trace.clone();
        async move {
            while trace
                .paths()
                .iter()
                .filter(|p| p.ends_with("/pods/api"))
                .count()
                < count
            {
                tokio::task::yield_now().await;
            }
        }
    };
    let mut pending = Box::pin(e.call(id, start(&first)));
    tokio::select! {
        _ = &mut pending => panic!(),
        result = timeout(Duration::from_secs(2), wait_for_request(1)) => result.unwrap(),
    }
    let before = trace.paths();
    assert!(e.call(id, start(&first)).await.is_err());
    assert_eq!(trace.paths(), before);
    let second = select(&e, &p, id).await;
    let connection = second.view.connection;
    let mut lost = Box::pin(e.call(id, start(&second)));
    tokio::select! {
        _ = &mut lost => panic!(),
        result = timeout(Duration::from_secs(2), wait_for_request(2)) => result.unwrap(),
    }
    drop(lost);
    status.store(200, SeqCst);
    let Reply::ForwardStarted { forward } = e.call(id, start(&second)).await.unwrap() else {
        panic!()
    };
    assert!(pending.await.is_err());
    assert!(e.call(id, start(&second)).await.is_err());
    assert_eq!(
        trace
            .paths()
            .iter()
            .filter(|p| p.contains("/portforward"))
            .count(),
        1
    );
    let Reply::Forwards { items, failures } = e
        .call(id, Command::ListForwards { connection })
        .await
        .unwrap()
    else {
        panic!()
    };
    assert!(failures.is_empty());
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].id, forward.id);
    let other = p.register(&e);
    let stop = Command::StopForward {
        connection,
        id: forward.id,
    };
    assert!(e.call(other, stop.clone()).await.is_err());
    assert!(
        matches!(e.call(id,stop).await.unwrap(),Reply::Forwards{items,failures} if items.is_empty() && failures.is_empty())
    );
    TcpListener::bind(("127.0.0.1", forward.local))
        .await
        .unwrap();
}

#[tokio::test]
async fn forward_owner_closes_selection_and_reports_loss() {
    let (p, status, _) = forwarding().await;
    for action in 0..6 {
        let e = Engine::default();
        let id = p.register(&e);
        let object = select(&e, &p, id).await;
        let connection = object.view.connection;
        let Reply::ForwardStarted { forward } = e.call(id, start(&object)).await.unwrap() else {
            panic!()
        };
        match action {
            0 => {
                e.call(id, Command::Disconnect { connection })
                    .await
                    .unwrap();
            }
            1 => e.expire(id),
            2 => {
                e.call(id, Command::Logout).await.unwrap();
            }
            3 => {
                e.call(p.register(&e), Command::Forget { account: p.2 })
                    .await
                    .unwrap();
            }
            4 => {
                e.call(id, p.connect()).await.unwrap();
            }
            _ => {
                status.store(403, SeqCst);
                let _client = tokio::net::TcpStream::connect(("127.0.0.1", forward.local))
                    .await
                    .unwrap();
                timeout(Duration::from_secs(2), async {
                    loop {
                        let Reply::Forwards { items, failures } = e
                            .call(id, Command::ListForwards { connection })
                            .await
                            .unwrap()
                        else {
                            panic!()
                        };
                        if items.is_empty() {
                            assert_eq!(failures[0].id, forward.id);
                            assert!(!failures[0].message.contains("SENTINEL"));
                            break;
                        }
                        tokio::task::yield_now().await;
                    }
                })
                .await
                .unwrap();
            }
        }
        timeout(Duration::from_secs(2), async {
            while TcpListener::bind(("127.0.0.1", forward.local))
                .await
                .is_err()
            {
                tokio::task::yield_now().await
            }
        })
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn forward_owner_capabilities_match_dispatch() {
    let (p, _, trace) = forwarding().await;
    for (mode, supported) in [
        (Mode::Desktop, cfg!(target_os = "macos")),
        (Mode::Hosted, false),
        (Mode::LocalWeb, true),
    ] {
        let e = Engine::default();
        let mut registry = Registry::new(mode);
        registry
            .register(ProviderKind::Google, Arc::new(p.clone()))
            .unwrap();
        let id = e.register(registry);
        assert!(
            matches!(e.call(id,Command::Capabilities).await.unwrap(),Reply::Capabilities{port_forwarding,..} if port_forwarding==supported)
        );
        let object = select(&e, &p, id).await;
        let connection = object.view.connection;
        if supported {
            let Reply::ForwardStarted { forward } = e.call(id, start(&object)).await.unwrap()
            else {
                panic!()
            };
            e.call(
                id,
                Command::StopForward {
                    connection,
                    id: forward.id,
                },
            )
            .await
            .unwrap();
        } else {
            let before = trace.paths();
            for cmd in [
                start(&object),
                Command::ListForwards { connection },
                Command::StopForward {
                    connection,
                    id: ForwardId::new(),
                },
            ] {
                assert_eq!(
                    e.call(id, cmd).await.unwrap_err().code,
                    "forwardUnsupported"
                );
            }
            assert_eq!(trace.paths(), before);
        }
    }
}

#[tokio::test]
async fn forward_failures_evict_oldest_on_33rd_loss() {
    let (p, status, _) = forwarding().await;
    let e = Engine::default();
    let id = p.register(&e);
    let object = select(&e, &p, id).await;
    let connection = object.view.connection;
    let mut expected = Vec::new();
    for _ in 0..33 {
        status.store(200, SeqCst);
        let Reply::ForwardStarted { forward } = e.call(id, start(&object)).await.unwrap() else {
            panic!()
        };
        expected.push(forward.id);
        status.store(403, SeqCst);
        let _client = tokio::net::TcpStream::connect(("127.0.0.1", forward.local))
            .await
            .unwrap();
        timeout(Duration::from_secs(2), async {
            loop {
                let Reply::Forwards { items, failures } = e
                    .call(id, Command::ListForwards { connection })
                    .await
                    .unwrap()
                else {
                    panic!()
                };
                if items.is_empty() {
                    assert_eq!(
                        failures.iter().map(|f| f.id).collect::<Vec<_>>(),
                        &expected[expected.len().saturating_sub(32)..]
                    );
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn stateful_set_actions_are_scoped_to_the_selected_resource() {
    const YES: &str = r#"{"status":{"allowed":true}}"#;
    const NO: &str = r#"{"status":{"allowed":false}}"#;
    use serde_json::json;
    let mut replies = [
        (200, CORE),
        (200, r#"{"groups":[{"name":"apps","preferredVersion":{"version":"v1"}}]}"#),
        (200, r#"{"resources":[{"name":"statefulsets","kind":"StatefulSet","namespaced":true,"verbs":["list","watch"]}]}"#),
        (200, YES), (200, "echo-patch"),
        (200, YES), (200, YES),
        (200, r#"{"metadata":{"name":"api","namespace":"prod","uid":"old","resourceVersion":"42"},"spec":{"replicas":3}}"#),
        (200, YES), (200, r#"{"metadata":{"name":"api","namespace":"prod","uid":"old","resourceVersion":"43"},"spec":{}}"#),
        (200, NO), (200, YES), (200, r#"{"kind":"StatefulSet","metadata":{"name":"api","namespace":"prod","uid":"old"}}"#),
    ].into_iter();
    let fixture = yaml::support::Server::start(move |request| {
        let (status, body) = replies.next()?;
        match body {
            "disconnect" => None,
            "echo-patch" => {
                let mut result = request.body.clone();
                result["metadata"]["name"] = json!("api");
                result["metadata"]["namespace"] = json!("prod");
                Some((status, result.to_string()))
            }
            _ => Some((status, body.into())),
        }
    })
    .await;
    let trace = fixture.trace;
    let p = Fake(
        fixture.endpoint,
        fixture.ca,
        AccountId::new(),
        Arc::default(),
        None,
    );
    let e = Engine::default();
    let id = p.register(&e);
    let mut object = select(&e, &p, id).await;
    let Reply::Kinds { kinds, .. } = e
        .call(
            id,
            Command::Kinds {
                connection: object.view.connection,
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    object.view.resource = kinds.iter().find(|k| k.kind == "Pod").unwrap().id;
    assert!(e
        .call(
            id,
            Command::DeleteStatefulSet {
                object: object.clone()
            }
        )
        .await
        .is_err());
    object.view.resource = kinds.iter().find(|k| k.kind == "StatefulSet").unwrap().id;
    assert!(e
        .call(
            id,
            Command::DeleteDeployment {
                object: object.clone()
            }
        )
        .await
        .is_err());
    assert_eq!(trace.lock().unwrap().len(), 3);
    assert!(matches!(
        e.call(
            id,
            Command::RestartStatefulSet {
                object: object.clone()
            }
        )
        .await,
        Ok(Reply::StatefulSetRestarted)
    ));
    assert!(matches!(
        e.call(
            id,
            Command::CheckStatefulSetScale {
                object: object.clone()
            }
        )
        .await,
        Ok(Reply::StatefulSetScaleAccess { allowed: true })
    ));
    let Reply::StatefulSetScale {
        replicas,
        resource_version,
    } = e
        .call(
            id,
            Command::ReadStatefulSetScale {
                object: object.clone(),
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(replicas, 3);
    assert!(matches!(
        e.call(
            id,
            Command::ScaleStatefulSet {
                object: object.clone(),
                replicas: 0,
                resource_version
            }
        )
        .await,
        Ok(Reply::StatefulSetScaled)
    ));
    let delete = || Command::DeleteStatefulSet {
        object: object.clone(),
    };
    assert_eq!(e.call(id, delete()).await.unwrap_err().code, "forbidden");
    assert!(matches!(
        e.call(id, delete()).await,
        Ok(Reply::StatefulSetDeleted)
    ));
    let log = trace.lock().unwrap();
    assert_eq!(log.len(), 13);
    let path = "/apis/apps/v1/namespaces/prod/statefulsets/api";
    for (i, verb) in [
        (3, "patch"),
        (5, "get"),
        (6, "update"),
        (8, "update"),
        (10, "delete"),
        (11, "delete"),
    ] {
        let attr = &log[i].body["spec"]["resourceAttributes"];
        assert_eq!(attr["resource"], "statefulsets");
        assert_eq!(attr["verb"], verb);
        assert_eq!(
            attr["subresource"].as_str(),
            matches!(verb, "get" | "update").then_some("scale")
        );
    }
    assert_eq!(log[4].method, "PATCH");
    assert_eq!(log[4].path, path);
    assert!(log[4].body["spec"]["template"]["metadata"]["annotations"]
        ["kubectl.kubernetes.io/restartedAt"]
        .is_string());
    assert_eq!(log[7].method, "GET");
    assert_eq!(log[7].path, format!("{path}/scale"));
    assert_eq!(log[9].method, "PUT");
    assert_eq!(log[9].path, format!("{path}/scale"));
    assert_eq!(log[9].body["metadata"]["resourceVersion"], "42");
    assert_eq!(log[9].body["spec"]["replicas"], 0);
    assert_eq!(log[12].method, "DELETE");
    assert_eq!(log[12].path, path);
    assert_eq!(log[12].body["preconditions"]["uid"], "old");
    assert_eq!(log[12].body["propagationPolicy"], "Background");
}

#[path = "../../../fixtures/cluster/shell_tty.rs"]
mod shell_tty;

async fn shell_setup(
    behaviors: Vec<shell_tty::Tty>,
) -> (shell_tty::Api, Fake, Engine, SessionId, ObjectRef) {
    let api = shell_tty::start(behaviors).await;
    let fake = Fake(
        api.endpoint.clone(),
        api.cert.as_bytes().to_vec(),
        AccountId::new(),
        Arc::default(),
        None,
    );
    let engine = Engine::default();
    let owner = fake.register(&engine);
    let object = select(&engine, &fake, owner).await;
    (api, fake, engine, owner, object)
}

fn shell_subscription(object: &ObjectRef) -> Subscription {
    Subscription::PodShell {
        object: object.clone(),
        container: "worker".into(),
    }
}

async fn shell_frame(feed: &mut Feed) -> Frame {
    timeout(Duration::from_secs(2), feed.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap()
}

async fn shell_ready(feed: &mut Feed, object: &ObjectRef) -> SubscriptionId {
    let frame = shell_frame(feed).await;
    assert_eq!(frame.sequence, 1);
    assert_eq!(frame.generation, object.view.generation);
    assert!(matches!(frame.payload, Payload::ShellReady));
    frame.subscription
}

fn shell_input(object: &ObjectRef, shell: SubscriptionId, data: &[u8]) -> Command {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    Command::ShellInput {
        connection: object.view.connection,
        shell,
        data: STANDARD.encode(data).into(),
    }
}

#[tokio::test]
async fn shell_owner_and_lifetime() {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use shell_tty::Tty::Echo;

    let (mut api, fake, engine, owner, object) = shell_setup(vec![Echo; 5]).await;
    let other = fake.register(&engine);
    for ending in 0..5 {
        let object = if ending >= 3 {
            select(&engine, &fake, owner).await
        } else {
            object.clone()
        };
        let mut feed = engine
            .subscribe(owner, shell_subscription(&object))
            .await
            .unwrap();
        let shell = shell_ready(&mut feed, &object).await;
        let connection = object.view.connection;
        let input = shell_input(&object, shell, b"exit");
        let close = Command::ShellClose { connection, shell };
        let resize = Command::ShellResize {
            connection,
            shell,
            cols: 81,
            rows: 24,
        };
        let wrong_connection = Command::ShellInput {
            connection: ConnectionId::new(),
            shell,
            data: "b2s=".to_owned().into(),
        };
        assert!(engine.call(other, input.clone()).await.is_err());
        assert!(engine.call(owner, wrong_connection).await.is_err());
        for command in [resize.clone(), close.clone()] {
            assert!(engine.call(other, command).await.is_err());
        }
        let invalid = Command::ShellInput {
            connection,
            shell,
            data: "not base64".to_owned().into(),
        };
        assert!(engine.call(owner, invalid).await.is_err());
        assert!(engine
            .call(owner, shell_input(&object, shell, &vec![0; 16 * 1024 + 1]))
            .await
            .is_err());
        assert!(engine
            .call(
                owner,
                Command::ShellResize {
                    connection,
                    shell,
                    cols: 0,
                    rows: 24
                }
            )
            .await
            .is_err());
        assert!(matches!(
            engine.call(owner, resize).await.unwrap(),
            Reply::ShellAck
        ));
        let (id, frame) = timeout(Duration::from_secs(2), api.received.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(id, ending);
        assert!(frame.starts_with(b"\x04"));
        assert!(std::str::from_utf8(&frame)
            .unwrap()
            .contains("\"Width\":81"));

        match ending {
            0 => {
                engine.call(owner, input.clone()).await.unwrap();
                let mut output = Vec::new();
                let mut sequence = 2;
                loop {
                    let frame = shell_frame(&mut feed).await;
                    assert_eq!(
                        (frame.sequence, frame.subscription, frame.generation),
                        (sequence, shell, 9)
                    );
                    sequence += 1;
                    match frame.payload {
                        Payload::ShellOutput { data } => {
                            output.extend(STANDARD.decode(data).unwrap())
                        }
                        Payload::ShellExit { code } => {
                            assert_eq!(code, Some(0));
                            break;
                        }
                        other => panic!("unexpected shell frame {other:?}"),
                    }
                }
                assert_eq!(output, b"\x1b[31m\xf0\x9f\x8c\xb1");
                assert!(engine.call(owner, input.clone()).await.is_err());
                let end = shell_frame(&mut feed).await;
                assert_eq!(end.sequence, sequence);
                assert!(matches!(end.payload, Payload::End));
                assert_eq!(
                    api.received.recv().await.unwrap(),
                    (0, b"\x00exit".to_vec())
                );
            }
            1 => {
                assert!(matches!(
                    engine.call(owner, close.clone()).await.unwrap(),
                    Reply::ShellAck
                ));
            }
            2 => {
                engine
                    .call(owner, Command::Disconnect { connection })
                    .await
                    .unwrap();
            }
            3 => {
                engine.call(owner, fake.connect()).await.unwrap();
            }
            _ => engine.expire(owner),
        }
        assert!(engine.call(owner, input).await.is_err());
        assert!(engine.call(owner, close).await.is_err());
        assert_eq!(
            timeout(Duration::from_secs(2), api.closed.recv())
                .await
                .unwrap(),
            Some(ending)
        );
        stopped(&mut feed).await;
    }
}

#[tokio::test]
async fn shell_pending_drop() {
    let (mut api, _, engine, owner, object) =
        shell_setup(vec![shell_tty::Tty::BlockVerification]).await;
    let mut feed = timeout(
        Duration::from_secs(2),
        engine.subscribe(owner, shell_subscription(&object)),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        timeout(Duration::from_secs(2), api.opened.recv())
            .await
            .unwrap(),
        Some(0)
    );
    timeout(Duration::from_secs(2), api.verifying.notified())
        .await
        .unwrap();
    assert!(timeout(Duration::from_millis(20), feed.recv())
        .await
        .is_err());
    let socket_closed = api.closed.recv();
    drop(feed);
    assert_eq!(
        timeout(Duration::from_secs(2), socket_closed)
            .await
            .unwrap(),
        Some(0)
    );
    assert!(api.received.try_recv().is_err());
}

#[tokio::test]
async fn shell_stalled_sibling() {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use shell_tty::Tty::{Echo, Flood};

    let (mut api, _, engine, owner, object) = shell_setup(vec![Flood, Echo]).await;
    let mut first = engine
        .subscribe(owner, shell_subscription(&object))
        .await
        .unwrap();
    let first_shell = shell_ready(&mut first, &object).await;
    let mut second = engine
        .subscribe(owner, shell_subscription(&object))
        .await
        .unwrap();
    let second_shell = shell_ready(&mut second, &object).await;
    engine
        .call(owner, shell_input(&object, second_shell, b"ok"))
        .await
        .unwrap();
    let frame = shell_frame(&mut second).await;
    let Payload::ShellOutput { data } = frame.payload else {
        panic!("expected output")
    };
    let second_echo = STANDARD.decode(data).unwrap();
    assert_eq!(second_echo, b"ok");

    assert_eq!(
        timeout(Duration::from_secs(12), api.closed.recv())
            .await
            .unwrap(),
        Some(0)
    );
    assert!(engine
        .call(owner, shell_input(&object, first_shell, b"x"))
        .await
        .is_err());
    engine
        .call(
            owner,
            shell_input(&object, second_shell, b"still responsive"),
        )
        .await
        .unwrap();
    let frame = shell_frame(&mut second).await;
    assert!(
        matches!(frame.payload, Payload::ShellOutput { data } if STANDARD.decode(&data).unwrap() == b"still responsive")
    );
}

#[tokio::test]
async fn shell_missing_program_and_disconnect_have_distinct_errors() {
    use shell_tty::Tty::{Disconnect, MissingShell};

    let (_, _, engine, owner, object) = shell_setup(vec![MissingShell, Disconnect]).await;
    for code in ["shellUnavailable", "shellTransport"] {
        let mut feed = engine
            .subscribe(owner, shell_subscription(&object))
            .await
            .unwrap();
        shell_ready(&mut feed, &object).await;
        let error = timeout(Duration::from_secs(2), feed.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap_err();
        assert_eq!(error.code, code);
        assert!(!error.message.contains("private-marker"));
        stopped(&mut feed).await;
    }
}

#[tokio::test]
async fn shell_controls_bound_input_and_coalesce_resize() {
    let (mut api, _, engine, owner, object) = shell_setup(vec![shell_tty::Tty::Echo]).await;
    let mut feed = engine
        .subscribe(owner, shell_subscription(&object))
        .await
        .unwrap();
    let shell = shell_ready(&mut feed, &object).await;
    let connection = object.view.connection;

    for cols in [80, 90, 100] {
        let reply = engine
            .call(
                owner,
                Command::ShellResize {
                    connection,
                    shell,
                    cols,
                    rows: 24,
                },
            )
            .await
            .unwrap();
        assert!(matches!(reply, Reply::ShellAck));
    }
    let (_, size) = timeout(Duration::from_secs(2), api.received.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(std::str::from_utf8(&size)
        .unwrap()
        .contains("\"Width\":100"));
    assert!(api.received.try_recv().is_err());

    let input = shell_input(&object, shell, b"x");
    for _ in 0..32 {
        assert!(matches!(
            engine.call(owner, input.clone()).await.unwrap(),
            Reply::ShellAck
        ));
    }
    assert_eq!(
        engine.call(owner, input).await.unwrap_err().code,
        "shellBusy"
    );
    let close = Command::ShellClose { connection, shell };
    assert!(matches!(
        engine.call(owner, close).await.unwrap(),
        Reply::ShellAck
    ));
    assert_eq!(
        timeout(Duration::from_secs(2), api.closed.recv())
            .await
            .unwrap(),
        Some(0)
    );
    stopped(&mut feed).await;
}

#[tokio::test]
async fn shell_drains_tail_when_remote_exit_closes_controls() {
    use base64::{engine::general_purpose::STANDARD, Engine as _};

    let (mut api, _, engine, owner, object) = shell_setup(vec![shell_tty::Tty::Echo; 2]).await;
    for (id, resize) in [false, true].into_iter().enumerate() {
        let mut feed = engine
            .subscribe(owner, shell_subscription(&object))
            .await
            .unwrap();
        let shell = shell_ready(&mut feed, &object).await;
        let input = shell_input(&object, shell, b"x");
        for _ in 0..32 {
            engine.call(owner, input.clone()).await.unwrap();
            assert_eq!(
                timeout(Duration::from_secs(2), api.received.recv())
                    .await
                    .unwrap(),
                Some((id, b"\x00x".to_vec()))
            );
            // Allow each echo to enqueue its own frame without reading the feed.
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        engine
            .call(owner, shell_input(&object, shell, b"exit"))
            .await
            .unwrap();
        assert_eq!(
            timeout(Duration::from_secs(2), api.closed.recv())
                .await
                .unwrap(),
            Some(id)
        );
        assert_eq!(
            api.received.recv().await.unwrap(),
            (id, b"\x00exit".to_vec())
        );

        let control = if resize {
            Command::ShellResize {
                connection: object.view.connection,
                shell,
                cols: 81,
                rows: 24,
            }
        } else {
            input
        };
        // Exercise stdin and resize independently while the feed stays full.
        timeout(Duration::from_secs(2), async {
            loop {
                if let Err(error) = engine.call(owner, control.clone()).await {
                    if error.code == "shellUnavailable" {
                        break;
                    }
                    assert_eq!(error.code, "shellBusy");
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();

        let mut output = Vec::new();
        loop {
            match shell_frame(&mut feed).await.payload {
                Payload::ShellOutput { data } => output.extend(STANDARD.decode(data).unwrap()),
                Payload::ShellExit { code } => {
                    assert_eq!(code, Some(0));
                    break;
                }
                other => panic!("unexpected shell frame {other:?}"),
            }
        }
        let mut expected = vec![b'x'; 32];
        expected.extend_from_slice(b"\x1b[31m\xf0\x9f\x8c\xb1");
        assert_eq!(output, expected);
        assert!(matches!(shell_frame(&mut feed).await.payload, Payload::End));
    }
}

#[derive(Default)]
struct Attempts(Mutex<Option<AttemptId>>);
#[async_trait::async_trait]
impl Provider for Attempts {
    async fn resolve(&self, _: &Selection) -> KResult<Target> {
        Err(AppError::new("invalid", "test", "invalid", false))
    }
    async fn oidc_begin(&self, _: SourceId, _: &str, _: &str) -> KResult<AttemptId> {
        let id = AttemptId::new();
        *self.0.lock().unwrap() = Some(id);
        Ok(id)
    }
    async fn oidc_status(&self, id: AttemptId) -> KResult<bool> {
        if *self.0.lock().unwrap() == Some(id) {
            Ok(false)
        } else {
            Err(AppError::new("invalid", "test", "invalid", false))
        }
    }
    async fn oidc_reset(&self) {
        self.0.lock().unwrap().take();
    }
    fn oidc_expire(&self) {
        self.0.lock().unwrap().take();
    }
}

#[tokio::test]
async fn oidc_owner_attempts_end_on_switch_expiry_and_logout() {
    let engine = Engine::default();
    let register = || {
        let mut r = Registry::new(Mode::Desktop);
        let attempts = Arc::new(Attempts::default());
        r.register(ProviderKind::Kubeconfig, attempts.clone())
            .unwrap();
        (engine.register(r), attempts)
    };
    let (owner, attempts) = register();
    let (other, _) = register();
    let hosted = engine.register(Registry::new(Mode::Hosted));
    let begin = Command::OidcBegin {
        snapshot: "displayed".into(),
        source: SourceId::new(),
        context: "one".into(),
    };
    assert!(engine.call(hosted, begin.clone()).await.is_err());
    let Reply::OidcStarted { attempt } = engine.call(owner, begin.clone()).await.unwrap() else {
        panic!()
    };
    let status = Command::OidcStatus { attempt };
    assert!(engine.call(other, status.clone()).await.is_err());
    assert!(engine.call(owner, status.clone()).await.is_ok());
    let _ = engine
        .call(
            owner,
            Command::Connect {
                selection: Selection::Local {
                    source: SourceId::new(),
                    context: "two".into(),
                },
            },
        )
        .await;
    assert!(engine.call(owner, status.clone()).await.is_err());
    engine.call(owner, begin.clone()).await.unwrap();
    engine.expire(owner);
    assert!(attempts.0.lock().unwrap().is_none());
    assert!(engine.call(owner, status).await.is_err());
    let (last, attempts) = register();
    engine.call(last, begin).await.unwrap();
    engine.call(last, Command::Logout).await.unwrap();
    assert!(attempts.0.lock().unwrap().is_none());
}
