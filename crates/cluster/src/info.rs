use crate::{
    client::{failure, invalid},
    policy::{segment, Read},
    Cluster,
};
use kubecmdr_core::{Feed, Frame, KResult, Kind, NodeSummary, Payload, SubscriptionId};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use tokio::time::{timeout, Duration};
use tokio_util::sync::CancellationToken;

pub(crate) const GIB: f64 = 1073741824.;

pub(crate) fn quantity(value: &Value) -> Option<f64> {
    let text = value.as_str()?;
    let (number, scale) = match text.find(|c: char| c.is_ascii_alphabetic()) {
        None => (text, 1.),
        Some(i) => {
            let (number, suffix) = text.split_at(i);
            let scale = match suffix {
                "n" => 1e-9,
                "u" => 1e-6,
                "m" => 1e-3,
                "k" => 1e3,
                "M" => 1e6,
                "G" => 1e9,
                "T" => 1e12,
                "P" => 1e15,
                "E" => 1e18,
                "Ki" => 1024.,
                "Mi" => 1024. * 1024.,
                "Gi" => GIB,
                "Ti" => GIB * 1024.,
                "Pi" => GIB * 1024. * 1024.,
                "Ei" => GIB * GIB,
                _ if suffix.starts_with(['e', 'E']) => 10f64.powi(suffix[1..].parse().ok()?),
                _ => return None,
            };
            (number, scale)
        }
    };
    let n = number.parse::<f64>().ok()? * scale;
    (0.0..=i64::MAX as f64).contains(&n).then_some(n)
}

fn node(item: &Value) -> NodeSummary {
    let status = &item["status"];
    let ready = status["conditions"]
        .as_array()
        .and_then(|conditions| conditions.iter().find(|c| c["type"] == "Ready"))
        .and_then(|c| match c["status"].as_str()? {
            "True" => Some(true),
            "False" => Some(false),
            _ => None,
        });
    NodeSummary {
        ready,
        allocatable_cpu: quantity(&status["allocatable"]["cpu"]),
        allocatable_memory: quantity(&status["allocatable"]["memory"]).map(|n| n / GIB),
        ..Default::default()
    }
}

pub(crate) fn usage(item: &Value) -> (Option<f64>, Option<f64>) {
    let usage = &item["usage"];
    (
        quantity(&usage["cpu"]),
        quantity(&usage["memory"]).map(|n| n / GIB),
    )
}

fn metrics(item: &Value) -> NodeSummary {
    let (cpu, memory) = usage(item);
    NodeSummary {
        cpu,
        memory,
        timestamp: item["timestamp"]
            .as_str()
            .filter(|s| s.len() <= 64)
            .map(str::to_owned),
        ..Default::default()
    }
}

type Nodes = BTreeMap<String, NodeSummary>;

impl Cluster {
    // Normalize page by page rather than retaining full Node objects, which include image lists.
    async fn node_list(
        &self,
        source: &KResult<Kind>,
        project: fn(&Value) -> NodeSummary,
    ) -> KResult<Nodes> {
        let kind = source.as_ref().map_err(Clone::clone)?;
        let mut nodes = Nodes::new();
        let mut cursor = String::new();
        let mut seen = HashSet::new();
        for _ in 0..128 {
            let page = self.json(Read::List(kind, None, &cursor)).await?;
            for item in page["items"].as_array().ok_or_else(invalid)? {
                let name = item["metadata"]["name"]
                    .as_str()
                    .filter(|s| segment(s))
                    .ok_or_else(invalid)?;
                if nodes.len() >= 64000 || nodes.insert(name.to_owned(), project(item)).is_some() {
                    return Err(invalid());
                }
            }
            let next = &page["metadata"]["continue"];
            if next.is_null() || next == "" {
                return Ok(nodes);
            }
            cursor = next
                .as_str()
                .filter(|s| s.len() <= 16384)
                .ok_or_else(invalid)?
                .to_owned();
            if !seen.insert(cursor.clone()) {
                return Err(invalid());
            }
        }
        Err(invalid())
    }

    async fn summary(&self) -> KResult<Payload> {
        let catalog = self.catalog.get().ok_or_else(invalid)?;
        let read = |source, project| async move {
            timeout(Duration::from_secs(20), self.node_list(source, project))
                .await
                .unwrap_or_else(|_| Err(failure(0)))
        };
        let (nodes, samples) =
            tokio::join!(read(&catalog.nodes, node), read(&catalog.metrics, metrics));
        let nodes_error = nodes.as_ref().err().map(|e| e.code.clone());
        let metrics_error = samples.as_ref().err().map(|e| e.code.clone());
        let mut rows = nodes.unwrap_or_default();
        for (name, sample) in samples.unwrap_or_default() {
            // A successful core list defines membership, even when it is empty.
            if nodes_error.is_some() {
                rows.insert(name, sample);
            } else if let Some(row) = rows.get_mut(&name) {
                row.cpu = sample.cpu;
                row.memory = sample.memory;
                row.timestamp = sample.timestamp;
            }
        }
        let nodes = rows
            .into_iter()
            .map(|(name, row)| NodeSummary { name, ..row })
            .collect();
        Ok(Payload::ClusterInfo {
            nodes,
            nodes_error,
            metrics_error,
        })
    }

    // One snapshot per subscription lets both transports cancel pending reads on navigation.
    pub fn cluster_info(&self, generation: u64, cancel: CancellationToken) -> Feed {
        let cluster = self.clone();
        self.snapshot_feed(generation, cancel, async move { cluster.summary().await })
    }

    pub(crate) fn snapshot_feed(
        &self,
        generation: u64,
        cancel: CancellationToken,
        read: impl std::future::Future<Output = KResult<Payload>> + Send + 'static,
    ) -> Feed {
        let (tx, feed) = Feed::channel(cancel.clone());
        let target = self.target.child_token();
        tokio::spawn(async move {
            let result = tokio::select! {
                biased;
                _ = cancel.cancelled() => return,
                _ = target.cancelled() => return,
                result = read => result,
            };
            let subscription = SubscriptionId::new();
            let frame = |sequence, payload| Frame {
                subscription,
                generation,
                sequence,
                payload,
            };
            let ok = result.is_ok();
            if tx
                .send(result.map(|payload| frame(1, payload)))
                .await
                .is_ok()
                && ok
            {
                let _ = tx.send(Ok(frame(2, Payload::End))).await;
            }
        });
        feed
    }
}
