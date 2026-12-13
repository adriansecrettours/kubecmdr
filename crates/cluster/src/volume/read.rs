use super::job::HelperTarget;
use crate::{files, policy::Read, Cluster};
use kubecmdr_core::{AppError, FileResult, KResult};
use serde_json::Value;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadOp {
    List,
    Preview,
}

pub(crate) fn physical(path: &str) -> KResult<String> {
    files::validate_path(path)?;
    Ok(format!("/volume{}", path.trim_end_matches('/')))
}

impl HelperTarget {
    fn destination(&self, pod: &Value) -> KResult<(&str, &str, &str)> {
        self.check_pod(pod)?;
        Ok((self.namespace(), self.pod(), self.container()))
    }

    pub(crate) async fn checked_destination(
        &self,
        cluster: &Cluster,
    ) -> KResult<(&str, &str, &str)> {
        let pod = cluster
            .json(Read::HelperPod(self.namespace(), self.pod()))
            .await?;
        self.destination(&pod)
    }
}

impl Cluster {
    pub async fn volume_read(
        &self,
        target: &HelperTarget,
        op: ReadOp,
        path: &str,
        cancel: CancellationToken,
    ) -> KResult<FileResult> {
        self.bounded_helper(cancel, 10, async {
            let _slot = target.reads.acquire().await.map_err(|_| cancelled())?;
            files::helper_read(self, target, op, path).await
        })
        .await
    }

    pub async fn pulse(&self, target: &HelperTarget) -> KResult<()> {
        self.bounded_helper(
            CancellationToken::new(),
            5,
            files::helper_pulse(self, target),
        )
        .await
    }

    async fn bounded_helper<T>(
        &self,
        cancel: CancellationToken,
        seconds: u64,
        operation: impl std::future::Future<Output = KResult<T>>,
    ) -> KResult<T> {
        let connection = self.target.child_token();
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(cancelled()),
            _ = connection.cancelled() => Err(cancelled()),
            result=tokio::time::timeout(Duration::from_secs(seconds),operation) =>
                result.map_err(|_| AppError::new("filesTimeout","volume","Helper operation timed out.",false))?,
        }
    }
}

fn cancelled() -> AppError {
    AppError::new(
        "filesCancelled",
        "volume",
        "Helper operation cancelled.",
        false,
    )
}

#[cfg(test)]
mod volume_read {
    use super::*;
    use crate::volume::job;
    use kubecmdr_core::{AccessToken, Auth, Credential, Target, Trust};
    use serde_json::{json, Value};
    use std::sync::Arc;

    fn admitted() -> (HelperTarget, Value) {
        let (j, pod, expected) = job::volume_job::admitted();
        (job::verify(&j, &pod, &expected).unwrap(), pod)
    }

    #[test]
    fn logical_root_and_traversal() {
        assert_eq!(physical("/").unwrap(), "/volume");
        assert_eq!(physical("/-a; $(x)\nb").unwrap(), "/volume/-a; $(x)\nb");
        for p in ["/../x", "/a//b", "/a/.", "/a\0b", "a", "/a/"] {
            assert!(physical(p).is_err());
        }
    }

    use std::sync::atomic::{AtomicUsize, Ordering};
    #[derive(Default)]
    struct Pending(AtomicUsize);
    #[async_trait::async_trait]
    impl Credential for Pending {
        async fn token(&self) -> KResult<AccessToken> {
            self.0.fetch_add(1, Ordering::Relaxed);
            std::future::pending().await
        }
        async fn invalidate(&self, _: &AccessToken) {}
    }

    #[tokio::test(start_paused = true)]
    async fn cancellation_timeouts_and_two_reads_across_clones() {
        let auth = Arc::new(Pending::default());
        let cluster = Cluster::new(Arc::new(
            Target::new(
                "https://localhost",
                Trust::System,
                Auth::Credential(auth.clone()),
            )
            .unwrap(),
        ))
        .unwrap();
        let (target, _) = admitted();
        let clone = target.clone();
        let cancel = CancellationToken::new();
        let first = cluster.volume_read(&target, ReadOp::List, "/", cancel.clone());
        let second =
            cluster.volume_read(&clone, ReadOp::Preview, "/file", CancellationToken::new());
        tokio::pin!(first, second);
        assert!(futures_util::poll!(&mut first).is_pending());
        assert!(futures_util::poll!(&mut second).is_pending());
        assert_eq!(target.reads.available_permits(), 0);
        let third = cluster.volume_read(&clone, ReadOp::List, "/", cancel.clone());
        tokio::pin!(third);
        assert!(futures_util::poll!(&mut third).is_pending());
        assert_eq!(auth.0.load(Ordering::Relaxed), 2);
        let start = tokio::time::Instant::now();
        assert_eq!(
            cluster.pulse(&target).await.unwrap_err().code,
            "filesTimeout"
        );
        assert_eq!(start.elapsed(), Duration::from_secs(5));
        assert_eq!(auth.0.load(Ordering::Relaxed), 3);
        cancel.cancel();
        assert_eq!(third.await.unwrap_err().code, "filesCancelled");
        assert_eq!(first.await.unwrap_err().code, "filesCancelled");
        assert_eq!(clone.reads.available_permits(), 1);
        assert_eq!(second.await.unwrap_err().code, "filesTimeout");
        assert_eq!(start.elapsed(), Duration::from_secs(10));
        assert_eq!(clone.reads.available_permits(), 2);
    }

    #[test]
    fn rejects_replacement_or_application_before_exec() {
        let (target, mut pod) = admitted();
        assert_eq!(
            target.destination(&pod).unwrap(),
            ("orders", "browse-abc-x", "browser")
        );
        pod["metadata"]["uid"] = json!("other");
        assert!(target.destination(&pod).is_err());
        pod["metadata"]["uid"] = json!("pod-id");
        pod["metadata"]["ownerReferences"] = json!([]);
        assert!(target.destination(&pod).is_err());
    }
}
