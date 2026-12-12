use crate::{condition, items, text, Resource};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WorkloadStatus {
    Running,
    Succeeded,
    Failed,
    Pending,
    Error,
    NotReady,
    Ready,
    Suspended,
    Scheduled,
    Terminating,
    Unknown,
}

use WorkloadStatus::*;

/// Exclusive chart and filter category. Unsupported resources have no category.
pub fn workload_status(object: &Resource) -> Option<WorkloadStatus> {
    let version = text(&object["apiVersion"])?;
    let kind = text(&object["kind"])?;
    let group = version.split_once('/').map(|(group, _)| group);
    let spec = &object["spec"];
    let status = &object["status"];
    let category = match (group, kind) {
        (None, "Pod") if version == "v1" => pod_status(spec, status),
        (Some("apps"), "Deployment" | "StatefulSet" | "ReplicaSet") => {
            let field = if kind == "Deployment" {
                "availableReplicas"
            } else {
                "readyReplicas"
            };
            // Kubernetes omits zero replica counters from populated status objects.
            let ready = match status.get(field) {
                Some(value) => value.as_u64(),
                None if status.as_object().is_some_and(|s| !s.is_empty()) => Some(0),
                None => None,
            };
            readiness(ready, spec["replicas"].as_u64())
        }
        (Some("apps"), "DaemonSet") => readiness(
            status["numberReady"].as_u64(),
            status["desiredNumberScheduled"].as_u64(),
        ),
        (Some("batch"), "Job") => job_status(spec, status),
        (Some("batch"), "CronJob") if spec["suspend"] == true => Suspended,
        (Some("batch"), "CronJob") => Scheduled,
        _ => return None,
    };
    Some(
        if text(&object["metadata"]["deletionTimestamp"]).is_some() {
            Terminating
        } else {
            category
        },
    )
}

fn readiness(ready: Option<u64>, desired: Option<u64>) -> WorkloadStatus {
    match (ready, desired) {
        (_, Some(0)) => Ready,
        (Some(n), Some(target)) if n >= target => Ready,
        (Some(_), Some(_)) => NotReady,
        _ => Unknown,
    }
}

fn pod_status(spec: &Resource, status: &Resource) -> WorkloadStatus {
    let phase = text(&status["phase"]);
    match phase {
        Some("Succeeded") => return Succeeded,
        Some("Failed") => return Failed,
        _ => {}
    }
    let containers = items(&status["containerStatuses"]);
    let init = items(&status["initContainerStatuses"]);
    if init.iter().chain(containers).any(|container| {
        matches!(
            text(&container["state"]["waiting"]["reason"]),
            Some("CrashLoopBackOff" | "ErrImagePull" | "ImagePullBackOff")
        )
    }) {
        return Error;
    }
    match phase {
        Some("Pending") => return Pending,
        Some("Running") => {}
        _ => return Unknown,
    }
    let sidecars = items(&spec["initContainers"])
        .iter()
        .filter(|c| c["restartPolicy"] == "Always")
        .map(|c| {
            let name = text(&c["name"])?;
            let sidecar = init.iter().find(|s| s["name"] == name)?;
            sidecar["ready"].as_bool()
        });
    let mut missing = containers.is_empty() || containers.len() < items(&spec["containers"]).len();
    for ready in containers
        .iter()
        .map(|c| c["ready"].as_bool())
        .chain(sidecars)
    {
        match ready {
            Some(false) => return NotReady,
            None => missing = true,
            Some(true) => {}
        }
    }
    if missing {
        Unknown
    } else {
        Running
    }
}

pub(super) fn job_status(spec: &Resource, status: &Resource) -> WorkloadStatus {
    if condition(status, "Failed") == Some("True") {
        Failed
    } else if condition(status, "Complete") == Some("True") {
        Succeeded
    } else if spec["suspend"] == true {
        Suspended
    } else if status["active"].as_u64().unwrap_or_default() > 0 {
        Running
    } else {
        Pending
    }
}
