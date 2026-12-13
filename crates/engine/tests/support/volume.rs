use super::*;
use kubecmdr_engine::VolumePolicy;
use serde_json::json;
use tokio::time;
#[path = "volume_cluster.rs"]
mod volume_cluster;

struct Fixture {
    engine: Engine,
    provider: Fake,
    id: SessionId,
    object: ObjectRef,
    pv: ObjectRef,
    trace: volume_cluster::Trace,
}

impl Fixture {
    async fn new(mode: Mode, policy: impl FnOnce(&str) -> VolumePolicy) -> Self {
        Self::scenario(mode, policy, false, false).await
    }
    async fn scenario(
        mode: Mode,
        policy: impl FnOnce(&str) -> VolumePolicy,
        rebind: bool,
        delete_conflict: bool,
    ) -> Self {
        let server = volume_cluster::start(rebind, delete_conflict).await;
        Self::connect(mode, policy, server).await
    }
    async fn connect(
        mode: Mode,
        policy: impl FnOnce(&str) -> VolumePolicy,
        server: volume_cluster::Server,
    ) -> Self {
        let policy = policy(&server.endpoint);
        let provider = Fake(
            server.endpoint,
            server.ca,
            AccountId::new(),
            Arc::default(),
            None,
        );
        let engine = Engine::default();
        let mut registry = Registry::new(mode);
        registry
            .register(ProviderKind::Google, Arc::new(provider.clone()))
            .unwrap();
        let id = engine.register_with_volume(registry, true, true, policy);
        let Reply::Connected { connection, .. } =
            engine.call(id, provider.connect()).await.unwrap()
        else {
            panic!()
        };
        let Reply::Kinds { kinds, .. } = engine
            .call(id, Command::Kinds { connection })
            .await
            .unwrap()
        else {
            panic!()
        };
        let object = ObjectRef {
            view: View {
                connection,
                resource: kinds.iter().find(|k| k.namespaced).unwrap().id,
                namespace: Some("ns".into()),
                generation: 9,
            },
            namespace: Some("ns".into()),
            name: "data".into(),
            uid: "a".into(),
        };
        Self {
            engine,
            id,
            provider,
            pv: ObjectRef {
                view: View {
                    connection,
                    resource: kinds.iter().find(|k| !k.namespaced).unwrap().id,
                    namespace: None,
                    generation: 10,
                },
                namespace: None,
                name: "pv".into(),
                uid: "pv1".into(),
            },
            object,
            trace: server.trace,
        }
    }
    async fn local() -> Self {
        Self::new(Mode::LocalWeb, |_| VolumePolicy::Local {
            image: Default::default(),
        })
        .await
    }
    fn inspect(&self) -> Command {
        Command::InspectVolume {
            object: self.object.clone(),
        }
    }
    async fn confirm(&self, trusted: bool) -> Command {
        let Reply::VolumeOffer { offer } = self.engine.call(self.id, self.inspect()).await.unwrap()
        else {
            panic!()
        };
        assert_eq!(offer.claim, "data");
        assert_eq!(offer.pv, "pv");
        let wire = serde_json::to_value(&offer).unwrap();
        assert_eq!(wire["pvUid"], "pv1");
        assert_eq!(wire["claimUid"], "a");
        assert_eq!(offer.namespace, "ns");
        assert_eq!(wire["temporaryClaim"], false);
        Command::StartVolume {
            confirm_rebind: false,
            offer: offer.offer,
            trusted,
        }
    }
    async fn ticket(&self) -> Command {
        let Reply::VolumeStarted { ticket } = self
            .engine
            .call(self.id, self.confirm(true).await)
            .await
            .unwrap()
        else {
            panic!()
        };
        Command::ClaimVolume { ticket }
    }
    fn posts(&self) -> usize {
        self.trace
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.method == "POST" && r.path.ends_with("/jobs"))
            .count()
    }
}
#[test]
fn rejects_usage_and_forged_target_and_redacts_secrets() {
    assert!(serde_json::from_value::<Subscription>(
        json!({"type":"volumeRead","handle":"abc","action":"usage","path":"/"})
    )
    .is_err());
    assert!(serde_json::from_value::<Subscription>(
        json!({"type":"volumeRead","handle":"abc","action":"list","path":"/","pod":"other"})
    )
    .is_err());
    assert!(serde_json::from_value::<Command>(
        json!({"type":"startVolume","offer":"abc","trusted":true,"image":"other"})
    )
    .is_err());
    let read: Subscription = serde_json::from_value(
        json!({"type":"volumeRead","handle":"secret","action":"preview","path":"/secret"}),
    )
    .unwrap();
    assert!(!format!("{read:?}").contains("secret"));
}

#[tokio::test]
async fn retained_requires_explicit_local_consent() {
    for mode in [Mode::Desktop, Mode::LocalWeb, Mode::Hosted] {
        let f = Fixture::connect(
            mode,
            |url| match mode {
                Mode::Hosted => VolumePolicy::Hosted {
                    image: Default::default(),
                    allowlist: [(
                        format!("projects/p/locations/l/clusters/c@{url}"),
                        "ns".into(),
                    )]
                    .into(),
                },
                _ => VolumePolicy::Local {
                    image: Default::default(),
                },
            },
            volume_cluster::retained().await,
        )
        .await;
        let redirect = f
            .engine
            .call(
                f.id,
                Command::InspectReleasedVolume {
                    object: f.pv.clone(),
                    namespace: "other".into(),
                },
            )
            .await
            .unwrap_err();
        if mode == Mode::Hosted {
            assert_eq!(redirect.code, "volumePolicy");
        } else {
            assert!(redirect.message.contains("former namespace exists"));
        }
        for consent in [None, Some(false), Some(true)] {
            let inspection = f
                .engine
                .call(
                    f.id,
                    Command::InspectVolume {
                        object: f.pv.clone(),
                    },
                )
                .await;
            if mode == Mode::Hosted {
                assert_eq!(inspection.unwrap_err().code, "volumePolicy");
                assert!(!f
                    .trace
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|r| r.path.contains("/namespaces/")));
                break;
            }
            let Reply::VolumeOffer { offer } = inspection.unwrap() else {
                panic!()
            };
            assert!(offer.temporary_claim);
            assert_eq!(offer.namespace, "ns");
            assert_ne!(offer.claim, "data");
            let mut start = json!({"type":"startVolume","offer":offer.offer,"trusted":true});
            if let Some(value) = consent {
                start["confirmRebind"] = json!(value);
            }
            let reply = f
                .engine
                .call(f.id, serde_json::from_value(start).unwrap())
                .await;
            if consent == Some(true) {
                assert!(matches!(reply, Ok(Reply::VolumeStarted { .. })));
            } else {
                assert_eq!(reply.unwrap_err().code, "volumeRebind");
            }
        }
        assert!(f
            .trace
            .lock()
            .unwrap()
            .iter()
            .all(|r| r.method == "GET" || r.path.ends_with("/selfsubjectaccessreviews")));
    }
}

#[tokio::test]
async fn hosted_requires_resolved_cluster_and_namespace() {
    for policy in [
        VolumePolicy::Disabled,
        VolumePolicy::Local {
            image: Default::default(),
        },
        VolumePolicy::Hosted {
            image: Default::default(),
            allowlist: [(
                "projects/p/locations/l/clusters/c@https://other".into(),
                "ns".into(),
            )]
            .into(),
        },
    ] {
        let f = Fixture::new(Mode::Hosted, |_| policy).await;
        assert!(f.engine.call(f.id, f.inspect()).await.is_err());
        assert_eq!(f.trace.lock().unwrap().len(), 2);
    }
    for ns in ["ns", "other"] {
        let f = Fixture::new(Mode::Hosted, |url| VolumePolicy::Hosted {
            image: Default::default(),
            allowlist: [(
                format!("projects/p/locations/l/clusters/c@{url}"),
                ns.into(),
            )]
            .into(),
        })
        .await;
        let pv = f
            .engine
            .call(
                f.id,
                Command::InspectVolume {
                    object: f.pv.clone(),
                },
            )
            .await;
        if ns == "ns" {
            let Reply::VolumeOffer { offer } = pv.unwrap() else {
                panic!()
            };
            assert_eq!(offer.claim, "data");
            assert!(offer.hosted);
            f.engine.call(f.id, f.confirm(false).await).await.unwrap();
        } else {
            assert!(pv.is_err());
            assert!(f.engine.call(f.id, f.inspect()).await.is_err());
            assert!(!f
                .trace
                .lock()
                .unwrap()
                .iter()
                .any(|r| r.path.contains("/namespaces/")));
        }
        assert_eq!(f.posts(), 0);
    }
}
#[tokio::test]
async fn cancellation_expiry_and_reconnect_never_create() {
    let f = Fixture::local().await;
    let e = &f.engine;
    let other = f.provider.register(e);
    assert!(e.call(f.id, f.confirm(false).await).await.is_err());
    let offer = f.confirm(true).await;
    assert!(e.call(other, offer.clone()).await.is_err());
    let ticket = f.ticket().await;
    assert!(e.call(other, ticket.clone()).await.is_err());
    time::pause();
    time::advance(Duration::from_secs(31)).await;
    assert!(e.call(f.id, ticket).await.is_err());
    time::advance(Duration::from_secs(30)).await;
    assert!(e.call(f.id, offer).await.is_err());
    time::resume();
    let Reply::VolumeClaimed { handle } = e.call(f.id, f.ticket().await).await.unwrap() else {
        panic!()
    };
    time::pause();
    time::advance(Duration::from_secs(11)).await;
    assert!(e
        .subscribe(f.id, Subscription::VolumeStatus { handle })
        .await
        .is_err());
    time::resume();
    let offer = f.confirm(true).await;
    let ticket = f.ticket().await;
    e.call(f.id, f.provider.connect()).await.unwrap();
    let count = f.trace.lock().unwrap().len();
    assert!(e.call(f.id, offer).await.is_err());
    assert!(e.call(f.id, ticket).await.is_err());
    assert_eq!(f.trace.lock().unwrap().len(), count);
    assert_eq!(f.posts(), 0);
}
#[tokio::test]
async fn one_job_and_private_status_lifetime() {
    for loss in ["drop", "logout", "end"] {
        let f = Fixture::local().await;
        let e = &f.engine;
        let other = f.provider.register(e);
        let a = f.confirm(true).await;
        let b = f.confirm(true).await;
        let (first, second) = tokio::join!(e.call(f.id, a.clone()), e.call(f.id, b));
        assert_ne!(first.is_ok(), second.is_ok());
        let Reply::VolumeStarted { ticket } = first.or(second).unwrap() else {
            panic!()
        };
        assert!(e.call(f.id, a).await.is_err());
        assert_eq!(f.posts(), 0);
        let claim = Command::ClaimVolume { ticket };
        let Reply::VolumeClaimed { handle } = e.call(f.id, claim.clone()).await.unwrap() else {
            panic!()
        };
        assert!(e.call(f.id, claim).await.is_err());
        let status = Subscription::VolumeStatus {
            handle: handle.clone(),
        };
        let read = Subscription::VolumeRead {
            handle: handle.clone(),
            path: "/".to_owned().into(),
            action: VolumeAction::List,
        };
        assert!(e.subscribe(other, status.clone()).await.is_err());
        assert!(e.subscribe(f.id, read.clone()).await.is_err());
        let mut feed = e.subscribe(f.id, status.clone()).await.unwrap();
        assert!(e.subscribe(f.id, status.clone()).await.is_err());
        let mut phases = vec![];
        timeout(Duration::from_secs(5), async {
            loop {
                let frame = feed.recv().await.unwrap().unwrap();
                assert_eq!(frame.generation, 9);
                let Payload::VolumeStatus { status } = frame.payload else {
                    panic!()
                };
                phases.push(status.phase.clone());
                assert_ne!(status.phase, "ended", "{:?}", status.reason);
                if status.phase == "ready" {
                    break;
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(phases[0], "starting");
        assert_eq!(f.posts(), 1);
        assert!(e.subscribe(other, read.clone()).await.is_err());
        assert!(matches!(
            e.call(
                f.id,
                Command::FileAccess {
                    connection: f.object.view.connection,
                    enable: false
                }
            )
            .await
            .unwrap(),
            Reply::FileAccess { enabled: false, .. }
        ));
        let mut preview = e
            .subscribe(
                f.id,
                Subscription::VolumeRead {
                    handle: handle.clone(),
                    path: "/".to_owned().into(),
                    action: VolumeAction::Preview,
                },
            )
            .await
            .unwrap();
        assert_eq!(preview.recv().await.unwrap().unwrap_err().code, "filesType");
        let extend = Command::ExtendVolume {
            handle: handle.clone(),
        };
        assert!(e.call(other, extend.clone()).await.is_err());
        if loss == "drop" {
            assert!(
                matches!(e.call(f.id,extend).await.unwrap(),Reply::VolumeExtended{remaining} if remaining>1800)
            );
        }
        let end = Command::EndVolume { handle };
        assert!(e.call(other, end.clone()).await.is_err());
        match loss {
            "drop" => drop(feed),
            "logout" => {
                e.call(f.id, Command::Logout).await.unwrap();
                stopped(&mut feed).await;
            }
            _ => {
                assert!(matches!(
                    e.call(f.id, end).await.unwrap(),
                    Reply::VolumeEnded {
                        cleanup: Cleanup::Released
                    }
                ));
                for expected in ["ending", "ended"] {
                    let Payload::VolumeStatus { status } =
                        feed.recv().await.unwrap().unwrap().payload
                    else {
                        panic!()
                    };
                    assert_eq!(status.phase, expected);
                }
            }
        }
        assert!(e.subscribe(f.id, read).await.is_err());
        assert!(e.subscribe(f.id, status).await.is_err());
        timeout(Duration::from_secs(3), async {
            while !f.trace.lock().unwrap().iter().any(|r| r.method == "DELETE") {
                time::sleep(Duration::from_millis(5)).await
            }
        })
        .await
        .unwrap();
        time::pause();
        time::advance(Duration::from_secs(20)).await;
        tokio::task::yield_now().await;
        time::resume();
        assert!(!f
            .trace
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.path.contains("/exec?")));
    }
}

#[tokio::test]
async fn hosted_rebind_never_contacts_unapproved_namespace() {
    let f = Fixture::scenario(
        Mode::Hosted,
        |url| VolumePolicy::Hosted {
            image: Default::default(),
            allowlist: [(
                format!("projects/p/locations/l/clusters/c@{url}"),
                "ns".to_owned(),
            )]
            .into(),
        },
        true,
        false,
    )
    .await;
    assert_eq!(
        f.engine
            .call(
                f.id,
                Command::CreateVolumePriority {
                    object: f.pv.clone()
                }
            )
            .await
            .unwrap_err()
            .code,
        "volumePolicy"
    );
    let inspect = Command::InspectVolume {
        object: f.pv.clone(),
    };
    let first = f.engine.call(f.id, inspect.clone()).await;
    let second = f.engine.call(f.id, inspect).await;
    assert!(!f
        .trace
        .lock()
        .unwrap()
        .iter()
        .any(|r| r.path.contains("/namespaces/blocked/")
            || r.body["spec"]["resourceAttributes"]["namespace"] == "blocked"));
    assert!(matches!(first, Ok(Reply::VolumeOffer { .. })));
    assert_eq!(second.unwrap_err().code, "volumePolicy");
}

#[tokio::test]
async fn dropped_window_retains_pending_cleanup_after_new_confirmation() {
    let f = Fixture::scenario(
        Mode::LocalWeb,
        |_| VolumePolicy::Local {
            image: Default::default(),
        },
        false,
        true,
    )
    .await;
    let e = &f.engine;
    let Reply::VolumeClaimed { handle } = e.call(f.id, f.ticket().await).await.unwrap() else {
        panic!()
    };
    let mut feed = e
        .subscribe(
            f.id,
            Subscription::VolumeStatus {
                handle: handle.clone(),
            },
        )
        .await
        .unwrap();
    timeout(Duration::from_secs(5), async {
        while let Some(frame) = feed.recv().await {
            if let Payload::VolumeStatus { status } = frame.unwrap().payload {
                if status.phase == "ready" {
                    return;
                }
            }
        }
        panic!("no ready session");
    })
    .await
    .unwrap();
    drop(feed);
    timeout(Duration::from_secs(3), async {
        while !f.trace.lock().unwrap().iter().any(|r| r.method == "DELETE") {
            time::sleep(Duration::from_millis(5)).await
        }
    })
    .await
    .unwrap();
    let _next = f.ticket().await;
    let end = Command::EndVolume { handle };
    assert!(e.call(f.provider.register(e), end.clone()).await.is_err());
    let Reply::VolumeEnded {
        cleanup: Cleanup::Pending { namespace, name },
    } = e.call(f.id, end.clone()).await.unwrap()
    else {
        panic!()
    };
    assert_eq!(namespace, "ns");
    assert!(f
        .trace
        .lock()
        .unwrap()
        .iter()
        .any(|r| r.method == "DELETE" && r.path.ends_with(&format!("/jobs/{name}"))));
    time::pause();
    time::advance(Duration::from_secs(61)).await;
    assert!(e.call(f.id, end).await.is_err());
}

#[tokio::test]
async fn disconnect_retains_only_cleanup_for_each_window_transport() {
    for mode in [Mode::Desktop, Mode::LocalWeb] {
        let f = Fixture::scenario(
            mode,
            |_| VolumePolicy::Local {
                image: Default::default(),
            },
            false,
            true,
        )
        .await;
        let e = &f.engine;
        let Reply::VolumeClaimed { handle } = e.call(f.id, f.ticket().await).await.unwrap() else {
            panic!()
        };
        let status = Subscription::VolumeStatus {
            handle: handle.clone(),
        };
        let mut feed = e.subscribe(f.id, status.clone()).await.unwrap();
        timeout(Duration::from_secs(5), async {
            while let Some(frame) = feed.recv().await {
                if let Payload::VolumeStatus { status } = frame.unwrap().payload {
                    if status.phase == "ready" {
                        return;
                    }
                }
            }
            panic!("session never ready");
        })
        .await
        .unwrap();
        let name = f
            .trace
            .lock()
            .unwrap()
            .iter()
            .find(|r| r.method == "POST" && r.path.ends_with("/jobs"))
            .unwrap()
            .body["metadata"]["name"]
            .clone();
        e.call(
            f.id,
            Command::Disconnect {
                connection: f.object.view.connection,
            },
        )
        .await
        .unwrap();
        stopped(&mut feed).await;
        let end = Command::EndVolume {
            handle: handle.clone(),
        };
        assert!(e.call(f.provider.register(e), end.clone()).await.is_err());
        assert!(e.subscribe(f.id, status).await.is_err());
        assert!(e
            .subscribe(
                f.id,
                Subscription::VolumeRead {
                    handle: handle.clone(),
                    path: "/".to_owned().into(),
                    action: VolumeAction::List
                }
            )
            .await
            .is_err());
        assert!(e
            .call(f.id, Command::ExtendVolume { handle })
            .await
            .is_err());
        for reconnect in [false, true] {
            if reconnect {
                e.call(f.id, f.provider.connect()).await.unwrap();
            }
            let Reply::VolumeEnded {
                cleanup:
                    Cleanup::Pending {
                        namespace,
                        name: reported,
                    },
            } = timeout(Duration::from_secs(20), e.call(f.id, end.clone()))
                .await
                .unwrap()
                .unwrap()
            else {
                panic!()
            };
            assert_eq!(namespace, "ns");
            assert_eq!(reported, name);
        }
        e.expire(f.id);
        assert!(e.call(f.id, end).await.is_err());
    }
}

#[tokio::test]
async fn volume_lifecycle() {
    for pending in [true, false] {
        let f = Fixture::connect(
            Mode::LocalWeb,
            |_| VolumePolicy::Local {
                image: Default::default(),
            },
            volume_cluster::scenario(false, false, pending).await,
        )
        .await;
        let e = &f.engine;
        let Reply::VolumeClaimed { handle } = e.call(f.id, f.ticket().await).await.unwrap() else {
            panic!()
        };
        let mut feed = e
            .subscribe(
                f.id,
                Subscription::VolumeStatus {
                    handle: handle.clone(),
                },
            )
            .await
            .unwrap();
        timeout(Duration::from_secs(5), async {
            loop {
                let Payload::VolumeStatus { status } = feed.recv().await.unwrap().unwrap().payload
                else {
                    panic!()
                };
                assert_ne!(status.phase, "ended", "{:?}", status.reason);
                if status.phase == if pending { "scheduling" } else { "ready" } {
                    break;
                }
            }
            if pending {
                // Scheduling is announced before POST. Wait for the first reassessment.
                while !f
                    .trace
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|r| r.method == "GET" && r.path.contains("/jobs/"))
                {
                    time::sleep(Duration::from_millis(5)).await;
                }
            }
        })
        .await
        .unwrap();
        if !pending {
            time::pause();
            time::advance(Duration::from_secs(11)).await;
            time::resume();
            timeout(Duration::from_secs(3), async {
                while !f
                    .trace
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|r| r.path.contains("command=touch"))
                {
                    time::sleep(Duration::from_millis(5)).await;
                }
            })
            .await
            .unwrap();
            let extend = Command::ExtendVolume {
                handle: handle.clone(),
            };
            let reply = e.call(f.id, extend).await.unwrap();
            assert!(matches!(reply, Reply::VolumeExtended { remaining } if remaining > 1800));
        }
        let lost = f.trace.lock().unwrap().len();
        drop(feed);
        // Let the post-delete release checks finish on real network time.
        // Jumping straight past the cleanup timeout can hide a successful GET.
        timeout(Duration::from_secs(3), async {
            loop {
                let checked = {
                    let trace = f.trace.lock().unwrap();
                    trace
                        .iter()
                        .skip_while(|r| r.method != "DELETE")
                        .any(|r| r.method == "GET" && r.path.contains("/jobs/"))
                };
                if checked {
                    break;
                }
                time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        // Keep EndVolume out of both renewal intervals.
        for _ in 0..2 {
            time::sleep(Duration::from_millis(50)).await;
            time::pause();
            time::advance(Duration::from_secs(10)).await;
            time::resume();
        }
        time::sleep(Duration::from_millis(50)).await;
        assert!(matches!(
            e.call(f.id, Command::EndVolume { handle }).await.unwrap(),
            Reply::VolumeEnded {
                cleanup: Cleanup::Released
            }
        ));
        assert_eq!(f.posts(), 1);
        let trace = f.trace.lock().unwrap();
        let create = trace
            .iter()
            .find(|r| r.method == "POST" && r.path.ends_with("/jobs"))
            .unwrap();
        let name = create.body["metadata"]["name"].as_str().unwrap();
        let job = format!("/apis/batch/v1/namespaces/ns/jobs/{name}");
        let affinity = &create.body["spec"]["template"]["spec"]["affinity"]["nodeAffinity"];
        let terms =
            &affinity["requiredDuringSchedulingIgnoredDuringExecution"]["nodeSelectorTerms"];
        assert_eq!(
            terms[0]["matchFields"][0],
            json!({"key":"metadata.name","operator":"In","values":["worker"]})
        );
        let mut deletes = 0;
        let mut pulses = 0;
        for (index, r) in trace.iter().enumerate() {
            if r.path.contains("/exec?") {
                assert!(index < lost && !pending);
                assert!(r
                    .path
                    .starts_with("/api/v1/namespaces/ns/pods/helper/exec?"));
                assert!(r.path.contains("command=touch"));
                pulses += 1;
            } else if r.method == "DELETE" {
                assert!(index >= lost);
                assert_eq!(r.path, job);
                assert_eq!(r.body["propagationPolicy"], "Foreground");
                assert_eq!(r.body["preconditions"]["uid"], "job-id");
                deletes += 1;
            } else if r.method == "PATCH" {
                assert!(!pending && index < lost);
                assert_eq!(r.path, job);
            } else if r.method != "GET" {
                assert_eq!(r.method, "POST");
                assert!(
                    r.path.ends_with("/selfsubjectaccessreviews")
                        || r.path == "/apis/batch/v1/namespaces/ns/jobs"
                );
            }
        }
        assert_eq!(deletes, 1);
        assert_eq!(pulses, usize::from(!pending));
    }
}

#[tokio::test]
async fn web_volume_lease_requires_child_even_with_open_feed() {
    for mode in [Mode::LocalWeb, Mode::Hosted] {
        let f = Fixture::new(mode, |url| {
            if mode == Mode::Hosted {
                VolumePolicy::Hosted {
                    image: Default::default(),
                    allowlist: [(
                        format!("projects/p/locations/l/clusters/c@{url}"),
                        "ns".into(),
                    )]
                    .into(),
                }
            } else {
                VolumePolicy::Local {
                    image: Default::default(),
                }
            }
        })
        .await;
        let e = &f.engine;
        let Reply::VolumeClaimed { handle } = e.call(f.id, f.ticket().await).await.unwrap() else {
            panic!()
        };
        let mut feed = e
            .subscribe(
                f.id,
                Subscription::VolumeStatus {
                    handle: handle.clone(),
                },
            )
            .await
            .unwrap();
        timeout(Duration::from_secs(5), async {
            loop {
                let Payload::VolumeStatus { status } = feed.recv().await.unwrap().unwrap().payload
                else {
                    panic!()
                };
                assert_ne!(status.phase, "ended", "{:?}", status.reason);
                if status.phase == "ready" {
                    break;
                }
            }
        })
        .await
        .unwrap();
        let ack: Command =
            serde_json::from_value(json!({"type":"ackVolume","handle":handle})).unwrap();
        assert!(e.call(f.provider.register(e), ack.clone()).await.is_err());
        // This fixture uses real TLS sockets. Advancing virtual time by five
        // seconds can expire an in-flight five-second relist or helper pulse.
        let mut last_ack = time::Instant::now();
        e.call(f.id, ack.clone()).await.unwrap();
        if mode == Mode::Hosted {
            for _ in 0..5 {
                time::sleep(Duration::from_secs(5)).await;
                last_ack = time::Instant::now();
                e.call(f.id, ack.clone()).await.unwrap();
            }
            e.call(
                f.id,
                Command::ExtendVolume {
                    handle: handle.clone(),
                },
            )
            .await
            .unwrap();
        }
        // Keep the feed connected while the child stops acknowledging.
        time::timeout_at(last_ack + Duration::from_secs(25), async {
            while !f.trace.lock().unwrap().iter().any(|r| r.method == "DELETE") {
                time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("silent web client kept the Job alive");
        assert!(
            last_ack.elapsed() >= Duration::from_secs(20),
            "premature helper deletion"
        );
        assert!(e.call(f.id, ack).await.is_err());
        drop(feed);
    }
}

#[tokio::test]
async fn priority_requires_local_permission_and_explicit_command() {
    for allowed in [false, true] {
        let f = Fixture::connect(
            Mode::LocalWeb,
            |_| VolumePolicy::Local {
                image: Default::default(),
            },
            volume_cluster::missing_priority(allowed).await,
        )
        .await;
        let err = f.engine.call(f.id, f.inspect()).await.unwrap_err();
        assert_eq!(
            err.code,
            if allowed {
                "volumePriorityMissing"
            } else {
                "volumePriorityRequired"
            }
        );
        assert!(!f
            .trace
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.method == "POST" && !r.path.ends_with("accessreviews")));
        let cmd = Command::CreateVolumePriority {
            object: f.object.clone(),
        };
        let result = f.engine.call(f.id, cmd.clone()).await;
        if allowed {
            assert!(matches!(result, Ok(Reply::VolumeOffer { .. })));
            assert!(matches!(
                f.engine.call(f.id, cmd).await,
                Ok(Reply::VolumeOffer { .. })
            ));
        } else {
            assert_eq!(result.unwrap_err().code, "volumePriorityRequired");
        }
        let trace = f.trace.lock().unwrap();
        let writes: Vec<_> = trace
            .iter()
            .filter(|r| r.method != "GET" && !r.path.ends_with("accessreviews"))
            .collect();
        assert_eq!(writes.len(), usize::from(allowed));
        if allowed {
            assert_eq!(writes[0].method, "POST");
            assert_eq!(writes[0].path, "/apis/scheduling.k8s.io/v1/priorityclasses");
            assert_eq!(
                writes[0].body,
                json!({"apiVersion":"scheduling.k8s.io/v1","kind":"PriorityClass","metadata":{"name":"kubecmdr-volume-browser"},"value":-1,"globalDefault":false,"preemptionPolicy":"Never"})
            );
        }
    }
}
