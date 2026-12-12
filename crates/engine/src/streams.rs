use super::*;

impl Engine {
    pub async fn subscribe(&self, id: SessionId, request: Subscription) -> KResult<Feed> {
        let owner = self.owner(id)?;
        let connection = match &request {
            Subscription::ClusterInfo { view } => view.connection,
            Subscription::View { view } | Subscription::Namespaces { view, .. } => view.connection,
            Subscription::PodLogs { object, .. } | Subscription::PodMetrics { object } => {
                object.view.connection
            }
        };
        let (cluster, cancel) = self.cluster(id, &owner, connection)?;
        match request {
            Subscription::ClusterInfo { view } => Ok(cluster.cluster_info(view.generation, cancel)),
            Subscription::PodMetrics { object } => cluster.pod_metrics(object, cancel),
            Subscription::View { view } => cluster.watch(view, cancel).await,
            Subscription::Namespaces { view, namespaces } => {
                cluster.watch_namespaces(view, namespaces, cancel).await
            }
            Subscription::PodLogs {
                object,
                container,
                follow,
            } => cluster.logs(&object, &container, follow, cancel).await,
        }
    }
}
