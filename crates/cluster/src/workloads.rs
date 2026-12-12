use crate::{
    allocation::add_pod,
    client::{failure, invalid},
    policy::Read,
    watch::with_type,
    Cluster,
};
use futures_util::{stream, StreamExt};
use kubecmdr_core::{Feed, KResult, Kind, NodeAllocation, Payload, WorkloadChart};
use kubecmdr_model::{workload_status, WorkloadStatus};
use std::collections::{BTreeMap, HashSet};
use tokio::time::{timeout, Duration};
use tokio_util::sync::CancellationToken;

const WORKLOADS: [(&str, &str, &str); 7] = [
    ("", "pods", "Pod"),
    ("apps", "deployments", "Deployment"),
    ("apps", "daemonsets", "DaemonSet"),
    ("apps", "statefulsets", "StatefulSet"),
    ("apps", "replicasets", "ReplicaSet"),
    ("batch", "jobs", "Job"),
    ("batch", "cronjobs", "CronJob"),
];

#[derive(Default)]
struct Totals {
    counts: BTreeMap<WorkloadStatus, u32>,
    allocations: Option<BTreeMap<String, NodeAllocation>>,
}

impl Cluster {
    async fn workload_list(&self, kind: &Kind) -> KResult<Totals> {
        let mut totals = Totals {
            allocations: (kind.kind == "Pod").then(BTreeMap::new),
            ..Default::default()
        };
        let version = if kind.group.is_empty() {
            kind.version.clone()
        } else {
            format!("{}/{}", kind.group, kind.version)
        };
        let mut uids = HashSet::new();
        let mut cursors = HashSet::new();
        let mut cursor = String::new();
        for _ in 0..128 {
            let mut page = self.json(Read::List(kind, None, &cursor)).await?;
            for item in page["items"].as_array_mut().ok_or_else(invalid)? {
                for field in ["kind", "apiVersion"] {
                    if item.get(field).is_some_and(|value| !value.is_string()) {
                        return Err(invalid());
                    }
                }
                let object = with_type(item.take(), kind)?;
                let uid = object["metadata"]["uid"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .ok_or_else(invalid)?;
                if object["kind"] != kind.kind
                    || object["apiVersion"] != version
                    || uids.len() >= 64_000
                    || !uids.insert(uid.to_owned())
                {
                    return Err(invalid());
                }
                let status = workload_status(&object).ok_or_else(invalid)?;
                *totals.counts.entry(status).or_default() += 1;
                if let Some(nodes) = &mut totals.allocations {
                    add_pod(nodes, &object);
                }
            }
            if page.get("metadata").is_some_and(|meta| !meta.is_object()) {
                return Err(invalid());
            }
            let next = &page["metadata"]["continue"];
            if next.is_null() || next == "" {
                let remaining = &page["metadata"]["remainingItemCount"];
                if !remaining.is_null() && remaining.as_u64() != Some(0) {
                    return Err(invalid());
                }
                return Ok(totals);
            }
            cursor = next
                .as_str()
                .filter(|s| s.len() <= 16_384)
                .ok_or_else(invalid)?
                .to_owned();
            if !cursors.insert(cursor.clone()) {
                return Err(invalid());
            }
        }
        Err(invalid())
    }

    pub fn workloads(&self, generation: u64, cancel: CancellationToken) -> Feed {
        let cluster = self.clone();
        self.snapshot_feed(generation, cancel, async move {
            let kinds = cluster.kinds().await?;
            let cluster = &cluster;
            let requests = WORKLOADS.map(|(group, plural, name)| {
                let source = kinds.iter().find(|k| {
                    k.namespaced && k.group == group && k.plural == plural && k.kind == name
                });
                async move {
                    let result = match source {
                        Some(kind) => timeout(Duration::from_secs(10), cluster.workload_list(kind))
                            .await
                            .unwrap_or_else(|_| Err(failure(0))),
                        None => Err(failure(404)),
                    };
                    let error = result.as_ref().err().map(|e| e.code.clone());
                    let totals = result.unwrap_or_default();
                    let chart = WorkloadChart {
                        kind: name.into(),
                        resource: source.map(|k| k.id),
                        counts: totals.counts,
                        error,
                    };
                    (chart, totals.allocations)
                }
            });
            let mut reads = stream::iter(requests).buffered(4);
            let mut charts = Vec::with_capacity(WORKLOADS.len());
            let mut allocations = None;
            while let Some((chart, nodes)) = reads.next().await {
                charts.push(chart);
                allocations = allocations.or(nodes);
            }
            Ok(Payload::Workloads {
                charts,
                allocations,
            })
        })
    }
}
