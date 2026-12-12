use crate::{
    client::{failure, invalid},
    policy::{collection, denied, Read},
    Cluster,
};
use futures_util::{stream, StreamExt};
use kubecmdr_core::{KResult, Kind, ResourceId, View};

pub(crate) struct Catalog {
    kinds: Vec<Kind>,
    pub nodes: KResult<Kind>,
    pub metrics: KResult<Kind>,
    pub pod_metrics: KResult<Kind>,
}

impl Cluster {
    pub async fn kinds(&self) -> KResult<Vec<Kind>> {
        self.catalog
            .get_or_try_init(|| self.discover())
            .await
            .map(|catalog| catalog.kinds.clone())
    }

    pub(crate) fn resolve(&self, view: &View) -> KResult<Kind> {
        let kind = self
            .catalog
            .get()
            .and_then(|catalog| catalog.kinds.iter().find(|k| k.id == view.resource))
            .ok_or_else(denied)?;
        collection(kind, view.namespace.as_deref())?;
        Ok(kind.clone())
    }

    async fn discover(&self) -> KResult<Catalog> {
        let core = self.resources("", "v1").await;
        let groups = self.json(Read::Groups).await;
        let (kinds, nodes) = match core {
            Ok(kinds) => {
                let nodes = kinds
                    .iter()
                    .find(|k| k.kind == "Node" && k.plural == "nodes" && !k.namespaced)
                    .cloned()
                    .ok_or_else(|| failure(404));
                (kinds, nodes)
            }
            Err(err) if groups.is_err() => return Err(err),
            Err(err) => (vec![], Err(err)),
        };
        let mut catalog = Catalog {
            kinds,
            nodes,
            metrics: Err(failure(404)),
            pod_metrics: Err(failure(404)),
        };
        let groups = match groups {
            Ok(value) => value,
            Err(err) if !catalog.kinds.is_empty() => {
                catalog.metrics = Err(err.clone());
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
            .buffered(6);
        while let Some((group, result)) = results.next().await {
            // Metrics objects lack stable UIDs and resource versions for normal views.
            if group == "metrics.k8s.io" {
                catalog.pod_metrics = result.as_ref().map_err(Clone::clone).and_then(|kinds| {
                    kinds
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
                catalog.metrics = result.and_then(|kinds| {
                    kinds
                        .into_iter()
                        .find(|k| {
                            k.kind == "NodeMetrics"
                                && !k.namespaced
                                && k.plural == "nodes"
                                && matches!(k.version.as_str(), "v1" | "v1beta1")
                        })
                        .ok_or_else(|| failure(404))
                });
            } else if let Ok(mut extra) = result {
                catalog.kinds.append(&mut extra);
            }
        }
        Ok(catalog)
    }

    async fn resources(&self, group: &str, version: &str) -> KResult<Vec<Kind>> {
        let data = self.json(Read::Resources(group, version)).await?;
        let resources = data["resources"].as_array().ok_or_else(invalid)?;
        Ok(resources
            .iter()
            .filter_map(|resource| {
                let verbs = resource["verbs"].as_array()?;
                // Pod samples are fetched by name only, never listed or exposed as views.
                let required = if group == "metrics.k8s.io" && resource["kind"] == "PodMetrics" {
                    "get"
                } else {
                    "list"
                };
                if !verbs.iter().any(|v| v == required) {
                    return None;
                }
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
                collection(&kind, None).ok()?;
                Some(kind)
            })
            .collect())
    }
}
