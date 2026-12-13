use kubecmdr_model::{
    flux_state, reduce, resource_row, rows, Change, Query, Resource, Sort, State,
};
use serde_json::{json, Value};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../fixtures/pods.json")).unwrap()
}

fn snapshot(generation: u64, objects: Vec<Resource>) -> Change {
    Change::Snapshot {
        generation,
        resource_version: "rv-z".into(),
        objects,
    }
}

fn delete(generation: u64, uid: &str) -> Change {
    Change::Delete {
        generation,
        resource_version: "rv-delete".into(),
        namespace: Some("payments".into()),
        name: "api".into(),
        uid: uid.into(),
    }
}

#[test]
fn replacement_survives_old_delete() {
    let pods = fixture();
    let mut state = State::default();
    reduce(
        &mut state,
        snapshot(1, vec![pods["old"].clone(), pods["unrelated"].clone()]),
    );
    reduce(
        &mut state,
        Change::Upsert {
            generation: 1,
            resource_version: "001/opaque".into(),
            object: pods["replacement"].clone(),
        },
    );
    reduce(&mut state, delete(1, "old"));
    let visible = rows(
        &state,
        &Query {
            namespace: Some("payments".into()),
            ..Query::default()
        },
    );
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].uid, "new");
    assert_eq!(visible[0].status, "CrashLoopBackOff");
    assert_eq!(rows(&state, &Query::default()).len(), 2);

    reduce(&mut state, delete(1, "new"));
    assert_eq!(rows(&state, &Query::default())[0].uid, "other");
}

#[test]
fn only_active_generation_accepts_deltas() {
    let pods = fixture();
    let mut state = State::default();
    reduce(&mut state, delete(4, "old"));
    assert_eq!(state.generation(), None);
    reduce(&mut state, snapshot(2, vec![pods["old"].clone()]));
    reduce(&mut state, snapshot(3, vec![pods["unrelated"].clone()]));
    reduce(&mut state, snapshot(2, vec![pods["old"].clone()]));
    for generation in [2, 4] {
        reduce(
            &mut state,
            Change::Upsert {
                generation,
                resource_version: "ignored".into(),
                object: pods["replacement"].clone(),
            },
        );
    }
    assert_eq!(state.generation(), Some(3));
    assert_eq!(state.resource_version(), Some("rv-z"));
    assert_eq!(
        rows(&state, &Query::default())
            .into_iter()
            .map(|row| row.uid)
            .collect::<Vec<_>>(),
        ["other"],
    );
}

#[test]
fn opaque_versions_survive_serialization_and_relist() {
    let pods = fixture();
    let mut state = State::default();
    reduce(&mut state, snapshot(1, vec![pods["old"].clone()]));
    let change = json!({
        "type": "upsert",
        "generation": 1,
        "resourceVersion": "001/opaque",
        "object": pods["replacement"],
    });
    let decoded: Change = serde_json::from_value(change.clone()).unwrap();
    assert_eq!(serde_json::to_value(&decoded).unwrap(), change);
    reduce(&mut state, decoded);
    let restored: State = serde_json::from_value(serde_json::to_value(&state).unwrap()).unwrap();
    assert_eq!(restored.resource_version(), Some("001/opaque"));
    assert_eq!(rows(&restored, &Query::default())[0].uid, "new");

    reduce(&mut state, snapshot(1, vec![pods["old"].clone()]));
    assert_eq!(state.resource_version(), Some("rv-z"));
    assert_eq!(rows(&state, &Query::default())[0].uid, "old");
}

#[test]
fn name_search_and_namespace_filter_keep_cluster_scoped_rows() {
    let pods = fixture();
    let mut worker = pods["unrelated"].clone();
    worker["metadata"]["name"] = json!("worker");
    worker["metadata"]["uid"] = json!("worker");
    let mut state = State::default();
    reduce(
        &mut state,
        snapshot(
            1,
            vec![
                pods["replacement"].clone(),
                pods["unrelated"].clone(),
                worker,
            ],
        ),
    );
    let visible = rows(
        &state,
        &Query {
            namespace: Some("tools".into()),
            search: " APi ".into(),
            ..Query::default()
        },
    );
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].uid, "other");

    let node = json!({
        "apiVersion": "v1", "kind": "Node", "metadata": {"name": "node-a", "uid": "node"},
    });
    reduce(&mut state, snapshot(2, vec![node]));
    let visible = rows(
        &state,
        &Query {
            namespace: Some("tools".into()),
            ..Query::default()
        },
    );
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].uid, "node");
}

#[test]
fn sorting_uses_deterministic_ties_and_numeric_values() {
    let pods = fixture();
    let mut state = State::default();
    reduce(
        &mut state,
        snapshot(
            1,
            vec![pods["unrelated"].clone(), pods["replacement"].clone()],
        ),
    );
    let uids = |query| {
        rows(&state, &query)
            .into_iter()
            .map(|row| row.uid)
            .collect::<Vec<_>>()
    };
    assert_eq!(uids(Query::default()), ["new", "other"]);
    assert_eq!(
        uids(Query {
            sort: Sort::Restarts,
            ..Query::default()
        }),
        ["other", "new"]
    );
    assert_eq!(
        uids(Query {
            sort: Sort::Restarts,
            descending: true,
            ..Query::default()
        }),
        ["new", "other"]
    );
}

#[test]
fn pod_rows_compute_readiness_restarts_and_age_from_injected_time() {
    let mut pod = fixture()["replacement"].clone();
    pod["status"]["initContainerStatuses"] = json!([{
        "name":"prepare", "restartCount":2, "ready":true, "state":{"terminated":{"exitCode":0,"reason":"Completed"}}
    }]);
    let mut state = State::default();
    reduce(&mut state, snapshot(1, vec![pod]));
    let visible = rows(
        &state,
        &Query {
            now: Some("2026-12-12T11:02:05+01:00".into()),
            ..Query::default()
        },
    );
    let row = &visible[0];
    assert_eq!(row.ready.as_deref(), Some("1/2"));
    assert_eq!(row.restarts, Some(7));
    assert_eq!(row.age_seconds, Some(65));
    assert_eq!(row.status, "CrashLoopBackOff");
    assert_eq!(
        serde_json::to_value(row).unwrap()["createdAt"],
        "2026-12-12T10:01:00Z"
    );
    let earlier = rows(
        &state,
        &Query {
            now: Some("2026-12-12T10:00:59Z".into()),
            ..Query::default()
        },
    );
    assert_eq!(earlier[0].age_seconds, Some(0));
    assert_eq!(rows(&state, &Query::default())[0].age_seconds, None);
}

#[test]
fn dedicated_kinds_show_relevant_status() {
    let cases = [
        (
            "apps/v1",
            "Deployment",
            json!({"replicas": 3}),
            json!({"availableReplicas": 2}),
            "Progressing",
            Some("2/3"),
        ),
        (
            "apps/v1",
            "StatefulSet",
            json!({"replicas": 2}),
            json!({"readyReplicas": 2}),
            "Ready",
            Some("2/2"),
        ),
        (
            "apps/v1",
            "ReplicaSet",
            json!({"replicas": 3}),
            json!({"readyReplicas": 3, "availableReplicas": 2}),
            "Ready",
            Some("3/3"),
        ),
        (
            "apps/v1",
            "ReplicaSet",
            json!({"replicas": 3}),
            json!({"readyReplicas": 1}),
            "Progressing",
            Some("1/3"),
        ),
        (
            "apps/v1",
            "DaemonSet",
            json!({}),
            json!({"numberReady": 2, "desiredNumberScheduled": 3}),
            "Progressing",
            Some("2/3"),
        ),
        (
            "batch/v1",
            "Job",
            json!({"completions": 2}),
            json!({"succeeded": 2, "conditions": [{"type":"Complete","status":"True"}]}),
            "Complete",
            Some("2/2"),
        ),
        (
            "batch/v1",
            "CronJob",
            json!({"suspend": true}),
            json!({}),
            "Suspended",
            None,
        ),
        (
            "v1",
            "Service",
            json!({"type": "LoadBalancer"}),
            json!({}),
            "LoadBalancer",
            None,
        ),
        (
            "networking.k8s.io/v1",
            "Ingress",
            json!({}),
            json!({"loadBalancer": {"ingress":[{"hostname":"example.invalid"}]}}),
            "Ready",
            None,
        ),
        ("v1", "ConfigMap", json!({}), json!({}), "Available", None),
        (
            "v1",
            "PersistentVolume",
            json!({}),
            json!({"phase": "Available"}),
            "Available",
            None,
        ),
        (
            "v1",
            "PersistentVolumeClaim",
            json!({}),
            json!({"phase": "Bound"}),
            "Bound",
            None,
        ),
        (
            "v1",
            "Node",
            json!({}),
            json!({"conditions": [{"type":"Ready","status":"False"}]}),
            "NotReady",
            None,
        ),
        (
            "v1",
            "Namespace",
            json!({}),
            json!({"phase": "Active"}),
            "Active",
            None,
        ),
        (
            "events.k8s.io/v1",
            "Event",
            json!({}),
            json!({}),
            "Warning: BackOff",
            None,
        ),
        (
            "example.invalid/v1",
            "Node",
            json!({}),
            json!({"phase": "CustomPhase"}),
            "CustomPhase",
            None,
        ),
    ];
    let mut state = State::default();
    for (api_version, kind, spec, status, expected_status, expected_ready) in cases {
        let object = json!({
            "apiVersion": api_version, "kind": kind, "metadata": {"name": "example", "uid": "example"},
            "spec": spec, "status": status, "type": "Warning", "reason": "BackOff",
        });
        reduce(&mut state, snapshot(1, vec![object]));
        let visible = rows(&state, &Query::default());
        assert_eq!(visible[0].status, expected_status, "{kind}");
        assert_eq!(visible[0].ready.as_deref(), expected_ready, "{kind}");
    }
}

#[test]
fn running_pod_prefers_failed_container_over_completed_container() {
    let mut pod = fixture()["replacement"].clone();
    pod["status"]["containerStatuses"] = json!([
        {"name": "sidecar", "ready": false, "state": {"terminated": {"reason": "Completed"}}},
        {"name": "api", "ready": false, "state": {"waiting": {"reason": "CrashLoopBackOff"}}}
    ]);
    let mut state = State::default();
    reduce(&mut state, snapshot(1, vec![pod]));
    assert_eq!(
        rows(&state, &Query::default())[0].status,
        "CrashLoopBackOff"
    );
}

#[test]
fn failed_pod_shows_most_specific_failure_reason() {
    let cases = [
        (Some("Evicted"), None, Some("OOMKilled"), "Evicted"),
        (None, Some("Error"), Some("OOMKilled"), "Init:Error"),
        (None, None, Some("OOMKilled"), "OOMKilled"),
        (None, None, None, "Failed"),
    ];
    let mut state = State::default();
    for (pod_reason, init_reason, container_reason, expected) in cases {
        let mut pod = fixture()["replacement"].clone();
        pod["status"] = json!({
            "phase": "Failed",
            "reason": pod_reason,
            "initContainerStatuses": [
                {"name": "init", "state": {"terminated": {"reason": init_reason}}},
            ],
            "containerStatuses": [
                {"name": "api", "state": {"terminated": {"reason": container_reason}}},
                {"name": "sidecar", "state": {"waiting": {"reason": "PodInitializing"}}},
            ],
        });
        reduce(&mut state, snapshot(1, vec![pod]));
        assert_eq!(rows(&state, &Query::default())[0].status, expected);
    }
}

#[test]
fn daemon_set_distinguishes_missing_scheduling_data_from_zero() {
    let mut daemon_set = json!({
        "apiVersion": "apps/v1",
        "kind": "DaemonSet",
        "metadata": {"name": "agent", "uid": "daemon"},
    });
    let mut state = State::default();
    reduce(&mut state, snapshot(1, vec![daemon_set.clone()]));
    let visible = rows(&state, &Query::default());
    assert_eq!(visible[0].status, "Unknown");
    assert_eq!(visible[0].ready, None);

    daemon_set["status"] = json!({"desiredNumberScheduled": 0, "numberReady": 0});
    reduce(&mut state, snapshot(1, vec![daemon_set]));
    let visible = rows(&state, &Query::default());
    assert_eq!(visible[0].status, "Ready");
    assert_eq!(visible[0].ready.as_deref(), Some("0/0"));
}

#[test]
fn flux_priority() {
    let condition = |kind, status| json!({"type": kind, "status": status, "observedGeneration": 2});
    let cases = [
        (true, json!([condition("Stalled", "True")])),
        (
            false,
            json!([
                condition("Reconciling", "True"),
                condition("Stalled", "True")
            ]),
        ),
        (
            false,
            json!([
                condition("Ready", "False"),
                condition("Reconciling", "True")
            ]),
        ),
        (false, json!([condition("Ready", "False")])),
        (false, json!([condition("Ready", "True")])),
        (false, Value::Null),
        (
            false,
            json!([{"type":"Ready", "status":"True", "observedGeneration":1}]),
        ),
    ];
    let mut state = State::default();
    let states = cases.map(|(suspend, conditions)| {
        let object = json!({
            "apiVersion": "kustomize.toolkit.fluxcd.io/v1",
            "kind": "Kustomization",
            "metadata": {"name": "app", "uid": "app", "generation": 2},
            "spec": {"suspend": suspend},
            "status": {"observedGeneration": 2, "conditions": conditions},
        });
        let projected = resource_row(&object, None);
        assert_eq!(json!(projected.status), json!(flux_state(&object).unwrap()));
        reduce(&mut state, snapshot(1, vec![object]));
        let ordinary = rows(&state, &Query::default()).remove(0);
        assert_eq!(projected, ordinary);
        ordinary.status
    });
    assert_eq!(
        states,
        [
            "Suspended",
            "Failed",
            "Reconciling",
            "Failed",
            "Ready",
            "Unknown",
            "Unknown"
        ]
    );
    let foreign_group = flux_state(&json!({
        "apiVersion": "example.invalid/v1", "kind": "Kustomization", "spec": {"suspend": true},
    }));
    assert_eq!(foreign_group, None);
    let pod = resource_row(&fixture()["replacement"], None);
    assert_eq!(pod.status, "CrashLoopBackOff");
}

#[test]
fn flux_conditions_without_generation_use_status_freshness() {
    let mut object = json!({
        "apiVersion": "source.toolkit.fluxcd.io/v1",
        "kind": "GitRepository",
        "metadata": {"generation": 2},
        "status": {"observedGeneration": 1, "conditions": [{"type":"Ready", "status":"True"}]},
    });
    assert_eq!(resource_row(&object, None).status, "Unknown");
    object["status"]["conditions"][0]["observedGeneration"] = json!(2);
    assert_eq!(resource_row(&object, None).status, "Ready");
    object["status"]["conditions"][0]["observedGeneration"] = Value::Null;
    object["status"]["observedGeneration"] = json!(2);
    assert_eq!(resource_row(&object, None).status, "Ready");
}

#[test]
fn workload_query_matches_snapshot() {
    use kubecmdr_model::{workload_status, WorkloadStatus::*};

    let waiting = |reason: &str| json!({"state":{"waiting":{"reason":reason}}});
    let crash = waiting("CrashLoopBackOff");
    let pods = fixture();
    let sidecar = |statuses: Value| {
        let mut pod = pods["old"].clone();
        pod["spec"]["initContainers"] = json!([
            {"name":"setup"}, {"name":"proxy","restartPolicy":"Always"}
        ]);
        pod["status"]["initContainerStatuses"] = statuses;
        pod
    };
    let completed =
        json!({"name":"setup","ready":false,"state":{"terminated":{"reason":"Completed"}}});
    for (mut object, expected) in [
        (
            sidecar(json!([{"name":"proxy","ready":false,"state":{"running":{}}}, completed])),
            NotReady,
        ),
        (
            sidecar(json!([{"name":"proxy","ready":true}, completed])),
            Running,
        ),
        (sidecar(json!([completed])), Unknown),
        (sidecar(json!([completed, {"name":"proxy"}])), Unknown),
        (
            json!({"apiVersion":"apps/v1","kind":"Deployment","spec":{"replicas":1},"status":{"replicas":1}}),
            NotReady,
        ),
        (
            json!({"apiVersion":"apps/v1","kind":"ReplicaSet","spec":{"replicas":1},"status":{"replicas":1}}),
            NotReady,
        ),
        (
            json!({"apiVersion":"apps/v1","kind":"StatefulSet","spec":{"replicas":1},"status":{"replicas":1}}),
            NotReady,
        ),
        (pods["old"].clone(), Running),
        (pods["replacement"].clone(), Error),
        (
            json!({"apiVersion":"v1","kind":"Pod","status":{"phase":"Running","containerStatuses":[{"ready":false}]}}),
            NotReady,
        ),
        (
            json!({"apiVersion":"v1","kind":"Pod","status":{"phase":"Running"}}),
            Unknown,
        ),
        (
            json!({"apiVersion":"v1","kind":"Pod","status":{"phase":"Pending"}}),
            Pending,
        ),
        (
            json!({"apiVersion":"v1","kind":"Pod","status":{"phase":"Pending","initContainerStatuses":[waiting("ErrImagePull")]}}),
            Error,
        ),
        (
            json!({"apiVersion":"v1","kind":"Pod","status":{"phase":"Pending","containerStatuses":[waiting("ImagePullBackOff")]}}),
            Error,
        ),
        (
            json!({"apiVersion":"v1","kind":"Pod","status":{"phase":"Succeeded","containerStatuses":[crash]}}),
            Succeeded,
        ),
        (
            json!({"apiVersion":"v1","kind":"Pod","status":{"phase":"Failed","containerStatuses":[crash]}}),
            Failed,
        ),
        (
            json!({"apiVersion":"v1","kind":"Pod","metadata":{"deletionTimestamp":"2026-12-12T10:00:00Z"},"status":{"phase":"Failed"}}),
            Terminating,
        ),
        (
            json!({"apiVersion":"apps/v1","kind":"Deployment","spec":{"replicas":2},"status":{"availableReplicas":1,"readyReplicas":2}}),
            NotReady,
        ),
        (
            json!({"apiVersion":"apps/v1","kind":"Deployment","spec":{"replicas":0}}),
            Ready,
        ),
        (
            json!({"apiVersion":"apps/v1","kind":"Deployment","spec":{"replicas":1}}),
            Unknown,
        ),
        (
            json!({"apiVersion":"apps/v1","kind":"StatefulSet","spec":{"replicas":1},"status":{"readyReplicas":2}}),
            Ready,
        ),
        (
            json!({"apiVersion":"apps/v1","kind":"ReplicaSet","spec":{"replicas":1},"status":{"readyReplicas":0}}),
            NotReady,
        ),
        (
            json!({"apiVersion":"apps/v1","kind":"DaemonSet","status":{"numberReady":2,"desiredNumberScheduled":2}}),
            Ready,
        ),
        (
            json!({"apiVersion":"apps/v1","kind":"DaemonSet","status":{"numberReady":0}}),
            Unknown,
        ),
        (
            json!({"apiVersion":"batch/v1","kind":"Job","spec":{"suspend":true},"status":{"conditions":[{"type":"Failed","status":"True"}]}}),
            Failed,
        ),
        (
            json!({"apiVersion":"batch/v1","kind":"Job","status":{"conditions":[{"type":"Complete","status":"True"}]}}),
            Succeeded,
        ),
        (
            json!({"apiVersion":"batch/v1","kind":"Job","spec":{"suspend":true},"status":{"active":1}}),
            Suspended,
        ),
        (
            json!({"apiVersion":"batch/v1","kind":"Job","status":{"active":1}}),
            Running,
        ),
        (
            json!({"apiVersion":"batch/v1","kind":"Job","status":{"failed":1}}),
            Pending,
        ),
        (
            json!({"apiVersion":"batch/v1","kind":"CronJob","spec":{"suspend":true}}),
            Suspended,
        ),
        (
            json!({"apiVersion":"batch/v1","kind":"CronJob","spec":{}}),
            Scheduled,
        ),
    ] {
        object["metadata"]["name"] = json!("api");
        object["metadata"]["namespace"] = json!("payments");
        object["metadata"]["uid"] = json!("1");
        assert_eq!(workload_status(&object), Some(expected), "{object}");
        let mut state = State::default();
        reduce(&mut state, snapshot(1, vec![object]));
        let mut q = Query {
            workload_status: Some(expected),
            search: "api".into(),
            namespace: Some("payments".into()),
            ..Default::default()
        };
        let visible = rows(&state, &q);
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].status, rows(&state, &Query::default())[0].status);
        q.search = "xyz".into();
        assert!(rows(&state, &q).is_empty());
        q.search.clear();
        q.namespace = Some("tools".into());
        assert!(rows(&state, &q).is_empty());
    }
    assert_eq!(
        workload_status(&json!({"apiVersion":"other.io/v1","kind":"Pod"})),
        None
    );
}

#[test]
fn workload_query_tracks_upserts_and_can_be_cleared() {
    let running = fixture()["old"].clone();
    let mut pending = running.clone();
    pending["status"] = json!({"phase":"Pending"});
    let mut state = State::default();
    reduce(&mut state, snapshot(1, vec![pending]));
    let q: Query = serde_json::from_value(json!({"workloadStatus":"pending"})).unwrap();
    assert_eq!(rows(&state, &q).len(), 1);
    reduce(
        &mut state,
        Change::Upsert {
            generation: 1,
            resource_version: "2".into(),
            object: running,
        },
    );
    assert!(rows(&state, &q).is_empty());
    assert_eq!(rows(&state, &Query::default())[0].status, "Running");
}

#[test]
fn node_fields_follow_live_status_and_cordon_state() {
    let mut object = json!({
        "apiVersion":"v1", "kind":"Node",
        "status":{
            "addresses":[{"type":"ExternalIP","address":"192.0.2.1"},{"type":"InternalIP","address":"10.0.0.2"}],
            "nodeInfo":{"kubeletVersion":"v1.34.2"},
            "conditions":[{"type":"Ready","status":"Unknown"},{"type":"DiskPressure","status":"True"},
                          {"type":"MemoryPressure","status":"False"}]
        }
    });
    let row = resource_row(&object, None);
    assert_eq!(row.status, "Unknown");
    let node = row.node.unwrap();
    assert!(node.schedulable);
    assert_eq!(node.ip_address.as_deref(), Some("10.0.0.2"));
    assert_eq!(node.kube_version.as_deref(), Some("v1.34.2"));
    assert_eq!(node.warnings, ["DiskPressure"]);

    object["spec"] = json!({"unschedulable":true});
    object["status"]["conditions"][0]["status"] = json!("True");
    object["status"]["conditions"][1]["status"] = json!("False");
    let row = resource_row(&object, None);
    assert_eq!(row.status, "Ready");
    let node = row.node.unwrap();
    assert!(!node.schedulable);
    assert!(node.warnings.is_empty());

    object["status"] = json!({});
    let node = resource_row(&object, None).node.unwrap();
    assert_eq!(node.ip_address, None);
    assert_eq!(node.kube_version, None);
    object["kind"] = json!("Service");
    assert!(resource_row(&object, None).node.is_none());
}

#[test]
fn pod_fields_follow_spec_order() {
    let row = resource_row(
        &json!({
            "kind":"Pod","apiVersion":"v1",
            "metadata":{"ownerReferences":[{"name":"ignore"},{"controller":true,"kind":"ReplicaSet","name":"api-7d8f"}]},
            "spec":{"containers":[{"name":"api","ports":[{"containerPort":8080}]},{"name":"web","ports":[{"containerPort":8080},{"containerPort":8080,"protocol":"UDP"}]},{"name":"new"}],
                "initContainers":[{"name":"setup"}],"ephemeralContainers":[{"name":"debug"}]},
            "status":{"containerStatuses":[{"name":"web","ready":true,"state":{"running":{}}},{"name":"api","state":{"waiting":{"reason":"CrashLoopBackOff"}}}],
                "initContainerStatuses":[{"name":"setup","state":{"terminated":{"exitCode":0}}}],
                "ephemeralContainerStatuses":[{"name":"debug","state":{"terminated":{"exitCode":1}}}]}
        }),
        None,
    );
    let pod = row.pod.unwrap();
    assert_eq!(pod.containers[0].name, "api");
    assert_eq!(
        pod.containers
            .iter()
            .map(|c| c.state.as_str())
            .collect::<Vec<_>>(),
        ["failed", "ready", "unknown", "completed", "failed"]
    );
    assert_eq!(pod.ports, ["8080/TCP", "8080/UDP"]);
    assert_eq!(pod.controlled_by.as_deref(), Some("ReplicaSet/api-7d8f"));
}

#[test]
fn configuration_rows() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../fixtures/configuration.json")).unwrap();
    for case in cases {
        let object = &case["object"];
        let configuration = resource_row(object, None).configuration.unwrap();
        let cells: Vec<_> = configuration
            .cells
            .iter()
            .map(|cell| [&cell.label, &cell.value])
            .collect();
        assert_eq!(json!(cells), case["cells"], "{object}");
        assert_eq!(json!(configuration.secret), case["secret"], "{object}");
        if object["kind"] == "Secret" {
            for api in ["custom.io/v1", "v2"] {
                let mut other = object.clone();
                other["apiVersion"] = json!(api);
                assert!(resource_row(&other, None).configuration.is_none());
            }
        }
    }
}

#[test]
fn configuration_rows_disambiguate_metrics() {
    for (kind, source, first, second) in [
        (
            "Object",
            "object",
            json!({"describedObject":{"name":"api"}}),
            json!({"describedObject":{"name":"worker"}}),
        ),
        (
            "ContainerResource",
            "containerResource",
            json!({"container":"api"}),
            json!({"container":"worker"}),
        ),
        (
            "External",
            "external",
            json!({"metric":{"name":"q","selector":{"matchLabels":{"app":"api"}}}}),
            json!({"metric":{"name":"q","selector":{"matchLabels":{"app":"worker"}}}}),
        ),
    ] {
        let metric = |mut identity: Value, field: &str, value: &str| {
            if kind == "ContainerResource" {
                identity["name"] = json!("cpu");
            }
            if kind == "Object" {
                identity["metric"] = json!({"name":"requests"});
            }
            identity[field] = json!({"value":value});
            json!({"type":kind, (source):identity})
        };
        let row = resource_row(
            &json!({
                "kind":"HorizontalPodAutoscaler","apiVersion":"autoscaling/v2",
                "spec":{"metrics":[metric(first.clone(),"target","10"),metric(second.clone(),"target","20")]},
                "status":{"currentMetrics":[metric(second,"current","2"),metric(first,"current","1")]}
            }),
            None,
        );
        let cells = row.configuration.unwrap().cells;
        assert!(
            cells[1].value.contains(" 1 / 10, ") && cells[1].value.ends_with(" 2 / 20"),
            "{kind}"
        );
    }
}

#[test]
fn service_network_rows() {
    let service = |name: &str, spec: Value| {
        json!({
            "apiVersion":"v1","kind":"Service","metadata":{"name":name,"uid":name},"spec":spec
        })
    };
    let mut state = State::default();
    reduce(
        &mut state,
        snapshot(
            1,
            vec![
                service(
                    "a",
                    json!({"type":"NodePort","clusterIP":"10.96.0.34","ports":[{"port":6379,"nodePort":30679}]}),
                ),
                service(
                    "b",
                    json!({"type":"LoadBalancer","clusterIP":"10.96.0.23","ports":[{"port":80},{"port":443}]}),
                ),
                service(
                    "c",
                    json!({"clusterIP":"10.96.0.12","ports":[{"port":8080}]}),
                ),
            ],
        ),
    );
    let sorted = rows(
        &state,
        &Query {
            sort: Sort::Status,
            ..Query::default()
        },
    );
    assert_eq!(
        sorted.iter().map(|r| r.status.as_str()).collect::<Vec<_>>(),
        ["ClusterIP", "LoadBalancer", "NodePort"]
    );
    for (row, (ip, external, ports)) in sorted.iter().zip([
        ("10.96.0.12", "—", "8080/TCP"),
        ("10.96.0.23", "Pending", "80, 443/TCP"),
        ("10.96.0.34", "—", "6379:30679/TCP"),
    ]) {
        let service = &json!(row)["service"];
        assert_eq!(service["clusterIp"], ip);
        assert_eq!(service["externalIp"], external);
        assert_eq!(service["ports"], ports);
        assert!(!service["portEntries"].as_array().unwrap().is_empty());
    }
    let fields = |spec| json!(resource_row(&service("test", spec), None))["service"].clone();
    let dual = fields(
        json!({"clusterIPs":["10.0.0.1","fd00::1"],"ports":[{"port":80},{"port":53,"protocol":"UDP"},{"port":443,"protocol":"TCP"}]}),
    );
    assert_eq!(dual["clusterIp"], "10.0.0.1, fd00::1");
    assert_eq!(dual["ports"], "80, 443/TCP, 53/UDP");
    assert_eq!(
        fields(json!({"clusterIPs":[],"clusterIP":"None"}))["clusterIp"],
        "None"
    );
    assert_eq!(
        fields(json!({"type":"ExternalName","externalName":"db.example.org"})),
        json!({"clusterIp":"—","externalIp":"db.example.org","ports":"—","portEntries":[]})
    );
    let mut custom = service("custom", json!({}));
    custom["apiVersion"] = json!("example.org/v1");
    assert!(json!(resource_row(&custom, None)).get("service").is_none());
}

#[test]
fn service_ingress_updates() {
    let mut object = json!({"apiVersion":"v1","kind":"Service","spec":{"type":"LoadBalancer","externalIPs":["192.0.2.1"]},"status":{"loadBalancer":{"ingress":[{}]}}});
    for expected in ["192.0.2.1, Pending", "192.0.2.1, lb.example.org"] {
        let row = resource_row(&object, None);
        assert_eq!(json!(row)["service"]["externalIp"], expected);
        assert_eq!(row.status, "LoadBalancer");
        object["status"]["loadBalancer"]["ingress"] =
            json!([{"ip":"192.0.2.1"},{"hostname":"lb.example.org"}]);
    }
    object["metadata"] = json!({"deletionTimestamp":"2026-12-12T10:00:00Z"});
    assert_eq!(resource_row(&object, None).status, "LoadBalancer");
}

#[test]
fn generic_list_status() {
    let ready =
        json!({"type":"Ready","status":"False","lastTransitionTime":"2026-01-01T10:00:00Z"});
    let failed = json!({"type":"Failed","lastTransitionTime":"2026-01-01T11:00:00+02:00"});
    let mut object = json!({"kind":"Widget","metadata":{"name":"a","uid":"a"}});
    let project = |o: &Value| json!(resource_row(o, None))["listStatus"].clone();
    assert_eq!(project(&object), json!({"label":""}));
    for conditions in [
        json!([ready, failed]),
        json!([{"type":"Failed"},ready]),
        json!([ready,{"type":"Failed","lastTransitionTime":ready["lastTransitionTime"]}]),
        json!([{"type":"Ready","status":"False","lastTransitionTime":"invalid"},{"type":"Failed"}]),
    ] {
        object["status"] = json!({"phase":"Active","conditions":conditions});
        assert_eq!(
            project(&object),
            json!({"label":"Ready","conditionStatus":"False"})
        );
        assert_eq!(resource_row(&object, None).status, "Active");
    }
    let mut second = object.clone();
    second["metadata"] = json!({"name":"z","uid":"z"});
    second["status"] = json!({"conditions":[failed]});
    assert_eq!(
        project(&second),
        json!({"label":"Failed","conditionStatus":""})
    );
    let mut state = State::default();
    reduce(&mut state, snapshot(1, vec![object.clone(), second]));
    let query = Query {
        sort: Sort::Status,
        ..Query::default()
    };
    assert_eq!(rows(&state, &query)[0].name, "z");
    object["metadata"]["deletionTimestamp"] = json!("2026-02-01T00:00:00Z");
    assert!(project(&object).is_null());
    assert_eq!(resource_row(&object, None).status, "Terminating");
    object["metadata"]["deletionTimestamp"] = Value::Null;
    object["status"] = json!({"phase":"Unknown","conditions":[{"type":" "}]});
    assert_eq!(project(&object), json!({"label":"Unknown"}));
    object["status"]["phase"] = json!(" ");
    assert_eq!(project(&object), json!({"label":""}));
}

#[test]
fn pv_claim_columns_search_and_sort_without_changing_resource_scope() {
    let mut state = State::default();
    let pv = |name: &str, claim: Value| {
        json!({
            "apiVersion":"v1", "kind":"PersistentVolume",
            "metadata":{"name":name, "uid":name},
            "spec":{"claimRef":claim},
            "status":{"phase":"Released"}
        })
    };
    let mut other = pv("custom", json!({"namespace":"payments","name":"orders"}));
    other["apiVersion"] = json!("example.com/v1");
    reduce(
        &mut state,
        snapshot(
            1,
            vec![
                pv("a", json!({"namespace":"payments","name":"alpha"})),
                pv("b", json!({"namespace":"billing","name":"orders"})),
                pv("c", Value::Null),
                other,
            ],
        ),
    );
    let mut query = Query {
        sort: Sort::ClaimNamespace,
        descending: true,
        ..Default::default()
    };
    let visible = rows(&state, &query);
    assert_eq!(visible[0].name, "a");
    assert_eq!(visible[0].namespace, None);
    assert_eq!(visible[0].claim_namespace.as_deref(), Some("payments"));
    assert_eq!(visible[0].claim_name.as_deref(), Some("alpha"));
    for row in &visible[2..] {
        assert_eq!(row.claim_namespace, None);
        assert_eq!(row.claim_name, None);
        assert!(serde_json::to_value(row)
            .unwrap()
            .get("claimName")
            .is_none());
    }
    query.sort = Sort::ClaimName;
    assert_eq!(rows(&state, &query)[0].name, "b");
    for (term, expected) in [("PAYMENTS", "a"), ("OrdERs", "b")] {
        query.search = term.into();
        let found = rows(&state, &query);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, expected);
    }
}

#[test]
fn released_pv_displays_saved_claim_only_for_recorded_temporary_uid() {
    let mut state = State::default();
    let mut pv = json!({"apiVersion":"v1","kind":"PersistentVolume",
      "metadata":{"name":"disk","uid":"p","annotations":{
      "kubecmdr.io/original-claim-name":"original-data","kubecmdr.io/original-claim-namespace":"original-app",
      "kubecmdr.io/temporary-claim-uid":"helper"}},
      "spec":{"claimRef":{"name":"temporary","namespace":"default","uid":"helper"}},
      "status":{"phase":"Released"}});
    for (generation, phase, id, expected) in [
        (1, "Released", "helper", "original-data"),
        (2, "Bound", "helper", "temporary"),
        (3, "Released", "different", "temporary"),
    ] {
        pv["spec"]["claimRef"]["uid"] = json!(id);
        pv["status"]["phase"] = json!(phase);
        reduce(&mut state, snapshot(generation, vec![pv.clone()]));
        let result = rows(&state, &Query::default());
        assert_eq!(result[0].claim_name.as_deref(), Some(expected));
        assert_eq!(
            result[0].claim_namespace.as_deref(),
            Some(if generation == 1 {
                "original-app"
            } else {
                "default"
            })
        );
    }
}

#[test]
fn port_entries_preserve_protocol_and_node_port() {
    let service = resource_row(
        &json!({
            "kind":"Service","apiVersion":"v1","spec":{"ports":[
                {"port":80,"nodePort":30080,"targetPort":"http"},
                {"port":80,"protocol":"UDP"},
                {"port":443,"nodePort":65536,"targetPort":8443},
                {"port":0},{"port":65536}
            ]}
        }),
        None,
    )
    .service
    .unwrap();
    let entries = service.port_entries;
    assert_eq!(entries.len(), 3);
    assert_eq!(
        serde_json::to_value(&entries[0]).unwrap()["nodePort"],
        30080
    );
    assert_eq!(entries[0].label, "80:30080/TCP");
    assert_eq!(entries[0].port, 80);
    assert_eq!(entries[0].protocol, "TCP");
    assert_eq!(entries[1].protocol, "UDP");
    assert_eq!(entries[1].port, 80);
    assert_eq!(entries[0].target.as_deref(), Some("http"));
    assert_eq!(entries[2].target.as_deref(), Some("8443"));
    assert_eq!(service.ports, "80:30080, 443/TCP, 80/UDP");
}

#[test]
fn port_entries_deduplicate_pod_ports_in_spec_order() {
    let pod = resource_row(&json!({
        "kind":"Pod","apiVersion":"v1","spec":{"containers":[
            {"ports":[{"containerPort":80},{"containerPort":0},{"containerPort":65536}]},
            {"ports":[{"containerPort":80,"protocol":"TCP"},{"containerPort":80,"protocol":"UDP"}]}
        ],"initContainers":[{"ports":[{"containerPort":65535}]}]}
    }), None).pod.unwrap();
    assert_eq!(pod.ports, ["80/TCP", "80/UDP", "65535/TCP"]);
    assert_eq!(
        json!(pod.port_entries),
        json!([
            {"port":80,"protocol":"TCP","label":"80/TCP","target":null},
            {"port":80,"protocol":"UDP","label":"80/UDP","target":null},
            {"port":65535,"protocol":"TCP","label":"65535/TCP","target":null}
        ])
    );
}
