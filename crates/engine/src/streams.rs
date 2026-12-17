use super::*;

impl Engine {
    pub async fn subscribe(&self, id: SessionId, request: Subscription) -> KResult<Feed> {
        if let Subscription::PodShell { object, container } = request {
            return self.start_shell(id, object, container);
        }
        let owner = self.owner(id)?;
        let connection = match &request {
            Subscription::VolumeStatus { handle } => {
                return self.attach_volume(id, &owner, handle.as_str()).await
            }
            Subscription::VolumeRead {
                handle,
                path,
                action,
            } => return self.volume_read(id, &owner, handle.as_str(), path.clone(), *action),
            Subscription::PodShell { .. } => unreachable!(),
            Subscription::Routes { view, .. }
            | Subscription::Flux { view, .. }
            | Subscription::Workloads { view }
            | Subscription::ClusterInfo { view }
            | Subscription::ClusterHistory { view } => view.connection,
            Subscription::PodUsage { view }
            | Subscription::View { view }
            | Subscription::Namespaces { view, .. } => view.connection,
            Subscription::PodLogs { object, .. }
            | Subscription::PodFiles { object, .. }
            | Subscription::PodMetrics { object }
            | Subscription::FluxGraph { object }
            | Subscription::PodHistory { object } => object.view.connection,
        };
        let (cluster, cancel) = self.cluster(id, &owner, connection)?;
        let signal = cancel.clone();
        let feed = match request {
            Subscription::VolumeStatus { .. } | Subscription::VolumeRead { .. } => unreachable!(),
            Subscription::PodShell { .. } => unreachable!(),
            Subscription::ClusterHistory { view } => cluster.history(view.generation, None, cancel),
            Subscription::PodFiles {
                object,
                container,
                path,
                action,
            } => {
                if !owner.files_allowed
                    || owner.state.lock().unwrap().files_enabled != Some(connection)
                {
                    return Err(AppError::new(
                        "filesDisabled",
                        "files",
                        "Files are disabled for this connection.",
                        false,
                    ));
                }
                let permit = owner.file_slots.clone().try_acquire_owned().map_err(|_| {
                    AppError::new(
                        "filesBusy",
                        "files",
                        "Two file operations are already in progress.",
                        true,
                    )
                })?;
                let reader = cluster.clone();
                Ok(
                    cluster.snapshot_feed(object.view.generation, cancel.clone(), async move {
                        let _permit = permit;
                        let result = reader
                            .read_file_action(&object, &container, &path, action, cancel)
                            .await?;
                        Ok(Payload::PodFiles { result })
                    }),
                )
            }
            Subscription::PodHistory { object } => {
                cluster.history(object.view.generation, Some(object), cancel)
            }
            Subscription::Routes { view, namespaces } => {
                Ok(cluster.routes(view.generation, namespaces, cancel))
            }
            Subscription::FluxGraph { object } => Ok(cluster.flux_graph(object, cancel)),
            Subscription::Flux { view, parent } => {
                if let Some(object) = &parent {
                    if object.view.connection != view.connection
                        || object.view.generation != view.generation
                    {
                        return Err(AppError::new(
                            "invalidResource",
                            "kubernetes",
                            "Mismatched Flux parent.",
                            false,
                        ));
                    }
                }
                Ok(cluster.flux(view.generation, parent, cancel))
            }
            Subscription::Workloads { view } => Ok(cluster.workloads(view.generation, cancel)),
            Subscription::ClusterInfo { view } => Ok(cluster.cluster_info(view.generation, cancel)),
            Subscription::PodUsage { view } => cluster.pod_usage(view, cancel),
            Subscription::PodMetrics { object } => cluster.pod_metrics(object, cancel),
            Subscription::View { view } => cluster.watch(view, cancel).await,
            Subscription::Namespaces { view, namespaces } => {
                cluster.watch_namespaces(view, namespaces, cancel).await
            }
            Subscription::PodLogs {
                object,
                container,
                follow,
                previous,
            } => {
                cluster
                    .logs(&object, &container, follow, previous, cancel)
                    .await
            }
        }?;
        if signal.is_cancelled() {
            return Err(obsolete());
        }
        Ok(feed)
    }
}
