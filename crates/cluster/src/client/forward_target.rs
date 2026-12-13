use super::{invalid, Cluster};
use crate::policy::{collection, denied, pod_kind, segment, Read};
use kubecmdr_core::{AppError, KResult, Kind, ObjectRef};
use serde_json::{Map, Value};
use std::collections::HashSet;

#[derive(Clone, Debug)]
pub struct ForwardTarget {
    pub source: ObjectRef,
    pub kind: String,
    pub remote: u16,
    pub pod_name: String,
    pub pod_uid: String,
    pub pod_port: u16,
}

fn unavailable(message: &str) -> AppError {
    AppError::new("forwardTarget", "portForward", message, false)
}

fn changed() -> AppError {
    unavailable(
        "The resource was replaced, is terminating or no longer matches. Refresh and try again.",
    )
}

fn check_identity(
    resource: &Value,
    kind: &str,
    namespace: &str,
    name: &str,
    uid: &str,
) -> KResult<()> {
    let meta = &resource["metadata"];
    if resource["apiVersion"] != "v1"
        || resource["kind"] != kind
        || meta["namespace"] != namespace
        || meta["name"] != name
        || meta["uid"] != uid
        || !meta["deletionTimestamp"].is_null()
    {
        return Err(changed());
    }
    Ok(())
}

fn tcp(port: &Value) -> bool {
    port.get("protocol").is_none() || port["protocol"] == "TCP"
}

fn pod_ports(pod: &Value) -> impl Iterator<Item = &Value> {
    ["containers", "initContainers", "ephemeralContainers"]
        .into_iter()
        .flat_map(|key| pod["spec"][key].as_array().into_iter().flatten())
        .flat_map(|container| container["ports"].as_array().into_iter().flatten())
        .filter(|port| tcp(port))
}

type Selector = Map<String, Value>;

fn matches_pod(pod: &Value, namespace: &str, selector: &Selector) -> bool {
    let meta = &pod["metadata"];
    meta["namespace"] == namespace
        && meta["deletionTimestamp"].is_null()
        && pod["status"]["phase"] == "Running"
        && selector
            .iter()
            .all(|(key, value)| meta["labels"][key] == *value)
}

enum Mapping<'a> {
    Number(u16),
    Name(&'a str),
}

fn service_mapping(service: &Value, remote: u16) -> KResult<(&Selector, Mapping<'_>)> {
    let spec = &service["spec"];
    if spec["type"] == "ExternalName" {
        return Err(unavailable(
            "ExternalName Services cannot be forwarded. Choose a Service backed by Pods.",
        ));
    }
    let selector = spec["selector"]
        .as_object()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| unavailable("Choose a Service with a Pod selector."))?;
    if selector.values().any(|value| !value.is_string()) {
        return Err(invalid());
    }
    let mut ports = spec["ports"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|port| tcp(port) && port["port"] == remote);
    let port = ports
        .next()
        .ok_or_else(|| unavailable("Choose a declared Service TCP port."))?;
    if ports.next().is_some() {
        return Err(unavailable("Multiple Service ports match this TCP port."));
    }
    let mapping = match port.get("targetPort") {
        None => Mapping::Number(remote),
        Some(Value::String(name)) if !name.is_empty() => Mapping::Name(name),
        Some(value) => Mapping::Number(port_number(value)?),
    };
    Ok((selector, mapping))
}

fn port_number(value: &Value) -> KResult<u16> {
    value
        .as_u64()
        .and_then(|n| u16::try_from(n).ok())
        .filter(|n| *n != 0)
        .ok_or_else(invalid)
}

impl Mapping<'_> {
    fn resolve(self, pod: &Value) -> KResult<u16> {
        match self {
            Self::Number(port) => Ok(port),
            Self::Name(name) => {
                let mut ports = pod_ports(pod).filter(|p| p["name"] == name);
                let port = ports.next().ok_or_else(|| {
                    unavailable("The Pod does not declare the named TCP target port.")
                })?;
                if ports.next().is_some() {
                    return Err(unavailable(
                        "Multiple TCP ports match the Service target name.",
                    ));
                }
                port_number(&port["containerPort"])
            }
        }
    }
}

impl Cluster {
    fn forward_resource(&self, object: &ObjectRef) -> KResult<Kind> {
        let kind = self.resolve(&object.view)?;
        let ns = object.namespace.as_deref().ok_or_else(denied)?;
        if !kind.group.is_empty()
            || kind.version != "v1"
            || !kind.namespaced
            || !matches!(
                (kind.kind.as_str(), kind.plural.as_str()),
                ("Pod", "pods") | ("Service", "services")
            )
            || !segment(&object.name)
            || object.uid.is_empty()
            || (object.view.namespace.is_some() && object.view.namespace != object.namespace)
        {
            return Err(denied());
        }
        collection(&kind, Some(ns))?;
        Ok(kind)
    }

    pub fn forward_kind(&self, object: &ObjectRef) -> KResult<String> {
        Ok(self.forward_resource(object)?.kind)
    }

    pub async fn resolve_forward(&self, object: &ObjectRef, remote: u16) -> KResult<ForwardTarget> {
        self.forward_destination(object, remote, None).await
    }

    pub async fn recheck_forward(&self, target: &ForwardTarget) -> KResult<()> {
        let current = self
            .forward_destination(&target.source, target.remote, Some(target))
            .await?;
        if current.kind != target.kind
            || current.pod_port != target.pod_port
            || current.pod_uid != target.pod_uid
            || current.pod_name != target.pod_name
        {
            return Err(changed());
        }
        Ok(())
    }

    async fn forward_destination(
        &self,
        object: &ObjectRef,
        remote: u16,
        pinned: Option<&ForwardTarget>,
    ) -> KResult<ForwardTarget> {
        if remote == 0 {
            return Err(denied());
        }
        let kind = self.forward_resource(object)?;
        let ns = object.namespace.as_deref().ok_or_else(denied)?;
        let source = self
            .json(Read::Object(&kind, Some(ns), &object.name))
            .await?;
        check_identity(&source, &kind.kind, ns, &object.name, &object.uid)?;
        let (pod_name, pod_uid, pod_port) = if kind.kind == "Pod" {
            if source["status"]["phase"] != "Running" {
                return Err(unavailable("Choose a Running Pod."));
            }
            if !pod_ports(&source).any(|p| p["containerPort"] == remote) {
                return Err(unavailable("Choose a declared Pod TCP port."));
            }
            (object.name.clone(), object.uid.clone(), remote)
        } else {
            let (selector, mapping) = service_mapping(&source, remote)?;
            let pods = self
                .catalog
                .get()
                .and_then(|catalog| catalog.kinds().iter().find(|k| pod_kind(k).is_ok()))
                .ok_or_else(denied)?;
            let pod = if let Some(target) = pinned {
                // A readiness dip or a newly ready replica must never change a live destination.
                if !segment(&target.pod_name) {
                    return Err(denied());
                }
                let pod = self
                    .json(Read::Object(pods, Some(ns), &target.pod_name))
                    .await?;
                check_identity(&pod, "Pod", ns, &target.pod_name, &target.pod_uid)?;
                if !matches_pod(&pod, ns, selector) {
                    return Err(changed());
                }
                pod
            } else {
                self.ready_pod(pods, ns, selector).await?
            };
            let meta = &pod["metadata"];
            let name = meta["name"]
                .as_str()
                .filter(|s| segment(s))
                .ok_or_else(invalid)?;
            let uid = meta["uid"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or_else(invalid)?;
            (name.to_owned(), uid.to_owned(), mapping.resolve(&pod)?)
        };
        Ok(ForwardTarget {
            source: object.clone(),
            kind: kind.kind,
            remote,
            pod_name,
            pod_uid,
            pod_port,
        })
    }

    async fn ready_pod(&self, pods: &Kind, ns: &str, selector: &Selector) -> KResult<Value> {
        let query = selector
            .iter()
            .map(|(key, value)| format!("{key}={}", value.as_str().unwrap_or_default()))
            .collect::<Vec<_>>()
            .join(",");
        let mut cursor = String::new();
        let mut seen = HashSet::new();
        let mut best: Option<Value> = None;
        loop {
            let page = self
                .json(Read::SelectedPods(pods, ns, &query, &cursor))
                .await?;
            for pod in page["items"].as_array().ok_or_else(invalid)? {
                // List items may omit type metadata.
                if pod.get("kind").is_some_and(|k| k != "Pod")
                    || pod.get("apiVersion").is_some_and(|v| v != "v1")
                {
                    return Err(invalid());
                }
                let ready = pod["status"]["conditions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|c| c["type"] == "Ready" && c["status"] == "True");
                if ready && matches_pod(pod, ns, selector) {
                    let name = pod["metadata"]["name"].as_str().ok_or_else(invalid)?;
                    if best
                        .as_ref()
                        .is_none_or(|b| Some(name) < b["metadata"]["name"].as_str())
                    {
                        best = Some(pod.clone());
                    }
                }
            }
            match &page["metadata"]["continue"] {
                Value::Null => break,
                Value::String(next) if next.is_empty() => break,
                Value::String(next) if seen.insert(next.clone()) => cursor = next.clone(),
                _ => return Err(invalid()),
            }
        }
        best.ok_or_else(|| unavailable("No ready, Running Pod matches the Service selector."))
    }
}
