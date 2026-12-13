use super::placement::Placement;
use kubecmdr_core::{valid_resource_name, AppError, KResult};
use serde_json::{json, Value};

// docker.io/library/busybox:stable multi-platform index (linux/amd64, linux/arm64).
const BUSYBOX: &str = "docker.io/library/busybox@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662";
const NONCE: &str = "kubecmdr.io/nonce";
const CONTAINER: &str = "browser";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HelperImage(String);

impl Default for HelperImage {
    fn default() -> Self {
        Self(BUSYBOX.into())
    }
}

impl HelperImage {
    pub fn parse(raw: &str) -> KResult<Self> {
        let invalid = || {
            AppError::new(
                "volumeImage",
                "configureVolume",
                "Expected repository@sha256 followed by a colon and 64 hex digits.",
                false,
            )
        };
        let (repo, hash) = raw.split_once("@sha256:").ok_or_else(invalid)?;
        if hash.len() != 64
            || !hash.bytes().all(|b| b.is_ascii_hexdigit())
            || repo.len() > 255
            || !repository(repo)
        {
            return Err(invalid());
        }
        Ok(Self(raw.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

fn repository(repo: &str) -> bool {
    let path = match repo.split_once('/') {
        Some((registry, path)) if registry.contains(['.', ':']) || registry == "localhost" => {
            let host = if let Some((host, port)) = registry.split_once(':') {
                if !port.bytes().all(|b| b.is_ascii_digit())
                    || port.parse::<u16>().unwrap_or(0) == 0
                {
                    return false;
                }
                host
            } else {
                registry
            };
            if !host.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            }) {
                return false;
            }
            path
        }
        _ => repo,
    };
    path.split('/').all(|component| {
        let mut rest = component;
        loop {
            let tail =
                rest.trim_start_matches(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit());
            if tail == rest {
                return false;
            }
            if tail.is_empty() {
                return true;
            }
            rest = if tail.starts_with('-') {
                tail.trim_start_matches('-')
            } else if let Some(next) = tail
                .strip_prefix("__")
                .or_else(|| tail.strip_prefix(['.', '_']))
            {
                next
            } else {
                return false;
            };
        }
    })
}

// /proc/uptime is independent of wall-clock changes. A stalled helper must
// check expiry before accepting a marker that might have been sitting there.
const WATCHDOG: &str = r#"set -eu
trap 'exit 0' TERM
read -r up idle < /proc/uptime
last=${up%%.*}
while :; do
    /bin/busybox sleep 1
    read -r up idle < /proc/uptime
    now=${up%%.*}
    [ "$((now - last))" -lt 45 ] || exit 0
    if [ -f /run/browser/alive ]; then
        /bin/busybox rm /run/browser/alive
        last=$now
    fi
done"#;

pub(super) fn manifest(p: &Placement, image: &HelperImage, name: &str, nonce: &str) -> Value {
    let mut spec = json!({
        "restartPolicy":"Never","terminationGracePeriodSeconds":5,"nodeSelector":{"kubernetes.io/os":"linux"},
        "priorityClassName":"kubecmdr-volume-browser","preemptionPolicy":"Never",
        "automountServiceAccountToken":false,"enableServiceLinks":false,
        "securityContext":{"runAsUser":65532,"runAsGroup":65532,"runAsNonRoot":true,"seccompProfile":{"type":"RuntimeDefault"}},
        "containers":[{
            "name":CONTAINER,"image":image.as_str(),"imagePullPolicy":"IfNotPresent",
            "command":["/bin/busybox","sh","-c",WATCHDOG],
            "securityContext":{"allowPrivilegeEscalation":false,"readOnlyRootFilesystem":true,"capabilities":{"drop":["ALL"]}},
            "resources":{"requests":{"cpu":"10m","memory":"16Mi"},"limits":{"cpu":"100m","memory":"64Mi"}},
            "volumeMounts":[{"name":"data","mountPath":"/volume","readOnly":true,"recursiveReadOnly":"Enabled"},
                            {"name":"heartbeat","mountPath":"/run/browser"}]
        }],
        "volumes":[{"name":"data","persistentVolumeClaim":{"claimName":p.claim,"readOnly":true}},
                   {"name":"heartbeat","emptyDir":{"medium":"Memory","sizeLimit":"1Mi"}}]
    });
    if let Some(node) = p.node() {
        spec["affinity"] = json!({"nodeAffinity":{"requiredDuringSchedulingIgnoredDuringExecution":{
            "nodeSelectorTerms":[{"matchFields":[{"key":"metadata.name","operator":"In","values":[node]}]}]
        }}});
    }
    json!({
        "apiVersion":"batch/v1","kind":"Job",
        "metadata":{"namespace":p.namespace,"name":name,"annotations":{(NONCE):nonce}},
        "spec":{"completions":1,"parallelism":1,"backoffLimit":0,"podReplacementPolicy":"Failed",
                "activeDeadlineSeconds":1800,
                "ttlSecondsAfterFinished":60,"template":{"metadata":{"annotations":{(NONCE):nonce}},"spec":spec}}
    })
}

fn denied() -> AppError {
    AppError::new("volumeHelper","verifyVolume","Cannot verify the original read-only helper. Check admission settings, ownership and recursive read-only mount support.",false)
}

fn identity(field: &Value) -> KResult<&str> {
    field
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(denied)
}

fn default_toleration(t: &Value) -> bool {
    if t == &json!({"key":"node.kubernetes.io/memory-pressure","operator":"Exists","effect":"NoSchedule"})
    {
        return true;
    }
    matches!(
        t["key"].as_str(),
        Some("node.kubernetes.io/not-ready" | "node.kubernetes.io/unreachable")
    ) && t["effect"] == "NoExecute"
        && t["operator"] == "Exists"
        && t["tolerationSeconds"].as_u64().is_some_and(|s| s <= 300)
}

// Compare the entire Pod spec after stripping only known Kubernetes defaults.
// Unknown fields may introduce new credentials or ways of running code.
fn check_template(actual: &Value, expected: &Value, scheduled: bool) -> KResult<()> {
    let annotations = &actual["metadata"]["annotations"];
    if annotations[NONCE] != expected["metadata"]["annotations"][NONCE]
        || annotations
            .as_object()
            .ok_or_else(denied)?
            .keys()
            .any(|key| key.contains("seccomp.") || key.contains("apparmor."))
    {
        return Err(denied());
    }
    let mut spec = actual["spec"].clone();
    let fields = spec.as_object_mut().ok_or_else(denied)?;
    if scheduled {
        // Priority admission resolves the named class when the controller creates the Pod.
        if fields.remove("priority") != Some(json!(-1)) {
            return Err(denied());
        }
        let node = fields.remove("nodeName").ok_or_else(denied)?;
        let required = expected["spec"]["affinity"]["nodeAffinity"]
            ["requiredDuringSchedulingIgnoredDuringExecution"]["nodeSelectorTerms"][0]
            ["matchFields"][0]["values"][0]
            .as_str();
        if !valid_resource_name(identity(&node)?) || required.is_some_and(|name| name != node) {
            return Err(denied());
        }
        if let Some(ts) = fields.remove("tolerations") {
            if !ts
                .as_array()
                .ok_or_else(denied)?
                .iter()
                .all(default_toleration)
            {
                return Err(denied());
            }
        }
    }
    for (key, value) in [
        ("schedulerName", json!("default-scheduler")),
        ("dnsPolicy", json!("ClusterFirst")),
        ("serviceAccountName", json!("default")),
        ("serviceAccount", json!("default")),
    ] {
        if fields.get(key) == Some(&value) {
            fields.remove(key);
        }
    }
    let c = spec
        .pointer_mut("/containers/0")
        .and_then(Value::as_object_mut)
        .ok_or_else(denied)?;
    for (key, default) in [
        ("terminationMessagePath", "/dev/termination-log"),
        ("terminationMessagePolicy", "File"),
    ] {
        if c.get(key).and_then(Value::as_str) == Some(default) {
            c.remove(key);
        }
    }
    if spec != expected["spec"] {
        return Err(denied());
    }
    Ok(())
}

pub(super) fn verify_job(job: &Value, expected: &Value) -> KResult<String> {
    let m = &job["metadata"];
    let e = &expected["metadata"];
    let s = &job["spec"];
    if job["kind"] != "Job"
        || job["apiVersion"] != "batch/v1"
        || m["namespace"] != e["namespace"]
        || m["name"] != e["name"]
        || m["annotations"][NONCE] != e["annotations"][NONCE]
        || !m["deletionTimestamp"].is_null()
        || !m["ownerReferences"].is_null()
        || [
            "parallelism",
            "completions",
            "activeDeadlineSeconds",
            "ttlSecondsAfterFinished",
            "backoffLimit",
            "podReplacementPolicy",
        ]
        .iter()
        .any(|k| s[*k] != expected["spec"][*k])
        || s["manualSelector"] == true
        || s["suspend"] == true
        || (!s["completionMode"].is_null() && s["completionMode"] != "NonIndexed")
        || !s["podFailurePolicy"].is_null()
        || !s["managedBy"].is_null()
        || !job["status"]["completionTime"].is_null()
    {
        return Err(denied());
    }
    check_template(&s["template"], &expected["spec"]["template"], false)?;
    Ok(identity(&m["uid"])?.to_owned())
}

#[derive(Clone, Debug)]
pub struct HelperTarget {
    pub(super) reads: std::sync::Arc<tokio::sync::Semaphore>,
    namespace: String,
    job: String,
    job_uid: String,
    pod: String,
    pod_uid: String,
    container: String,
    container_id: String,
    template: Value,
}

impl PartialEq for HelperTarget {
    fn eq(&self, other: &Self) -> bool {
        self.namespace == other.namespace
            && self.job == other.job
            && self.job_uid == other.job_uid
            && self.pod == other.pod
            && self.pod_uid == other.pod_uid
            && self.container == other.container
            && self.container_id == other.container_id
            && self.template == other.template
    }
}
impl Eq for HelperTarget {}

impl HelperTarget {
    pub(super) fn namespace(&self) -> &str {
        &self.namespace
    }
    pub(super) fn job(&self) -> &str {
        &self.job
    }
    pub(super) fn job_uid(&self) -> &str {
        &self.job_uid
    }
    pub(super) fn pod(&self) -> &str {
        &self.pod
    }
    pub(super) fn pod_uid(&self) -> &str {
        &self.pod_uid
    }
    pub(super) fn container(&self) -> &str {
        &self.container
    }

    pub(super) fn check_pod(&self, pod: &Value) -> KResult<()> {
        let m = &pod["metadata"];
        let [owner] = m["ownerReferences"]
            .as_array()
            .ok_or_else(denied)?
            .as_slice()
        else {
            return Err(denied());
        };
        if m["namespace"] != self.namespace
            || m["uid"] != self.pod_uid
            || m["name"] != self.pod
            || !m["deletionTimestamp"].is_null()
            || owner["kind"] != "Job"
            || owner["apiVersion"] != "batch/v1"
            || owner["controller"] != true
            || owner["name"] != self.job
            || owner["uid"] != self.job_uid
        {
            return Err(denied());
        }
        check_template(pod, &self.template, true)?;
        let [status] = pod["status"]["containerStatuses"]
            .as_array()
            .ok_or_else(denied)?
            .as_slice()
        else {
            return Err(denied());
        };
        if pod["status"]["phase"] != "Running"
            || status["name"] != self.container
            || status["ready"] != true
            || !status["state"]["running"].is_object()
            || status["restartCount"] != 0
            || status["containerID"] != self.container_id
            || !status["volumeMounts"]
                .as_array()
                .ok_or_else(denied)?
                .iter()
                .any(|m| {
                    m["name"] == "data"
                        && m["mountPath"] == "/volume"
                        && m["readOnly"] == true
                        && m["recursiveReadOnly"] == "Enabled"
                })
        {
            return Err(denied());
        }
        Ok(())
    }
}

pub(super) fn verify(job: &Value, pod: &Value, expected: &Value) -> KResult<HelperTarget> {
    let job_uid = verify_job(job, expected)?;
    let m = &pod["metadata"];
    let name = identity(&m["name"])?;
    if !valid_resource_name(name) {
        return Err(denied());
    }
    let target = HelperTarget {
        reads: std::sync::Arc::new(tokio::sync::Semaphore::new(2)),
        namespace: identity(&expected["metadata"]["namespace"])?.into(),
        job: identity(&expected["metadata"]["name"])?.into(),
        job_uid,
        pod: name.into(),
        pod_uid: identity(&m["uid"])?.into(),
        container: CONTAINER.into(),
        container_id: identity(&pod["status"]["containerStatuses"][0]["containerID"])?.into(),
        template: expected["spec"]["template"].clone(),
    };
    target.check_pod(pod)?;
    Ok(target)
}
#[cfg(test)]
pub(super) mod volume_job {
    use super::*;
    use crate::volume::placement::{Placement, Policy};
    use serde_json::{json, Value};

    fn request(policy: Policy) -> Value {
        let p = Placement {
            namespace: "orders".into(),
            claim: "data".into(),
            pv: "pv".into(),
            claim_uid: "claim-id".into(),
            pv_uid: "pv-id".into(),
            policy,
            modes: Default::default(),
            consumer_names: Default::default(),
        };
        manifest(&p, &HelperImage::default(), "browse-abc", "unique")
    }

    #[test]
    fn only_digest_references() {
        let hash = "a".repeat(64);
        assert!(HelperImage::parse("busybox:latest").is_err());
        for repo in [
            "a:1",
            "registry:0/b",
            "registry:bad/b",
            "a//b",
            "/a",
            "aa@b",
            "https://r/b",
            "a b",
            "a/../b",
            "a/b:tag",
            "a/_.x",
        ] {
            assert!(
                HelperImage::parse(&format!("{repo}@sha256:{hash}")).is_err(),
                "{repo}"
            );
        }
        for digest in ["0".into(), "f".repeat(65), "g".repeat(64)] {
            assert!(HelperImage::parse(&format!("foo@sha256:{digest}")).is_err());
        }
        for repo in ["busybox", "registry.example:5000/team/busy-box_1.2"] {
            let raw = format!("{repo}@sha256:{hash}");
            assert_eq!(HelperImage::parse(&raw).unwrap().as_str(), raw);
        }
    }

    #[test]
    fn constrained_manifest() {
        let j = request(Policy::Shared);
        let s = &j["spec"];
        assert_eq!(s["activeDeadlineSeconds"], 1800);
        assert_eq!(s["ttlSecondsAfterFinished"], 60);
        assert_eq!(s["completions"], 1);
        assert_eq!(s["parallelism"], 1);
        assert_eq!(s["backoffLimit"], 0);
        let p = &s["template"]["spec"];
        assert_eq!(p["nodeSelector"]["kubernetes.io/os"], "linux");
        assert_eq!(p["restartPolicy"], "Never");
        assert_eq!(p["preemptionPolicy"], "Never");
        assert_eq!(p["automountServiceAccountToken"], false);
        for key in [
            "affinity",
            "nodeName",
            "tolerations",
            "hostNetwork",
            "hostPID",
            "hostIPC",
        ] {
            assert!(p[key].is_null());
        }
        assert_eq!(
            p["securityContext"],
            json!({"runAsUser":65532,"runAsGroup":65532,"runAsNonRoot":true,"seccompProfile":{"type":"RuntimeDefault"}})
        );
        assert_eq!(
            p["volumes"],
            json!([{"name":"data","persistentVolumeClaim":{"claimName":"data","readOnly":true}},{"name":"heartbeat","emptyDir":{"medium":"Memory","sizeLimit":"1Mi"}}])
        );
        let c = &p["containers"][0];
        assert_eq!(
            c["securityContext"],
            json!({"allowPrivilegeEscalation":false,"readOnlyRootFilesystem":true,"capabilities":{"drop":["ALL"]}})
        );
        assert_eq!(
            c["volumeMounts"],
            json!([{"name":"data","mountPath":"/volume","readOnly":true,"recursiveReadOnly":"Enabled"},{"name":"heartbeat","mountPath":"/run/browser"}])
        );
        assert_eq!(
            c["resources"],
            json!({"requests":{"cpu":"10m","memory":"16Mi"},"limits":{"cpu":"100m","memory":"64Mi"}})
        );
        assert_eq!(c["image"],"docker.io/library/busybox@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662");
    }

    pub(in crate::volume) fn admitted() -> (Value, Value, Value) {
        let e = request(Policy::SameNode {
            name: "worker".into(),
            consumers: Default::default(),
        });
        let mut j = e.clone();
        j["metadata"]["uid"] = json!("job-id");
        let mut p = j["spec"]["template"].clone();
        p["metadata"]["name"] = json!("browse-abc-x");
        p["metadata"]["namespace"] = json!("orders");
        p["metadata"]["uid"] = json!("pod-id");
        p["metadata"]["ownerReferences"] = json!([{"apiVersion":"batch/v1","kind":"Job","name":"browse-abc","controller":true,"uid":"job-id"}]);
        p["spec"]["nodeName"] = json!("worker");
        p["spec"]["priority"] = json!(-1);
        p["spec"]["serviceAccountName"] = json!("default");
        p["spec"]["tolerations"] = json!([{"key":"node.kubernetes.io/not-ready","operator":"Exists","effect":"NoExecute","tolerationSeconds":300},
            {"key":"node.kubernetes.io/memory-pressure","operator":"Exists","effect":"NoSchedule"}]);
        p["status"] = json!({"phase":"Running","containerStatuses":[{"name":"browser","ready":true,"restartCount":0,"containerID":"containerd://abc","state":{"running":{}},"volumeMounts":[{"name":"data","mountPath":"/volume","readOnly":true,"recursiveReadOnly":"Enabled"}]}]});
        (j, p, e)
    }

    #[test]
    fn short_termination_grace_required_on_job_and_pod() {
        let (j, p, e) = admitted();
        assert_eq!(
            e["spec"]["template"]["spec"]["terminationGracePeriodSeconds"],
            5
        );
        assert!(p["spec"]["containers"][0]["command"][3]
            .as_str()
            .unwrap()
            .contains("trap 'exit 0' TERM"));
        verify(&j, &p, &e).unwrap();
        for grace in [None, Some(0), Some(30)] {
            let change = |spec: &mut Value| {
                spec.as_object_mut()
                    .unwrap()
                    .remove("terminationGracePeriodSeconds");
                if let Some(seconds) = grace {
                    spec["terminationGracePeriodSeconds"] = json!(seconds);
                }
            };
            let mut mutated = j.clone();
            change(&mut mutated["spec"]["template"]["spec"]);
            assert!(verify(&mutated, &p, &e).is_err());
            let mut mutated = p.clone();
            change(&mut mutated["spec"]);
            assert!(verify(&j, &mutated, &e).is_err());
        }
    }

    #[test]
    fn requires_nonpreempting_priority_class() {
        let (j, p, e) = admitted();
        let spec = &e["spec"]["template"]["spec"];
        assert_eq!(spec["priorityClassName"], "kubecmdr-volume-browser");
        assert!(spec["priority"].is_null());
        verify(&j, &p, &e).unwrap();
        for (key, value) in [
            ("priority", json!(0)),
            ("priority", Value::Null),
            ("priorityClassName", json!("different")),
            ("preemptionPolicy", json!("PreemptLowerPriority")),
        ] {
            let mut changed = p.clone();
            changed["spec"][key] = value;
            assert!(verify(&j, &changed, &e).is_err(), "{key}");
        }
    }

    #[test]
    fn prevents_replacement_during_termination() {
        let (mut j, _, e) = admitted();
        assert_eq!(e["spec"]["podReplacementPolicy"], "Failed");
        j["spec"]
            .as_object_mut()
            .unwrap()
            .remove("podReplacementPolicy");
        assert!(verify_job(&j, &e).is_err());
        j["spec"]["podReplacementPolicy"] = json!("TerminatingOrFailed");
        assert!(verify_job(&j, &e).is_err());
    }

    #[test]
    fn permits_only_the_default_memory_pressure_toleration() {
        let (j, p, e) = admitted();
        verify(&j, &p, &e).unwrap();
        for (key, value) in [
            ("key", json!("node.kubernetes.io/unschedulable")),
            ("effect", json!("NoExecute")),
            ("operator", json!("Equal")),
            ("tolerationSeconds", json!(10)),
        ] {
            let mut changed = p.clone();
            changed["spec"]["tolerations"][1][key] = value;
            assert!(verify(&j, &changed, &e).is_err(), "{key}");
        }
        let mut changed = j.clone();
        changed["spec"]["template"]["spec"]["tolerations"] = json!([p["spec"]["tolerations"][1]]);
        assert!(verify_job(&changed, &e).is_err());
    }

    #[test]
    fn checks_admitted_job() {
        let (j, p, e) = admitted();
        assert_eq!(e.pointer("/spec/template/spec/affinity/nodeAffinity/requiredDuringSchedulingIgnoredDuringExecution/nodeSelectorTerms/0/matchFields/0").unwrap(), &json!({"key":"metadata.name","operator":"In","values":["worker"]}));
        assert!(e["spec"]["template"]["spec"]["nodeName"].is_null());
        verify(&j, &p, &e).unwrap();
        for path in [
            "/metadata/annotations",
            "/spec/template/spec/containers/0/command",
            "/spec/template/spec/affinity",
            "/spec/template/spec/volumes/0/persistentVolumeClaim/readOnly",
            "/spec/backoffLimit",
        ] {
            let mut altered = j.clone();
            *altered.pointer_mut(path).unwrap() = Value::Null;
            assert!(verify(&altered, &p, &e).is_err(), "{path}");
        }
    }

    #[test]
    fn rejects_injection_and_wrong_owner() {
        let (j, p, e) = admitted();
        for (path, key, value) in [
            ("/metadata/ownerReferences/0", "uid", json!("foreign")),
            ("/metadata/ownerReferences/0", "controller", json!(false)),
            ("/spec", "nodeName", json!("other")),
            ("/spec", "tolerations", json!([{"operator":"Exists"}])),
            ("/spec", "initContainers", json!([{"name":"init"}])),
            ("/spec", "ephemeralContainers", json!([{"name":"debug"}])),
            ("/spec", "hostPID", json!(true)),
            ("/spec", "automountServiceAccountToken", json!(true)),
            ("/spec/securityContext", "fsGroup", json!(1)),
            ("/spec/volumes/0", "hostPath", json!({"path":"/"})),
            (
                "/spec/volumes/0",
                "projected",
                json!({"sources":[{"serviceAccountToken":{"path":"token"}}]}),
            ),
            (
                "/spec/containers/0",
                "env",
                json!([{"name":"ENV","value":"bad"}]),
            ),
            ("/spec/containers/0", "args", json!(["bad"])),
            (
                "/spec/containers/0/volumeMounts/0",
                "readOnly",
                json!(false),
            ),
            (
                "/status/containerStatuses/0/volumeMounts/0",
                "recursiveReadOnly",
                Value::Null,
            ),
            ("/status/containerStatuses/0", "restartCount", json!(1)),
        ] {
            let mut altered = p.clone();
            altered.pointer_mut(path).unwrap()[key] = value;
            assert!(verify(&j, &altered, &e).is_err(), "{key}");
        }
        for path in [
            "/spec/containers",
            "/spec/containers/0/volumeMounts",
            "/spec/volumes",
        ] {
            let mut altered = p.clone();
            altered
                .pointer_mut(path)
                .unwrap()
                .as_array_mut()
                .unwrap()
                .push(json!({"name":"extra"}));
            assert!(verify(&j, &altered, &e).is_err(), "{path}");
        }
    }

    #[test]
    fn rejects_replacement_after_readiness() {
        let (j, p, e) = admitted();
        let target = verify(&j, &p, &e).unwrap();
        target.check_pod(&p).unwrap();
        for path in [
            "/metadata/uid",
            "/status/containerStatuses/0/containerID",
            "/metadata/name",
        ] {
            let mut altered = p.clone();
            *altered.pointer_mut(path).unwrap() = json!("changed");
            assert!(target.check_pod(&altered).is_err(), "{path}");
        }
    }
}
