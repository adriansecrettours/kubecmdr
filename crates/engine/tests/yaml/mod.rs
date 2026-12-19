use super::*;
use serde_json::{json, Value};

#[path = "../../../cluster/tests/support/yaml.rs"]
pub(super) mod support;

const PATH: &str = "/api/v1/namespaces/prod/pods/api";
const LIVE: &str = r#"{"apiVersion":"v1","kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"old","resourceVersion":"1"},"spec":{"containers":[{"name":"worker","image":"before"}]}}"#;
const CHANGED: &str = r#"{"apiVersion":"v1","kind":"Pod","metadata":{"name":"api","namespace":"prod","uid":"old","resourceVersion":"2","annotations":{"kubecmdr.io/last-edited-at":"2026-12-19T14:32:08Z"}},"spec":{"containers":[{"name":"worker","image":"after"}]}}"#;
const DISCOVERY: &str = r#"{"resources":[{"name":"pods","kind":"Pod","namespaced":true,"verbs":["list","get","patch"]}]}"#;

async fn fixture() -> (Fake, support::Trace) {
    let fixture = support::Server::start(|request| {
        let reply = match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/api/v1") => DISCOVERY,
            ("GET", "/apis") => r#"{"groups":[]}"#,
            ("GET", PATH) => LIVE,
            ("PATCH", path) if path.starts_with(PATH) => CHANGED,
            _ => panic!("unexpected Kubernetes request"),
        };
        Some((200, reply.into()))
    })
    .await;
    (
        Fake(
            fixture.endpoint,
            fixture.ca,
            AccountId::new(),
            Arc::default(),
            None,
        ),
        fixture.trace,
    )
}

async fn begin(engine: &Engine, owner: SessionId, object: ObjectRef) -> (EditId, String) {
    let response = engine
        .call(owner, Command::BeginYaml { object })
        .await
        .unwrap();
    let Reply::YamlDraft {
        edit,
        baseline,
        yaml,
    } = response
    else {
        panic!("expected an editable draft");
    };
    assert_eq!(baseline.as_str(), yaml.as_str());
    assert!(yaml.as_str().contains("image: before"));
    (edit, yaml.as_str().replace("image: before", "image: after"))
}

async fn review(engine: &Engine, owner: SessionId, edit: EditId, draft: &str) -> ReviewId {
    let response = engine
        .call(
            owner,
            Command::ReviewYaml {
                edit,
                yaml: draft.to_owned().into(),
            },
        )
        .await
        .unwrap();
    let Reply::YamlReview {
        review,
        rows,
        local_only: false,
    } = response
    else {
        panic!("expected a review");
    };
    let rows = serde_json::to_value(rows).unwrap();
    assert_eq!(
        rows,
        json!([{"path":"/spec/containers/0/image","before":"before\n","after":"after\n","current":null,"server":false}])
    );
    review
}

fn persistent(trace: &support::Trace) -> usize {
    trace
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.method == "PATCH" && !r.path.contains("dryRun"))
        .count()
}

#[tokio::test]
async fn yaml_owner_scope() {
    let (p, trace) = fixture().await;
    let engine = Engine::default();
    let owner = p.register(&engine);
    let other = p.register(&engine);
    let object = select(&engine, &p, owner).await;
    let other_object = select(&engine, &p, other).await;
    let (other_edit, _) = begin(&engine, other, other_object).await;
    assert!(engine
        .call(owner, Command::CancelYaml { edit: other_edit })
        .await
        .is_err());
    assert!(engine
        .call(
            other,
            Command::BeginYaml {
                object: object.clone()
            }
        )
        .await
        .is_err());
    let (edit, draft) = begin(&engine, owner, object).await;
    assert!(engine
        .call(
            other,
            Command::ReviewYaml {
                edit,
                yaml: draft.clone().into()
            }
        )
        .await
        .is_err());
    let apply = Command::ApplyYaml {
        confirm_local: false,
        review: review(&engine, owner, edit, &draft).await,
    };
    assert!(engine.call(other, apply.clone()).await.is_err());
    assert_eq!(persistent(&trace), 0);
    assert!(engine.call(owner, apply).await.is_ok());
    assert_eq!(persistent(&trace), 1);
}

#[tokio::test]
async fn yaml_review_is_single_use() {
    let (p, trace) = fixture().await;
    let engine = Engine::default();
    let owner = p.register(&engine);
    let object = select(&engine, &p, owner).await;
    let (edit, draft) = begin(&engine, owner, object).await;
    let apply = Command::ApplyYaml {
        confirm_local: false,
        review: review(&engine, owner, edit, &draft).await,
    };
    assert_eq!(persistent(&trace), 0);
    let (a, b) = tokio::join!(
        engine.call(owner, apply.clone()),
        engine.call(owner, apply.clone())
    );
    assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1);
    let Reply::YamlResult {
        object,
        yaml,
        written: true,
        adjusted: false,
    } = a.or(b).unwrap()
    else {
        panic!("expected the actual written result");
    };
    assert_eq!(
        serde_json::to_value(object.as_ref()).unwrap(),
        serde_json::from_str::<Value>(CHANGED).unwrap()
    );
    assert!(yaml.as_str().contains("resourceVersion:"));
    assert!(yaml.as_str().contains("image: after"));
    assert!(yaml.as_str().contains("kubecmdr.io/last-edited-at"));
    let lost_reply_recovery = engine
        .call(
            owner,
            Command::ReviewYaml {
                edit,
                yaml: draft.into(),
            },
        )
        .await;
    assert_eq!(lost_reply_recovery.unwrap_err().code, "editExpired");
    assert!(engine.call(owner, apply).await.is_err());
    assert_eq!(persistent(&trace), 1);
    let trace = trace.lock().unwrap();
    let writes = trace
        .iter()
        .filter(|request| request.method == "PATCH")
        .collect::<Vec<_>>();
    assert_eq!(writes.len(), 2);
    assert!(writes
        .iter()
        .all(|request| request.content_type == "application/json-patch+json"));
    assert_eq!(
        writes[1].body,
        json!([
            {"op":"test","path":"/metadata/uid","value":"old"},
            {"op":"test","path":"/metadata/resourceVersion","value":"1"},
            {"op":"replace","path":"/spec/containers/0/image","value":"after"},
            {"op":"add","path":"/metadata/annotations","value":{"kubecmdr.io/last-edited-at":"2026-12-19T14:32:08Z"}}
        ])
    );
}

#[tokio::test]
async fn yaml_expiry() {
    let (p, trace) = fixture().await;
    let engine = Engine::default();
    let owner = p.register(&engine);
    let object = select(&engine, &p, owner).await;
    let (edit, draft) = begin(&engine, owner, object).await;
    let expired_apply = Command::ApplyYaml {
        confirm_local: false,
        review: review(&engine, owner, edit, &draft).await,
    };
    tokio::time::pause();
    tokio::time::advance(std::time::Duration::from_secs(300)).await;
    assert!(engine.call(owner, expired_apply).await.is_err());
    assert_eq!(persistent(&trace), 0);
    tokio::time::resume();
    let fresh = review(&engine, owner, edit, &draft).await;
    assert!(engine
        .call(
            owner,
            Command::ApplyYaml {
                confirm_local: false,
                review: fresh
            }
        )
        .await
        .is_ok());
}

#[tokio::test]
async fn yaml_teardown_and_replacement_invalidate_reviews() {
    for action in [
        "begin", "review", "back", "cancel", "switch", "close", "logout", "forget", "expire",
    ] {
        let (p, trace) = fixture().await;
        let engine = Engine::default();
        let owner = p.register(&engine);
        let object = select(&engine, &p, owner).await;
        let (edit, draft) = begin(&engine, owner, object.clone()).await;
        let review_id = review(&engine, owner, edit, &draft).await;
        let command = match action {
            "begin" => Some(Command::BeginYaml { object }),
            "review" => Some(Command::ReviewYaml {
                edit,
                yaml: draft.clone().into(),
            }),
            "back" => Some(Command::BackToYaml { edit }),
            "cancel" => Some(Command::CancelYaml { edit }),
            "switch" => Some(p.connect()),
            "close" => Some(Command::Disconnect {
                connection: object.view.connection,
            }),
            "logout" => Some(Command::Logout),
            "forget" => Some(Command::Forget { account: p.2 }),
            "expire" => {
                engine.expire(owner);
                None
            }
            _ => unreachable!(),
        };
        if let Some(command) = command {
            let reply = engine.call(owner, command).await.unwrap();
            if action == "back" || action == "cancel" {
                assert!(matches!(reply, Reply::YamlCleared {}));
            }
        }
        let count = trace.lock().unwrap().len();
        assert!(
            engine
                .call(
                    owner,
                    Command::ApplyYaml {
                        confirm_local: false,
                        review: review_id
                    }
                )
                .await
                .is_err(),
            "{action}"
        );
        assert_eq!(trace.lock().unwrap().len(), count);
        if action == "back" {
            review(&engine, owner, edit, &draft).await;
        }
    }
}

#[tokio::test]
async fn yaml_hosted_policy_is_enforced_by_engine() {
    let (p, trace) = fixture().await;
    let engine = Engine::default();
    let mut registry = Registry::new(Mode::Hosted);
    registry
        .register(ProviderKind::Google, Arc::new(p.clone()))
        .unwrap();
    let owner = engine.register(registry);
    let Reply::Capabilities {
        yaml_edits: false, ..
    } = engine.call(owner, Command::Capabilities).await.unwrap()
    else {
        panic!("hosted edits must default off");
    };
    let object = select(&engine, &p, owner).await;
    let edit = EditId::new();
    let review = ReviewId::new();
    let count = trace.lock().unwrap().len();
    for command in [
        Command::BeginYaml { object },
        Command::ReviewYaml {
            edit,
            yaml: String::new().into(),
        },
        Command::AcceptYamlCurrent {
            edit,
            conflict_set: review,
            index: 0,
        },
        Command::BackToYaml { edit },
        Command::CancelYaml { edit },
        Command::ApplyYaml {
            confirm_local: false,
            review,
        },
    ] {
        assert_eq!(
            engine.call(owner, command).await.unwrap_err().code,
            "editUnavailable"
        );
    }
    assert_eq!(trace.lock().unwrap().len(), count);

    let mut registry = Registry::new(Mode::Hosted);
    registry
        .register(ProviderKind::Google, Arc::new(p.clone()))
        .unwrap();
    let owner = engine.register_with_options(registry, true, false);
    let Reply::Capabilities {
        yaml_edits: true, ..
    } = engine.call(owner, Command::Capabilities).await.unwrap()
    else {
        panic!("hosted operator opt-in must be reported");
    };
    let object = select(&engine, &p, owner).await;
    begin(&engine, owner, object).await;
}

#[tokio::test]
async fn yaml_late_preview_is_revoked_by_back() {
    let (p, trace) = server(vec![
        (200, DISCOVERY),
        (200, "{}"),
        (200, LIVE),
        (200, "follow"),
    ])
    .await;
    let engine = Engine::default();
    let owner = p.register(&engine);
    let object = select(&engine, &p, owner).await;
    let (edit, draft) = begin(&engine, owner, object).await;
    let review = engine.call(
        owner,
        Command::ReviewYaml {
            edit,
            yaml: draft.into(),
        },
    );
    let back = async {
        while trace.lock().unwrap().len() < 4 {
            tokio::task::yield_now().await;
        }
        engine
            .call(owner, Command::BackToYaml { edit })
            .await
            .unwrap()
    };
    let (review, back) = timeout(Duration::from_secs(2), async { tokio::join!(review, back) })
        .await
        .unwrap();
    assert_eq!(review.unwrap_err().code, "staleState");
    assert!(matches!(back, Reply::YamlCleared {}));
    assert!(trace
        .lock()
        .unwrap()
        .iter()
        .all(|request| !request.starts_with("PATCH")));
}

#[tokio::test]
async fn yaml_dropped_apply_releases_reservation_and_consumes_review() {
    let (p, trace) = server(vec![
        (200, DISCOVERY),
        (200, "{}"),
        (200, LIVE),
        (200, LIVE),
        (200, CHANGED),
        (200, "follow"),
        (200, LIVE),
        (200, CHANGED),
    ])
    .await;
    let engine = Engine::default();
    let owner = p.register(&engine);
    let object = select(&engine, &p, owner).await;
    let (edit, draft) = begin(&engine, owner, object).await;
    let review_id = review(&engine, owner, edit, &draft).await;
    let apply = Command::ApplyYaml {
        confirm_local: false,
        review: review_id,
    };
    timeout(Duration::from_secs(2), async {
        tokio::select! {
            _ = engine.call(owner, apply.clone()) => panic!("Apply should still be reading"),
            _ = async {
                while trace.lock().unwrap().len() < 6 {
                    tokio::task::yield_now().await;
                }
            } => {}
        }
    })
    .await
    .unwrap();
    assert_eq!(
        engine.call(owner, apply).await.unwrap_err().code,
        "staleState"
    );
    assert_ne!(review(&engine, owner, edit, &draft).await, review_id);
    assert!(trace
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.starts_with("PATCH"))
        .all(|request| request.contains("dryRun=All")));
}

#[tokio::test]
async fn yaml_apply_disconnect_preserves_unknown_outcome() {
    let (p, trace) = server(vec![
        (200, DISCOVERY),
        (200, "{}"),
        (200, LIVE),
        (200, LIVE),
        (200, CHANGED),
        (200, LIVE),
        (200, "follow"),
    ])
    .await;
    let engine = Engine::default();
    let owner = p.register(&engine);
    let object = select(&engine, &p, owner).await;
    let connection = object.view.connection;
    let (edit, draft) = begin(&engine, owner, object).await;
    let review = review(&engine, owner, edit, &draft).await;
    let apply = engine.call(
        owner,
        Command::ApplyYaml {
            confirm_local: false,
            review,
        },
    );
    let disconnect = async {
        while trace.lock().unwrap().len() < 7 {
            tokio::task::yield_now().await;
        }
        engine
            .call(owner, Command::Disconnect { connection })
            .await
            .unwrap()
    };
    let (applied, disconnected) = timeout(Duration::from_secs(2), async {
        tokio::join!(apply, disconnect)
    })
    .await
    .unwrap();
    let error = applied.unwrap_err();
    assert_eq!(error.code, "outcomeUnknown");
    assert!(!error.retryable);
    assert!(matches!(disconnected, Reply::Disconnected));
    assert!(engine
        .call(
            owner,
            Command::ApplyYaml {
                confirm_local: false,
                review
            }
        )
        .await
        .is_err());
    assert_eq!(
        trace
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.starts_with("PATCH") && !r.contains("dryRun"))
            .count(),
        1
    );
}

#[tokio::test]
async fn yaml_oversized_review_invalidates_confirmation_without_io() {
    let (p, trace) = fixture().await;
    let engine = Engine::default();
    let owner = p.register(&engine);
    let object = select(&engine, &p, owner).await;
    let (edit, draft) = begin(&engine, owner, object).await;
    let review = review(&engine, owner, edit, &draft).await;
    let request_count = trace.lock().unwrap().len();
    let error = engine
        .call(
            owner,
            Command::ReviewYaml {
                edit,
                yaml: "é".repeat(512 * 1024 + 1).into(),
            },
        )
        .await
        .unwrap_err();
    assert_eq!(error.code, "invalid_yaml");
    assert!(!error.retryable);
    assert!(engine
        .call(
            owner,
            Command::ApplyYaml {
                confirm_local: false,
                review
            }
        )
        .await
        .is_err());
    assert_eq!(trace.lock().unwrap().len(), request_count);
}

#[tokio::test]
async fn yaml_conflict_acceptance_retains_draft_and_requires_fresh_review() {
    let concurrent = LIVE.replace("before", "concurrent");
    let fixture = support::Server::scripted([
        (200, DISCOVERY.into()),
        (200, "{}".into()),
        (200, LIVE.into()),
        (200, concurrent.clone()),
        (200, concurrent),
    ])
    .await;
    let p = Fake(
        fixture.endpoint,
        fixture.ca,
        AccountId::new(),
        Arc::default(),
        None,
    );
    let engine = Engine::default();
    let owner = p.register(&engine);
    let object = select(&engine, &p, owner).await;
    let (edit, draft) = begin(&engine, owner, object).await;
    let Reply::YamlConflict { conflict_set, rows } = engine
        .call(
            owner,
            Command::ReviewYaml {
                edit,
                yaml: draft.clone().into(),
            },
        )
        .await
        .unwrap()
    else {
        panic!("expected a conflict against the live image");
    };
    assert_eq!(
        serde_json::to_value(rows).unwrap(),
        json!([{
            "path":"/spec/containers/0/image", "before":"before\n", "after":"after\n",
            "current":"concurrent\n", "server":false
        }])
    );
    assert!(engine
        .call(
            owner,
            Command::ApplyYaml {
                confirm_local: false,
                review: conflict_set
            }
        )
        .await
        .is_err());
    let accept = Command::AcceptYamlCurrent {
        edit,
        conflict_set,
        index: 0,
    };
    let Reply::YamlDraft {
        edit: current,
        baseline,
        yaml,
    } = engine.call(owner, accept.clone()).await.unwrap()
    else {
        panic!("expected the reconciled draft");
    };
    assert_ne!(current, edit);
    assert!(baseline.as_str().contains("image: concurrent"));
    assert!(yaml.as_str().contains("image: concurrent"));
    assert!(engine.call(owner, accept).await.is_err());
    let outdated = engine
        .call(
            owner,
            Command::ReviewYaml {
                edit,
                yaml: draft.into(),
            },
        )
        .await;
    assert_eq!(outdated.unwrap_err().code, "editExpired");
    assert!(matches!(
        engine
            .call(
                owner,
                Command::ReviewYaml {
                    edit: current,
                    yaml
                }
            )
            .await
            .unwrap(),
        Reply::YamlResult {
            written: false,
            adjusted: false,
            ..
        }
    ));
    assert!(engine
        .call(owner, Command::CancelYaml { edit: current })
        .await
        .is_err());
    assert!(fixture
        .trace
        .lock()
        .unwrap()
        .iter()
        .all(|request| request.method == "GET"));
}

#[tokio::test]
async fn yaml_confirmation_mismatch() {
    let (p, trace) = fixture().await;
    let engine = Engine::default();
    let owner = p.register(&engine);
    let object = select(&engine, &p, owner).await;
    let (edit, draft) = begin(&engine, owner, object).await;
    let review = review(&engine, owner, edit, &draft).await;
    let requests = trace.lock().unwrap().len();
    for confirm_local in [true, false] {
        assert!(engine
            .call(
                owner,
                Command::ApplyYaml {
                    review,
                    confirm_local
                }
            )
            .await
            .is_err());
    }
    assert_eq!(persistent(&trace), 0);
    assert_eq!(trace.lock().unwrap().len(), requests);
}

#[tokio::test]
async fn local_consent_required() {
    const WIDGET: &str = "/apis/example.org/v1/namespaces/prod/widgets/api";
    let server = support::Server::start(|request| {
        let widget = |body: &str| {
            let mut value: Value = serde_json::from_str(body).unwrap();
            value["kind"] = json!("Widget");
            value["apiVersion"] = json!("example.org/v1");
            value
        };
        let reply = match request.path.as_str() {
            "/api/v1" => json!({"resources":[]}),
            "/apis" => {
                json!({"groups":[{"name":"example.org","preferredVersion":{"version":"v1"}}]})
            }
            "/apis/example.org/v1" => json!({"resources":[{
                "name":"widgets","kind":"Widget","namespaced":true,"verbs":["list","get","patch"]
            }]}),
            "/apis/apiregistration.k8s.io/v1/apiservices/v1.example.org" => {
                return Some((403, String::new()))
            }
            WIDGET => widget(LIVE),
            path if path.starts_with(WIDGET) => widget(CHANGED),
            _ => panic!(),
        };
        Some((200, reply.to_string()))
    })
    .await;
    let trace = server.trace;
    let p = Fake(
        server.endpoint,
        server.ca,
        AccountId::new(),
        Arc::default(),
        None,
    );
    let engine = Engine::default();
    let owner = p.register(&engine);
    let Reply::Connected { connection, .. } = engine.call(owner, p.connect()).await.unwrap() else {
        panic!()
    };
    let Reply::Kinds { kinds, .. } = engine
        .call(owner, Command::Kinds { connection })
        .await
        .unwrap()
    else {
        panic!()
    };
    let object = ObjectRef {
        view: View {
            connection,
            resource: kinds[0].id,
            namespace: Some("prod".into()),
            generation: 9,
        },
        namespace: Some("prod".into()),
        name: "api".into(),
        uid: "old".into(),
    };
    let (edit, draft) = begin(&engine, owner, object).await;
    let fresh = || async {
        let Reply::YamlReview {
            review,
            local_only: true,
            ..
        } = engine
            .call(
                owner,
                Command::ReviewYaml {
                    edit,
                    yaml: draft.clone().into(),
                },
            )
            .await
            .unwrap()
        else {
            panic!()
        };
        review
    };
    let confirm = |review| Command::ApplyYaml {
        review,
        confirm_local: true,
    };
    let review = fresh().await;
    let omitted = serde_json::from_value(json!({"type":"applyYaml","review":review})).unwrap();
    assert!(engine.call(owner, omitted).await.is_err());
    assert!(engine.call(owner, confirm(review)).await.is_err());
    assert_eq!(persistent(&trace), 0);
    let expired = fresh().await;
    tokio::time::pause();
    tokio::time::advance(std::time::Duration::from_secs(300)).await;
    assert!(engine.call(owner, confirm(expired)).await.is_err());
    tokio::time::resume();
    let valid = fresh().await;
    assert_eq!(persistent(&trace), 0);
    assert!(matches!(
        engine.call(owner, confirm(valid)).await.unwrap(),
        Reply::YamlResult { written: true, .. }
    ));
    assert_eq!(persistent(&trace), 1);
    assert_eq!(
        trace
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.method == "PATCH")
            .count(),
        1
    );
}
