use crate::{client::invalid, policy, Cluster};
use k8s_openapi::chrono::DateTime;
use kubecmdr_core::{
    AppError, Feed, HistoryPod, HistorySource, KResult, Kind, MetricHistory, ObjectRef, Payload,
};
use tokio::time::{timeout, Duration};
use tokio_util::sync::CancellationToken;

impl Cluster {
    pub fn history(
        &self,
        generation: u64,
        object: Option<ObjectRef>,
        cancel: CancellationToken,
    ) -> KResult<Feed> {
        let source = self.target.history.clone().ok_or_else(|| {
            AppError::new(
                "unavailable",
                "monitoring",
                "Cloud Monitoring is unavailable for this connection.",
                false,
            )
        })?;
        let pod = if let Some(object) = object {
            let kind = self.selected(&object)?;
            policy::pod(&kind, &object.name)?;
            Some((kind, object))
        } else {
            None
        };
        let cluster = self.clone();
        Ok(self.snapshot_feed(generation, cancel, async move {
            let read = async {
                match pod {
                    Some((kind, object)) => cluster.pod_history(&*source, &kind, &object).await,
                    None => source.history(None).await,
                }
            };
            let MetricHistory {
                end,
                points,
                partial,
            } = timeout(Duration::from_secs(25), read).await.map_err(|_| {
                AppError::new("network", "monitoring", "Metric history timed out.", true)
            })??;
            Ok(Payload::MetricHistory {
                end,
                points,
                partial,
            })
        }))
    }

    async fn pod_history(
        &self,
        source: &dyn HistorySource,
        kind: &Kind,
        object: &ObjectRef,
    ) -> KResult<MetricHistory> {
        // Monitoring identifies pods by name. Verify the UID on both sides of
        // the read and exclude even a partial minute from a previous pod.
        let pod = self.get(kind, object).await?;
        if pod["kind"] != "Pod" || pod.get("apiVersion").is_some_and(|v| v != "v1") {
            return Err(invalid());
        }
        let created = pod["metadata"]["creationTimestamp"]
            .as_str()
            .filter(|s| s.len() <= 64)
            .ok_or_else(invalid)?;
        let time = DateTime::parse_from_rfc3339(created).map_err(|_| invalid())?;
        // Round up so sub-millisecond creation times cannot include an older bucket.
        let created_ms = time.timestamp_millis()
            + i64::from(!time.timestamp_subsec_nanos().is_multiple_of(1_000_000));
        let mut history = source
            .history(Some(HistoryPod {
                namespace: object.namespace.clone().ok_or_else(policy::denied)?,
                name: object.name.clone(),
                created_ms,
            }))
            .await?;
        self.get(kind, object).await?;
        history
            .points
            .retain(|p| p.timestamp >= created_ms + 60_000);
        Ok(history)
    }
}

#[tokio::test(start_paused = true)]
async fn stalled_read_ends_with_a_retryable_timeout() {
    use kubecmdr_core::{AccessToken, Auth, Target, Trust};
    use std::sync::Arc;
    use tokio::time::Instant;

    struct Stalled;
    #[async_trait::async_trait]
    impl HistorySource for Stalled {
        async fn history(&self, _: Option<HistoryPod>) -> KResult<MetricHistory> {
            std::future::pending().await
        }
    }

    let cert = rcgen::generate_simple_self_signed(vec!["cluster.example".into()]).unwrap();
    let mut target = Target::new(
        "https://cluster.example",
        Trust::CaPem(cert.cert.pem().into_bytes()),
        Auth::Credential(Arc::new(AccessToken::new("synthetic"))),
    )
    .unwrap();
    target.history = Some(Arc::new(Stalled));
    let cluster = Cluster::new(Arc::new(target)).unwrap();
    let mut feed = cluster.history(1, None, CancellationToken::new()).unwrap();
    let start = Instant::now();
    let error = timeout(Duration::from_secs(26), feed.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap_err();
    assert_eq!(error.code, "network");
    assert_eq!(error.operation, "monitoring");
    assert!(error.retryable);
    assert!(start.elapsed() >= Duration::from_secs(25));
    assert!(feed.recv().await.is_none());
}
