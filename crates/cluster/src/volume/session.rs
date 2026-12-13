mod retained;
use super::{
    job::{self, HelperImage, HelperTarget},
    placement::{self, Placement},
    read::ReadOp,
};
use crate::{
    client::{failure, invalid},
    policy::{
        denied,
        VolumeRequest::*,
        VolumeResource::{self, *},
    },
    Cluster,
};
use futures_util::{
    future::{try_join_all, BoxFuture, Shared},
    FutureExt, TryStreamExt,
};
use http_body_util::BodyExt;
use kube_client::client::Body;
use kubecmdr_core::{AppError, FileResult, KResult, ObjectRef};
use retained::Recovery;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tokio::{
    sync::{mpsc, oneshot, watch},
    time::{sleep, timeout, Duration, Instant},
};
use tokio_util::{
    codec::{FramedRead, LinesCodec},
    io::StreamReader,
    sync::CancellationToken,
};

fn error(message: &str) -> AppError {
    AppError::new("volumeSession", "browseVolume", message, false)
}
fn missing(message: &'static str) -> impl FnOnce(AppError) -> AppError {
    move |e| {
        if e.code == "notFound" {
            error(message)
        } else {
            e
        }
    }
}
fn changed() -> AppError {
    error("Volume binding, consumer placement or helper identity changed.")
}
fn closed() -> AppError {
    error("Volume session is not ready or has ended.")
}
fn field(value: &Value) -> KResult<&str> {
    value.as_str().filter(|s| !s.is_empty()).ok_or_else(invalid)
}
fn rv(object: &Value) -> KResult<&str> {
    field(&object["metadata"]["resourceVersion"])
}
fn uid(object: &Value) -> KResult<&str> {
    field(&object["metadata"]["uid"])
}
const fn seconds(n: u64) -> Duration {
    Duration::from_secs(n)
}

#[derive(Debug, Clone)]
pub struct Inspection {
    pub placement: Placement,
    pub object: ObjectRef,
    pub can_extend: bool,
    node_uid: Option<String>,
    recovery: Option<Recovery>,
}
impl Inspection {
    pub fn temporary_claim(&self) -> bool {
        self.recovery.is_some()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Cleanup {
    Released,
    Pending { namespace: String, name: String },
}

#[derive(Debug, Clone)]
pub struct VolumeStatus {
    pub phase: String,
    pub remaining: u64,
    pub reason: Option<String>,
    pub cleanup: Option<Cleanup>,
}

type Extension = oneshot::Sender<KResult<u64>>;

pub struct VolumeSession {
    cluster: Cluster,
    cancel: CancellationToken,
    revoked: CancellationToken,
    status: watch::Receiver<VolumeStatus>,
    access: watch::Receiver<Option<HelperTarget>>,
    extend: mpsc::Sender<Extension>,
    pending: Cleanup,
}

impl Drop for VolumeSession {
    fn drop(&mut self) {
        self.cancel.cancel()
    }
}
impl VolumeSession {
    pub fn status(&self) -> watch::Receiver<VolumeStatus> {
        self.status.clone()
    }
    pub async fn read(&self, op: ReadOp, path: &str) -> KResult<FileResult> {
        let target = self.access.borrow().clone().ok_or_else(closed)?;
        let result = self
            .cluster
            .volume_read(&target, op, path, self.cancel.child_token())
            .await;
        // A per-exec GET can detect replacement before the watch catches up.
        // Ordinary path/permission errors inside BusyBox remain local to the read.
        if result.as_ref().is_err_and(|e| {
            matches!(
                e.code.as_str(),
                "volumeHelper"
                    | "notFound"
                    | "invalidResponse"
                    | "forbidden"
                    | "unauthorized"
                    | "filesExecDenied"
                    | "network"
                    | "unavailable"
            )
        }) {
            self.revoked.cancel();
            self.cancel.cancel();
        }
        result
    }
    pub async fn extend(&self) -> KResult<u64> {
        if self.access.borrow().is_none() {
            return Err(closed());
        }
        let (tx, rx) = oneshot::channel();
        self.extend.try_send(tx).map_err(|_| closed())?;
        rx.await.map_err(|_| closed())?
    }
    pub async fn close(&self) -> Cleanup {
        self.cancel.cancel();
        let mut status = self.status();
        loop {
            if let Some(result) = status.borrow_and_update().cleanup.clone() {
                return result;
            }
            if status.changed().await.is_err() {
                return self.pending.clone();
            }
        }
    }
}

struct Snapshot {
    pv: Value,
    claim: Value,
    pods: Arc<Value>,
    node: Option<Value>,
}
impl Snapshot {
    fn pods(&self) -> KResult<&[Value]> {
        if self.pods["metadata"]["continue"]
            .as_str()
            .is_some_and(|s| !s.is_empty())
        {
            return Err(invalid());
        }
        self.pods["items"]
            .as_array()
            .map(Vec::as_slice)
            .ok_or_else(invalid)
    }
    fn assess(&self, helper: Option<&str>) -> KResult<Placement> {
        placement::assess(
            &self.pv,
            &self.claim,
            self.pods()?,
            self.node.as_ref(),
            helper,
        )
    }
    fn check(&self, checked: &Inspection, helper: Option<&str>) -> KResult<()> {
        if let Some(recovery) = &checked.recovery {
            recovery.verify_binding(&checked.placement, &self.pv, &self.claim)?;
        }
        let current = self.assess(helper)?;
        if self.node.as_ref().map(uid).transpose()? != checked.node_uid.as_deref()
            || (checked.temporary_claim() && !current.consumer_names.is_empty())
            || !placement::compatible(&checked.placement, &current)
        {
            return Err(changed());
        }
        Ok(())
    }
}

impl Cluster {
    pub async fn inspect_volume(&self, object: &ObjectRef) -> KResult<Inspection> {
        self.inspect_volume_authorized(object, None, |_, _| Ok(()))
            .await
    }

    /// Check the exact namespace used for each namespaced lookup. A PV can
    /// retain its UID across a rebind, so authorizing a separate GET is unsafe.
    pub async fn inspect_volume_authorized(
        &self,
        object: &ObjectRef,
        recovery_namespace: Option<&str>,
        authorize: impl Fn(&str, bool) -> KResult<()>,
    ) -> KResult<Inspection> {
        let kind = self.selected(object)?;
        if !kind.group.is_empty() || kind.version != "v1" {
            return Err(denied());
        }
        let (pv, claim) = match (kind.plural.as_str(), kind.kind.as_str(), kind.namespaced) {
            ("persistentvolumes", "PersistentVolume", false) => {
                let pv = self.get(&kind, object).await.map_err(missing(
                    "The selected volume is missing or was replaced. Refresh the volume list.",
                ))?;
                if pv["status"]["phase"] == "Released" {
                    let (mut placement, mut recovery) = Recovery::plan(&pv)?;
                    if let Some(target) = recovery_namespace {
                        if !kubecmdr_core::valid_resource_name(target)
                            || target.contains('.')
                            || target.len() > 63
                            || target == placement.namespace
                        {
                            return Err(error("Enter a different, valid namespace name."));
                        }
                        placement.namespace = target.to_owned();
                    }
                    authorize(&placement.namespace, true)?;
                    self.check_released(&placement, &mut recovery).await?;
                    return Ok(Inspection {
                        can_extend: self.volume_permissions(&placement, true).await?,
                        placement,
                        object: object.clone(),
                        node_uid: None,
                        recovery: Some(recovery),
                    });
                }
                if recovery_namespace.is_some() {
                    return Err(changed());
                }
                placement::require_bound(&pv)?;
                let reference = &pv["spec"]["claimRef"];
                let namespace = field(&reference["namespace"])?;
                authorize(namespace, false)?;
                let claim = self
                    .volume_json(Get(Claim(namespace, field(&reference["name"])?)))
                    .await.map_err(missing(
                        "The referenced claim was not found. Refresh the volume list and check the binding.",
                    ))?;
                placement::require_bound(&claim)?;
                (pv, claim)
            }
            ("persistentvolumeclaims", "PersistentVolumeClaim", true) => {
                if recovery_namespace.is_some() {
                    return Err(denied());
                }
                authorize(object.namespace.as_deref().ok_or_else(denied)?, false)?;
                let claim = self.get(&kind, object).await.map_err(missing(
                    "The selected claim is missing or was replaced. Refresh the claim list.",
                ))?;
                placement::require_bound(&claim)?;
                let pv = self
                    .volume_json(Get(Pv(field(&claim["spec"]["volumeName"])?)))
                    .await.map_err(missing(
                        "The referenced volume was not found. Refresh the claim list and check the binding.",
                    ))?;
                placement::require_bound(&pv)?;
                (pv, claim)
            }
            _ => return Err(denied()),
        };
        if !claim["metadata"]["annotations"][retained::MARKER].is_null() {
            return Err(error("This temporary claim belongs to a volume browser session. Check the original session and its cleanup status."));
        }
        let namespace = field(&claim["metadata"]["namespace"])?;
        authorize(namespace, false)?;
        let pods = self.volume_json(Get(Pods(namespace))).await?;
        let mut snapshot = Snapshot {
            pv,
            claim,
            pods: Arc::new(pods),
            node: None,
        };
        if let Some(name) =
            placement::required_node(&snapshot.pv, &snapshot.claim, snapshot.pods()?, None)?
        {
            snapshot.node = Some(self.volume_json(Get(Node(&name))).await?);
        }
        let placement = snapshot.assess(None)?;
        self.check_browser_priority().await?;
        let can_extend = self.volume_permissions(&placement, false).await?;
        Ok(Inspection {
            placement,
            object: object.clone(),
            can_extend,
            recovery: None,
            node_uid: snapshot
                .node
                .as_ref()
                .map(uid)
                .transpose()?
                .map(String::from),
        })
    }

    async fn check_browser_priority(&self) -> KResult<()> {
        let priority = self.volume_json(BrowserPriority).await.map_err(|e| match e.code.as_str() {
            "notFound" => AppError::new("volumePriorityMissing", "browseVolume", "The kubecmdr-volume-browser PriorityClass is missing.", false),
            "forbidden" => error("Missing permission to get the kubecmdr-volume-browser PriorityClass. Ask the cluster operator for read access."),
            _ => e,
        })?;
        // Kubernetes omits globalDefault when false.
        if priority["value"] != -1
            || priority["preemptionPolicy"] != "Never"
            || priority.get("globalDefault").is_some_and(|v| v != false)
            || !priority["metadata"]["deletionTimestamp"].is_null()
        {
            return Err(error("The kubecmdr-volume-browser PriorityClass must be active with value -1, globalDefault false and preemptionPolicy Never. Ask the cluster operator to check it."));
        }
        Ok(())
    }

    pub async fn can_create_browser_priority(&self) -> KResult<bool> {
        self.volume_allowed(json!({"group":"scheduling.k8s.io","version":"v1","resource":"priorityclasses","verb":"create"})).await
    }

    // Only called after explicit local confirmation. A competing creator
    // may win the race. Never patch an existing cluster-wide class.
    pub async fn create_browser_priority(&self) -> KResult<()> {
        match self.volume_json(CreateBrowserPriority).await {
            Err(e) if e.code == "volumeConflict" => (),
            Err(e) => return Err(e),
            Ok(_) => (),
        }
        self.check_browser_priority().await
    }

    async fn volume_allowed(&self, attr: Value) -> KResult<bool> {
        let response = self.volume_json(Review(attr)).await?;
        let status = &response["status"];
        Ok(status["allowed"] == true
            && status["denied"] != true
            && status["evaluationError"].as_str().unwrap_or("").is_empty())
    }

    async fn volume_permissions(&self, p: &Placement, recover: bool) -> KResult<bool> {
        let mut checks = vec![
            (
                "persistentvolumes",
                None,
                Some(p.pv.as_str()),
                vec!["get", "watch"],
            ),
            (
                "persistentvolumeclaims",
                Some(&p.namespace),
                Some(p.claim.as_str()),
                vec!["get", "watch"],
            ),
            (
                "pods",
                Some(&p.namespace),
                None,
                vec!["list", "get", "watch"],
            ),
            (
                "jobs",
                Some(&p.namespace),
                None,
                vec!["get", "watch", "create", "delete", "patch"],
            ),
            ("pods/exec", Some(&p.namespace), None, vec!["get", "create"]),
        ];
        if let Some(node) = p.node() {
            checks.push(("nodes", None, Some(node), vec!["get", "watch"]))
        }
        if recover {
            checks.push((
                "persistentvolumes",
                None,
                Some(p.pv.as_str()),
                vec!["patch"],
            ));
            checks.push((
                "persistentvolumeclaims",
                Some(&p.namespace),
                None,
                vec!["create", "delete"],
            ));
        }
        let mut extend = false;
        for (resource, ns, name, verbs) in checks {
            for verb in verbs {
                let mut attr = json!({"group":if resource=="jobs"{"batch"}else{""},"version":"v1","resource":resource,"verb":verb});
                if let Some(ns) = ns {
                    attr["namespace"] = json!(ns)
                }
                if let Some(name) = name {
                    attr["name"] = json!(name)
                }
                if resource == "pods/exec" {
                    attr["resource"] = json!("pods");
                    attr["subresource"] = json!("exec")
                }
                let allowed = self.volume_allowed(attr).await?;
                if resource == "jobs" && verb == "patch" {
                    extend = allowed
                } else if !allowed {
                    return Err(error(&format!(
                        "Missing Kubernetes permission to {verb} {resource}."
                    )));
                }
            }
        }
        Ok(extend)
    }

    async fn volume_snapshot(&self, p: &Placement) -> KResult<Snapshot> {
        let (pv, claim, pods, node) = tokio::try_join!(
            self.volume_json(Get(Pv(&p.pv))),
            self.volume_json(Get(Claim(&p.namespace, &p.claim))),
            self.volume_json(Get(Pods(&p.namespace))),
            async {
                match p.node() {
                    Some(name) => self.volume_json(Get(Node(name))).await.map(Some),
                    None => Ok(None),
                }
            }
        )?;
        Ok(Snapshot {
            pv,
            claim,
            pods: Arc::new(pods),
            node,
        })
    }

    pub async fn start_volume(
        &self,
        checked: Inspection,
        image: HelperImage,
        cancel: CancellationToken,
    ) -> KResult<VolumeSession> {
        self.selected(&checked.object)?;
        if cancel.is_cancelled() || self.target.child_token().is_cancelled() {
            return Err(closed());
        }
        let name = if checked.temporary_claim() {
            checked.placement.claim.clone()
        } else {
            format!("kubecmdr-volume-{:032x}", rand::random::<u128>())
        };
        let nonce = format!("{:032x}", rand::random::<u128>());
        let expected = job::manifest(&checked.placement, &image, &name, &nonce);
        let pending = Cleanup::Pending {
            namespace: checked.placement.namespace.clone(),
            name: name.clone(),
        };
        let (status, rx) = watch::channel(VolumeStatus {
            phase: "starting".into(),
            remaining: 1800,
            reason: None,
            cleanup: None,
        });
        let (access, target) = watch::channel(None);
        let (extend, requests) = mpsc::channel(1);
        let cancel = cancel.child_token();
        let revoked = CancellationToken::new();
        let supervisor = Supervisor {
            revoked: revoked.clone(),
            cluster: self.clone(),
            checked,
            expected,
            name,
            status,
            access,
            cancel: cancel.clone(),
            identity: Mutex::default(),
            claim_attempted: false,
        };
        tokio::spawn(supervisor.run(requests, pending.clone()));
        Ok(VolumeSession {
            revoked,
            cluster: self.clone(),
            cancel,
            status: rx,
            access: target,
            extend,
            pending,
        })
    }
}

#[derive(Default)]
struct Identity {
    submission: Option<Shared<BoxFuture<'static, KResult<Value>>>>,
    attempted: bool,
    job: Option<String>,
    pod: Option<String>,
    deadline: u64,
    extending: bool,
}
struct Supervisor {
    cluster: Cluster,
    checked: Inspection,
    expected: Value,
    name: String,
    status: watch::Sender<VolumeStatus>,
    access: watch::Sender<Option<HelperTarget>>,
    cancel: CancellationToken,
    revoked: CancellationToken,
    identity: Mutex<Identity>,
    claim_attempted: bool,
}

impl Supervisor {
    fn phase(&self, phase: &str) {
        self.status.send_modify(|s| s.phase = phase.into())
    }
    fn ns(&self) -> &str {
        &self.checked.placement.namespace
    }
    fn job(&self) -> VolumeResource<'_> {
        Job(self.ns(), &self.name)
    }
    async fn run(mut self, requests: mpsc::Receiver<Extension>, pending: Cleanup) {
        let connection = self.cluster.target.child_token();
        let revoked = self.revoked.clone();
        let cancel = self.cancel.clone();
        let result = tokio::select! {
            biased;
            _=revoked.cancelled()=>Err(error("Lost access to the verified volume helper.")),
            _=cancel.cancelled()=>Ok(()),
            _=connection.cancelled()=>Err(error("Cluster disconnected.")),
            result=self.monitor(requests)=>result,
        };
        self.cancel.cancel();
        self.access.send_replace(None);
        self.status.send_modify(|s| {
            s.phase = "ending".into();
            s.reason = result.err().map(|e| e.message);
        });
        let cleanup = match timeout(seconds(15), self.cleanup()).await {
            Ok(Ok(())) => Cleanup::Released,
            _ => pending,
        };
        self.status.send_modify(|s| {
            s.phase = "ended".into();
            s.cleanup = Some(cleanup)
        });
    }

    async fn monitor(&mut self, requests: mpsc::Receiver<Extension>) -> KResult<()> {
        let startup = Instant::now() + seconds(90);
        if self.checked.temporary_claim() {
            tokio::time::timeout_at(startup, self.bind_temporary())
                .await
                .map_err(|_| error("Timed out waiting for the temporary claim to bind."))??;
        }
        let p = &self.checked.placement;
        let snapshot = self.cluster.volume_snapshot(p).await?;
        snapshot.check(&self.checked, None)?;
        // Only Pods have a collection RV. Start named watches from the
        // most recent state, then GET and validate again before POST.
        let mut streams = vec![
            (Pv(&p.pv), ""),
            (Claim(self.ns(), &p.claim), ""),
            (Pods(self.ns()), rv(&snapshot.pods)?),
            (self.job(), ""),
        ];
        if let Some(name) = p.node() {
            streams.push((Node(name), ""))
        }
        let cluster = &self.cluster;
        let open = try_join_all(streams.into_iter().map(|(resource, version)| async move {
            let body = cluster.volume_send(Watch(resource, version)).await?;
            Ok::<_, AppError>((resource, body))
        }));
        let opened = timeout(seconds(10), open).await.map_err(|_| failure(0))??;
        let watches = try_join_all(
            opened
                .into_iter()
                .map(|(resource, body)| self.watch(resource, body, &snapshot)),
        );
        let work = async {
            let (target, start) = tokio::time::timeout_at(startup, self.create())
                .await
                .map_err(|_| error("Helper did not start in 90 seconds. Check scheduling, image pulls and volume mounts."))??;
            self.access.send_replace(Some(target.clone()));
            self.phase("ready");
            // The extension request may include two slow API calls. Keep
            // the watchdog on its own clock, under the same cancellation,
            // watch and expiry gates as the rest of the session.
            tokio::select! {
                biased;
                result=self.serve(&target, start, requests)=>result,
                result=self.heartbeat(&target)=>result,
            }
        };
        tokio::select! {
            biased;
            result=watches=>{result?;Err(failure(0))},
            result=work=>result
        }
    }

    async fn watch(
        &self,
        resource: VolumeResource<'_>,
        body: Body,
        base: &Snapshot,
    ) -> KResult<()> {
        let reader = StreamReader::new(
            body.into_data_stream()
                .map_err(|_| std::io::Error::other("volume watch interrupted")),
        );
        let mut lines = FramedRead::new(reader, LinesCodec::new_with_max_length(16 * 1024 * 1024));
        let mut snapshot = Snapshot {
            pv: base.pv.clone(),
            claim: base.claim.clone(),
            node: base.node.clone(),
            pods: base.pods.clone(),
        };
        while let Some(line) = lines.try_next().await.map_err(|_| failure(0))? {
            if line.trim().is_empty() {
                continue;
            }
            let mut event: Value = serde_json::from_str(&line).map_err(|_| invalid())?;
            let object = event["object"].take();
            let deleted = match event["type"].as_str() {
                Some("ERROR") => return Err(error("Kubernetes watch failed or expired.")),
                Some("BOOKMARK") => {
                    rv(&object)?;
                    continue;
                }
                Some("ADDED" | "MODIFIED") => false,
                Some("DELETED") => true,
                _ => return Err(invalid()),
            };
            rv(&object)?;
            let id = uid(&object)?;
            if deleted && !matches!(resource, Pods(_)) {
                return Err(changed());
            }
            match resource {
                Job(..) => {
                    self.verify_job(&object, true)?;
                }
                Pods(_) => {
                    if object["metadata"]["namespace"] != self.ns() {
                        return Err(invalid());
                    }
                    if self.identity.lock().unwrap().pod.as_deref() == Some(id)
                        && !self.owned(&object)
                    {
                        return Err(changed());
                    }
                    let pods = Arc::make_mut(&mut snapshot.pods)["items"]
                        .as_array_mut()
                        .ok_or_else(invalid)?;
                    pods.retain(|p| p["metadata"]["uid"] != id);
                    if deleted {
                        if self.owned(&object)
                            || self.identity.lock().unwrap().pod.as_deref() == Some(id)
                        {
                            return Err(changed());
                        }
                    } else {
                        pods.push(object)
                    }
                    self.check_pods(&snapshot, None, None)?;
                }
                _ => {
                    match resource {
                        Pv(_) => snapshot.pv = object,
                        Claim(..) => snapshot.claim = object,
                        Node(_) => snapshot.node = Some(object),
                        _ => unreachable!(),
                    }
                    // Validate individual events against the original consumer
                    // snapshot, independently of the parallel Pod stream.
                    snapshot.check(&self.checked, None)?;
                }
            }
            tokio::task::yield_now().await;
        }
        Err(error("Volume monitoring stream ended."))
    }

    fn verify_job(&self, actual: &Value, watching: bool) -> KResult<String> {
        let deadline = actual["spec"]["activeDeadlineSeconds"]
            .as_u64()
            .ok_or_else(invalid)?;
        let mut state = self.identity.lock().unwrap();
        let current = state.deadline.max(1800);
        if deadline != current && !(watching && state.extending && deadline == current + 1800) {
            return Err(changed());
        }
        let mut expected = self.expected.clone();
        expected["spec"]["activeDeadlineSeconds"] = json!(deadline);
        let id = job::verify_job(actual, &expected)?;
        if state.job.as_ref().is_some_and(|known| known != &id) {
            return Err(changed());
        }
        state.job = Some(id.clone());
        if ["failed", "succeeded"]
            .iter()
            .any(|k| actual["status"][*k].as_u64().unwrap_or(0) > 0)
            || actual["status"]["active"].as_u64().unwrap_or(0) > 1
            || actual["status"]["conditions"]
                .as_array()
                .is_some_and(|conditions| {
                    conditions.iter().any(|c| {
                        c["status"] == "True"
                            && matches!(
                                c["type"].as_str(),
                                Some("Failed" | "Complete" | "FailureTarget")
                            )
                    })
                })
        {
            return Err(error(
                "The helper Job stopped. Check scheduling, admission and mount support.",
            ));
        }
        Ok(id)
    }

    fn owned(&self, pod: &Value) -> bool {
        pod["metadata"]["ownerReferences"]
            .as_array()
            .is_some_and(|owners| {
                owners
                    .iter()
                    .any(|owner| owner["kind"] == "Job" && owner["name"] == self.name)
            })
    }

    fn check_pods(
        &self,
        snapshot: &Snapshot,
        job: Option<&Value>,
        known_before_list: Option<&str>,
    ) -> KResult<Option<HelperTarget>> {
        let mut helpers = snapshot.pods()?.iter().filter(|pod| self.owned(pod));
        let Some(pod) = helpers.next() else {
            if known_before_list.is_some() {
                return Err(changed());
            }
            snapshot.check(&self.checked, None)?;
            return Ok(None);
        };
        if helpers.next().is_some() || !pod["metadata"]["deletionTimestamp"].is_null() {
            return Err(changed());
        }
        let id = uid(pod)?;
        let owner = &pod["metadata"]["ownerReferences"][0];
        let deadline = {
            let mut state = self.identity.lock().unwrap();
            if owner["controller"] != true
                || owner["name"] != self.name
                || owner["apiVersion"] != "batch/v1"
                || state
                    .job
                    .as_ref()
                    .is_some_and(|known| owner["uid"] != *known)
                || state.pod.as_ref().is_some_and(|known| known != id)
            {
                return Err(changed());
            }
            state.pod = Some(id.into());
            state.deadline.max(1800)
        };
        let status = &pod["status"];
        let reason = &status["containerStatuses"][0]["state"]["waiting"]["reason"];
        if matches!(
            status["phase"].as_str(),
            Some("Failed" | "Succeeded" | "Unknown")
        ) || matches!(
            reason.as_str(),
            Some(
                "ErrImagePull"
                    | "ImagePullBackOff"
                    | "CreateContainerConfigError"
                    | "CreateContainerError"
                    | "InvalidImageName"
                    | "FailedMount"
            )
        ) || status["reason"] == "FailedMount"
            || status["conditions"]
                .as_array()
                .is_some_and(|cs| cs.iter().any(|c| c["reason"] == "Unschedulable"))
        {
            return Err(error(
                "Helper failed to start. Check scheduling, image pulls and volume mounts.",
            ));
        }
        if let Some(target) = self.access.borrow().as_ref() {
            target.check_pod(pod)?;
            snapshot.check(&self.checked, Some(target.pod_uid()))?;
            return Ok(Some(target.clone()));
        }
        let mut ready = None;
        if let Some(actual) = job {
            if status["phase"] == "Running" && status["containerStatuses"][0]["ready"] == true {
                let mut expected = self.expected.clone();
                expected["spec"]["activeDeadlineSeconds"] = json!(deadline);
                ready = Some(job::verify(actual, pod, &expected)?);
            } else {
                self.phase(if pod["spec"]["nodeName"].is_string() {
                    "mounting"
                } else {
                    "scheduling"
                })
            }
        }
        // A pending controller Pod may be tracked for startup only. It cannot
        // grant access until both the actual Pod and the Job have been verified.
        snapshot.check(&self.checked, Some(id))?;
        Ok(ready)
    }

    async fn reassess(&self) -> KResult<(Value, Option<HelperTarget>)> {
        // A watch may report the new helper after this list was taken
        // but before its response reaches us. Only infer disappearance
        // for a Pod that was already known when the list started.
        let known = self.identity.lock().unwrap().pod.clone();
        let (job, snapshot) = tokio::try_join!(
            self.cluster.volume_json(Get(self.job())),
            self.cluster.volume_snapshot(&self.checked.placement)
        )?;
        self.verify_job(&job, false)?;
        let target = self.check_pods(&snapshot, Some(&job), known.as_deref())?;
        Ok((job, target))
    }

    async fn create(&self) -> KResult<(HelperTarget, Instant)> {
        self.cluster
            .volume_snapshot(&self.checked.placement)
            .await?
            .check(&self.checked, None)?;
        if self.cancel.is_cancelled() {
            return Err(closed());
        }
        self.cluster.check_browser_priority().await?;
        self.phase("scheduling");
        let start = Instant::now();
        // Keep ownership of the one POST across cancellation of this future.
        // Cleanup can resume it to prove the admitted UID, even when a watch
        // sees a changed template before the successful response arrives.
        let request = self
            .cluster
            .prepare_volume_create(self.ns(), &self.expected)
            .await?
            .boxed()
            .shared();
        if self.cancel.is_cancelled() || self.cluster.target.child_token().is_cancelled() {
            return Err(closed());
        }
        {
            let mut identity = self.identity.lock().unwrap();
            identity.attempted = true;
            identity.submission = Some(request.clone());
        }
        let response = request.await;
        self.identity.lock().unwrap().submission = None;
        let job = match response {
            Ok(job) => {
                let id = self.confirmed_uid(&job)?;
                self.identity.lock().unwrap().job.get_or_insert(id);
                job
            }
            Err(e)
                if matches!(
                    e.code.as_str(),
                    "network" | "unavailable" | "invalidResponse"
                ) =>
            {
                self.cluster.volume_json(Get(self.job())).await?
            }
            Err(e) => {
                self.identity.lock().unwrap().attempted = false;
                return Err(e);
            }
        };
        self.verify_job(&job, false)?;
        loop {
            if let (_, Some(target)) = self.reassess().await? {
                return Ok((target, start));
            }
            sleep(seconds(1)).await;
        }
    }

    // Only the direct POST response is authoritative for cleanup of a
    // mutated template. GET and watch results require full verification.
    fn confirmed_uid(&self, job: &Value) -> KResult<String> {
        let metadata = &job["metadata"];
        if job["kind"] != "Job"
            || job["apiVersion"] != "batch/v1"
            || metadata["namespace"] != self.ns()
            || metadata["name"] != self.name
            || metadata["annotations"]["kubecmdr.io/nonce"]
                != self.expected["metadata"]["annotations"]["kubecmdr.io/nonce"]
        {
            return Err(changed());
        }
        Ok(uid(job)?.to_owned())
    }

    async fn heartbeat(&self, target: &HelperTarget) -> KResult<()> {
        let mut ticks = tokio::time::interval_at(Instant::now() + seconds(10), seconds(10));
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticks.tick().await;
            self.cluster.pulse(target).await?;
        }
    }

    async fn serve(
        &self,
        target: &HelperTarget,
        start: Instant,
        mut requests: mpsc::Receiver<Extension>,
    ) -> KResult<()> {
        let mut deadline = 1800;
        let mut relist = tokio::time::interval_at(Instant::now() + seconds(5), seconds(5));
        loop {
            let expiry = start + seconds(deadline);
            let work = async {
                tokio::select! {
                    biased;
                    _=relist.tick()=>{
                        self.reassess().await?;
                    }
                    request=requests.recv()=>{
                        let reply=request.ok_or_else(closed)?;
                        if !self.checked.can_extend{let _=reply.send(Err(failure(403)));return Ok(())}
                        let (current,_)=self.reassess().await?;
                        let next=deadline+1800;
                        self.identity.lock().unwrap().extending=true;
                        let patch=self.cluster.volume_json(Extend(self.ns(),target.job(),target.job_uid(),rv(&current)?,next)).await;
                        let mut state=self.identity.lock().unwrap();
                        state.extending=false;
                        match patch{
                            Err(e) if matches!(e.code.as_str(),"forbidden"|"rejected"|"unauthorized")=>{let _=reply.send(Err(e));}
                            Err(e)=>return Err(e),
                            Ok(updated)=>{
                                state.deadline=next;
                                drop(state);
                                self.verify_job(&updated,false)?;
                                deadline=next;
                                let _=reply.send(Ok(deadline.saturating_sub(start.elapsed().as_secs())));
                            }
                        }
                    }
                }
                Ok(())
            };
            tokio::time::timeout_at(expiry, work)
                .await
                .map_err(|_| error("Volume session expired."))??;
            self.status
                .send_modify(|s| s.remaining = deadline.saturating_sub(start.elapsed().as_secs()));
        }
    }

    async fn cleanup(&self) -> KResult<()> {
        self.cleanup_job().await?;
        if self.claim_attempted {
            self.cleanup_claim().await?;
        }
        Ok(())
    }

    async fn cleanup_job(&self) -> KResult<()> {
        let (attempted, known, submission) = {
            let mut identity = self.identity.lock().unwrap();
            (
                identity.attempted,
                identity.job.clone(),
                identity.submission.take(),
            )
        };
        if !attempted {
            return Ok(());
        }
        let id = if let Some(id) = known {
            id
        } else {
            // A cancelled or lost POST can race admission. Never issue another
            // create, and never adopt a same-name Job without the nonce/template.
            let reconcile = async {
                loop {
                    match self.cluster.volume_json(Get(self.job())).await {
                        Ok(job) => break job::verify_job(&job, &self.expected),
                        Err(e) if e.code == "notFound" => sleep(Duration::from_millis(500)).await,
                        Err(e) => return Err(e),
                    }
                }
            };
            if let Some(request) = submission {
                // Either source of identity proof suffices. A hung response
                // must not delay cleanup when GET already proves ownership.
                let confirm = async { self.confirmed_uid(&request.await?) };
                futures_util::future::select_ok(vec![confirm.boxed(), reconcile.boxed()])
                    .await?
                    .0
            } else {
                reconcile.await?
            }
        };
        match self
            .cluster
            .volume_send(Delete(self.ns(), &self.name, &id))
            .await
        {
            Ok(_) => {}
            Err(e) if e.code == "notFound" => {}
            Err(e) => return Err(e),
        }
        loop {
            let pods = self.cluster.volume_json(Get(Pods(self.ns()))).await?;
            let pod_id = self.identity.lock().unwrap().pod.clone();
            let items = pods["items"].as_array().ok_or_else(invalid)?;
            if pods["metadata"]["continue"]
                .as_str()
                .is_some_and(|cursor| !cursor.is_empty())
            {
                return Err(invalid());
            }
            if !items.iter().any(|pod| {
                self.owned(pod)
                    || pod_id
                        .as_ref()
                        .is_some_and(|known| pod["metadata"]["uid"] == *known)
            }) {
                match self.cluster.volume_json(Get(self.job())).await {
                    Err(e) if e.code == "notFound" => return Ok(()),
                    Ok(job) if uid(&job)? == id => {}
                    _ => return Err(changed()),
                }
            }
            sleep(Duration::from_millis(500)).await;
        }
    }
}
