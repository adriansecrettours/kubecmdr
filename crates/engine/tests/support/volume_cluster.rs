use serde_json::{json, Value};
#[allow(dead_code)]
#[path = "../../../cluster/tests/support/yaml.rs"]
mod api;
pub use api::{Server, Trace};

pub async fn start(rebind: bool, delete_conflict: bool) -> Server {
    scenario(rebind, delete_conflict, false).await
}

pub async fn scenario(rebind: bool, delete_conflict: bool, pending: bool) -> Server {
    serve(rebind, delete_conflict, pending, false).await
}

pub async fn retained() -> Server {
    serve(false, false, false, true).await
}

async fn serve(rebind: bool, delete_conflict: bool, pending: bool, retained: bool) -> Server {
    with_priority(rebind, delete_conflict, pending, retained, None).await
}

pub async fn missing_priority(allowed: bool) -> Server {
    with_priority(false, false, false, false, Some(allowed)).await
}

async fn with_priority(
    rebind: bool,
    delete_conflict: bool,
    pending: bool,
    retained: bool,
    create: Option<bool>,
) -> Server {
    let mut priority = create.is_none();
    let mut helper = Value::Null;
    let mut gets = 0;
    let mut job = Value::Null;
    let mut watches = Vec::new();
    Server::streaming(move |r| {
        let path = r.path.split('?').next().unwrap();
        let mut status = 200;
        let body = if r.path.contains("watch=true") {
            let (tx, rx) = tokio::sync::mpsc::channel(1);
            watches.push(tx);
            return Some(((200, String::new()), 1000, Some(rx)));
        } else if path == "/api/v1" {
            json!({"resources":[
                {"name":"persistentvolumeclaims","kind":"PersistentVolumeClaim",
                 "namespaced":true,"verbs":["list","get","watch"]},
                {"name":"persistentvolumes","kind":"PersistentVolume",
                 "namespaced":false,"verbs":["list","get","watch"]}
            ]})
        } else if path == "/apis" {
            json!({"groups":[]})
        } else if path.ends_with("/priorityclasses/kubecmdr-volume-browser") {
            if !priority {status=404;}
            json!({"value":-1,"preemptionPolicy":"Never"})
        } else if path=="/apis/scheduling.k8s.io/v1/priorityclasses" && r.method=="POST" {
            priority=true;
            r.body.clone()
        } else if path.ends_with("/selfsubjectaccessreviews") && r.body["spec"]["resourceAttributes"]["resource"]=="priorityclasses" {
            json!({"status":{"allowed":create==Some(true)}})
        } else if path.ends_with("/selfsubjectaccessreviews") {
            json!({"status":{"allowed":true}})
        } else if path=="/api/v1/namespaces/ns" {
            json!({"metadata":{"name":"ns","uid":"original"},"status":{"phase":"Active"}})
        } else if retained && path.ends_with("/persistentvolumes/pv") {
            json!({
                "metadata":{"name":"pv","uid":"pv1","resourceVersion":"11"},
                "spec":{"claimRef":{"name":"data","uid":"a","namespace":"ns"},
                        "persistentVolumeReclaimPolicy":"Retain","capacity":{"storage":"20Gi"},
                        "storageClassName":"standard","volumeMode":"Filesystem",
                        "accessModes":["ReadWriteOnce"]},
                "status":{"phase":"Released"}
            })
        } else if path.ends_with("/persistentvolumes/pv") {
            gets += 1;
            let ns = if rebind && gets > 1 { "blocked" } else { "ns" };
            json!({
                "metadata":{"name":"pv","uid":"pv1","resourceVersion":"11"},
                "spec":{"claimRef":{"name":"data","uid":"a","namespace":ns},
                        "accessModes":["ReadWriteOnce"]},
                "status":{"phase":"Bound"}
            })
        } else if !retained && path.ends_with("/persistentvolumeclaims/data") {
            json!({
                "metadata":{"name":"data","uid":"a","namespace":"ns","resourceVersion":"12"},
                "spec":{"volumeName":"pv","accessModes":["ReadWriteOnce"]},
                "status":{"phase":"Bound"}
            })
        } else if path.ends_with("/nodes/worker") {
            json!({"metadata":{"name":"worker","uid":"n1","resourceVersion":"14"},
                "status":{"conditions":[{"type":"Ready","status":"True"}]}})
        } else if path.ends_with("/pods") {
            let mut pods = vec![json!({
                "metadata":{"name":"app","uid":"app-id","namespace":"ns","resourceVersion":"9"},
                "spec":{"nodeName":"worker","volumes":[{"persistentVolumeClaim":{"claimName":"data"}}]},
                "status":{"phase":"Running"}
            })];
            if retained { pods.clear(); }
            if !job.is_null() {
                let mut pod = job["spec"]["template"].clone();
                pod["metadata"]["name"] = json!("helper");
                pod["metadata"]["namespace"] = json!("ns");
                pod["metadata"]["uid"] = json!("helper-id");
                pod["metadata"]["resourceVersion"] = json!("17");
                pod["metadata"]["ownerReferences"] = json!([{
                    "apiVersion":"batch/v1","kind":"Job","name":job["metadata"]["name"],
                    "controller":true,"uid":"job-id"
                }]);
                pod["spec"]["nodeName"] = json!("worker");
                pod["spec"]["priority"] = json!(-1);
                pod["status"] = json!({"phase":"Running","containerStatuses":[{
                    "name":"browser","ready":true,"restartCount":0,
                    "containerID":"containerd://abc","state":{"running":{}},
                    "volumeMounts":[{"name":"data","mountPath":"/volume","readOnly":true,
                                     "recursiveReadOnly":"Enabled"}]
                }]});
                if pending {
                    pod["spec"].as_object_mut().unwrap().remove("nodeName");
                    pod["status"] = json!({"phase":"Pending"});
                }
                helper = pod.clone();
                pods.push(pod);
            }
            json!({"metadata":{"resourceVersion":"13"},"items":pods})
        } else if path.ends_with("/pods/helper") && !job.is_null() {
            helper.clone()
        } else if path.ends_with("/pods/helper/exec") && !job.is_null() {
            status = 101;
            json!({"status":"Success"})
        } else if path.ends_with("/jobs") && r.method == "POST" {
            job = r.body.clone();
            job["metadata"]["uid"] = json!("job-id");
            job["metadata"]["resourceVersion"] = json!("16");
            job.clone()
        } else if path.contains("/jobs/") && !job.is_null() {
            if delete_conflict && r.method == "DELETE" {
                status = 409;
                job = Value::Null;
            } else if r.method == "DELETE" {
                job = Value::Null;
            }
            if r.method == "PATCH" {
                job["spec"]["activeDeadlineSeconds"] = r.body[2]["value"].clone();
            }
            job.clone()
        } else {
            status = 404;
            Value::Null
        };
        let body = body.to_string();
        let len = body.len();
        Some(((status, body), len, None))
    })
    .await
}
