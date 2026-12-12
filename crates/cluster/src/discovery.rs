use crate::{
    client::{failure, invalid},
    policy::{collection, denied, stream_collection, Read},
    Cluster,
};
use futures_util::{stream, StreamExt};
use kubecmdr_core::{KResult, Kind, ResourceId, View};
use std::collections::HashSet;

#[derive(Default)]
struct Discovered {
    kinds: Vec<Kind>,
    pod_get: Option<Kind>,
    edit_candidates: HashSet<ResourceId>,
}

pub(crate) struct Catalog {
    discovered: Discovered,
    pub group_errors: Vec<(String, String)>,
    pub nodes: KResult<Kind>,
    pub metrics: KResult<Kind>,
    pub pod_usage: KResult<Kind>,
    pub pod_metrics: KResult<Kind>,
}

impl Catalog {
    pub(crate) fn kinds(&self) -> &[Kind] {
        &self.discovered.kinds
    }
}

impl Cluster {
    pub async fn kinds(&self) -> KResult<Vec<Kind>> {
        self.catalog
            .get_or_try_init(|| self.discover(6))
            .await
            .map(|catalog| catalog.discovered.kinds.clone())
    }

    pub(crate) fn resolve(&self, view: &View) -> KResult<Kind> {
        let kind = self.resolve_stream(view)?;
        collection(&kind, view.namespace.as_deref())?;
        Ok(kind)
    }

    pub(crate) fn resolve_stream(&self, view: &View) -> KResult<Kind> {
        let kind = self
            .catalog
            .get()
            .and_then(|catalog| {
                catalog
                    .discovered
                    .kinds
                    .iter()
                    .find(|k| k.id == view.resource)
            })
            .ok_or_else(denied)?;
        stream_collection(kind, view.namespace.as_deref())?;
        Ok(kind.clone())
    }

    pub(crate) fn supports_edit_verbs(&self, id: ResourceId) -> bool {
        self.catalog
            .get()
            .is_some_and(|catalog| catalog.discovered.edit_candidates.contains(&id))
    }

    pub(crate) async fn discover(&self, concurrency: usize) -> KResult<Catalog> {
        let core = self.resources("", "v1").await;
        let groups = self.json(Read::Groups).await;
        let (discovered, nodes) = match core {
            Ok(discovered) => {
                let nodes = discovered
                    .kinds
                    .iter()
                    .find(|k| k.kind == "Node" && k.plural == "nodes" && !k.namespaced)
                    .cloned()
                    .ok_or_else(|| failure(404));
                (discovered, nodes)
            }
            Err(err) if groups.is_err() => return Err(err),
            Err(err) => (Discovered::default(), Err(err)),
        };
        let mut catalog = Catalog {
            discovered,
            group_errors: Vec::new(),
            nodes,
            metrics: Err(failure(404)),
            pod_usage: Err(failure(404)),
            pod_metrics: Err(failure(404)),
        };
        let groups = match groups {
            Ok(value) => value,
            Err(err) if !catalog.discovered.kinds.is_empty() => {
                catalog
                    .group_errors
                    .push(("API groups".into(), err.code.clone()));
                catalog.metrics = Err(err.clone());
                catalog.pod_usage = Err(err.clone());
                catalog.pod_metrics = Err(err);
                return Ok(catalog);
            }
            Err(err) => return Err(err),
        };
        let preferred = groups["groups"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|group| {
                Some((
                    group["name"].as_str()?.to_owned(),
                    group["preferredVersion"]["version"].as_str()?.to_owned(),
                ))
            })
            .collect::<Vec<_>>();
        let mut results = stream::iter(preferred)
            .map(|(group, version)| async move {
                let resources = self.resources(&group, &version).await;
                (group, resources)
            })
            .buffered(concurrency);
        while let Some((group, result)) = results.next().await {
            // Metrics objects lack stable UIDs and resource versions for normal views.
            if group == "metrics.k8s.io" {
                catalog.pod_metrics = result
                    .as_ref()
                    .map_err(Clone::clone)
                    .and_then(|resources| resources.pod_get.clone().ok_or_else(|| failure(404)));
                catalog.pod_usage = result.as_ref().map_err(Clone::clone).and_then(|resources| {
                    resources
                        .kinds
                        .iter()
                        .find(|k| {
                            k.kind == "PodMetrics"
                                && k.namespaced
                                && k.plural == "pods"
                                && matches!(k.version.as_str(), "v1" | "v1beta1")
                        })
                        .cloned()
                        .ok_or_else(|| failure(404))
                });
                catalog.metrics = result.and_then(|resources| {
                    resources
                        .kinds
                        .into_iter()
                        .find(|k| {
                            k.kind == "NodeMetrics"
                                && !k.namespaced
                                && k.plural == "nodes"
                                && matches!(k.version.as_str(), "v1" | "v1beta1")
                        })
                        .ok_or_else(|| failure(404))
                });
            } else if let Err(err) = result {
                catalog.group_errors.push((group, err.code));
            } else if let Ok(mut extra) = result {
                catalog.discovered.kinds.append(&mut extra.kinds);
                catalog
                    .discovered
                    .edit_candidates
                    .extend(extra.edit_candidates);
            }
        }
        Ok(catalog)
    }

    async fn resources(&self, group: &str, version: &str) -> KResult<Discovered> {
        let data = self.json(Read::Resources(group, version)).await?;
        let resources = data["resources"].as_array().ok_or_else(invalid)?;
        let mut discovered = Discovered::default();
        for resource in resources {
            let item = (|| {
                let verbs = resource["verbs"].as_array()?;
                let kind = Kind {
                    id: ResourceId::new(),
                    group: group.into(),
                    version: version.into(),
                    kind: resource["kind"].as_str()?.to_owned(),
                    plural: resource["name"].as_str()?.to_owned(),
                    namespaced: resource["namespaced"].as_bool()?,
                    section: "generic".into(),
                    watchable: verbs.iter().any(|v| v == "watch"),
                };
                stream_collection(&kind, None).ok()?;
                if group == "metrics.k8s.io"
                    && kind.kind == "PodMetrics"
                    && kind.namespaced
                    && kind.plural == "pods"
                    && matches!(version, "v1" | "v1beta1")
                    && verbs.iter().any(|v| v == "get")
                {
                    discovered.pod_get = Some(kind.clone());
                }
                if !verbs.iter().any(|v| v == "list") {
                    return None;
                }
                let editable =
                    verbs.iter().any(|v| v == "get") && verbs.iter().any(|v| v == "patch");
                Some((kind, editable))
            })();
            if let Some((kind, editable)) = item {
                if editable && !crate::secrets::is_secret(&kind) {
                    discovered.edit_candidates.insert(kind.id);
                }
                discovered.kinds.push(kind);
            }
        }
        Ok(discovered)
    }
}
