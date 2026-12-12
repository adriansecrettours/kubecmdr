use crate::info::{quantity, GIB};
use kubecmdr_core::{Allocation, NodeAllocation};
use serde_json::Value;
use std::collections::BTreeMap;

pub(crate) fn add_pod(nodes: &mut BTreeMap<String, NodeAllocation>, pod: &Value) {
    let spec = &pod["spec"];
    let Some(name) = spec["nodeName"].as_str().filter(|n| !n.is_empty()) else {
        return;
    };
    if matches!(
        pod["status"]["phase"].as_str(),
        Some("Succeeded" | "Failed")
    ) {
        return;
    }
    let node = nodes.entry(name.to_owned()).or_default();
    add_resource(&mut node.cpu, spec, "cpu", 1.0);
    add_resource(&mut node.memory, spec, "memory", GIB);
}

fn add_resource(total: &mut Allocation, spec: &Value, resource: &str, unit: f64) {
    let overhead = spec["overhead"].get(resource).map_or(Some(0.0), quantity);
    let request = effective(spec, "requests", resource);
    total.requested = total
        .requested
        .zip(request.amount)
        .zip(overhead)
        .map(|((sum, amount), extra)| sum + (amount + extra) / unit);

    let limit = effective(spec, "limits", resource);
    total.missing_limits += u32::from(limit.missing);
    if limit.configured && !total.invalid_limit {
        total.limit = limit.amount.and_then(|amount| {
            let extra = if amount > 0.0 { overhead? } else { 0.0 };
            Some(total.limit.unwrap_or_default() + (amount + extra) / unit)
        });
        total.invalid_limit = total.limit.is_none();
    }
}

struct Effective {
    amount: Option<f64>,
    configured: bool,
    missing: bool,
}

fn effective(spec: &Value, field: &str, resource: &str) -> Effective {
    let pod_value = spec["resources"][field].get(resource);
    if let Some(amount) = pod_value.and_then(quantity) {
        return Effective {
            amount: Some(amount),
            configured: true,
            missing: false,
        };
    }

    // A malformed override invalidates the amount but cannot establish coverage.
    let mut configured = pod_value.is_some();
    let mut missing = false;
    let mut valid = pod_value.is_none();
    let mut read = |container: &Value| {
        let Some(value) = container["resources"][field].get(resource) else {
            missing = true;
            return 0.0;
        };
        configured = true;
        quantity(value).unwrap_or_else(|| {
            valid = false;
            0.0
        })
    };

    let mut peak: f64 = 0.0;
    let mut sidecars = 0.0;
    for init in spec["initContainers"].as_array().into_iter().flatten() {
        let stage = sidecars + read(init);
        peak = peak.max(stage);
        if init["restartPolicy"] == "Always" {
            sidecars = stage;
        }
    }
    let apps: f64 = spec["containers"]
        .as_array()
        .into_iter()
        .flatten()
        .map(read)
        .sum();
    Effective {
        amount: valid.then_some(peak.max(sidecars + apps)),
        configured,
        missing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn effective_peak_and_coverage() {
        let mut nodes = BTreeMap::new();
        let mut pod = json!({"spec":{
            "nodeName":"n",
            "initContainers":[
                {"restartPolicy":"Always","resources":{"requests":{"cpu":"250m"}}},
                {"resources":{"requests":{"cpu":"1"}}}
            ],
            "containers":[{"resources":{"requests":{"cpu":"500m","memory":"512Mi"},"limits":{"cpu":"2"}}}],
            "overhead":{"cpu":"50m"}
        }});
        add_pod(&mut nodes, &pod);
        assert_eq!(nodes["n"].cpu.requested, Some(1.3));
        assert_eq!(nodes["n"].memory.requested, Some(0.5));
        assert_eq!(nodes["n"].cpu.missing_limits, 1);
        assert_eq!(nodes["n"].cpu.limit, Some(2.05));
        pod["spec"]["resources"]["limits"]["cpu"] = json!("3");
        nodes.clear();
        add_pod(&mut nodes, &pod);
        assert_eq!(nodes["n"].cpu.missing_limits, 0);
        assert_eq!(nodes["n"].cpu.limit, Some(3.05));
        assert_eq!(nodes["n"].memory.missing_limits, 1);
    }

    #[test]
    fn concurrent_sidecars_and_apps_keep_partial_subtotals() {
        let mut nodes = BTreeMap::new();
        let pod = json!({"spec":{
            "nodeName":"n",
            "initContainers":[
                {"restartPolicy":"Always","resources":{"limits":{"cpu":"1"}}},
                {"restartPolicy":"Always","resources":{"limits":{"cpu":"2"}}}
            ],
            "containers":[{"resources":{"limits":{"cpu":"500m"}}},{},{}],
            "resources":{"requests":{"memory":"1Gi"}},
            "overhead":{"memory":"256Mi"}
        }});
        add_pod(&mut nodes, &pod);
        add_pod(&mut nodes, &pod);
        let node = &nodes["n"];
        assert_eq!(node.cpu.limit, Some(7.0));
        assert_eq!(node.cpu.requested, Some(0.0));
        assert_eq!(node.cpu.missing_limits, 2);
        assert_eq!(node.memory.requested, Some(2.5));
        assert_eq!(node.memory.limit, None);
        assert!(!node.memory.invalid_limit);
        assert_eq!(node.memory.missing_limits, 2);
    }

    #[test]
    fn invalid_quantities_remain_isolated_after_later_valid_pods() {
        for field in ["requests", "limits"] {
            let mut nodes = BTreeMap::new();
            let mut pod = json!({"spec":{"nodeName":"n","containers":[{"resources":{
                "requests":{"cpu":"1","memory":"512Mi"}, "limits":{"cpu":"2","memory":"1Gi"}
            }}]}});
            let valid = pod.clone();
            pod["spec"]["containers"][0]["resources"][field]["cpu"] = json!("broken");
            add_pod(&mut nodes, &pod);
            add_pod(&mut nodes, &valid);
            let node = &nodes["n"];
            assert_eq!(node.cpu.requested, (field != "requests").then_some(2.0));
            assert_eq!(node.cpu.limit, (field != "limits").then_some(4.0));
            assert_eq!(node.cpu.invalid_limit, field == "limits");
            assert_eq!(node.memory.requested, Some(1.0));
            assert_eq!(node.memory.limit, Some(2.0));
        }
    }

    #[test]
    fn invalid_pod_limit_does_not_cover_missing_container_limits() {
        let mut nodes = BTreeMap::new();
        let pod = json!({"spec":{
            "nodeName":"n", "containers":[{}],
            "resources":{"limits":{"cpu":"invalid","memory":"0"}},
            "overhead":{"memory":"128Mi"}
        }});
        add_pod(&mut nodes, &pod);
        assert!(nodes["n"].cpu.invalid_limit);
        assert_eq!(nodes["n"].cpu.missing_limits, 1);
        assert_eq!(nodes["n"].memory.limit, Some(0.0));
    }

    #[test]
    fn only_assigned_nonterminal_pods_including_deleting() {
        let mut nodes = BTreeMap::new();
        let mut pod = json!({"metadata":{"deletionTimestamp":"2026-01-01T00:00:00Z"},
            "spec":{"containers":[{}]},"status":{"phase":"Running"}});
        add_pod(&mut nodes, &pod);
        pod["spec"]["nodeName"] = json!("");
        add_pod(&mut nodes, &pod);
        pod["spec"]["nodeName"] = json!("n");
        add_pod(&mut nodes, &pod);
        for phase in ["Failed", "Succeeded"] {
            pod["status"]["phase"] = json!(phase);
            add_pod(&mut nodes, &pod);
        }
        assert_eq!(nodes.len(), 1);
        assert_eq!(nodes["n"].cpu.missing_limits, 1);
    }
}
