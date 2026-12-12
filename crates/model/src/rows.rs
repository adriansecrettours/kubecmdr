use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{text, Resource, State};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Query {
    pub namespace: Option<String>,
    pub search: String,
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
    Age,
    Ready,
    Status,
    Restarts,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub uid: String,
    pub namespace: Option<String>,
    pub name: String,
    pub created_at: Option<String>,
    pub age_seconds: Option<u64>,
    pub ready: Option<String>,
    pub status: String,
    pub restarts: Option<u64>,
}

pub fn rows(state: &State, query: &Query) -> Vec<Row> {
    let search = query.search.trim().to_ascii_lowercase();
    let now = query
        .now
        .as_deref()
        .and_then(|now| DateTime::parse_from_rfc3339(now).ok());
    let mut visible: Vec<_> = state
        .objects
        .values()
        .filter_map(|object| {
            let metadata = &object["metadata"];
            let name = text(&metadata["name"])?;
            let namespace = text(&metadata["namespace"]);
            if query
                .namespace
                .as_deref()
                .zip(namespace)
                .is_some_and(|(selected, actual)| selected != actual)
                || (!search.is_empty() && !name.to_ascii_lowercase().contains(&search))
            {
                return None;
            }

            let created_at = text(&metadata["creationTimestamp"]);
            let age_seconds = created_at
                .and_then(|date| DateTime::parse_from_rfc3339(date).ok())
                .zip(now)
                .map(|(created, now)| (now - created).num_seconds().max(0) as u64);
            let health = health(object);
            Some((
                Row {
                    uid: text(&metadata["uid"])?.to_owned(),
                    namespace: namespace.map(str::to_owned),
                    name: name.to_owned(),
                    created_at: created_at.map(str::to_owned),
                    age_seconds,
                    ready: health
                        .ready
                        .map(|(ready, desired)| format!("{ready}/{desired}")),
                    status: health.status,
                    restarts: health.restarts,
                },
                health.ready,
            ))
        })
        .collect();

    visible.sort_by(|(left, left_ready), (right, right_ready)| {
        let primary = match query.sort {
            Sort::Name => left.name.cmp(&right.name),
            Sort::Namespace => left.namespace.cmp(&right.namespace),
            Sort::Age => left.age_seconds.cmp(&right.age_seconds),
            Sort::Ready => left_ready.cmp(right_ready),
            Sort::Status => left.status.cmp(&right.status),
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

#[derive(Default)]
struct Health {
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

    fn replicas(status: &Value, ready_field: &str, desired: u64) -> Self {
        let ready = status[ready_field].as_u64().unwrap_or_default();
        Self {
            status: if ready >= desired {
                "Ready"
            } else {
                "Progressing"
            }
            .into(),
            ready: Some((ready, desired)),
            restarts: None,
        }
    }
}

fn health(object: &Resource) -> Health {
    let spec = &object["spec"];
    let status = &object["status"];
    let version = object["apiVersion"].as_str().unwrap_or_default();
    let group = version.split_once('/').map_or("", |(group, _)| group);
    let kind = object["kind"].as_str().unwrap_or_default();

    let mut health = match (group, kind) {
        ("", "Pod") => pod_health(spec, status),
        ("apps", "Deployment") => Health::replicas(
            status,
            "availableReplicas",
            spec["replicas"].as_u64().unwrap_or(1),
        ),
        ("apps", "StatefulSet") => Health::replicas(
            status,
            "readyReplicas",
            spec["replicas"].as_u64().unwrap_or(1),
        ),
        ("apps", "DaemonSet") => match status["desiredNumberScheduled"].as_u64() {
            Some(desired) => Health::replicas(status, "numberReady", desired),
            None => Health::status("Unknown"),
        },
        ("batch", "Job") => job_health(spec, status),
        ("batch", "CronJob") if spec["suspend"].as_bool() == Some(true) => {
            Health::status("Suspended")
        }
        ("batch", "CronJob") if !items(&status["active"]).is_empty() => Health::status("Active"),
        ("batch", "CronJob") => Health::status("Scheduled"),
        ("", "Service") if spec["type"] == "LoadBalancer" => load_balancer_health(status),
        ("", "Service") => Health::status(text(&spec["type"]).unwrap_or("ClusterIP")),
        ("networking.k8s.io", "Ingress") => load_balancer_health(status),
        ("", "ConfigMap") => Health::status("Available"),
        ("", "Node") => Health::status(match condition(status, "Ready") {
            Some("True") => "Ready",
            Some("False") => "NotReady",
            _ => "Unknown",
        }),
        ("" | "events.k8s.io", "Event") => {
            let kind = text(&object["type"]).unwrap_or("Event");
            Health::status(match text(&object["reason"]) {
                Some(reason) => format!("{kind}: {reason}"),
                None => kind.to_owned(),
            })
        }
        _ => Health::status(text(&status["phase"]).unwrap_or("Unknown")),
    };
    if text(&object["metadata"]["deletionTimestamp"]).is_some() {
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
    let containers = items(&status["containerStatuses"]);
    let init = items(&status["initContainerStatuses"]);
    let ready = containers
        .iter()
        .filter(|container| container["ready"].as_bool() == Some(true))
        .count() as u64;
    let desired = spec["containers"]
        .as_array()
        .map_or(containers.len(), Vec::len) as u64;
    let restarts = init
        .iter()
        .chain(containers)
        .fold(0_u64, |total, container| {
            total.saturating_add(container["restartCount"].as_u64().unwrap_or_default())
        });
    let phase = text(&status["phase"]).unwrap_or("Unknown");
    let reason = text(&status["reason"]);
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
        restarts: Some(restarts),
    }
}

fn container_issue(container: &Value, failed_pod: bool) -> Option<&str> {
    let state = &container["state"];
    text(&state["waiting"]["reason"])
        .filter(|reason| !failed_pod || !matches!(*reason, "PodInitializing" | "ContainerCreating"))
        .or_else(|| text(&state["terminated"]["reason"]))
        .filter(|reason| *reason != "Completed")
}

fn job_health(spec: &Value, status: &Value) -> Health {
    let label = if condition(status, "Failed") == Some("True") {
        "Failed"
    } else if condition(status, "Complete") == Some("True") {
        "Complete"
    } else if spec["suspend"] == true {
        "Suspended"
    } else if status["active"].as_u64().unwrap_or_default() > 0 {
        "Running"
    } else {
        "Pending"
    };
    Health {
        status: label.into(),
        ready: Some((
            status["succeeded"].as_u64().unwrap_or_default(),
            spec["completions"].as_u64().unwrap_or(1),
        )),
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

fn condition<'a>(status: &'a Value, kind: &str) -> Option<&'a str> {
    items(&status["conditions"])
        .iter()
        .find(|condition| condition["type"] == kind)
        .and_then(|condition| text(&condition["status"]))
}

fn items(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}
