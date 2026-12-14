use chrono::{DateTime, FixedOffset};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{condition, flux_state, items, text, workload_status, Resource, State, WorkloadStatus};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Query {
    pub namespace: Option<String>,
    pub search: String,
    pub workload_status: Option<WorkloadStatus>,
    pub sort: Sort,
    pub descending: bool,
    /// An injected RFC 3339 timestamp used to compute age.
    pub now: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    #[default]
    Name,
    Namespace,
    ClaimNamespace,
    ClaimName,
    Age,
    Ready,
    Status,
    Restarts,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeFields {
    pub ip_address: Option<String>,
    pub kube_version: Option<String>,
    pub schedulable: bool,
    pub readiness: String,
    pub warnings: Vec<String>,
}

fn node_readiness(status: &Resource) -> &'static str {
    match condition(status, "Ready") {
        Some("True") => "Ready",
        Some("False") => "NotReady",
        _ => "Unknown",
    }
}

fn node_fields(object: &Resource) -> Option<NodeFields> {
    if object["kind"] != "Node" || object["apiVersion"] != "v1" {
        return None;
    }
    let status = &object["status"];
    let ip_address = items(&status["addresses"])
        .iter()
        .filter(|entry| entry["type"] == "InternalIP")
        .find_map(|entry| text(&entry["address"]));
    let warnings = items(&status["conditions"])
        .iter()
        .filter(|entry| entry["status"] == "True" && entry["type"] != "Ready")
        .filter_map(|entry| text(&entry["type"]).map(str::to_owned))
        .collect();
    Some(NodeFields {
        ip_address: ip_address.map(str::to_owned),
        kube_version: text(&status["nodeInfo"]["kubeletVersion"]).map(str::to_owned),
        readiness: node_readiness(status).to_owned(),
        schedulable: object["spec"]["unschedulable"] != true,
        warnings,
    })
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service: Option<crate::ServiceFields>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub configuration: Option<crate::Configuration>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node: Option<NodeFields>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pod: Option<crate::PodFields>,
    pub uid: String,
    pub namespace: Option<String>,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claim_namespace: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claim_name: Option<String>,
    pub created_at: Option<String>,
    pub age_seconds: Option<u64>,
    pub ready: Option<String>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_status: Option<ListStatus>,
    pub restarts: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListStatus {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub condition_status: Option<String>,
}

impl Row {
    fn status_label(&self) -> &str {
        self.list_status.as_ref().map_or(&self.status, |s| &s.label)
    }
}

fn claim_fields(object: &Resource) -> (Option<&str>, Option<&str>) {
    if object["kind"] != "PersistentVolume" || object["apiVersion"] != "v1" {
        return (None, None);
    }
    if object["status"]["phase"] == "Released" {
        if let Some((ns, name)) = crate::saved_claim(object) {
            return (Some(ns), Some(name));
        }
    }
    let claim = &object["spec"]["claimRef"];
    (text(&claim["namespace"]), text(&claim["name"]))
}

pub fn rows(state: &State, query: &Query) -> Vec<Row> {
    let search = query.search.trim().to_ascii_lowercase();
    let now = parse_timestamp(query.now.as_deref());
    let mut visible: Vec<_> = state
        .objects
        .values()
        .filter_map(|object| {
            let metadata = &object["metadata"];
            let name = text(&metadata["name"])?;
            let namespace = text(&metadata["namespace"]);
            let (claim_namespace, claim_name) = claim_fields(object);
            if query
                .namespace
                .as_deref()
                .zip(namespace)
                .is_some_and(|(selected, actual)| selected != actual)
                || query
                    .workload_status
                    .is_some_and(|expected| workload_status(object) != Some(expected))
                || (!search.is_empty()
                    && ![Some(name), claim_namespace, claim_name]
                        .into_iter()
                        .flatten()
                        .any(|field| field.to_ascii_lowercase().contains(&search)))
            {
                return None;
            }

            text(&metadata["uid"])?;
            Some(project_row(object, now, (claim_namespace, claim_name)))
        })
        .collect();

    visible.sort_by(|(left, left_ready), (right, right_ready)| {
        let primary = match query.sort {
            Sort::Name => left.name.cmp(&right.name),
            Sort::Namespace => left.namespace.cmp(&right.namespace),
            Sort::ClaimNamespace => left.claim_namespace.cmp(&right.claim_namespace),
            Sort::ClaimName => left.claim_name.cmp(&right.claim_name),
            Sort::Age => left.age_seconds.cmp(&right.age_seconds),
            Sort::Ready => left_ready.cmp(right_ready),
            Sort::Status => left.status_label().cmp(right.status_label()),
            Sort::Restarts => left.restarts.cmp(&right.restarts),
        };
        let primary = if query.descending {
            primary.reverse()
        } else {
            primary
        };
        primary
            .then_with(|| left.name.cmp(&right.name))
            .then_with(|| left.namespace.cmp(&right.namespace))
            .then_with(|| left.uid.cmp(&right.uid))
    });
    visible.into_iter().map(|(row, _)| row).collect()
}

/// Project one Kubernetes object using the same display fields as list rows.
pub fn resource_row(object: &Resource, now: Option<&str>) -> Row {
    project_row(object, parse_timestamp(now), claim_fields(object)).0
}

fn parse_timestamp(value: Option<&str>) -> Option<DateTime<FixedOffset>> {
    value.and_then(|date| DateTime::parse_from_rfc3339(date).ok())
}

fn project_row(
    object: &Resource,
    now: Option<DateTime<FixedOffset>>,
    (claim_namespace, claim_name): (Option<&str>, Option<&str>),
) -> (Row, Option<(u64, u64)>) {
    let metadata = &object["metadata"];
    let created_at = text(&metadata["creationTimestamp"]);
    let age_seconds = parse_timestamp(created_at)
        .zip(now)
        .map(|(created, now)| (now - created).num_seconds().max(0) as u64);
    let health = health(object);
    (
        Row {
            service: crate::service::service_fields(object),
            configuration: crate::configuration(object),
            node: node_fields(object),
            pod: crate::pod::pod_fields(object),
            uid: text(&metadata["uid"]).unwrap_or_default().to_owned(),
            namespace: text(&metadata["namespace"]).map(str::to_owned),
            name: text(&metadata["name"]).unwrap_or_default().to_owned(),
            claim_namespace: claim_namespace.map(str::to_owned),
            claim_name: claim_name.map(str::to_owned),
            created_at: created_at.map(str::to_owned),
            age_seconds,
            ready: health
                .ready
                .map(|(ready, desired)| format!("{ready}/{desired}")),
            status: health.status,
            list_status: health.list_status,
            restarts: health.restarts,
        },
        health.ready,
    )
}

#[derive(Default)]
struct Health {
    list_status: Option<ListStatus>,
    status: String,
    ready: Option<(u64, u64)>,
    restarts: Option<u64>,
}

impl Health {
    fn status(status: impl Into<String>) -> Self {
        Self {
            status: status.into(),
            ..Self::default()
        }
    }

    fn replicas(ready: Option<u64>, desired: u64) -> Self {
        let ready = ready.unwrap_or_default();
        Self {
            status: if ready >= desired {
                "Ready"
            } else {
                "Progressing"
            }
            .into(),
            ready: Some((ready, desired)),
            list_status: None,
            restarts: None,
        }
    }
}

// Project only fields used by the shared rows. Retain the original object in
// State so unfamiliar fields and other Kubernetes API versions survive updates.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReplicaStatus {
    available_replicas: Option<u64>,
    ready_replicas: Option<u64>,
    desired_number_scheduled: Option<u64>,
    number_ready: Option<u64>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PodStatus<'a> {
    phase: Option<&'a str>,
    reason: Option<&'a str>,
    #[serde(borrow)]
    container_statuses: Option<Vec<ContainerStatus<'a>>>,
    #[serde(borrow)]
    init_container_statuses: Option<Vec<ContainerStatus<'a>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContainerStatus<'a> {
    ready: Option<bool>,
    restart_count: Option<u64>,
    #[serde(borrow)]
    state: Option<ContainerState<'a>>,
}

#[derive(Deserialize)]
struct ContainerState<'a> {
    #[serde(borrow)]
    waiting: Option<Reason<'a>>,
    #[serde(borrow)]
    terminated: Option<Reason<'a>>,
}

#[derive(Deserialize)]
struct Reason<'a> {
    reason: Option<&'a str>,
}

fn generic_list_status(status: &Resource) -> ListStatus {
    // max_by_key keeps the last tie, so reverse to prefer the first API entry.
    let latest = items(&status["conditions"])
        .iter()
        .rev()
        .filter_map(|entry| {
            let label = text(&entry["type"]).filter(|s| !s.trim().is_empty())?;
            Some((label, entry))
        })
        .max_by_key(|(_, entry)| parse_timestamp(text(&entry["lastTransitionTime"])));
    match latest {
        Some((label, entry)) => ListStatus {
            label: label.to_owned(),
            condition_status: Some(text(&entry["status"]).unwrap_or_default().to_owned()),
        },
        None => ListStatus {
            label: text(&status["phase"])
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_default()
                .to_owned(),
            condition_status: None,
        },
    }
}

fn health(object: &Resource) -> Health {
    if let Some(state) = flux_state(object) {
        return Health::status(state.as_str());
    }

    let spec = &object["spec"];
    let status = &object["status"];
    let version = object["apiVersion"].as_str().unwrap_or_default();
    let group = version.split_once('/').map_or("", |(group, _)| group);
    let kind = object["kind"].as_str().unwrap_or_default();

    let mut health = match (group, kind) {
        ("", "Pod") => pod_health(spec, status),
        ("apps", "Deployment" | "StatefulSet" | "ReplicaSet" | "DaemonSet") => {
            let status = ReplicaStatus::deserialize(status).unwrap_or_default();
            let desired = spec["replicas"].as_u64().unwrap_or(1);
            match kind {
                "Deployment" => Health::replicas(status.available_replicas, desired),
                "StatefulSet" | "ReplicaSet" => Health::replicas(status.ready_replicas, desired),
                _ => match status.desired_number_scheduled {
                    Some(desired) => Health::replicas(status.number_ready, desired),
                    None => Health::status("Unknown"),
                },
            }
        }
        ("batch", "Job") => job_health(spec, status),
        ("batch", "CronJob") if spec["suspend"].as_bool() == Some(true) => {
            Health::status("Suspended")
        }
        ("batch", "CronJob") if !items(&status["active"]).is_empty() => Health::status("Active"),
        ("batch", "CronJob") => Health::status("Scheduled"),
        ("", "Service") => return Health::status(text(&spec["type"]).unwrap_or("ClusterIP")),
        ("networking.k8s.io", "Ingress") => load_balancer_health(status),
        ("", "ConfigMap") => Health::status("Available"),
        ("", "Node") => Health::status(node_readiness(status)),
        ("" | "events.k8s.io", "Event") => {
            let kind = text(&object["type"]).unwrap_or("Event");
            Health::status(match text(&object["reason"]) {
                Some(reason) => format!("{kind}: {reason}"),
                None => kind.to_owned(),
            })
        }
        _ => Health {
            list_status: Some(generic_list_status(status)),
            ..Health::status(text(&status["phase"]).unwrap_or("Unknown"))
        },
    };
    if text(&object["metadata"]["deletionTimestamp"]).is_some() {
        health.list_status = None;
        health.status = if kind == "Pod" && group.is_empty() && status["reason"] == "NodeLost" {
            "Unknown"
        } else {
            "Terminating"
        }
        .into();
    }
    health
}

fn pod_health(spec: &Value, status: &Value) -> Health {
    let Ok(status) = Option::<PodStatus>::deserialize(status) else {
        return Health::status("Unknown");
    };
    let status = status.unwrap_or_default();
    let containers = status.container_statuses.as_deref().unwrap_or_default();
    let init = status
        .init_container_statuses
        .as_deref()
        .unwrap_or_default();
    let ready = containers
        .iter()
        .filter(|container| container.ready == Some(true))
        .count() as u64;
    let desired = spec["containers"]
        .as_array()
        .map_or(containers.len(), Vec::len) as u64;
    let restarts = init
        .iter()
        .chain(containers)
        .fold(0_u64, |total, container| {
            total.saturating_add(container.restart_count.unwrap_or_default())
        });
    let phase = status.phase.filter(|s| !s.is_empty()).unwrap_or("Unknown");
    let reason = status.reason.filter(|s| !s.is_empty());
    let issue = |container| container_issue(container, phase == "Failed");
    let terminal_reason = match phase {
        "Succeeded" => Some(reason.unwrap_or(phase)),
        "Failed" => reason,
        _ => None,
    };
    let status = terminal_reason
        .map(str::to_owned)
        .or_else(|| {
            init.iter()
                .find_map(issue)
                .map(|reason| format!("Init:{reason}"))
        })
        .or_else(|| containers.iter().find_map(issue).map(str::to_owned))
        .unwrap_or_else(|| reason.unwrap_or(phase).to_owned());

    Health {
        status,
        ready: Some((ready, desired)),
        list_status: None,
        restarts: Some(restarts),
    }
}

fn container_issue<'a>(container: &ContainerStatus<'a>, failed_pod: bool) -> Option<&'a str> {
    let state = container.state.as_ref()?;
    state
        .waiting
        .as_ref()
        .and_then(|s| s.reason)
        .filter(|s| !s.is_empty())
        .filter(|reason| !failed_pod || !matches!(*reason, "PodInitializing" | "ContainerCreating"))
        .or_else(|| {
            state
                .terminated
                .as_ref()
                .and_then(|s| s.reason)
                .filter(|s| !s.is_empty())
        })
        .filter(|reason| *reason != "Completed")
}

fn job_health(spec: &Value, status: &Value) -> Health {
    let label = match crate::workload::job_status(spec, status) {
        WorkloadStatus::Failed => "Failed",
        WorkloadStatus::Succeeded => "Complete",
        WorkloadStatus::Suspended => "Suspended",
        WorkloadStatus::Running => "Running",
        _ => "Pending",
    };
    Health {
        status: label.into(),
        ready: Some((
            status["succeeded"].as_u64().unwrap_or_default(),
            spec["completions"].as_u64().unwrap_or(1),
        )),
        list_status: None,
        restarts: None,
    }
}

fn load_balancer_health(status: &Value) -> Health {
    if items(&status["loadBalancer"]["ingress"]).is_empty() {
        Health::status("Pending")
    } else {
        Health::status("Ready")
    }
}
