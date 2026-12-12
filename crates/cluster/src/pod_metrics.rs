use crate::{
    client::{failure, invalid},
    info::usage,
    policy::{self, Read},
    Cluster,
};
use k8s_openapi::chrono::DateTime;
use kubecmdr_core::{ContainerUsage, Feed, KResult, Kind, ObjectRef, Payload};
use serde_json::Value;
use std::collections::HashSet;
use tokio::time::{timeout, Duration};
use tokio_util::sync::CancellationToken;

impl Cluster {
    pub fn pod_metrics(&self, object: ObjectRef, cancel: CancellationToken) -> KResult<Feed> {
        let kind = self.selected(&object)?;
        policy::pod(&kind, &object.name)?;
        let cluster = self.clone();
        Ok(
            self.snapshot_feed(object.view.generation, cancel, async move {
                timeout(Duration::from_secs(20), cluster.pod_sample(&kind, &object))
                    .await
                    .map_err(|_| failure(0))?
            }),
        )
    }

    async fn pod_sample(&self, kind: &Kind, object: &ObjectRef) -> KResult<Payload> {
        let metrics = self
            .catalog
            .get()
            .ok_or_else(invalid)?
            .pod_metrics
            .as_ref()
            .map_err(Clone::clone)?;
        // Metrics servers may omit the UID and do not accept a UID precondition.
        // Check the selected pod on both sides of the namespaced GET.
        let pod = self.get(kind, object).await?;
        if pod["kind"] != "Pod" || pod.get("apiVersion").is_some_and(|v| v != "v1") {
            return Err(invalid());
        }
        let item = self
            .json(Read::Object(
                metrics,
                object.namespace.as_deref(),
                &object.name,
            ))
            .await?;
        let meta = &item["metadata"];
        if meta["name"] != object.name
            || meta["namespace"].as_str() != object.namespace.as_deref()
            || meta.get("uid").is_some_and(|v| v != &object.uid)
        {
            return Err(failure(404));
        }
        if item.get("kind").is_some_and(|v| v != "PodMetrics")
            || item
                .get("apiVersion")
                .is_some_and(|v| v != &format!("metrics.k8s.io/{}", metrics.version))
        {
            return Err(invalid());
        }
        let (timestamp, containers) = sample(&item, &pod)?;
        let current = self.get(kind, object).await?;
        Ok(Payload::PodMetrics {
            partial: partial_sample(&current, &containers),
            timestamp,
            containers,
        })
    }
}

fn partial_sample(pod: &Value, containers: &[ContainerUsage]) -> bool {
    let sampled: HashSet<_> = containers.iter().map(|c| c.name.as_str()).collect();
    [
        "containerStatuses",
        "initContainerStatuses",
        "ephemeralContainerStatuses",
    ]
    .into_iter()
    .filter_map(|key| pod["status"][key].as_array())
    .flatten()
    .any(|status| {
        status["state"]["running"].is_object()
            && !status["name"]
                .as_str()
                .is_some_and(|name| sampled.contains(name))
    })
}

fn sample(item: &Value, pod: &Value) -> KResult<(Option<String>, Vec<ContainerUsage>)> {
    let timestamp = match &item["timestamp"] {
        Value::Null => None,
        Value::String(s) if s.len() <= 64 => {
            let time = DateTime::parse_from_rfc3339(s).map_err(|_| invalid())?;
            if let Some(created) = pod["metadata"]["creationTimestamp"].as_str() {
                if time < DateTime::parse_from_rfc3339(created).map_err(|_| invalid())? {
                    return Err(failure(404));
                }
            }
            Some(s.clone())
        }
        _ => return Err(invalid()),
    };
    let names: HashSet<_> = ["containers", "initContainers", "ephemeralContainers"]
        .into_iter()
        .filter_map(|key| pod["spec"][key].as_array())
        .flatten()
        .filter_map(|container| container["name"].as_str())
        .collect();
    let containers = measurements(item)?;
    if containers.iter().any(|c| !names.contains(c.name.as_str())) {
        return Err(invalid());
    }
    Ok((timestamp, containers))
}

pub(crate) fn measurements(item: &Value) -> KResult<Vec<ContainerUsage>> {
    let mut names = HashSet::new();
    let mut containers = Vec::new();
    for entry in item["containers"].as_array().ok_or_else(invalid)? {
        let name = entry["name"].as_str().ok_or_else(invalid)?;
        if !policy::segment(name)
            || name.contains('.')
            || name.len() > 63
            || !names.insert(name)
            || !entry["usage"].is_object()
        {
            return Err(invalid());
        }
        let (cpu, memory) = usage(entry);
        containers.push(ContainerUsage {
            name: name.into(),
            cpu,
            memory,
        });
    }
    if containers.is_empty() {
        return Err(invalid());
    }
    Ok(containers)
}

#[test]
fn missing_running_containers_make_samples_partial() {
    use serde_json::json;
    let containers = [ContainerUsage {
        name: "worker".into(),
        cpu: Some(0.),
        memory: None,
    }];
    for key in [
        "containerStatuses",
        "initContainerStatuses",
        "ephemeralContainerStatuses",
    ] {
        let mut pod = json!({"status":{key:[
            {"name":"worker","state":{"running":{}}},
            {"name":"sidecar","state":{"waiting":{}}},
            {"name":"done","state":{"terminated":{}}}
        ]}});
        assert!(!partial_sample(&pod, &containers), "{key}");
        pod["status"][key][1]["state"] = json!({"running":{}});
        assert!(partial_sample(&pod, &containers), "{key}");
    }
}
