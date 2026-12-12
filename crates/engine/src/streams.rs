use super::*;

impl Engine {
    pub async fn subscribe(&self, id: SessionId, request: Subscription) -> KResult<Feed> {
        let owner = self.owner(id)?;
        let connection = match &request {
            Subscription::View { view } => view.connection,
            Subscription::PodLogs { object, .. } => object.view.connection,
        };
        let (cluster, cancel) = self.cluster(id, &owner, connection)?;
        match request {
            Subscription::View { view } => cluster.watch(view, cancel).await,
            Subscription::PodLogs {
                object,
                container,
                follow,
            } => cluster.logs(&object, &container, follow, cancel).await,
        }
    }
}
