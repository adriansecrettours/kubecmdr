use crate::{items, text, Resource};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortEntry {
    pub port: u16,
    #[serde(rename = "nodePort", skip_serializing_if = "Option::is_none")]
    pub node_port: Option<u16>,
    pub protocol: String,
    pub label: String,
    pub target: Option<String>,
}

fn number(value: &Resource) -> Option<u16> {
    u16::try_from(value.as_u64()?).ok().filter(|n| *n > 0)
}

pub fn entries(object: &Resource) -> Vec<PortEntry> {
    let spec = &object["spec"];
    let mut entries = Vec::new();
    if object["kind"] == "Pod" {
        let mut seen = HashSet::new();
        for key in ["containers", "initContainers", "ephemeralContainers"] {
            for container in items(&spec[key]) {
                for declaration in items(&container["ports"]) {
                    let Some(port) = number(&declaration["containerPort"]) else {
                        continue;
                    };
                    let protocol = text(&declaration["protocol"]).unwrap_or("TCP");
                    if seen.insert((port, protocol)) {
                        entries.push(PortEntry {
                            port,
                            node_port: None,
                            protocol: protocol.into(),
                            label: format!("{port}/{protocol}"),
                            target: None,
                        });
                    }
                }
            }
        }
    } else if object["kind"] == "Service" {
        for declaration in items(&spec["ports"]) {
            let Some(port) = number(&declaration["port"]) else {
                continue;
            };
            let protocol = text(&declaration["protocol"]).unwrap_or("TCP");
            let node_port = number(&declaration["nodePort"]);
            let label = format!("{}/{protocol}", port_numbers(port, node_port));
            let target = &declaration["targetPort"];
            entries.push(PortEntry {
                port,
                node_port,
                protocol: protocol.into(),
                label,
                target: text(target)
                    .map(str::to_owned)
                    .or_else(|| number(target).map(|n| n.to_string())),
            });
        }
    }
    entries
}

pub(super) fn port_numbers(port: u16, node_port: Option<u16>) -> String {
    match node_port {
        Some(node) => format!("{port}:{node}"),
        None => port.to_string(),
    }
}
