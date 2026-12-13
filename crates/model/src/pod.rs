use crate::{items, ports, text, PortEntry};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PodFields {
    pub ports: Vec<String>,
    pub port_entries: Vec<PortEntry>,
    pub controlled_by: Option<String>,
    pub containers: Vec<ContainerIndicator>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContainerIndicator {
    pub name: String,
    pub role: String,
    pub state: String,
    pub reason: Option<String>,
    pub restarts: Option<u64>,
    pub running: bool,
}

fn indicator(name: &str, role: &str, status: &Value) -> ContainerIndicator {
    let state = &status["state"];
    let running = state["running"].is_object() || (state.is_null() && status["ready"] == true);
    let terminated = &state["terminated"];
    let waiting = &state["waiting"];
    let reason = text(&terminated["reason"]).or_else(|| text(&waiting["reason"]));
    let label = if terminated.is_object() {
        if terminated["exitCode"] == 0 {
            "completed"
        } else {
            "failed"
        }
    } else if waiting.is_object() {
        if reason.is_some_and(|s| {
            ["BackOff", "Error", "Err", "Failed", "Invalid"]
                .iter()
                .any(|token| s.contains(token))
        }) {
            "failed"
        } else {
            "waiting"
        }
    } else if running {
        if status["ready"] == true {
            "ready"
        } else {
            "unready"
        }
    } else {
        "unknown"
    };
    ContainerIndicator {
        name: name.into(),
        role: role.into(),
        state: label.into(),
        running,
        reason: reason.map(str::to_owned),
        restarts: status["restartCount"].as_u64(),
    }
}

pub fn pod_fields(object: &Value) -> Option<PodFields> {
    if object["kind"] != "Pod" || object["apiVersion"] != "v1" {
        return None;
    }
    let controlled_by = items(&object["metadata"]["ownerReferences"])
        .iter()
        .find(|o| o["controller"] == true)
        .and_then(|o| Some(format!("{}/{}", text(&o["kind"])?, text(&o["name"])?)));
    let mut containers = Vec::new();
    let port_entries = ports::entries(object);
    for (role, key, statuses) in [
        ("app", "containers", "containerStatuses"),
        ("init", "initContainers", "initContainerStatuses"),
        (
            "ephemeral",
            "ephemeralContainers",
            "ephemeralContainerStatuses",
        ),
    ] {
        let by_name: HashMap<_, _> = items(&object["status"][statuses])
            .iter()
            .filter_map(|s| Some((text(&s["name"])?, s)))
            .collect();
        for container in items(&object["spec"][key]) {
            if let Some(name) = text(&container["name"]) {
                containers.push(indicator(
                    name,
                    role,
                    by_name.get(name).copied().unwrap_or(&Value::Null),
                ));
            }
        }
    }
    Some(PodFields {
        ports: port_entries
            .iter()
            .map(|entry| entry.label.clone())
            .collect(),
        port_entries,
        controlled_by,
        containers,
    })
}
