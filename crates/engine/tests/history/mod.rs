use super::*;
use tokio_util::sync::CancellationToken;

const CURRENT: &str = r#"{"apiVersion":"v1","kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"old","creationTimestamp":"1970-01-01T00:01:00.000001Z"}}"#;
const REPLACEMENT: &str = r#"{"apiVersion":"v1","kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"new","creationTimestamp":"1970-01-01T00:02:00Z"}}"#;

#[derive(Default)]
struct Samples(Mutex<Vec<Option<HistoryPod>>>);
#[async_trait::async_trait]
impl HistorySource for Samples {
    async fn history(&self, pod: Option<HistoryPod>) -> KResult<MetricHistory> {
        self.0.lock().unwrap().push(pod);
        Ok(MetricHistory {
            end: 240_000,
            points: [120_000, 180_000]
                .map(|timestamp| HistoryPoint {
                    timestamp,
                    cpu: Some(0.0),
                    ..Default::default()
                })
                .into(),
            partial: true,
        })
    }
}

fn requests(object: &ObjectRef) -> [Subscription; 2] {
    [
        Subscription::ClusterHistory {
            view: ClusterView {
                connection: object.view.connection,
                generation: 4,
            },
        },
        Subscription::PodHistory {
            object: object.clone(),
        },
    ]
}

#[tokio::test]
async fn local_target_never_consults_monitoring_or_reads_the_pod() {
    let (mut p, trace) = server(vec![(200, CORE), (200, "{}")]).await;
    let samples = Arc::new(Samples::default());
    // Even an accidentally configured source cannot opt local contexts in.
    p.4 = Some(samples.clone());
    let mut registry = Registry::new(Mode::Desktop);
    registry
        .register(ProviderKind::Kubeconfig, Arc::new(p))
        .unwrap();
    let e = Engine::default();
    let id = e.register(registry);
    let Reply::Connected { connection, .. } = e
        .call(
            id,
            Command::Connect {
                selection: Selection::Local {
                    source: SourceId::new(),
                    context: "local".into(),
                },
            },
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    let Reply::Kinds { kinds, .. } = e.call(id, Command::Kinds { connection }).await.unwrap()
    else {
        panic!()
    };
    let pod = ObjectRef {
        view: View {
            connection,
            resource: kinds[0].id,
            namespace: None,
            generation: 9,
        },
        namespace: Some("prod".into()),
        name: "api".into(),
        uid: "old".into(),
    };
    for request in requests(&pod) {
        assert_eq!(
            e.subscribe(id, request).await.err().unwrap().code,
            "unavailable"
        );
    }
    assert!(samples.0.lock().unwrap().is_empty());
    assert_eq!(trace.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn target_scoped_snapshot_filters_pod_bins_and_preserves_generation() {
    let (mut p, trace) = server(vec![
        (200, CORE),
        (200, "{}"),
        (200, CURRENT),
        (200, CURRENT),
    ])
    .await;
    let samples = Arc::new(Samples::default());
    p.4 = Some(samples.clone());
    let e = Engine::default();
    let id = p.register(&e);
    let other = p.register(&e);
    let pod = select(&e, &p, id).await;
    for (request, (generation, expected)) in requests(&pod)
        .into_iter()
        .zip([(4, vec![120_000, 180_000]), (9, vec![180_000])])
    {
        assert!(e.subscribe(other, request.clone()).await.is_err());
        let mut feed = e.subscribe(id, request).await.unwrap();
        let first = feed.recv().await.unwrap().unwrap();
        assert_eq!((first.generation, first.sequence), (generation, 1));
        let Payload::MetricHistory {
            end,
            points,
            partial,
        } = first.payload
        else {
            panic!()
        };
        assert_eq!(end, 240_000);
        assert!(partial);
        assert_eq!(
            points.iter().map(|p| p.timestamp).collect::<Vec<_>>(),
            expected
        );
        let last = feed.recv().await.unwrap().unwrap();
        assert_eq!(
            (last.subscription, last.generation, last.sequence),
            (first.subscription, generation, 2)
        );
        assert!(matches!(last.payload, Payload::End));
        stopped(&mut feed).await;
    }
    assert_eq!(
        *samples.0.lock().unwrap(),
        vec![
            None,
            Some(HistoryPod {
                namespace: "prod".into(),
                name: "api".into(),
                created_ms: 60_001
            })
        ]
    );
    let reads = trace.lock().unwrap();
    assert_eq!(reads.len(), 4);
    assert!(reads[2].starts_with("GET /api/v1/namespaces/prod/pods/api "));
    assert_eq!(reads[2], reads[3]);
}

#[tokio::test]
async fn pod_requires_verified_identity_before_and_after_monitoring() {
    let (mut p, _) = server(vec![
        (200, CORE),
        (200, "{}"),
        (200, REPLACEMENT),
        (200, POD),
        (200, CURRENT),
        (200, REPLACEMENT),
    ])
    .await;
    let samples = Arc::new(Samples::default());
    p.4 = Some(samples.clone());
    let e = Engine::default();
    let id = p.register(&e);
    let pod = select(&e, &p, id).await;
    for object in [
        ObjectRef {
            namespace: None,
            ..pod.clone()
        },
        ObjectRef {
            name: "invalid:label".into(),
            ..pod.clone()
        },
        ObjectRef {
            uid: String::new(),
            ..pod.clone()
        },
    ] {
        assert_eq!(
            e.subscribe(id, Subscription::PodHistory { object })
                .await
                .err()
                .unwrap()
                .code,
            "invalidResource"
        );
    }
    for code in ["notFound", "invalidResponse", "notFound"] {
        let mut feed = e
            .subscribe(
                id,
                Subscription::PodHistory {
                    object: pod.clone(),
                },
            )
            .await
            .unwrap();
        assert_eq!(feed.recv().await.unwrap().unwrap_err().code, code);
        stopped(&mut feed).await;
    }
    assert_eq!(samples.0.lock().unwrap().len(), 1);
}

#[derive(Default)]
struct Pending {
    started: CancellationToken,
    dropped: CancellationToken,
}
#[async_trait::async_trait]
impl HistorySource for Pending {
    async fn history(&self, _: Option<HistoryPod>) -> KResult<MetricHistory> {
        let _guard = self.dropped.clone().drop_guard();
        self.started.cancel();
        std::future::pending().await
    }
}

#[tokio::test]
async fn cancelling_subscription_or_connection_drops_monitoring_read() {
    for expire in [false, true] {
        let (mut p, _) = server(vec![]).await;
        let pending = Arc::new(Pending::default());
        p.4 = Some(pending.clone());
        let e = Engine::default();
        let id = p.register(&e);
        let Reply::Connected { connection, .. } = e.call(id, p.connect()).await.unwrap() else {
            panic!()
        };
        let mut feed = e
            .subscribe(
                id,
                Subscription::ClusterHistory {
                    view: ClusterView {
                        connection,
                        generation: 4,
                    },
                },
            )
            .await
            .unwrap();
        timeout(Duration::from_secs(2), pending.started.cancelled())
            .await
            .unwrap();
        if expire {
            e.expire(id);
            stopped(&mut feed).await;
        } else {
            drop(feed);
        }
        timeout(Duration::from_secs(2), pending.dropped.cancelled())
            .await
            .unwrap();
    }
}
