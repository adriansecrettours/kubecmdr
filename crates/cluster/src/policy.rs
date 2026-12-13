use kubecmdr_core::{AppError, KResult, Kind};
use url::form_urlencoded::Serializer;

pub(crate) fn denied() -> AppError {
    AppError::new(
        "invalidResource",
        "kubernetes",
        "Invalid resource or namespace.",
        false,
    )
}

pub(crate) use kubecmdr_core::valid_resource_name as segment;

pub(crate) fn pod(kind: &Kind, name: &str) -> KResult<()> {
    pod_kind(kind)?;
    segment(name).then_some(()).ok_or_else(denied)
}

pub(crate) fn pod_kind(kind: &Kind) -> KResult<()> {
    if kind.group.is_empty()
        && kind.version == "v1"
        && kind.kind == "Pod"
        && kind.plural == "pods"
        && kind.namespaced
    {
        Ok(())
    } else {
        Err(denied())
    }
}

pub(crate) fn prefix(group: &str, version: &str) -> KResult<String> {
    if group.is_empty() && version == "v1" {
        Ok("/api/v1".into())
    } else if segment(group) && segment(version) {
        Ok(format!("/apis/{group}/{version}"))
    } else {
        Err(denied())
    }
}

pub(crate) fn collection(kind: &Kind, namespace: Option<&str>) -> KResult<String> {
    if kind.group.is_empty() && (kind.plural == "secrets" || kind.kind == "Secret") {
        return Err(denied());
    }
    collection_path(kind, namespace)
}

pub(crate) fn stream_collection(kind: &Kind, namespace: Option<&str>) -> KResult<String> {
    if crate::secrets::is_secret(kind) {
        collection_path(kind, namespace)
    } else {
        collection(kind, namespace)
    }
}

fn collection_path(kind: &Kind, namespace: Option<&str>) -> KResult<String> {
    if !segment(&kind.plural) {
        return Err(denied());
    }
    let mut path = prefix(&kind.group, &kind.version)?;
    if let Some(ns) = namespace {
        if !kind.namespaced || !segment(ns) || ns.contains('.') || ns.len() > 63 {
            return Err(denied());
        }
        path.push_str(&format!("/namespaces/{ns}"));
    }
    Ok(format!("{path}/{}", kind.plural))
}

// A closed set of operations. No caller-supplied method, URL or raw query.
pub(crate) enum Read<'a> {
    HelperPod(&'a str, &'a str),
    Secret(&'a Kind, &'a str, &'a str),
    Object(&'a Kind, Option<&'a str>, &'a str),
    Events(Option<&'a str>, &'a str),
    Logs(&'a Kind, &'a str, &'a str, &'a str, bool, bool),
    SelectedPods(&'a Kind, &'a str, &'a str, &'a str),
    Groups,
    Resources(&'a str, &'a str),
    ApiService(&'a str, &'a str),
    List(&'a Kind, Option<&'a str>, &'a str),
    StreamList(&'a Kind, Option<&'a str>, &'a str),
    Watch(&'a Kind, Option<&'a str>, &'a str),
}
impl Read<'_> {
    pub(crate) fn path(&self) -> KResult<String> {
        let mut query = Serializer::new(String::new());
        let base = match *self {
            Self::HelperPod(ns, name) => {
                if !segment(ns) || ns.contains('.') || ns.len() > 63 || !segment(name) {
                    return Err(denied());
                }
                return Ok(format!("/api/v1/namespaces/{ns}/pods/{name}"));
            }
            Self::Secret(kind, ns, name) => {
                if !crate::secrets::is_secret(kind) || !segment(name) {
                    return Err(denied());
                }
                return Ok(format!("{}/{name}", stream_collection(kind, Some(ns))?));
            }
            Self::Object(kind, ns, name) => {
                if kind.namespaced != ns.is_some()
                    || name.is_empty()
                    || matches!(name, "." | "..")
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
                {
                    return Err(denied());
                }
                return Ok(format!("{}/{name}", collection(kind, ns)?));
            }
            Self::Events(ns, uid) => {
                if uid.is_empty() || !uid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                    return Err(denied());
                }
                query.append_pair("fieldSelector", &format!("involvedObject.uid={uid}"));
                match ns {
                    Some(ns) if segment(ns) && !ns.contains('.') && ns.len() <= 63 => {
                        format!("/api/v1/namespaces/{ns}/events")
                    }
                    Some(_) => return Err(denied()),
                    None => "/api/v1/events".into(),
                }
            }
            Self::Logs(kind, ns, name, container, follow, previous) => {
                pod(kind, name)?;
                if (follow && previous) || !segment(container) {
                    return Err(denied());
                }
                query
                    .append_pair("container", container)
                    .append_pair("tailLines", "200")
                    .append_pair("follow", if follow { "true" } else { "false" });
                if previous {
                    query.append_pair("previous", "true");
                }
                format!("{}/log", Self::Object(kind, Some(ns), name).path()?)
            }
            Self::SelectedPods(kind, ns, selector, cursor) => {
                pod_kind(kind)?;
                query
                    .append_pair("limit", "500")
                    .append_pair("labelSelector", selector);
                if !cursor.is_empty() {
                    query.append_pair("continue", cursor);
                }
                collection(kind, Some(ns))?
            }
            Self::Groups => return Ok("/apis".into()),
            Self::Resources(group, version) => return prefix(group, version),
            Self::ApiService(group, version) => {
                let name = format!("{version}.{group}");
                if !segment(group) || !segment(version) || !segment(&name) {
                    return Err(denied());
                }
                return Ok(format!(
                    "/apis/apiregistration.k8s.io/v1/apiservices/{name}"
                ));
            }
            Self::List(kind, ns, cursor) | Self::StreamList(kind, ns, cursor) => {
                query.append_pair("limit", "500");
                if !cursor.is_empty() {
                    query.append_pair("continue", cursor);
                }
                if matches!(self, Self::StreamList(..)) {
                    stream_collection(kind, ns)?
                } else {
                    collection(kind, ns)?
                }
            }
            Self::Watch(kind, ns, version) => {
                if !kind.watchable || version.is_empty() {
                    return Err(denied());
                }
                query
                    .append_pair("watch", "true")
                    .append_pair("allowWatchBookmarks", "true")
                    .append_pair("timeoutSeconds", "240")
                    .append_pair("resourceVersion", version);
                stream_collection(kind, ns)?
            }
        };
        Ok(format!("{base}?{}", query.finish()))
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum VolumeResource<'a> {
    Pv(&'a str),
    Claim(&'a str, &'a str),
    Node(&'a str),
    Pods(&'a str),
    Job(&'a str, &'a str),
}
fn jobs_path(ns: &str) -> KResult<String> {
    if !segment(ns) || ns.contains('.') || ns.len() > 63 {
        return Err(denied());
    }
    Ok(format!("/apis/batch/v1/namespaces/{ns}/jobs"))
}

impl VolumeResource<'_> {
    fn path(self, watch: Option<&str>) -> KResult<String> {
        use VolumeResource::*;
        let (ns, plural, name) = match self {
            Pv(name) => (None, "persistentvolumes", Some(name)),
            Claim(ns, name) => (Some(ns), "persistentvolumeclaims", Some(name)),
            Node(name) => (None, "nodes", Some(name)),
            Pods(ns) => (Some(ns), "pods", None),
            Job(ns, name) => (Some(ns), "jobs", Some(name)),
        };
        let mut path = if plural == "jobs" {
            "/apis/batch/v1".to_string()
        } else {
            "/api/v1".to_string()
        };
        if let Some(ns) = ns {
            if !segment(ns) || ns.contains('.') || ns.len() > 63 {
                return Err(denied());
            }
            path.push_str(&format!("/namespaces/{ns}"));
        }
        path.push_str(&format!("/{plural}"));
        if name.is_some_and(|s| !segment(s)) {
            return Err(denied());
        }
        if let Some(rv) = watch {
            let mut query = Serializer::new(String::new());
            query
                .append_pair("watch", "true")
                .append_pair("allowWatchBookmarks", "true")
                .append_pair("timeoutSeconds", "86400");
            if let Some(name) = name {
                // Start named watches at the most recent version. An object's
                // last modification may have fallen out of watch history.
                query.append_pair("fieldSelector", &format!("metadata.name={name}"));
            } else {
                if rv.is_empty() {
                    return Err(denied());
                }
                query.append_pair("resourceVersion", rv);
            }
            path.push_str(&format!("?{}", query.finish()));
        } else if let Some(name) = name {
            path.push_str(&format!("/{name}"))
        }
        Ok(path)
    }
}

#[derive(Clone, Debug)]
pub(crate) struct ClaimRecord {
    pub namespace: String,
    pub name: String,
    pub initialize_annotations: bool,
}

pub(crate) enum VolumeRequest<'a> {
    Get(VolumeResource<'a>),
    Watch(VolumeResource<'a>, &'a str),
    Review(serde_json::Value),
    RecoveryNamespace(&'a str),
    BrowserPriority,
    CreateBrowserPriority,
    CreateClaim(&'a str, &'a serde_json::Value),
    Reserve(
        &'a str,
        &'a str,
        &'a str,
        &'a serde_json::Value,
        &'a serde_json::Value,
        Option<&'a ClaimRecord>,
    ),
    DeleteClaim(&'a str, &'a str, &'a str, &'a str),
    Create(&'a str, &'a serde_json::Value),
    Extend(&'a str, &'a str, &'a str, &'a str, u64),
    Delete(&'a str, &'a str, &'a str),
}

impl VolumeRequest<'_> {
    pub(crate) fn build(self) -> KResult<http::Request<kube_client::client::Body>> {
        use http::Request;
        use kube_client::client::Body;
        use serde_json::json;
        use VolumeRequest::*;
        let (builder, body) = match self {
            CreateBrowserPriority => (
                Request::post("/apis/scheduling.k8s.io/v1/priorityclasses"),
                Some(
                    json!({"apiVersion":"scheduling.k8s.io/v1","kind":"PriorityClass",
                    "metadata":{"name":"kubecmdr-volume-browser"},
                    "value":-1,"globalDefault":false,"preemptionPolicy":"Never"}),
                ),
            ),
            RecoveryNamespace(ns) => {
                if !segment(ns) || ns.contains('.') || ns.len() > 63 {
                    return Err(denied());
                }
                (Request::get(format!("/api/v1/namespaces/{ns}")), None)
            }
            BrowserPriority => (
                Request::get("/apis/scheduling.k8s.io/v1/priorityclasses/kubecmdr-volume-browser"),
                None,
            ),
            Get(r) => (Request::get(r.path(None)?), None),
            Watch(r, v) => (Request::get(r.path(Some(v))?), None),
            Review(attributes) => (
                Request::post("/apis/authorization.k8s.io/v1/selfsubjectaccessreviews"),
                Some(
                    json!({"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview","spec":{"resourceAttributes":attributes}}),
                ),
            ),
            CreateClaim(ns, claim) => {
                if !segment(ns) || ns.contains('.') || ns.len() > 63 {
                    return Err(denied());
                }
                (
                    Request::post(format!("/api/v1/namespaces/{ns}/persistentvolumeclaims")),
                    Some(claim.clone()),
                )
            }
            Reserve(name, uid, version, previous, next, record) => {
                use kubecmdr_model::{
                    ORIGINAL_CLAIM_NAME, ORIGINAL_CLAIM_NAMESPACE, TEMPORARY_CLAIM_UID,
                };
                let mut patch = vec![
                    json!({"op":"test","path":"/metadata/uid","value":uid}),
                    json!({"op":"test","path":"/metadata/resourceVersion","value":version}),
                    json!({"op":"test","path":"/spec/persistentVolumeReclaimPolicy","value":"Retain"}),
                    json!({"op":"test","path":"/status/phase","value":"Released"}),
                    json!({"op":"test","path":"/spec/claimRef","value":previous}),
                ];
                if let Some(record) = record {
                    if record.initialize_annotations {
                        patch.push(json!({"op":"add","path":"/metadata/annotations","value":{}}));
                    }
                    for (key, value) in [
                        (ORIGINAL_CLAIM_NAME, record.name.as_str()),
                        (ORIGINAL_CLAIM_NAMESPACE, record.namespace.as_str()),
                        (
                            TEMPORARY_CLAIM_UID,
                            next["uid"].as_str().ok_or_else(denied)?,
                        ),
                    ] {
                        let path = format!("/metadata/annotations/{}", key.replace('/', "~1"));
                        patch.push(json!({"op":"add","path":path,"value":value}));
                    }
                }
                patch.push(json!({"op":"replace","path":"/spec/claimRef","value":next}));
                (
                    Request::patch(VolumeResource::Pv(name).path(None)?),
                    Some(serde_json::Value::Array(patch)),
                )
            }
            DeleteClaim(ns, name, uid, version) => (
                Request::delete(VolumeResource::Claim(ns, name).path(None)?),
                Some(json!({"apiVersion":"v1","kind":"DeleteOptions",
                    "preconditions":{"uid":uid,"resourceVersion":version}})),
            ),
            Create(ns, job) => (Request::post(jobs_path(ns)?), Some(job.clone())),
            Extend(ns, name, uid, version, deadline) => (
                Request::patch(VolumeResource::Job(ns, name).path(None)?),
                Some(json!([
                    {"op":"test","path":"/metadata/uid","value":uid},
                    {"op":"test","path":"/metadata/resourceVersion","value":version},
                    {"op":"replace","path":"/spec/activeDeadlineSeconds","value":deadline}
                ])),
            ),
            Delete(ns, name, uid) => (
                Request::delete(VolumeResource::Job(ns, name).path(None)?),
                Some(
                    json!({"apiVersion":"v1","kind":"DeleteOptions","propagationPolicy":"Foreground","preconditions":{"uid":uid}}),
                ),
            ),
        };
        let req = if let Some(value) = body {
            let mime = if builder.method_ref() == Some(&http::Method::PATCH) {
                "application/json-patch+json"
            } else {
                "application/json"
            };
            builder
                .header("Content-Type", mime)
                .body(Body::from(value.to_string().into_bytes()))
        } else {
            builder.body(Body::empty())
        };
        req.map_err(|_| denied())
    }
}
