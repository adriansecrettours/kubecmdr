#[path = "support/yaml.rs"]
mod support;

use kubecmdr_cluster::{
    edit::{Edit, Outcome, Review},
    Cluster,
};
use kubecmdr_core::{
    AccessToken, Auth, ConnectionId, Credential, KResult, ObjectRef, SessionId, Sessions, Target,
    Trust, View,
};
use serde_json::{json, Value};
use std::sync::Arc;
use support::{Reply, Server, Trace};

const POD: &str = "/api/v1/namespaces/dev/pods/api";
const WIDGET: &str = "/apis/example.org/v1/namespaces/dev/widgets/api";
const SERVICE: &str = "/apis/apiregistration.k8s.io/v1/apiservices/v1.example.org";

const KEY: &str = "kubecmdr.io/last-edited-at";
const TIME: &str = "2026-12-19T14:32:08Z";

fn stamped(mut value: Value) -> Value {
    value["metadata"]["annotations"][KEY] = json!(TIME);
    value
}

struct Token;

#[async_trait::async_trait]
impl Credential for Token {
    async fn token(&self) -> KResult<AccessToken> {
        Ok(AccessToken::new("synthetic"))
    }
}

fn target(server: &Server) -> Target {
    Target::new(
        &server.endpoint,
        Trust::CaPem(server.ca.clone()),
        Auth::Credential(Arc::new(Token)),
    )
    .unwrap()
}

fn cluster(server: Server) -> (Cluster, Trace) {
    (
        Cluster::new(Arc::new(target(&server))).unwrap(),
        server.trace,
    )
}

fn discovery(plural: &str, kind: &str, verbs: &[&str]) -> Value {
    json!({"resources": [{"name": plural, "kind": kind, "namespaced": true, "verbs": verbs}]})
}

fn resource(api_version: &str, kind: &str) -> Value {
    json!({
        "apiVersion": api_version, "kind": kind,
        "metadata": {"name": "api", "namespace": "dev", "uid": "original", "resourceVersion": "rv-a",
            "finalizers": ["example.org/finalizer"]},
        "spec": {"replicas": 3},
        "status": {"phase": "Running"}
    })
}

fn api_service() -> Value {
    json!({
        "apiVersion": "apiregistration.k8s.io/v1", "kind": "APIService",
        "metadata": {"name": "v1.example.org"}, "spec": {"group": "example.org", "version": "v1"}
    })
}

fn ok(value: Value) -> Reply {
    (200, value.to_string())
}

async fn selected(cluster: &Cluster, name: &str) -> ObjectRef {
    let kind = cluster
        .kinds()
        .await
        .unwrap()
        .into_iter()
        .find(|k| k.kind == name)
        .unwrap();
    ObjectRef {
        view: View {
            connection: ConnectionId::new(),
            resource: kind.id,
            namespace: Some("dev".into()),
            generation: 1,
        },
        name: "api".into(),
        namespace: Some("dev".into()),
        uid: "original".into(),
    }
}

async fn pod_server(verbs: &[&str], current: Value) -> (Cluster, Trace) {
    cluster(
        Server::scripted([
            ok(discovery("pods", "Pod", verbs)),
            (403, String::new()),
            ok(current),
        ])
        .await,
    )
}

async fn widget_server<const N: usize>(
    services: [Reply; N],
    widgets: impl IntoIterator<Item = Reply>,
) -> (Cluster, Trace) {
    let mut services = services.into_iter();
    let mut widgets = Vec::from_iter(widgets).into_iter();
    cluster(Server::start(move |request| Some(match request.path.as_str() {
        "/api/v1" => ok(json!({"resources": []})),
        "/apis" => ok(json!({"groups": [{"name": "example.org", "preferredVersion": {"version": "v1"}}]})),
        "/apis/example.org/v1" => ok(discovery("widgets", "Widget", &["list", "get", "patch"])),
        SERVICE => services.next().expect("Unexpected APIService request"),
        path if path.starts_with(WIDGET) => return widgets.next(),
        path => panic!("Unexpected request path {path}"),
    })).await)
}

#[tokio::test]
async fn eligibility_before_preview() {
    let pod = resource("v1", "Pod");
    let (active, trace) = pod_server(&["list", "get", "patch"], pod.clone()).await;
    let edit = active
        .begin_yaml(&selected(&active, "Pod").await)
        .await
        .unwrap();
    assert!(edit.yaml().contains("kind: Pod"));
    assert_eq!(edit.yaml(), edit.baseline());
    assert!(!edit.yaml().contains("resourceVersion"));
    assert!(!edit.yaml().contains("status:"));
    assert!(!edit.yaml().contains("finalizers:"));
    assert!(trace.lock().unwrap().iter().any(|r| r.path == POD));
    assert!(trace
        .lock()
        .unwrap()
        .iter()
        .all(|r| r.method == "GET" && r.content_type.is_empty() && r.body.is_null()));

    for missing in ["get", "patch"] {
        let verbs = ["list", "get", "patch"]
            .into_iter()
            .filter(|v| *v != missing)
            .collect::<Vec<_>>();
        let (cluster, trace) = pod_server(&verbs, pod.clone()).await;
        let object = selected(&cluster, "Pod").await;
        assert!(
            cluster.begin_yaml(&object).await.is_err(),
            "missing {missing}"
        );
        assert!(trace
            .lock()
            .unwrap()
            .iter()
            .all(|r| r.method == "GET" && r.path != POD));
    }

    for (field, value) in [
        ("uid", json!("replacement")),
        ("name", json!("different")),
        ("namespace", json!("other")),
        ("deletionTimestamp", json!("2026-01-01T00:00:00Z")),
        ("resourceVersion", Value::Null),
        ("resourceVersion", json!("")),
    ] {
        let mut current = pod.clone();
        if value.is_null() {
            current["metadata"].as_object_mut().unwrap().remove(field);
        } else {
            current["metadata"][field] = value;
        }
        let (cluster, trace) = pod_server(&["list", "get", "patch"], current).await;
        let object = selected(&cluster, "Pod").await;
        assert!(
            cluster.begin_yaml(&object).await.is_err(),
            "invalid {field}"
        );
        let trace = trace.lock().unwrap();
        assert!(trace.iter().all(|r| r.method == "GET"));
        assert_eq!(trace.last().unwrap().path, POD);
    }

    for (api_version, kind) in [("apps/v1", "Pod"), ("v1", "ConfigMap")] {
        let (cluster, trace) =
            pod_server(&["list", "get", "patch"], resource(api_version, kind)).await;
        let object = selected(&cluster, "Pod").await;
        assert!(cluster.begin_yaml(&object).await.is_err());
        assert!(trace.lock().unwrap().iter().all(|r| r.method == "GET"));
    }

    let (cluster, trace) = pod_server(&["list", "get", "patch"], pod).await;
    let mut object = selected(&cluster, "Pod").await;
    object.namespace = None;
    assert!(cluster.begin_yaml(&object).await.is_err());
    assert!(trace
        .lock()
        .unwrap()
        .iter()
        .all(|r| r.method == "GET" && r.path != POD));

    let mut delegated = api_service();
    delegated["spec"]["service"] = json!({"namespace": "system", "name": "widgets"});
    let mut wrong_name = api_service();
    wrong_name["metadata"]["name"] = json!("v2.example.org");
    let mut wrong_group = api_service();
    wrong_group["spec"]["group"] = json!("other.example.org");
    let mut wrong_version = api_service();
    wrong_version["spec"]["version"] = json!("v2");
    let mut wrong_api_version = api_service();
    wrong_api_version["apiVersion"] = json!("apiregistration.k8s.io/v1beta1");
    let mut wrong_kind = api_service();
    wrong_kind["kind"] = json!("OtherKind");
    for reply in [
        ok(delegated),
        ok(wrong_name),
        ok(wrong_group),
        ok(wrong_version),
        ok(wrong_kind),
        ok(wrong_api_version),
    ] {
        let (cluster, trace) = widget_server([reply], []).await;
        let object = selected(&cluster, "Widget").await;
        assert!(cluster.begin_yaml(&object).await.is_err());
        let trace = trace.lock().unwrap();
        assert!(trace.iter().all(|r| r.method == "GET"));
        assert_eq!(trace.last().unwrap().path, SERVICE);
        assert!(trace.iter().all(|r| r.path != WIDGET));
    }
}

#[tokio::test]
async fn eligible_local_custom_resource() -> KResult<()> {
    let local = api_service();
    let mut null_service = local.clone();
    null_service["spec"]["service"] = Value::Null;
    let original = resource("example.org/v1", "Widget");
    let mut changed = original.clone();
    changed["spec"]["replicas"] = json!(4);
    for service in [local, null_service] {
        let (cluster, trace) = widget_server(
            [ok(service.clone()), ok(service)],
            [
                ok(original.clone()),
                ok(original.clone()),
                ok(stamped(changed.clone())),
            ],
        )
        .await;
        let custom = selected(&cluster, "Widget").await;
        let edit = cluster.begin_yaml(&custom).await?;
        assert!(edit.yaml().contains("kind: Widget"));
        let draft = edit.yaml().replace("replicas: 3", "replicas: 4");
        let Outcome::Ready(review) = cluster.review_yaml(&edit, &draft).await? else {
            panic!("Expected a custom resource preview");
        };
        assert_eq!(review.rows().len(), 1);
        assert_eq!(review.rows()[0].path, "/spec/replicas");
        let trace = trace.lock().unwrap();
        assert_eq!(trace.iter().filter(|r| r.path == SERVICE).count(), 2);
        let patches: Vec<_> = trace.iter().filter(|r| r.method == "PATCH").collect();
        assert_eq!(patches.len(), 1);
        assert_eq!(
            patches[0].path,
            format!("{WIDGET}?dryRun=All&fieldValidation=Strict")
        );
        assert_eq!(patches[0].content_type, "application/json-patch+json");
        assert_eq!(
            patches[0].body[2],
            json!({"op":"replace","path":"/spec/replicas","value":4})
        );
    }
    Ok(())
}

#[tokio::test]
async fn api_service_is_rechecked_before_preview_and_apply() -> KResult<()> {
    let local = api_service();
    let mut delegated = local.clone();
    delegated["spec"]["service"] = json!({"namespace": "system", "name": "widgets"});
    let original = resource("example.org/v1", "Widget");
    let mut changed = original.clone();
    changed["spec"]["replicas"] = json!(4);
    for rejected in [ok(delegated), (404, String::new())] {
        let (cluster, trace) = widget_server(
            [ok(local.clone()), rejected.clone()],
            [ok(original.clone())],
        )
        .await;
        let edit = cluster
            .begin_yaml(&selected(&cluster, "Widget").await)
            .await?;
        let draft = edit.yaml().replace("replicas: 3", "replicas: 4");
        assert!(
            matches!(cluster.review_yaml(&edit, &draft).await, Err(e) if e.code == "editUnavailable")
        );
        assert!(trace.lock().unwrap().iter().all(|r| r.method == "GET"));
        assert_eq!(trace.lock().unwrap().last().unwrap().path, SERVICE);

        let (cluster, trace) = widget_server(
            [ok(local.clone()), ok(local.clone()), rejected],
            [
                ok(original.clone()),
                ok(original.clone()),
                ok(stamped(changed.clone())),
            ],
        )
        .await;
        let edit = cluster
            .begin_yaml(&selected(&cluster, "Widget").await)
            .await?;
        let Outcome::Ready(review) = cluster.review_yaml(&edit, &draft).await? else {
            panic!("Expected a custom resource preview");
        };
        assert!(
            matches!(cluster.apply_yaml(&edit, review).await, Err(e) if e.code == "editUnavailable")
        );
        let trace = trace.lock().unwrap();
        assert_eq!(trace.last().unwrap().path, SERVICE);
        let patches: Vec<_> = trace.iter().filter(|r| r.method == "PATCH").collect();
        assert_eq!(patches.len(), 1);
        assert!(patches[0].path.contains("dryRun=All"));
    }
    Ok(())
}

#[tokio::test]
async fn read_catalog_does_not_make_other_core_resources_editable() {
    for (plural, kind, namespaced) in [
        ("other", "Other", true),
        ("pods", "Other", true),
        ("other", "Pod", true),
        ("pods", "Pod", false),
    ] {
        let mut discovered = discovery(plural, kind, &["list", "get", "patch"]);
        discovered["resources"][0]["namespaced"] = json!(namespaced);
        let mut current = resource("v1", kind);
        if !namespaced {
            current["metadata"]
                .as_object_mut()
                .unwrap()
                .remove("namespace");
        }
        let (cluster, trace) =
            cluster(Server::scripted([ok(discovered), (403, String::new()), ok(current)]).await);
        let mut object = selected(&cluster, kind).await;
        if !namespaced {
            object.view.namespace = None;
            object.namespace = None;
        }
        assert!(
            cluster.begin_yaml(&object).await.is_err(),
            "{plural}, {kind}, {namespaced}"
        );
        assert_eq!(trace.lock().unwrap().len(), 2);
        assert!(cluster.details(&object).await.is_ok());
    }
}

async fn edit_server(replies: impl IntoIterator<Item = Option<Reply>>) -> (Cluster, Trace) {
    let mut replies = replies.into_iter().collect::<Vec<_>>().into_iter();
    cluster(
        Server::start(move |request| match request.path.as_str() {
            "/api/v1" => Some(ok(discovery("pods", "Pod", &["list", "get", "patch"]))),
            "/apis" => Some((403, String::new())),
            path if path.starts_with(POD) => replies.next().expect("Unexpected object request"),
            _ => panic!("Unexpected request path"),
        })
        .await,
    )
}

fn replica_pod(replicas: u32, version: &str) -> Value {
    let mut pod = resource("v1", "Pod");
    pod["spec"]["replicas"] = json!(replicas);
    pod["metadata"]["resourceVersion"] = json!(version);
    pod
}

#[tokio::test]
async fn deletion_started_after_begin_blocks_preview_and_apply() -> KResult<()> {
    let original = replica_pod(3, "rv-a");
    let changed = replica_pod(4, "rv-b");
    let mut deleting = replica_pod(3, "rv-c");
    deleting["metadata"]["deletionTimestamp"] = json!("2026-01-01T00:00:00Z");
    let (active, trace) = edit_server([ok(original.clone()), ok(deleting.clone())].map(Some)).await;
    let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
    let draft = edit.yaml().replace("replicas: 3", "replicas: 4");
    assert!(
        matches!(active.review_yaml(&edit, &draft).await, Err(e) if e.code == "editUnavailable")
    );
    assert!(trace.lock().unwrap().iter().all(|r| r.method == "GET"));

    let (active, trace) = edit_server(
        [
            ok(original.clone()),
            ok(original),
            ok(stamped(changed)),
            ok(deleting),
        ]
        .map(Some),
    )
    .await;
    let (edit, review) = review_replicas(&active).await?;
    assert!(
        matches!(active.apply_yaml(&edit, review).await, Err(e) if e.code == "editUnavailable")
    );
    assert_eq!(writes(&trace), 0);
    assert_eq!(trace.lock().unwrap().last().unwrap().method, "GET");
    Ok(())
}

#[tokio::test]
async fn preview_then_apply() -> KResult<()> {
    let original = replica_pod(3, "rv-a");
    let changed = replica_pod(4, "rv-b");
    let (active, trace) = edit_server(
        [
            ok(original.clone()),
            ok(original.clone()),
            ok(stamped(changed.clone())),
            ok(original),
            ok(stamped(changed.clone())),
        ]
        .map(Some),
    )
    .await;
    let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
    let draft = edit.yaml().replace("replicas: 3", "replicas: 4");
    let Outcome::Ready(review) = active.review_yaml(&edit, &draft).await? else {
        panic!("Expected preview");
    };
    assert_eq!(review.rows().len(), 1);
    assert_eq!(review.rows()[0].path, "/spec/replicas");
    assert_eq!(
        trace
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.method == "PATCH")
            .count(),
        1
    );

    let Outcome::Finished {
        object,
        written: true,
        adjusted: false,
    } = active.apply_yaml(&edit, review).await?
    else {
        panic!("Expected successful write");
    };
    assert_eq!(object, stamped(changed));

    let trace = trace.lock().unwrap();
    let patches: Vec<_> = trace.iter().filter(|r| r.method == "PATCH").collect();
    assert_eq!(patches.len(), 2);
    assert_eq!(patches[0].content_type, "application/json-patch+json");
    assert!(patches[0]
        .path
        .ends_with("?dryRun=All&fieldValidation=Strict"));
    assert!(patches[1].path.ends_with("?fieldValidation=Strict"));
    assert_eq!(patches[1].body[0]["path"], "/metadata/uid");
    assert_eq!(patches[1].body[1]["path"], "/metadata/resourceVersion");
    assert_eq!(patches[0].body, patches[1].body);
    Ok(())
}

#[tokio::test]
async fn repreview_on_change() -> KResult<()> {
    let original = replica_pod(3, "rv-a");
    let changed = replica_pod(4, "rv-a");
    let mut raced = replica_pod(3, "rv-b");
    raced["status"]["phase"] = json!("Pending");
    let mut new_preview = replica_pod(4, "rv-b");
    new_preview["metadata"]["labels"]["admission"] = json!("added");
    let (active, trace) = edit_server(
        [
            ok(original.clone()),
            ok(original),
            ok(stamped(changed)),
            ok(raced),
            ok(stamped(new_preview)),
        ]
        .map(Some),
    )
    .await;
    let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
    let draft = edit.yaml().replace("replicas: 3", "replicas: 4");
    let Outcome::Ready(review) = active.review_yaml(&edit, &draft).await? else {
        panic!("Expected preview");
    };
    let Outcome::Ready(next) = active.apply_yaml(&edit, review).await? else {
        panic!("Expected confirmation of the changed preview");
    };
    assert!(next
        .rows()
        .iter()
        .any(|row| row.server && row.path == "/metadata/labels"));
    let trace = trace.lock().unwrap();
    let patches: Vec<_> = trace.iter().filter(|r| r.method == "PATCH").collect();
    assert_eq!(patches.len(), 2);
    assert!(patches.iter().all(|r| r.path.contains("dryRun")));
    assert_eq!(patches[1].body[1]["value"], "rv-b");
    Ok(())
}

#[tokio::test]
async fn dropped_response_never_retries() -> KResult<()> {
    let original = replica_pod(3, "rv-a");
    let changed = replica_pod(4, "rv-b");
    let (active, trace) = edit_server([
        Some(ok(original.clone())),
        Some(ok(original.clone())),
        Some(ok(stamped(changed))),
        Some(ok(original)),
        None,
    ])
    .await;
    let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
    let draft = edit.yaml().replace("replicas: 3", "replicas: 4");
    let Outcome::Ready(review) = active.review_yaml(&edit, &draft).await? else {
        panic!("Expected preview");
    };
    let error = active
        .apply_yaml(&edit, review)
        .await
        .err()
        .expect("Apply lost its response");
    assert_eq!(error.code, "outcomeUnknown");
    let trace = trace.lock().unwrap();
    let patches: Vec<_> = trace.iter().filter(|r| r.method == "PATCH").collect();
    assert_eq!(
        patches
            .iter()
            .filter(|r| !r.path.contains("dryRun"))
            .count(),
        1
    );
    Ok(())
}

async fn review_replicas(active: &Cluster) -> KResult<(Edit, Review)> {
    let edit = active.begin_yaml(&selected(active, "Pod").await).await?;
    let draft = edit.yaml().replace("replicas: 3", "replicas: 4");
    let Outcome::Ready(review) = active.review_yaml(&edit, &draft).await? else {
        panic!("Expected preview");
    };
    Ok((edit, review))
}

fn writes(trace: &Trace) -> usize {
    trace
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.method == "PATCH" && !r.path.contains("dryRun"))
        .count()
}

#[tokio::test]
async fn preview_rejection_is_sanitized_and_never_writes() -> KResult<()> {
    for (status, code) in [
        (400, "invalidFields"),
        (401, "unauthorized"),
        (403, "forbidden"),
        (404, "notFound"),
        (409, "invalidFields"),
        (415, "invalidFields"),
        (422, "invalidFields"),
        (302, "rejected"),
    ] {
        let original = replica_pod(3, "rv-a");
        let (active, trace) = edit_server(
            [
                ok(original.clone()),
                ok(original.clone()),
                (status, "synthetic-private-value".into()),
                ok(original),
            ]
            .map(Some),
        )
        .await;
        let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
        let draft = edit.yaml().replace("replicas: 3", "replicas: 4");
        let error = active.review_yaml(&edit, &draft).await.unwrap_err();
        assert_eq!(error.code, code);
        assert!(!error.message.contains("synthetic-private-value"));
        assert_eq!(writes(&trace), 0);
        let trace = trace.lock().unwrap();
        assert_eq!(trace.iter().filter(|r| r.method == "PATCH").count(), 1);
        assert_eq!(
            trace.iter().filter(|r| r.path == POD).count(),
            if matches!(status, 409 | 422) { 3 } else { 2 }
        );
        assert!(!trace.iter().any(|r| r.path == "/forbidden"));
    }
    Ok(())
}

#[tokio::test]
async fn apply_statuses_never_retry_and_version_failure_is_classified() -> KResult<()> {
    for (status, expected, after) in [
        (401, "unauthorized", replica_pod(3, "rv-a")),
        (403, "forbidden", replica_pod(3, "rv-a")),
        (404, "notFound", replica_pod(3, "rv-a")),
        (409, "staleState", replica_pod(3, "rv-b")),
        (422, "staleState", replica_pod(3, "rv-b")),
        (422, "invalidFields", replica_pod(3, "rv-a")),
        (302, "rejected", replica_pod(3, "rv-a")),
    ] {
        let original = replica_pod(3, "rv-a");
        let (active, trace) = edit_server(
            [
                ok(original.clone()),
                ok(original.clone()),
                ok(stamped(replica_pod(4, "rv-a"))),
                ok(original),
                (status, "synthetic-private-value".into()),
                ok(after),
            ]
            .map(Some),
        )
        .await;
        let (edit, review) = review_replicas(&active).await?;
        let error = active.apply_yaml(&edit, review).await.unwrap_err();
        assert_eq!(error.code, expected);
        assert!(!error.message.contains("synthetic-private-value"));
        assert_eq!(writes(&trace), 1);
        let trace = trace.lock().unwrap();
        assert_eq!(
            trace.iter().filter(|r| r.path == POD).count(),
            if matches!(status, 409 | 422) { 4 } else { 3 }
        );
        assert!(!trace.iter().any(|r| r.path == "/forbidden"));
    }
    Ok(())
}

#[tokio::test]
async fn preview_blocks_dropped_added_and_restored_fields() -> KResult<()> {
    let original = replica_pod(3, "rv-a");
    let mut dropped = original.clone();
    dropped["spec"].as_object_mut().unwrap().remove("replicas");
    for (replacement, returned, absent_at) in [
        ("replicas: 4", dropped, "current"),
        ("", original.clone(), "after"),
        ("replicas: 4", replica_pod(5, "rv-a"), ""),
    ] {
        let (active, trace) = edit_server(
            [
                ok(original.clone()),
                ok(original.clone()),
                ok(stamped(returned)),
            ]
            .map(Some),
        )
        .await;
        let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
        let draft = edit.yaml().replace("  replicas: 3", replacement);
        let draft = if replacement.is_empty() {
            draft.replace("spec:\n\n", "spec: {}\n")
        } else {
            edit.yaml().replace("replicas: 3", replacement)
        };
        let Outcome::Blocked(blocked) = active.review_yaml(&edit, &draft).await? else {
            panic!("Expected a blocked preview");
        };
        assert_eq!(blocked.rows().len(), 1);
        let row = &blocked.rows()[0];
        assert!(row.server);
        assert_eq!(row.path, "/spec/replicas");
        assert_eq!(row.after.is_none(), absent_at == "after");
        assert_eq!(row.current.is_none(), absent_at == "current");
        assert!(edit.accept_current(&blocked, 0).is_err());
        assert_eq!(writes(&trace), 0);
    }
    Ok(())
}

#[tokio::test]
async fn conflict_resolution_drops_only_the_selected_edit() -> KResult<()> {
    let mut original = replica_pod(3, "rv-a");
    original["spec"]["containers"] = json!([{"name":"web","image":"image:old"}]);
    let mut current = original.clone();
    current["metadata"]["resourceVersion"] = json!("rv-b");
    current["spec"]["replicas"] = json!(5);
    let mut changed = current.clone();
    changed["spec"]["containers"][0]["image"] = json!("image:new");
    let (active, trace) = edit_server(
        [
            ok(original),
            ok(current.clone()),
            ok(current.clone()),
            ok(stamped(changed.clone())),
            ok(current),
            ok(stamped(changed)),
        ]
        .map(Some),
    )
    .await;
    let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
    let draft = edit
        .yaml()
        .replace("replicas: 3", "replicas: 4")
        .replace("image:old", "image:new");
    let Outcome::Blocked(conflicts) = active.review_yaml(&edit, &draft).await? else {
        panic!("Expected a conflict");
    };
    assert_eq!(conflicts.rows().len(), 1);
    assert_eq!(conflicts.rows()[0].path, "/spec/replicas");
    assert!(!conflicts.rows()[0].server);
    assert_eq!(
        trace
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.method == "PATCH")
            .count(),
        0
    );

    let edit = edit.accept_current(&conflicts, 0)?;
    assert!(edit.baseline().contains("replicas: 5"));
    assert!(edit.baseline().contains("image:old"));
    assert!(edit.yaml().contains("replicas: 5"));
    assert!(edit.yaml().contains("image:new"));
    assert!(edit.accept_current(&conflicts, 0).is_err());

    let Outcome::Ready(review) = active.review_yaml(&edit, edit.yaml()).await? else {
        panic!("Expected a new preview");
    };
    assert_eq!(review.rows().len(), 1);
    assert_eq!(review.rows()[0].path, "/spec/containers/0/image");
    assert!(matches!(
        active.apply_yaml(&edit, review).await?,
        Outcome::Finished { written: true, .. }
    ));
    Ok(())
}

#[tokio::test]
async fn replacement_and_already_satisfied_intent_stop_apply() -> KResult<()> {
    let original = replica_pod(3, "rv-a");
    let changed = replica_pod(4, "rv-b");
    let mut replacement = changed.clone();
    replacement["metadata"]["uid"] = json!("replacement");
    for (after, replaced) in [(changed.clone(), false), (replacement, true)] {
        let (active, trace) = edit_server(
            [
                ok(original.clone()),
                ok(original.clone()),
                ok(stamped(changed.clone())),
                ok(after),
            ]
            .map(Some),
        )
        .await;
        let (edit, review) = review_replicas(&active).await?;
        let outcome = active.apply_yaml(&edit, review).await;
        if replaced {
            assert_eq!(outcome.unwrap_err().code, "notFound");
        } else {
            assert!(matches!(
                outcome?,
                Outcome::Finished {
                    written: false,
                    adjusted: false,
                    ..
                }
            ));
        }
        assert_eq!(writes(&trace), 0);
    }

    let (active, trace) = edit_server([ok(original.clone()), ok(original)].map(Some)).await;
    let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
    assert!(matches!(
        active.review_yaml(&edit, edit.yaml()).await?,
        Outcome::Finished { written: false, .. }
    ));
    assert!(!trace.lock().unwrap().iter().any(|r| r.method == "PATCH"));
    Ok(())
}

#[tokio::test]
async fn status_only_race_repreviews_and_actual_admission_change_is_flagged() -> KResult<()> {
    let original = replica_pod(3, "rv-a");
    let preview = replica_pod(4, "rv-a");
    let mut raced = replica_pod(3, "rv-b");
    raced["status"]["phase"] = json!("Pending");
    let mut new_preview = raced.clone();
    new_preview["spec"]["replicas"] = json!(4);
    let mut actual = new_preview.clone();
    actual["metadata"]["resourceVersion"] = json!("rv-c");
    actual["metadata"]["annotations"]["new"] = json!("value");
    let (active, trace) = edit_server(
        [
            ok(original.clone()),
            ok(original),
            ok(stamped(preview)),
            ok(raced),
            ok(stamped(new_preview)),
            ok(stamped(actual.clone())),
        ]
        .map(Some),
    )
    .await;
    let (edit, review) = review_replicas(&active).await?;
    let Outcome::Finished {
        object,
        written: true,
        adjusted: true,
    } = active.apply_yaml(&edit, review).await?
    else {
        panic!("Expected a write and an admission adjustment");
    };
    assert_eq!(object, stamped(actual));
    let trace = trace.lock().unwrap();
    let patches: Vec<_> = trace.iter().filter(|r| r.method == "PATCH").collect();
    assert_eq!(patches.len(), 3);
    assert_eq!(patches[2].body[1]["value"], "rv-b");
    Ok(())
}

#[tokio::test]
async fn untrustworthy_apply_responses_have_unknown_outcomes() -> KResult<()> {
    let mut wrong_identity = replica_pod(4, "rv-b");
    wrong_identity["metadata"]["uid"] = json!("replacement");
    let mut oversized = replica_pod(4, "rv-b");
    oversized["status"]["padding"] = json!("x".repeat(4 * 1024 * 1024));
    for reply in [
        (200, r#"{"apiVersion":"v1","kind""#.into()),
        ok(wrong_identity),
        (202, replica_pod(4, "rv-b").to_string()),
        ok(oversized),
        (502, String::new()),
    ] {
        let original = replica_pod(3, "rv-a");
        let (active, trace) = edit_server(
            [
                ok(original.clone()),
                ok(original.clone()),
                ok(stamped(replica_pod(4, "rv-a"))),
                ok(original),
                reply,
            ]
            .map(Some),
        )
        .await;
        let (edit, review) = review_replicas(&active).await?;
        assert_eq!(
            active.apply_yaml(&edit, review).await.unwrap_err().code,
            "outcomeUnknown"
        );
        assert_eq!(writes(&trace), 1);
    }
    Ok(())
}

#[tokio::test]
async fn target_cancellation_before_and_after_dispatch() -> KResult<()> {
    for cancel_after_dispatch in [false, true] {
        let sessions = Arc::new(Sessions::default());
        let owner = SessionId::new();
        let server_sessions = sessions.clone();
        let server = Server::start(move |request| match request.path.as_str() {
            "/api/v1" => Some(ok(discovery("pods", "Pod", &["list", "get", "patch"]))),
            "/apis" => Some((403, String::new())),
            POD => Some(ok(replica_pod(3, "rv-a"))),
            path if path.ends_with("?dryRun=All&fieldValidation=Strict") => {
                Some(ok(stamped(replica_pod(4, "rv-a"))))
            }
            path if path.ends_with("?fieldValidation=Strict") => {
                server_sessions.close_owner(owner);
                None
            }
            _ => panic!("Unexpected request path"),
        })
        .await;
        let connection = sessions.open(owner, target(&server));
        let active = Cluster::new(sessions.get(owner, connection)?)?;
        let (edit, review) = review_replicas(&active).await?;
        if !cancel_after_dispatch {
            sessions.close_owner(owner);
        }
        let error = active.apply_yaml(&edit, review).await.unwrap_err();
        assert_eq!(
            error.code,
            if cancel_after_dispatch {
                "outcomeUnknown"
            } else {
                "network"
            }
        );
        assert_eq!(writes(&server.trace), usize::from(cancel_after_dispatch));
    }
    Ok(())
}

#[tokio::test]
async fn oversized_edit_response_preserves_the_read_view() -> KResult<()> {
    let mut oversized = replica_pod(3, "rv-a");
    oversized["status"]["padding"] = json!("x".repeat(4 * 1024 * 1024));
    let (active, trace) = edit_server([ok(oversized.clone()), ok(oversized)].map(Some)).await;
    let object = selected(&active, "Pod").await;
    let error = active.begin_yaml(&object).await.unwrap_err();
    assert_eq!(error.code, "invalid_yaml");
    assert!(error.message.contains("4 MiB"));
    assert!(active.details(&object).await.is_ok());
    assert_eq!(writes(&trace), 0);
    Ok(())
}

#[tokio::test]
async fn incomplete_http_body_does_not_confirm_a_write() -> KResult<()> {
    let server = Server::start_with_length(|request| {
        let reply = match request.path.as_str() {
            "/api/v1" => ok(discovery("pods", "Pod", &["list", "get", "patch"])),
            "/apis" => (403, String::new()),
            POD => ok(replica_pod(3, "rv-a")),
            path if path.ends_with("?dryRun=All&fieldValidation=Strict") => {
                ok(stamped(replica_pod(4, "rv-a")))
            }
            path if path.ends_with("?fieldValidation=Strict") => {
                let body = ok(replica_pod(4, "rv-b"));
                let length = body.1.len() + 1;
                return Some((body, length));
            }
            _ => panic!("Unexpected request path"),
        };
        let length = reply.1.len();
        Some((reply, length))
    })
    .await;
    let (active, trace) = cluster(server);
    let (edit, review) = review_replicas(&active).await?;
    assert_eq!(
        active.apply_yaml(&edit, review).await.unwrap_err().code,
        "outcomeUnknown"
    );
    assert_eq!(writes(&trace), 1);
    Ok(())
}

#[tokio::test]
async fn preview_blocks_rewriting_already_satisfied_intent() -> KResult<()> {
    let mut original = replica_pod(3, "rv-a");
    original["spec"]["retired"] = json!("legacy");
    original["spec"]["containers"] = json!([{"name":"web","image":"image:old"}]);

    let mut current = original.clone();
    current["metadata"]["resourceVersion"] = json!("rv-b");
    current["spec"]["replicas"] = json!(4);
    current["spec"].as_object_mut().unwrap().remove("retired");

    let mut admission = current.clone();
    admission["spec"]["containers"][0]["image"] = json!("image:new");
    admission["spec"]["replicas"] = json!(3);
    admission["spec"]["retired"] = json!("legacy");
    let (active, trace) =
        edit_server([ok(original), ok(current), ok(stamped(admission))].map(Some)).await;
    let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
    let draft = edit
        .yaml()
        .replace("replicas: 3", "replicas: 4")
        .replace("  retired: legacy\n", "")
        .replace("image:old", "image:new");

    let Outcome::Blocked(blocked) = active.review_yaml(&edit, &draft).await? else {
        panic!("Expected admission to block the draft");
    };
    assert_eq!(blocked.rows().len(), 2);
    let replica = &blocked.rows()[0];
    assert_eq!(replica.path, "/spec/replicas");
    assert_eq!(replica.after.as_deref().map(str::trim), Some("4"));
    assert_eq!(replica.current.as_deref().map(str::trim), Some("3"));
    let retired = &blocked.rows()[1];
    assert_eq!(retired.path, "/spec/retired");
    assert_eq!(retired.after, None);
    assert_eq!(retired.current.as_deref().map(str::trim), Some("legacy"));
    assert!(blocked.rows().iter().all(|row| row.server));
    assert_eq!(writes(&trace), 0);
    let trace = trace.lock().unwrap();
    let patches: Vec<_> = trace
        .iter()
        .filter(|request| request.method == "PATCH")
        .collect();
    assert_eq!(patches.len(), 1);
    assert!(patches[0].path.contains("dryRun"));
    assert_eq!(patches[0].body.as_array().unwrap().len(), 4);
    assert_eq!(patches[0].body[2]["path"], "/spec/containers/0/image");
    Ok(())
}

fn patches(trace: &Trace) -> usize {
    trace
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.method == "PATCH")
        .count()
}

fn forbidden() -> Reply {
    (403, String::new())
}

#[tokio::test]
async fn local_connector_review() -> KResult<()> {
    let mut connector = resource("kafka.strimzi.io/v1beta2", "KafkaConnector");
    connector["spec"] = json!({"tasksMax":1});
    const CONNECTOR: &str = "/apis/kafka.strimzi.io/v1beta2/namespaces/dev/kafkaconnectors/api";
    const REGISTRATION: &str =
        "/apis/apiregistration.k8s.io/v1/apiservices/v1beta2.kafka.strimzi.io";
    let server = Server::start(move |request| {
        let reply = match request.path.as_str() {
            "/api/v1" => ok(json!({"resources":[]})),
            "/apis" => ok(json!({"groups":[{
                "name":"kafka.strimzi.io","preferredVersion":{"version":"v1beta2"}
            }]})),
            "/apis/kafka.strimzi.io/v1beta2" => ok(discovery(
                "kafkaconnectors",
                "KafkaConnector",
                &["list", "get", "patch"],
            )),
            REGISTRATION => forbidden(),
            CONNECTOR => ok(connector.clone()),
            path if path == format!("{CONNECTOR}?fieldValidation=Strict") => {
                let mut changed = connector.clone();
                changed["spec"]["tasksMax"] = json!(2);
                ok(stamped(changed))
            }
            path => panic!("Unexpected path {path}"),
        };
        Some(reply)
    })
    .await;
    let (active, trace) = cluster(server);
    let edit = active
        .begin_yaml(&selected(&active, "KafkaConnector").await)
        .await?;
    let draft = edit.yaml().replace("tasksMax: 1", "tasksMax: 2");
    let Outcome::Ready(review) = active.review_yaml(&edit, &draft).await? else {
        panic!()
    };
    assert!(review.local_only());
    assert_eq!(review.rows().len(), 1);
    assert_eq!(review.rows()[0].path, "/spec/tasksMax");
    assert!(!review.rows()[0].server);
    assert_eq!(patches(&trace), 0);
    assert!(matches!(
        active.apply_yaml(&edit, review).await?,
        Outcome::Finished {
            written: true,
            adjusted: false,
            ..
        }
    ));
    assert_eq!(writes(&trace), 1);
    assert_eq!(patches(&trace), 1);
    assert_eq!(
        trace.lock().unwrap().last().unwrap().body,
        json!([
            {"op":"test","path":"/metadata/uid","value":"original"},
            {"op":"test","path":"/metadata/resourceVersion","value":"rv-a"},
            {"op":"replace","path":"/spec/tasksMax","value":2},
            {"op":"add","path":"/metadata/annotations","value":{KEY:TIME}}
        ])
    );
    Ok(())
}

fn widget(replicas: u32, version: &str) -> Value {
    let mut value = resource("example.org/v1", "Widget");
    value["spec"]["replicas"] = json!(replicas);
    value["metadata"]["resourceVersion"] = json!(version);
    value
}

async fn review_widget(active: &Cluster) -> KResult<(Edit, Review)> {
    let edit = active.begin_yaml(&selected(active, "Widget").await).await?;
    let draft = edit.yaml().replace("replicas: 3", "replicas: 4");
    let Outcome::Ready(review) = active.review_yaml(&edit, &draft).await? else {
        panic!()
    };
    Ok((edit, review))
}

#[tokio::test]
async fn fallback_boundaries() {
    let mut delegated = api_service();
    delegated["spec"]["service"] = json!({"name":"remote"});
    let original = ok(widget(3, "rv-a"));
    for rejected in [
        ok(delegated),
        ok(json!({})),
        (401, String::new()),
        (404, String::new()),
    ] {
        let (active, trace) = widget_server([rejected.clone(), rejected], [original.clone()]).await;
        assert_eq!(
            active
                .begin_yaml(&selected(&active, "Widget").await)
                .await
                .unwrap_err()
                .code,
            "editUnavailable"
        );
        assert_eq!(trace.lock().unwrap().last().unwrap().path, SERVICE);
        assert_eq!(patches(&trace), 0);
    }
    let (active, trace) =
        widget_server([forbidden(), forbidden()], [original.clone(), forbidden()]).await;
    assert_eq!(review_widget(&active).await.unwrap_err().code, "forbidden");
    assert_eq!(patches(&trace), 0);
    let (active, trace) = widget_server(
        [forbidden(), ok(api_service())],
        [original.clone(), original, forbidden()],
    )
    .await;
    assert_eq!(review_widget(&active).await.unwrap_err().code, "forbidden");
    assert_eq!(patches(&trace), 1);
    assert_eq!(writes(&trace), 0);

    let (active, trace) = cluster(widget_discovery(false).await);
    let mut object = selected(&active, "Widget").await;
    object.namespace = None;
    object.view.namespace = None;
    assert_eq!(
        active.begin_yaml(&object).await.unwrap_err().code,
        "editUnavailable"
    );
    assert_eq!(trace.lock().unwrap().last().unwrap().path, SERVICE);
    assert_eq!(patches(&trace), 0);
}

async fn widget_discovery(namespaced: bool) -> Server {
    let mut kinds = discovery("widgets", "Widget", &["list", "get", "patch"]);
    kinds["resources"][0]["namespaced"] = json!(namespaced);
    Server::scripted([
        ok(json!({"resources":[]})),
        ok(json!({"groups":[{"name":"example.org","preferredVersion":{"version":"v1"}}]})),
        ok(kinds),
        forbidden(),
    ])
    .await
}

#[tokio::test]
async fn fallback_requires_http_denial() {
    use std::sync::atomic::{AtomicBool, Ordering};
    struct Provider {
        fail: AtomicBool,
        timeout: bool,
    }
    #[async_trait::async_trait]
    impl Credential for Provider {
        async fn token(&self) -> KResult<AccessToken> {
            if self.fail.swap(false, Ordering::SeqCst) {
                if self.timeout {
                    return std::future::pending().await;
                }
                return Err(kubecmdr_core::AppError::new(
                    "forbidden",
                    "kubernetes",
                    "Denied",
                    false,
                ));
            }
            Token.token().await
        }
    }
    for timeout in [false, true] {
        let server = widget_discovery(true).await;
        let mut target = target(&server);
        let provider = Arc::new(Provider {
            fail: AtomicBool::new(false),
            timeout,
        });
        target.auth = Auth::Credential(provider.clone());
        let active = Cluster::new(Arc::new(target)).unwrap();
        let object = selected(&active, "Widget").await;
        provider.fail.store(true, Ordering::SeqCst);
        tokio::time::pause();
        let result = active.begin_yaml(&object).await;
        tokio::time::resume();
        assert_eq!(result.unwrap_err().code, "editUnavailable");
        assert_eq!(server.trace.lock().unwrap().len(), 3);
    }
}

#[tokio::test]
async fn local_recheck() -> KResult<()> {
    let original = ok(widget(3, "rv-a"));
    let changed = ok(stamped(widget(4, "rv-b")));
    for (before, after) in [(true, true), (false, true), (true, false)] {
        let service = |local| {
            if local {
                forbidden()
            } else {
                ok(api_service())
            }
        };
        let mut replies = vec![original.clone(), original.clone()];
        if !before {
            replies.push(changed.clone()); // Review dry run
        }
        if before == after {
            let mut bumped = widget(3, "rv-b");
            bumped["status"]["phase"] = json!("Pending");
            replies.push(ok(bumped));
        } else {
            replies.push(original.clone());
        }
        if !after {
            replies.push(changed.clone()); // Apply dry run
        }
        let (active, trace) =
            widget_server([service(before), service(before), service(after)], replies).await;
        let (edit, review) = review_widget(&active).await?;
        assert_eq!(review.local_only(), before);
        let rows = review.rows().to_vec();
        let Outcome::Ready(next) = active.apply_yaml(&edit, review).await? else {
            panic!()
        };
        assert_eq!(next.local_only(), after);
        assert_eq!(next.rows(), rows);
        assert_eq!(patches(&trace), usize::from(!before) + usize::from(!after));
        assert_eq!(writes(&trace), 0);
    }
    let mut replaced = widget(3, "rv-b");
    replaced["metadata"]["uid"] = json!("new");
    let mut deleting = widget(3, "rv-b");
    deleting["metadata"]["deletionTimestamp"] = json!("2026-01-01T00:00:00Z");
    for (latest, expected) in [
        (ok(replaced), "notFound"),
        (ok(deleting), "editUnavailable"),
        (changed, "noop"),
        (ok(widget(5, "rv-b")), "conflict"),
    ] {
        let (active, trace) = widget_server(
            [forbidden(), forbidden(), forbidden()],
            [original.clone(), original.clone(), latest],
        )
        .await;
        let (edit, review) = review_widget(&active).await?;
        let result = active.apply_yaml(&edit, review).await;
        match expected {
            "noop" => assert!(matches!(result?, Outcome::Finished { written: false, .. })),
            "conflict" => assert!(matches!(result?, Outcome::Blocked(_))),
            code => assert_eq!(result.unwrap_err().code, code),
        }
        assert_eq!(patches(&trace), 0);
    }
    Ok(())
}

#[tokio::test]
async fn local_write_outcomes() -> KResult<()> {
    for (status, code) in [
        (200, "adjusted"),
        (0, "outcomeUnknown"),
        (400, "invalidFields"),
        (415, "invalidFields"),
        (409, "staleState"),
        (422, "invalidFields"),
    ] {
        let original = ok(widget(3, "rv-a"));
        let mut replies = vec![original.clone(), original.clone(), original.clone()];
        match status {
            0 => (), // End the script to disconnect during apply.
            200 => replies.push(ok(widget(6, "rv-b"))),
            _ => replies.push((status, String::new())),
        }
        if status == 409 || status == 422 {
            replies.push(if status == 409 {
                ok(widget(3, "rv-b"))
            } else {
                original
            });
        }
        let (active, trace) = widget_server(
            [forbidden(), forbidden(), forbidden(), forbidden()],
            replies,
        )
        .await;
        let (edit, review) = review_widget(&active).await?;
        let result = active.apply_yaml(&edit, review).await;
        if status == 200 {
            assert!(matches!(
                result?,
                Outcome::Finished {
                    written: true,
                    adjusted: true,
                    ..
                }
            ));
        } else {
            let error = result.unwrap_err();
            assert_eq!(error.code, code);
            assert!(!error.message.contains("dry"));
        }
        assert_eq!(patches(&trace), 1);
        assert_eq!(writes(&trace), 1);
    }
    Ok(())
}

#[tokio::test]
async fn timestamp_uses_apply_read_and_requires_valid_date() -> KResult<()> {
    for date in [
        Some("Sat, 19 Dec 2026 14:32:08 GMT"),
        None,
        Some("bad date"),
        Some("Sat, 19 Dec 2026 14:32:60 GMT"),
        Some("Sat, 19 Dec 2026 14:32:08 GMT\r\nDate: Sat, 19 Dec 2026 14:32:09 GMT"),
        Some("Sat, 31 Feb 2026 14:32:08 GMT"),
    ] {
        let mut reads = 0;
        let server = Server::with_date(
            |req| {
                let reply = match req.path.as_str() {
                    "/api/v1" => ok(discovery("pods", "Pod", &["list", "get", "patch"])),
                    "/apis" => (403, String::new()),
                    POD => ok(replica_pod(3, "rv-a")),
                    path if path.contains("dryRun") => {
                        let mut preview = replica_pod(4, "rv-a");
                        preview["metadata"]["annotations"][KEY] = json!("2026-12-19T14:30:01Z");
                        ok(preview)
                    }
                    _ => ok(stamped(replica_pod(4, "rv-b"))),
                };
                let length = reply.1.len();
                Some((reply, length, None))
            },
            move |req| {
                if req.path == POD {
                    reads += 1;
                    if reads == 3 {
                        return date;
                    }
                    if reads == 2 {
                        return Some("Sat, 19 Dec 2026 14:30:01 GMT");
                    }
                }
                None
            },
        )
        .await;
        let (active, trace) = cluster(server);
        let (edit, review) = review_replicas(&active).await?;
        let result = active.apply_yaml(&edit, review).await;
        if date != Some("Sat, 19 Dec 2026 14:32:08 GMT") {
            assert!(result.unwrap_err().message.contains("Date"));
            assert_eq!(writes(&trace), 0);
            continue;
        }
        let Outcome::Finished {
            object,
            written: true,
            adjusted: false,
        } = result?
        else {
            panic!()
        };
        assert_eq!(object["metadata"]["annotations"][KEY], TIME);
        assert_eq!(writes(&trace), 1);
        let requests = trace.lock().unwrap();
        let patches: Vec<_> = requests.iter().filter(|r| r.method == "PATCH").collect();
        assert_eq!(patches.len(), 2);
        assert_eq!(patches[0].body[3]["value"][KEY], "2026-12-19T14:30:01Z");
        assert_eq!(patches[1].body[3]["value"][KEY], TIME);
    }
    Ok(())
}

#[tokio::test]
async fn timestamp_is_generated_and_preserves_user_annotations() -> KResult<()> {
    for remove in [false, true] {
        let mut original = replica_pod(3, "rv-a");
        original["metadata"]["annotations"] = json!({KEY:"old", "owner":"before"});
        if !remove {
            original["metadata"]["annotations"]["untouched"] = json!("keep");
        }
        let mut changed = stamped(original.clone());
        if remove {
            changed["metadata"]["annotations"] = json!({KEY:TIME});
        } else {
            changed["metadata"]["annotations"]["owner"] = json!("after");
        }
        let (active, trace) = edit_server(
            [
                ok(original.clone()),
                ok(original.clone()),
                ok(original.clone()),
                ok(original.clone()),
                ok(changed.clone()),
                ok(original),
                ok(changed),
            ]
            .map(Some),
        )
        .await;
        let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
        assert!(!edit.yaml().contains(KEY));
        let forged = edit
            .yaml()
            .replace("owner: before", &format!("{KEY}: forged"));
        assert!(active.review_yaml(&edit, &forged).await.is_err());
        assert!(matches!(
            active.review_yaml(&edit, edit.yaml()).await?,
            Outcome::Finished { written: false, .. }
        ));
        assert_eq!(patches(&trace), 0);
        let mut draft: Value = serde_yaml_ng::from_str(edit.yaml()).unwrap();
        if remove {
            draft["metadata"]
                .as_object_mut()
                .unwrap()
                .remove("annotations");
        } else {
            draft["metadata"]["annotations"]["owner"] = json!("after");
        }
        let Outcome::Ready(review) = active.review_yaml(&edit, &draft.to_string()).await? else {
            panic!()
        };
        assert!(matches!(
            active.apply_yaml(&edit, review).await?,
            Outcome::Finished {
                written: true,
                adjusted: false,
                ..
            }
        ));
        let requests = trace.lock().unwrap();
        let body = &requests.last().unwrap().body;
        if remove {
            assert_eq!(
                body[3],
                json!({"op":"add","path":"/metadata/annotations","value":{KEY:TIME}})
            );
        } else {
            assert_eq!(body[2]["path"], "/metadata/annotations/owner");
            assert_eq!(
                body[3],
                json!({"op":"add","path":"/metadata/annotations/kubecmdr.io~1last-edited-at","value":TIME})
            );
        }
    }
    Ok(())
}

#[tokio::test]
async fn timestamp_admission_changes_block_preview_or_flag_apply() -> KResult<()> {
    let original = replica_pod(3, "rv-a");
    let changed = replica_pod(4, "rv-b");
    for rewritten in [false, true] {
        let mut modified = changed.clone();
        if rewritten {
            modified["metadata"]["annotations"][KEY] = json!("unexpected");
        }
        let (active, trace) = edit_server(
            [
                ok(original.clone()),
                ok(original.clone()),
                ok(modified.clone()),
            ]
            .map(Some),
        )
        .await;
        let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
        let draft = edit.yaml().replace("replicas: 3", "replicas: 4");
        assert!(active
            .review_yaml(&edit, &draft)
            .await
            .unwrap_err()
            .message
            .contains(KEY));
        assert_eq!(writes(&trace), 0);
        let (active, trace) = edit_server(
            [
                ok(original.clone()),
                ok(original.clone()),
                ok(stamped(changed.clone())),
                ok(original.clone()),
                ok(modified),
            ]
            .map(Some),
        )
        .await;
        let (edit, review) = review_replicas(&active).await?;
        assert!(matches!(
            active.apply_yaml(&edit, review).await?,
            Outcome::Finished {
                written: true,
                adjusted: true,
                ..
            }
        ));
        assert_eq!(writes(&trace), 1);
    }
    Ok(())
}

#[tokio::test]
async fn timestamp_only_map_after_concurrent_removals_is_not_an_adjustment() -> KResult<()> {
    for local in [false, true] {
        let mut original = widget(3, "rv-a");
        original["metadata"]["annotations"] = json!({"a":"remove", "b":"concurrent"});
        let mut current = widget(3, "rv-b");
        current["metadata"]["annotations"] = json!({"a":"remove"});
        let result = stamped(widget(3, "rv-c"));
        let mut replies = vec![ok(original), ok(current.clone())];
        if !local {
            replies.push(ok(result.clone()));
        }
        replies.extend([ok(current), ok(result)]);
        let services = std::array::from_fn::<_, 3, _>(|_| {
            if local {
                forbidden()
            } else {
                ok(api_service())
            }
        });
        let (active, trace) = widget_server(services, replies).await;
        let edit = active
            .begin_yaml(&selected(&active, "Widget").await)
            .await?;
        let draft = edit.yaml().replace("    a: remove\n", "");
        let Outcome::Ready(review) = active.review_yaml(&edit, &draft).await? else {
            panic!()
        };
        assert_eq!(review.rows().len(), 1);
        assert_eq!(review.rows()[0].path, "/metadata/annotations/a");
        assert!(matches!(
            active.apply_yaml(&edit, review).await?,
            Outcome::Finished {
                written: true,
                adjusted: false,
                ..
            }
        ));
        assert_eq!(writes(&trace), 1);
    }
    Ok(())
}

#[tokio::test]
async fn accepting_removed_annotation_does_not_conflict_with_other_live_keys() -> KResult<()> {
    let mut original = replica_pod(3, "rv-a");
    original["metadata"]["annotations"] = json!({"a":"old"});
    let mut current = replica_pod(3, "rv-b");
    current["metadata"]["annotations"] = json!({"b":"concurrent"});
    let mut preview = stamped(current.clone());
    preview["spec"]["replicas"] = json!(4);
    let (active, trace) =
        edit_server([ok(original), ok(current.clone()), ok(current), ok(preview)].map(Some)).await;
    let edit = active.begin_yaml(&selected(&active, "Pod").await).await?;
    let draft = edit
        .yaml()
        .replace("a: old", "a: new")
        .replace("replicas: 3", "replicas: 4");
    let Outcome::Blocked(conflicts) = active.review_yaml(&edit, &draft).await? else {
        panic!()
    };
    assert_eq!(conflicts.rows()[0].path, "/metadata/annotations/a");
    let resolved = edit.accept_current(&conflicts, 0)?;
    let Outcome::Ready(review) = active.review_yaml(&resolved, resolved.yaml()).await? else {
        panic!("An unrelated live key must survive conflict resolution");
    };
    assert_eq!(review.rows().len(), 1);
    assert_eq!(review.rows()[0].path, "/spec/replicas");
    assert_eq!(writes(&trace), 0);
    Ok(())
}
