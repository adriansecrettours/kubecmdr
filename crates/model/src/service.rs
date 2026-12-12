use crate::{items, text, Resource};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceFields {
    pub cluster_ip: String,
    pub external_ip: String,
    pub ports: String,
}

fn display(values: &[impl AsRef<str>]) -> String {
    if values.is_empty() {
        return "—".into();
    }
    values
        .iter()
        .map(AsRef::as_ref)
        .collect::<Vec<_>>()
        .join(", ")
}

pub fn service_fields(object: &Resource) -> Option<ServiceFields> {
    if object["kind"] != "Service" || object["apiVersion"] != "v1" {
        return None;
    }
    let spec = &object["spec"];
    let mut cluster: Vec<_> = items(&spec["clusterIPs"]).iter().filter_map(text).collect();
    if cluster.is_empty() {
        cluster.extend(text(&spec["clusterIP"]));
    }

    let mut external: Vec<_> = items(&spec["externalIPs"])
        .iter()
        .filter_map(text)
        .collect();
    if spec["type"] == "ExternalName" {
        external.extend(text(&spec["externalName"]));
    }
    let configured = external.len();
    for entry in items(&object["status"]["loadBalancer"]["ingress"]) {
        external.extend(text(&entry["ip"]));
        external.extend(text(&entry["hostname"]));
    }
    if spec["type"] == "LoadBalancer" && external.len() == configured {
        external.push("Pending");
    }
    let mut seen = HashSet::new();
    external.retain(|address| seen.insert(*address));

    Some(ServiceFields {
        cluster_ip: display(&cluster),
        external_ip: display(&external),
        ports: service_ports(items(&spec["ports"])),
    })
}

fn service_ports(ports: &[Resource]) -> String {
    let mut groups: Vec<(&str, Vec<String>)> = Vec::new();
    for port in ports {
        let Some(number) = port["port"].as_u64() else {
            continue;
        };
        let protocol = text(&port["protocol"]).unwrap_or("TCP");
        let value = match port["nodePort"].as_u64().filter(|n| *n > 0) {
            Some(node) => format!("{number}:{node}"),
            None => number.to_string(),
        };
        if let Some((_, values)) = groups.iter_mut().find(|(key, _)| *key == protocol) {
            values.push(value);
        } else {
            groups.push((protocol, vec![value]));
        }
    }
    let labels: Vec<_> = groups
        .into_iter()
        .map(|(protocol, values)| format!("{}/{protocol}", values.join(", ")))
        .collect();
    display(&labels)
}
