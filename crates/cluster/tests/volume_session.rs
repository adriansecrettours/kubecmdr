#[path = "support/yaml.rs"]
#[allow(dead_code)]
mod support;
use kubecmdr_cluster::{
    volume::{
        job::HelperImage,
        read::ReadOp,
        session::{Cleanup, VolumeSession, VolumeStatus},
    },
    Cluster,
};
use kubecmdr_core::*;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tokio::{
    sync::mpsc,
    time::{self, Duration},
};
use tokio_util::sync::CancellationToken;

struct Token(Arc<Mutex<State>>);
#[async_trait::async_trait]
impl Credential for Token {
    async fn token(&self) -> KResult<AccessToken> {
        let gate = {
            let mut state = self.0.lock().unwrap();
            if state.mode == "hold-auth" {
                state.mode = "";
                state.waiting.cancel();
                Some(state.unlock.clone())
            } else {
                None
            }
        };
        if let Some(gate) = gate {
            gate.cancelled().await;
        }
        Ok(AccessToken::new("test"))
    }
}

#[derive(Default)]
struct State {
    job: Value,
    helper: Value,
    retained: Value,
    claim: Value,
    waiting: CancellationToken,
    unlock: CancellationToken,
    mode: &'static str,
    watches: Vec<(String, mpsc::Sender<String>)>,
}
struct Api {
    cluster: Cluster,
    object: ObjectRef,
    state: Arc<Mutex<State>>,
    trace: support::Trace,
}

impl State {
    fn reply(
        &mut self,
        r: &support::Request,
    ) -> Option<(support::Reply, usize, Option<mpsc::Receiver<String>>)> {
        let path = r.path.split('?').next().unwrap();
        let mut status = 200;
        let mut events = None;
        let mut length = None;
        let body = if r.path.contains("watch=true") {
            let (tx, rx) = mpsc::channel(10);
            self.watches.push((path.to_owned(), tx));
            events = Some(rx);
            length = Some(100000);
            if self.mode == "compact"
                && !path.ends_with("/pods")
                && !path.ends_with("/jobs")
                && (r.path.contains("resourceVersion=")
                    || !r.path.contains("fieldSelector=metadata.name%3D"))
            {
                status = 410;
            }
            if self.mode == "gap" && path.ends_with("pods") {
                status = 410;
            }
            String::new()
        } else if path == "/api/v1/namespaces/ns" {
            let uid = if self.mode == "retain-replaced-ns" {
                "new"
            } else {
                "original"
            };
            json!({"metadata":{"name":"ns","uid":uid},"status":{"phase":"Active"}}).to_string()
        } else if path == "/api/v1/namespaces/gone" {
            if self.mode != "retain-restored" {
                status = 404;
            }
            json!({"metadata":{"name":"gone","uid":"returned"},"status":{"phase":"Active"}})
                .to_string()
        } else if path == "/api/v1" {
            json!({"resources":[{"name":"persistentvolumes","kind":"PersistentVolume","namespaced":false,"verbs":["list","get","watch"]},{"name":"persistentvolumeclaims","kind":"PersistentVolumeClaim","namespaced":true,"verbs":["list","get","watch"]}]}).to_string()
        } else if path == "/apis" {
            json!({"groups":[]}).to_string()
        } else if path.ends_with("/priorityclasses/kubecmdr-volume-browser") {
            if self.mode.ends_with("no-class") {
                status = 404;
            } else if self.mode == "class-forbidden" {
                status = 403;
            } else if self.mode == "class-unsafe" {
                let body =
                    json!({"value":-1,"preemptionPolicy":"PreemptLowerPriority"}).to_string();
                let len = body.len();
                return Some(((200, body), len, None));
            }
            json!({"value":-1,"preemptionPolicy":"Never"}).to_string()
        } else if path.ends_with("/selfsubjectaccessreviews") {
            let verb = &r.body["spec"]["resourceAttributes"]["verb"];
            let deny_rebind = self.mode == "retain-no-patch"
                && verb == "patch"
                && r.body["spec"]["resourceAttributes"]["resource"] == "persistentvolumes";
            json!({"status":{"allowed":!(self.mode=="denied" && verb=="delete") && !deny_rebind}})
                .to_string()
        } else if self.mode.starts_with("retain") && path.ends_with("/persistentvolumes/pv") {
            if self.retained.is_null() {
                self.retained = json!({"metadata":{"name":"pv","uid":"pv1","resourceVersion":"11"},
                  "spec":{"storageClassName":"standard","capacity":{"storage":"20Gi"},
                    "accessModes":["ReadWriteOnce"],"volumeMode":"Filesystem",
                    "persistentVolumeReclaimPolicy":if self.mode=="retain-delete" {"Delete"} else {"Retain"},
                    "claimRef":{"name":"data","uid":"a","namespace":"ns"}},
                  "status":{"phase":"Released"}});
            }
            if self.mode == "retain-gone" && self.retained["spec"]["claimRef"]["uid"] == "a" {
                self.retained["spec"]["claimRef"]["namespace"] = json!("gone");
            }
            if self.mode == "retain-shared" {
                self.retained["spec"]["accessModes"] = json!(["ReadWriteMany"]);
            }
            if r.method == "PATCH" {
                assert_eq!(r.content_type, "application/json-patch+json");
                let ops = r.body.as_array().unwrap();
                for key in [
                    "/metadata/uid",
                    "/metadata/resourceVersion",
                    "/spec/persistentVolumeReclaimPolicy",
                    "/spec/claimRef",
                    "/status/phase",
                ] {
                    assert!(ops.iter().any(|op| op["op"] == "test"
                        && op["path"] == key
                        && op["value"] == *self.retained.pointer(key).unwrap()));
                }
                let op = ops.last().unwrap();
                assert_eq!(op["op"], "replace");
                assert_eq!(op["path"], "/spec/claimRef");
                assert_eq!(op["value"]["uid"], "temporary");
                assert_eq!(op["value"]["name"], self.claim["metadata"]["name"]);
                if self.mode == "retain-conflict" {
                    status = 409
                } else {
                    for add in ops.iter().filter(|v| v["op"] == "add") {
                        let path = add["path"].as_str().unwrap();
                        let annotations = &mut self.retained["metadata"]["annotations"];
                        if path == "/metadata/annotations" {
                            assert!(annotations.is_null());
                            *annotations = add["value"].clone();
                        } else {
                            assert!(annotations.is_object());
                            let key = path
                                .strip_prefix("/metadata/annotations/")
                                .unwrap()
                                .replace("~1", "/");
                            annotations[key] = add["value"].clone();
                        }
                    }
                    self.retained["spec"]["claimRef"] = op["value"].clone();
                    self.retained["status"]["phase"] = json!("Bound");
                    self.claim["status"]["phase"] = json!("Bound");
                }
            }
            self.retained.to_string()
        } else if self.mode.starts_with("retain")
            && path.ends_with("/persistentvolumeclaims")
            && r.method == "POST"
        {
            self.claim = r.body.clone();
            self.claim["metadata"]["uid"] = json!("temporary");
            self.claim["metadata"]["resourceVersion"] = json!("22");
            self.claim["status"] = json!({"phase":"Pending"});
            if self.mode == "retain-drop" {
                return None;
            }
            self.claim.to_string()
        } else if self.mode.starts_with("retain") && path.contains("/persistentvolumeclaims/") {
            if self.claim.is_null()
                || !path.ends_with(self.claim["metadata"]["name"].as_str().unwrap())
            {
                status = 404;
            } else if r.method == "DELETE" {
                assert!(self.job.is_null());
                assert_eq!(r.body["preconditions"]["uid"], "temporary");
                assert_eq!(
                    r.body["preconditions"]["resourceVersion"],
                    self.claim["metadata"]["resourceVersion"]
                );
                if self.mode == "retain-rv" && self.claim["metadata"]["resourceVersion"] == "22" {
                    status = 409;
                    self.claim["metadata"]["resourceVersion"] = json!("23");
                } else {
                    self.claim = Value::Null;
                    self.retained["status"]["phase"] = json!("Released");
                }
            }
            self.claim.to_string()
        } else if matches!(self.mode, "missing-claim" | "released")
            && path.ends_with("/persistentvolumeclaims/data")
        {
            status = 404;
            String::new()
        } else if self.mode == "released" && path.ends_with("/persistentvolumes/pv") {
            json!({"metadata":{"name":"pv","uid":"pv1"},"spec":{"persistentVolumeReclaimPolicy":"Retain","claimRef":{"name":"data","uid":"a","namespace":"ns"}},"status":{"phase":"Released"}}).to_string()
        } else if self.mode == "available" && path.ends_with("/persistentvolumes/pv") {
            json!({"metadata":{"name":"pv","uid":"pv1"},"spec":{},"status":{"phase":"Available"}})
                .to_string()
        } else if self.mode == "pending-claim" && path.ends_with("/persistentvolumeclaims/data") {
            json!({"metadata":{"name":"data","uid":"a","namespace":"ns"},"spec":{},"status":{"phase":"Pending"}}).to_string()
        } else if path.ends_with("/persistentvolumes/pv") {
            json!({"metadata":{"name":"pv","uid":"pv1","resourceVersion":"11"},"spec":{"claimRef":{"name":"data","uid":"a","namespace":"ns"},"accessModes":["ReadWriteOnce"]},"status":{"phase":"Bound"}}).to_string()
        } else if path.ends_with("/persistentvolumeclaims/data") {
            let id = if self.mode == "replacement" && !self.job.is_null() {
                "b"
            } else {
                "a"
            };
            json!({"metadata":{"name":"data","uid":id,"namespace":"ns","resourceVersion":"12"},"spec":{"volumeName":"pv","accessModes":["ReadWriteOnce"]},"status":{"phase":"Bound"}}).to_string()
        } else if path.ends_with("/nodes/worker") {
            json!({"metadata":{"name":"worker","uid":"n1","resourceVersion":"14"},"status":{"conditions":[{"type":"Ready","status":"True"}]}}).to_string()
        } else if path.ends_with("/pods") {
            if self.mode == "before-auth" && !self.watches.is_empty() {
                self.mode = "hold-auth";
            }
            if self.mode == "stall" {
                let (tx, rx) = mpsc::channel(1);
                self.watches.push(("stall".into(), tx));
                return Some(((200, String::new()), 100, Some(rx)));
            }
            let mut pods = vec![
                json!({"metadata":{"name":"app","uid":"app-id","namespace":"ns","resourceVersion":"9"},"spec":{"nodeName":"worker","volumes":[{"persistentVolumeClaim":{"claimName":"data"}}]},"status":{"phase":"Running"}}),
            ];
            if self.mode.starts_with("retain") {
                pods.clear();
            }
            if !self.job.is_null() {
                let mut p = self.job["spec"]["template"].clone();
                p["metadata"]["name"] = json!("helper");
                p["metadata"]["namespace"] = json!("ns");
                p["metadata"]["uid"] = json!("helper-id");
                p["metadata"]["resourceVersion"] = json!("17");
                p["metadata"]["ownerReferences"] = json!([{"apiVersion":"batch/v1","kind":"Job","name":self.job["metadata"]["name"],"controller":true,"uid":"job-id"}]);
                p["spec"]["nodeName"] = json!("worker");
                p["spec"]["priority"] = json!(-1);
                p["status"] = match self.mode {
                    "mount" => json!({"phase":"Pending","reason":"FailedMount"}),
                    "pending" => json!({"phase":"Pending"}),
                    _ => {
                        json!({"phase":"Running","containerStatuses":[{"name":"browser","ready":true,"restartCount":0,"containerID":"containerd://abc","state":{"running":{}},"volumeMounts":[{"name":"data","mountPath":"/volume","readOnly":true,"recursiveReadOnly":"Enabled"}]}]})
                    }
                };
                if self.mode == "duplicate" {
                    let mut second = p.clone();
                    second["metadata"]["uid"] = json!("dup");
                    pods.push(second)
                }
                self.helper = p.clone();
                if self.mode == "previous" {
                    self.mode = "";
                    let (_, sender) = self
                        .watches
                        .iter()
                        .find(|(path, _)| path.ends_with("/pods"))
                        .unwrap();
                    sender
                        .try_send(format!("{}\n", json!({"type":"ADDED","object":p})))
                        .unwrap();
                    let previous =
                        json!({"metadata":{"resourceVersion":"13"},"items":pods}).to_string();
                    let len = previous.len();
                    let (tx, rx) = mpsc::channel(1);
                    tokio::spawn(async move {
                        time::sleep(Duration::from_millis(100)).await;
                        tx.send(previous).await.unwrap()
                    });
                    return Some(((200, String::new()), len, Some(rx)));
                }
                pods.push(p);
            }
            json!({"metadata":{"resourceVersion":"13"},"items":pods}).to_string()
        } else if self.mode == "slow" && path.ends_with("/pods/helper") {
            self.helper.to_string()
        } else if self.mode == "slow" && path.ends_with("/pods/helper/exec") {
            status = 101;
            json!({"status":"Success"}).to_string()
        } else if path.ends_with("/jobs") && r.method == "POST" {
            self.job = r.body.clone();
            self.job["metadata"]["uid"] = json!("job-id");
            self.job["metadata"]["resourceVersion"] = json!("16");
            if self.mode == "foreign" {
                self.job["metadata"]["annotations"] = json!({});
                return None;
            }
            if self.mode == "inflight" {
                let (tx, rx) = mpsc::channel(1);
                self.watches.push(("post".into(), tx));
                return Some(((200, String::new()), 100, Some(rx)));
            }
            if self.mode == "mutated" {
                self.job["spec"]["template"]["spec"]["hostNetwork"] = json!(true);
            }
            if self.mode == "early" {
                self.job["spec"]["template"]["spec"]["hostNetwork"] = json!(true);
                let (_, sender) = self
                    .watches
                    .iter()
                    .find(|(path, _)| path.ends_with("/jobs"))
                    .unwrap();
                sender
                    .try_send(format!("{}\n", json!({"type":"ADDED","object":self.job})))
                    .unwrap();
                let (tx, rx) = mpsc::channel(1);
                self.watches.push(("admission".into(), tx));
                return Some(((200, String::new()), self.job.to_string().len(), Some(rx)));
            }
            if self.mode == "lost" {
                return None;
            }
            self.job.to_string()
        } else if path.contains("/jobs/") {
            match r.method.as_str() {
                "DELETE" => {
                    if self.mode == "conflict" {
                        status = 409
                    } else {
                        self.job = Value::Null
                    }
                }
                "PATCH" => {
                    if self.mode == "blocked" {
                        status = 403
                    } else {
                        self.job["spec"]["activeDeadlineSeconds"] = r.body[2]["value"].clone();
                        if self.mode == "slow" {
                            let (tx, rx) = mpsc::channel(1);
                            self.watches.push(("patch".into(), tx));
                            return Some((
                                (200, String::new()),
                                self.job.to_string().len(),
                                Some(rx),
                            ));
                        }
                    }
                }
                _ => {
                    if self.job.is_null() {
                        status = 404
                    }
                }
            }
            self.job.to_string()
        } else {
            status = 404;
            String::new()
        };
        Some(((status, body.clone()), length.unwrap_or(body.len()), events))
    }
}
impl Api {
    async fn new(mode: &'static str) -> Self {
        let state = Arc::new(Mutex::new(State {
            mode,
            ..Default::default()
        }));
        let server_state = state.clone();
        let server =
            support::Server::streaming(move |r| server_state.lock().unwrap().reply(r)).await;
        let cluster = Cluster::new(Arc::new(
            Target::new(
                &server.endpoint,
                Trust::CaPem(server.ca),
                Auth::Credential(Arc::new(Token(state.clone()))),
            )
            .unwrap(),
        ))
        .unwrap();
        let pv = mode.starts_with("retain")
            || matches!(
                mode,
                "released" | "available" | "missing-claim" | "pv-no-class"
            );
        let namespace = (!pv).then(|| "ns".to_owned());
        let object = ObjectRef {
            view: View {
                connection: ConnectionId::new(),
                resource: cluster
                    .kinds()
                    .await
                    .unwrap()
                    .iter()
                    .find(|k| k.namespaced != pv)
                    .unwrap()
                    .id,
                namespace: namespace.clone(),
                generation: 1,
            },
            name: if pv { "pv" } else { "data" }.into(),
            namespace,
            uid: if pv { "pv1" } else { "a" }.into(),
        };
        Self {
            cluster,
            object,
            state,
            trace: server.trace,
        }
    }
    async fn start(&self) -> VolumeSession {
        let checked = self.cluster.inspect_volume(&self.object).await.unwrap();
        self.cluster
            .start_volume(checked, HelperImage::default(), CancellationToken::new())
            .await
            .unwrap()
    }
    fn count(&self, method: &str) -> usize {
        self.trace
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.method == method && !r.path.contains("accessreviews"))
            .count()
    }
    fn event(&self, resource: &str, event: Value) {
        self.state
            .lock()
            .unwrap()
            .watches
            .iter()
            .find(|(path, _)| path.ends_with(resource))
            .unwrap()
            .1
            .try_send(format!("{event}\n"))
            .unwrap()
    }
}
#[tokio::test]
async fn inspection_rejects_unbound_storage_before_following_references() {
    for (mode, phase) in [
        ("released", "Released"),
        ("available", "Available"),
        ("pending-claim", "Pending"),
    ] {
        let api = Api::new(mode).await;
        api.trace.lock().unwrap().clear();
        let err = api.cluster.inspect_volume(&api.object).await.unwrap_err();
        assert!(err.message.contains(phase), "{mode}: {err}");
        assert_eq!(api.trace.lock().unwrap().len(), 1);
    }
}

#[tokio::test]
async fn inspection_explains_a_missing_claim_even_if_pv_still_reports_bound() {
    let api = Api::new("missing-claim").await;
    api.trace.lock().unwrap().clear();
    let err = api.cluster.inspect_volume(&api.object).await.unwrap_err();
    assert!(err.message.contains("referenced claim"), "{err}");
    assert_eq!(api.trace.lock().unwrap().len(), 2);
}

async fn phase(session: &VolumeSession, want: &str) -> VolumeStatus {
    let mut status = session.status();
    time::timeout(Duration::from_secs(8), async {
        loop {
            let s = status.borrow_and_update().clone();
            if s.phase == want {
                return s;
            }
            assert!(s.cleanup.is_none(), "{s:?}");
            status.changed().await.unwrap()
        }
    })
    .await
    .unwrap()
}
#[tokio::test]
async fn lost_create_response_reconciles_once_and_deletes_by_uid() {
    let api = Api::new("lost").await;
    let s = api.start().await;
    phase(&s, "ready").await;
    assert_eq!(api.count("POST"), 1);
    let (a, b) = tokio::join!(s.close(), s.close());
    assert_eq!(a, Cleanup::Released);
    assert_eq!(a, b);
    assert_eq!(api.count("DELETE"), 1);
    let tr = api.trace.lock().unwrap();
    for r in tr.iter().filter(|r| r.path.contains("watch=true")) {
        assert!(
            r.path.split('&').any(|pair| pair == "timeoutSeconds=86400"),
            "{}",
            r.path
        );
    }
    let del = tr.iter().find(|r| r.method == "DELETE").unwrap();
    assert_eq!(del.body["preconditions"]["uid"], "job-id");
    assert_eq!(del.body["propagationPolicy"], "Foreground");
    assert!(tr
        .iter()
        .any(|r| r.path.contains("watch=true") && r.path.contains("resourceVersion=13")));
}
#[tokio::test]
async fn no_mutation_on_denial_or_list_watch_gap() {
    let api = Api::new("denied").await;
    assert!(api.cluster.inspect_volume(&api.object).await.is_err());
    assert_eq!(api.count("POST"), 0);
    let api = Api::new("gap").await;
    let s = api.start().await;
    phase(&s, "ended").await;
    assert_eq!(api.count("POST"), 0)
}
#[tokio::test]
async fn foreign_job_never_deleted() {
    let api = Api::new("foreign").await;
    let s = api.start().await;
    phase(&s, "ended").await;
    assert_eq!(api.count("POST"), 1);
    assert_eq!(api.count("DELETE"), 0)
}
#[tokio::test]
async fn mount_failure_duplicate_and_replacement_end_startup() {
    for mode in ["mount", "duplicate", "replacement"] {
        let api = Api::new(mode).await;
        let s = api.start().await;
        let status = phase(&s, "ended").await;
        assert!(status.reason.is_some());
        assert_eq!(api.count("DELETE"), 1);
    }
}
#[tokio::test]
async fn expired_watch_and_node_drain_revoke_reads() {
    for (resource, event) in [
        ("pods", json!({"type":"ERROR","object":{"code":410}})),
        (
            "nodes",
            json!({"type":"MODIFIED","object":{"metadata":{"name":"worker","uid":"n1","resourceVersion":"20"},"spec":{"unschedulable":true},"status":{"conditions":[{"type":"Ready","status":"True"}]}}}),
        ),
    ] {
        let api = Api::new("").await;
        let s = api.start().await;
        phase(&s, "ready").await;
        api.event(resource, event);
        phase(&s, "ended").await;
        assert!(s.read(ReadOp::List, "/").await.is_err());
        assert!(!api
            .trace
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.path.contains("/exec")));
    }
}
#[tokio::test]
async fn guarded_extension_and_denial() {
    for mode in ["", "blocked"] {
        let api = Api::new(mode).await;
        let s = api.start().await;
        phase(&s, "ready").await;
        let result = s.extend().await;
        if mode == "blocked" {
            assert!(result.is_err());
            assert!(s.status().borrow().remaining <= 1800)
        } else {
            assert!(result.unwrap() > 3500)
        }
        s.close().await;
        let trace = api.trace.lock().unwrap();
        let patch = trace.iter().find(|r| r.method == "PATCH").unwrap();
        assert_eq!(
            patch.body,
            json!([{"op":"test","path":"/metadata/uid","value":"job-id"},{"op":"test","path":"/metadata/resourceVersion","value":"16"},{"op":"replace","path":"/spec/activeDeadlineSeconds","value":3600}])
        );
    }
}
#[tokio::test]
async fn deletion_conflict_reports_pending() {
    let api = Api::new("conflict").await;
    let s = api.start().await;
    phase(&s, "ready").await;
    assert!(
        matches!(s.close().await,Cleanup::Pending{namespace,name} if namespace=="ns"&&!name.is_empty())
    )
}
#[tokio::test]
async fn startup_timeout_and_stalled_relist() {
    for mode in ["pending", ""] {
        let api = Api::new(mode).await;
        let s = api.start().await;
        phase(
            &s,
            if mode == "pending" {
                "mounting"
            } else {
                "ready"
            },
        )
        .await;
        time::pause();
        if mode == "" {
            api.state.lock().unwrap().mode = "stall";
            time::advance(Duration::from_secs(6)).await;
            while !api
                .state
                .lock()
                .unwrap()
                .watches
                .iter()
                .any(|(path, _)| path == "stall")
            {
                tokio::task::yield_now().await
            }
        }
        time::advance(Duration::from_secs(if mode == "pending" { 91 } else { 7 })).await;
        time::resume();
        let status = phase(&s, "ended").await;
        assert!(status.reason.is_some());
    }
}

#[tokio::test]
async fn admitted_mutation_blocks_exec_and_cleans_up_our_job() {
    let api = Api::new("mutated").await;
    let s = api.start().await;
    assert_eq!(phase(&s, "ended").await.cleanup, Some(Cleanup::Released));
    assert_eq!(api.count("DELETE"), 1);
    assert!(!api
        .trace
        .lock()
        .unwrap()
        .iter()
        .any(|r| r.path.contains("/exec")));
}

#[tokio::test]
async fn dropped_start_or_expired_watch_during_admission_reconciles() {
    for drop_owner in [true, false] {
        let api = Api::new("inflight").await;
        let s = api.start().await;
        let mut status = s.status();
        time::timeout(Duration::from_secs(3), async {
            while api.count("POST") == 0 {
                tokio::task::yield_now().await
            }
        })
        .await
        .unwrap();
        if drop_owner {
            drop(s)
        } else {
            api.event("pods", json!({"type":"ERROR","object":{"code":410}}));
        }
        let result = time::timeout(
            Duration::from_secs(3),
            status.wait_for(|s| s.cleanup.is_some()),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(result.cleanup, Some(Cleanup::Released));
        assert_eq!(api.count("DELETE"), 1);
        assert_eq!(api.count("POST"), 1);
    }
}

#[tokio::test]
async fn vanished_helper_during_read_revokes_session() {
    let api = Api::new("").await;
    let s = api.start().await;
    phase(&s, "ready").await;
    // The Pod list is stale, but the per-exec GET now returns 404.
    assert!(s.read(ReadOp::List, "/").await.is_err());
    time::timeout(Duration::from_secs(2), phase(&s, "ended"))
        .await
        .unwrap();
    assert_eq!(api.count("DELETE"), 1);
}

#[tokio::test]
async fn compacted_object_history_does_not_prevent_named_watches() {
    let api = Api::new("compact").await;
    let s = api.start().await;
    phase(&s, "ready").await;
    assert_eq!(s.close().await, Cleanup::Released);
}

#[tokio::test]
async fn older_list_cannot_disprove_concurrent_helper_addition() {
    let api = Api::new("previous").await;
    let s = api.start().await;
    phase(&s, "ready").await;
    assert_eq!(api.count("POST"), 1);
    assert_eq!(s.close().await, Cleanup::Released);
}

impl Api {
    fn release(&self, which: &str) {
        let state = self.state.lock().unwrap();
        state
            .watches
            .iter()
            .find(|(path, _)| path == which)
            .unwrap()
            .1
            .try_send(state.job.to_string())
            .unwrap();
    }
}

#[tokio::test]
async fn mutated_watch_before_response_still_cleans_up() {
    let api = Api::new("early").await;
    let s = api.start().await;
    phase(&s, "ending").await;
    assert!(s.read(ReadOp::List, "/").await.is_err());
    api.release("admission");
    assert_eq!(s.close().await, Cleanup::Released);
    assert_eq!(api.count("DELETE"), 1);
}

#[tokio::test]
async fn heartbeat_succeeds_while_patch_response_is_outstanding() {
    let api = Api::new("slow").await;
    let s = Arc::new(api.start().await);
    phase(&s, "ready").await;
    time::pause();
    time::advance(Duration::from_secs(8)).await;
    time::resume();
    let extend = s.clone();
    let extension = tokio::spawn(async move { extend.extend().await });
    time::timeout(Duration::from_secs(1), async {
        while api.count("PATCH") == 0 {
            tokio::task::yield_now().await
        }
    })
    .await
    .unwrap();
    time::pause();
    time::advance(Duration::from_millis(2100)).await;
    time::resume();
    time::timeout(Duration::from_secs(1), async {
        while !api
            .trace
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.path.contains("/pods/helper/exec?") && r.path.contains("command=touch"))
        {
            tokio::task::yield_now().await
        }
    })
    .await
    .unwrap();
    api.release("patch");
    assert!(extension.await.unwrap().unwrap() > 3500);
    assert_eq!(s.close().await, Cleanup::Released);
}

#[tokio::test]
async fn cancelled_authentication_never_resumes_post_during_cleanup() {
    let api = Api::new("before-auth").await;
    let s = api.start().await;
    let waiting = api.state.lock().unwrap().waiting.clone();
    time::timeout(Duration::from_secs(2), waiting.cancelled())
        .await
        .unwrap();
    let mut status = s.status();
    drop(s);
    status
        .wait_for(|s| s.phase == "ending" || s.phase == "ended")
        .await
        .unwrap();
    api.state.lock().unwrap().unlock.cancel();
    time::timeout(
        Duration::from_secs(2),
        status.wait_for(|s| s.cleanup.is_some()),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(api.count("POST"), 0);
}

#[tokio::test]
async fn retained_claim_is_prebound_and_deleted_after_job() {
    let api = Api::new("retain").await;
    let checked = api.cluster.inspect_volume(&api.object).await.unwrap();
    assert!(checked.temporary_claim());
    assert_eq!(api.count("POST"), 0);
    assert_eq!(api.count("PATCH"), 0);
    let name = checked.placement.claim.clone();
    let session = api
        .cluster
        .start_volume(checked, HelperImage::default(), CancellationToken::new())
        .await
        .unwrap();
    phase(&session, "ready").await;
    assert_eq!(session.close().await, Cleanup::Released);
    let trace = api.trace.lock().unwrap();
    let writes: Vec<_> = trace
        .iter()
        .filter(|r| r.method != "GET" && !r.path.ends_with("accessreviews"))
        .collect();
    assert_eq!(
        writes.iter().map(|r| r.method.as_str()).collect::<Vec<_>>(),
        ["POST", "PATCH", "POST", "DELETE", "DELETE"]
    );
    let claim = &writes[0].body;
    assert_eq!(claim["metadata"]["name"], name);
    assert_eq!(claim["spec"]["volumeName"], "pv");
    assert_eq!(claim["spec"]["storageClassName"], "standard");
    assert_eq!(claim["spec"]["resources"]["requests"]["storage"], "20Gi");
    assert_eq!(claim["spec"]["accessModes"], json!(["ReadWriteOnce"]));
    assert_eq!(writes[2].body["metadata"]["name"], name);
    let mount = &writes[2].body["spec"]["template"]["spec"]["volumes"][0]["persistentVolumeClaim"];
    assert_eq!(mount["claimName"], name);
    assert_eq!(mount["readOnly"], true);
    assert!(writes[4]
        .path
        .ends_with(&format!("/persistentvolumeclaims/{name}")));
}

#[tokio::test]
async fn retained_rejects_delete_policy_and_stale_confirmations() {
    let api = Api::new("retain-delete").await;
    assert!(api.cluster.inspect_volume(&api.object).await.is_err());
    assert_eq!(api.count("POST"), 0);
    let api = Api::new("retain").await;
    let checked = api.cluster.inspect_volume(&api.object).await.unwrap();
    api.state.lock().unwrap().retained["spec"]["claimRef"]["uid"] = json!("different");
    let session = api
        .cluster
        .start_volume(checked, HelperImage::default(), CancellationToken::new())
        .await
        .unwrap();
    phase(&session, "ended").await;
    assert_eq!(api.count("POST"), 0);
    assert_eq!(api.count("PATCH"), 0);
}

#[tokio::test]
async fn retained_conflict_or_lost_create_never_retries_or_mounts() {
    for mode in ["retain-conflict", "retain-drop"] {
        let api = Api::new(mode).await;
        let session = api.start().await;
        assert_eq!(
            phase(&session, "ended").await.cleanup,
            Some(Cleanup::Released)
        );
        assert_eq!(api.count("POST"), 1);
        assert_eq!(api.count("DELETE"), 1);
        assert_eq!(api.count("PATCH"), usize::from(mode == "retain-conflict"));
    }
}

#[tokio::test]
async fn retained_never_deletes_claim_after_policy_drift() {
    let api = Api::new("retain").await;
    let session = api.start().await;
    phase(&session, "ready").await;
    let changed = {
        let mut state = api.state.lock().unwrap();
        state.retained["spec"]["persistentVolumeReclaimPolicy"] = json!("Delete");
        state.retained.clone()
    };
    api.event(
        "persistentvolumes",
        json!({"type":"MODIFIED","object":changed}),
    );
    assert!(matches!(
        phase(&session, "ended").await.cleanup,
        Some(Cleanup::Pending { .. })
    ));
    assert_eq!(api.count("DELETE"), 1);
    assert!(!api.state.lock().unwrap().claim.is_null());
}

#[tokio::test]
async fn retained_preflight_checks_patch_and_scheduler_before_mutations() {
    for mode in ["retain-no-patch", "retain-no-class"] {
        let api = Api::new(mode).await;
        assert!(
            api.cluster.inspect_volume(&api.object).await.is_err(),
            "{mode}"
        );
        assert_eq!(api.count("POST"), 0);
    }
}

#[tokio::test]
async fn retained_rechecks_claim_identity_on_cleanup_conflict() {
    let api = Api::new("retain-rv").await;
    let session = api.start().await;
    phase(&session, "ready").await;
    assert_eq!(session.close().await, Cleanup::Released);
    assert_eq!(api.count("DELETE"), 3);
}

#[tokio::test]
async fn retained_blocks_reentry_and_other_consumers_on_shared_disk() {
    let api = Api::new("retain-shared").await;
    let session = api.start().await;
    phase(&session, "ready").await;
    let err = api.cluster.inspect_volume(&api.object).await.unwrap_err();
    assert!(err.message.contains("temporary claim"));
    let name = api.state.lock().unwrap().claim["metadata"]["name"].clone();
    let mut object = api.object.clone();
    object.view.resource = api
        .cluster
        .kinds()
        .await
        .unwrap()
        .iter()
        .find(|k| k.namespaced)
        .unwrap()
        .id;
    object.name = name.as_str().unwrap().to_string();
    object.uid = "temporary".into();
    object.namespace = Some("ns".into());
    assert!(api
        .cluster
        .inspect_volume(&object)
        .await
        .unwrap_err()
        .message
        .contains("temporary claim"));
    api.event("/pods",json!({"type":"ADDED","object":{"metadata":{"name":"other","namespace":"ns","uid":"extra","resourceVersion":"55"},
        "spec":{"volumes":[{"persistentVolumeClaim":{"claimName":name}}]},"status":{"phase":"Running"}}}));
    let ended = phase(&session, "ended").await;
    assert!(ended.reason.is_some());
}

#[tokio::test]
async fn retained_replacement_claim_is_never_deleted() {
    let api = Api::new("retain").await;
    let session = api.start().await;
    phase(&session, "ready").await;
    api.state.lock().unwrap().claim["metadata"]["uid"] = json!("replacement");
    assert!(matches!(session.close().await, Cleanup::Pending { .. }));
    assert_eq!(api.count("DELETE"), 1);
}

#[tokio::test]
async fn priority_preflight_blocks_bound_storage_before_writes() {
    for mode in [
        "pv-no-class",
        "pvc-no-class",
        "class-forbidden",
        "class-unsafe",
    ] {
        let api = Api::new(mode).await;
        let err = api.cluster.inspect_volume(&api.object).await.unwrap_err();
        assert!(err.message.contains("PriorityClass"), "{mode}: {err}");
        assert_eq!(
            err.code == "volumePriorityMissing",
            mode.ends_with("no-class")
        );
        assert_eq!(api.count("POST"), 0);
    }
}

#[tokio::test]
async fn priority_disappears_after_confirmation() {
    let api = Api::new("").await;
    let checked = api.cluster.inspect_volume(&api.object).await.unwrap();
    api.state.lock().unwrap().mode = "pvc-no-class";
    let session = api
        .cluster
        .start_volume(checked, HelperImage::default(), CancellationToken::new())
        .await
        .unwrap();
    let status = phase(&session, "ended").await;
    assert!(status.reason.unwrap().contains("PriorityClass"));
    assert_eq!(api.count("POST"), 0);
}

#[tokio::test]
async fn retained_missing_namespace_blocks_before_start() {
    let api = Api::new("retain-gone").await;
    let err = api.cluster.inspect_volume(&api.object).await.unwrap_err();
    assert_eq!(err.code, "volumeNamespaceMissing");
    assert!(err.message.contains("gone"));
    assert_eq!(api.count("POST"), 0);
}

#[tokio::test]
async fn retained_recovery_uses_only_explicit_target_namespace() {
    let api = Api::new("retain-gone").await;
    for name in ["gone", "absent", "bad/name", "a.b", ""] {
        assert!(api
            .cluster
            .inspect_volume_authorized(&api.object, Some(name), |_, _| Ok(()))
            .await
            .is_err());
    }
    let checked = api
        .cluster
        .inspect_volume_authorized(&api.object, Some("ns"), |target, temporary| {
            assert!(temporary);
            assert_eq!(target, "ns");
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(api.count("POST"), 0);
    assert_eq!(checked.placement.namespace, "ns");
    let session = api
        .cluster
        .start_volume(checked, HelperImage::default(), CancellationToken::new())
        .await
        .unwrap();
    phase(&session, "ready").await;
    assert_eq!(session.close().await, Cleanup::Released);
    let trace = api.trace.lock().unwrap();
    assert!(!trace.iter().any(|r| r.path.contains("/namespaces/gone/")
        || r.path.ends_with("/persistentvolumeclaims/data")));
    let writes: Vec<_> = trace
        .iter()
        .filter(|r| r.method != "GET" && !r.path.ends_with("accessreviews"))
        .collect();
    assert_eq!(writes.len(), 5);
    assert_eq!(writes[0].body["metadata"]["namespace"], "ns");
    assert_eq!(
        writes[1].body.as_array().unwrap().last().unwrap()["value"]["namespace"],
        "ns"
    );
    assert_eq!(writes[2].body["metadata"]["namespace"], "ns");
    assert!(writes
        .iter()
        .filter(|r| r.method != "PATCH")
        .all(|r| r.path.contains("/namespaces/ns/")));
}

#[tokio::test]
async fn retained_namespace_changes_stop_before_claim_creation() {
    for mode in ["retain-restored", "retain-replaced-ns"] {
        let api = Api::new("retain-gone").await;
        let checked = api
            .cluster
            .inspect_volume_authorized(&api.object, Some("ns"), |_, _| Ok(()))
            .await
            .unwrap();
        api.state.lock().unwrap().mode = mode;
        let session = api
            .cluster
            .start_volume(checked, HelperImage::default(), CancellationToken::new())
            .await
            .unwrap();
        assert!(phase(&session, "ended")
            .await
            .reason
            .unwrap()
            .contains("namespace"));
        assert_eq!(api.count("POST"), 0);
        assert_eq!(api.count("PATCH"), 0);
    }
}

#[tokio::test]
async fn retained_tracks_original_claim_across_repeated_recovery() {
    let api = Api::new("retain-gone").await;
    let mut previous = String::new();
    for round in 0..2 {
        let checked = api
            .cluster
            .inspect_volume_authorized(&api.object, (round == 0).then_some("ns"), |_, _| Ok(()))
            .await
            .unwrap();
        let name = checked.placement.claim.clone();
        assert!(name.starts_with("data-kubecmdr-"));
        assert_eq!(name.matches("-kubecmdr-").count(), 1);
        assert_ne!(name, previous);
        previous = name.clone();
        let session = api
            .cluster
            .start_volume(checked, HelperImage::default(), CancellationToken::new())
            .await
            .unwrap();
        phase(&session, "ready").await;
        assert_eq!(session.close().await, Cleanup::Released);
        let mut state = api.state.lock().unwrap();
        let pv = &mut state.retained;
        assert_eq!(pv["spec"]["claimRef"]["name"], name);
        let annotations = &mut pv["metadata"]["annotations"];
        assert_eq!(annotations["kubecmdr.io/original-claim-namespace"], "gone");
        assert_eq!(annotations["kubecmdr.io/original-claim-name"], "data");
        if round == 1 {
            assert_eq!(annotations["other.io/key"], "preserve");
        }
        annotations["other.io/key"] = json!("preserve");
    }
}

#[tokio::test]
async fn retained_legacy_helper_does_not_invent_claim_history() {
    let api = Api::new("retain").await;
    api.cluster.inspect_volume(&api.object).await.unwrap();
    api.state.lock().unwrap().retained["spec"]["claimRef"]["name"] =
        json!("kubecmdr-volume-0123456789abcdef0123456789abcdef");
    let session = api.start().await;
    phase(&session, "ready").await;
    assert_eq!(session.close().await, Cleanup::Released);
    assert!(api.state.lock().unwrap().retained["metadata"]["annotations"].is_null());
}
