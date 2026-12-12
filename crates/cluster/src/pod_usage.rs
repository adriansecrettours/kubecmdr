use crate::{
    client::{failure, invalid},
    pod_metrics::measurements,
    policy::{self, Read},
    Cluster,
};
use kubecmdr_core::{Feed, KResult, Payload, PodUsageSample, View};
use std::collections::HashSet;
use tokio::time::{timeout, Duration};
use tokio_util::sync::CancellationToken;

impl Cluster {
    pub fn pod_usage(&self, view: View, cancel: CancellationToken) -> KResult<Feed> {
        policy::pod_kind(&self.resolve(&view)?)?;
        let cluster = self.clone();
        Ok(self.snapshot_feed(view.generation, cancel, async move {
            timeout(
                Duration::from_secs(20),
                cluster.list_usage(view.namespace.as_deref()),
            )
            .await
            .map_err(|_| failure(0))?
        }))
    }

    async fn list_usage(&self, scope: Option<&str>) -> KResult<Payload> {
        let kind = self
            .catalog
            .get()
            .ok_or_else(invalid)?
            .pod_usage
            .as_ref()
            .map_err(Clone::clone)?;
        let version = format!("metrics.k8s.io/{}", kind.version);
        let mut samples = Vec::new();
        let mut identities = HashSet::new();
        let mut cursors = HashSet::new();
        let mut cursor = String::new();
        for _ in 0..128 {
            let page = self.json(Read::List(kind, scope, &cursor)).await?;
            if page.get("kind").is_some_and(|v| v != "PodMetricsList")
                || page.get("apiVersion").is_some_and(|v| v != &version)
                || page.get("metadata").is_some_and(|v| !v.is_object())
            {
                return Err(invalid());
            }
            for item in page["items"].as_array().ok_or_else(invalid)? {
                let meta = &item["metadata"];
                let namespace = meta["namespace"].as_str().ok_or_else(invalid)?;
                let name = meta["name"].as_str().ok_or_else(invalid)?;
                if item.get("kind").is_some_and(|v| v != "PodMetrics")
                    || item.get("apiVersion").is_some_and(|v| v != &version)
                    || !policy::segment(name)
                    || !policy::segment(namespace)
                    || scope.is_some_and(|ns| ns != namespace)
                    || identities.len() >= 64_000
                    || !identities.insert(format!("{namespace}/{name}"))
                {
                    return Err(invalid());
                }
                // Omit incomplete rows without losing healthy neighbors.
                let Some(timestamp) = item["timestamp"].as_str().filter(|s| s.len() <= 64) else {
                    continue;
                };
                let Ok(containers) = measurements(item) else {
                    continue;
                };
                let uid = match meta.get("uid") {
                    None => None,
                    Some(v) => Some(v.as_str().ok_or_else(invalid)?.to_owned()),
                };
                samples.push(PodUsageSample {
                    namespace: namespace.into(),
                    name: name.into(),
                    uid,
                    timestamp: timestamp.into(),
                    containers,
                });
            }
            let next = &page["metadata"]["continue"];
            if next.is_null() || next == "" {
                if page["metadata"]
                    .get("remainingItemCount")
                    .is_some_and(|v| v != 0)
                {
                    return Err(invalid());
                }
                return Ok(Payload::PodUsage { samples });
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
}
