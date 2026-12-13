mod branch;
mod graph;
mod relations;

use crate::{
    client::{failure, invalid},
    policy::{denied, Read},
    watch::with_type,
    Cluster,
};
use futures_util::{stream, StreamExt};
use kubecmdr_core::{
    Feed, FluxEdge, FluxIssue, FluxNode, FluxRelation, FluxSnapshot, KResult, Kind, ObjectRef,
    Payload,
};
use kubecmdr_model::resource_row;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use tokio::time::{timeout_at, Duration, Instant};
use tokio_util::sync::CancellationToken;

const READ_LIMIT: usize = 4;
const ITEM_LIMIT: usize = 64_000;
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(20);
const SOURCE: &str = "source.toolkit.fluxcd.io";
const HELM: &str = "helm.toolkit.fluxcd.io";
const KUSTOMIZE: &str = "kustomize.toolkit.fluxcd.io";

fn supported(kind: &Kind) -> bool {
    kind.namespaced
        && matches!(
            (kind.group.as_str(), kind.kind.as_str()),
            (
                SOURCE,
                "GitRepository" | "HelmRepository" | "OCIRepository" | "Bucket" | "HelmChart"
            ) | (HELM, "HelmRelease")
                | (KUSTOMIZE, "Kustomization")
        )
}

fn string(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.is_empty())
}

pub(crate) fn typed(item: Value, kind: &Kind) -> KResult<Value> {
    let version = if kind.group.is_empty() {
        kind.version.clone()
    } else {
        format!("{}/{}", kind.group, kind.version)
    };
    let meta = &item["metadata"];
    if item.get("kind").is_some_and(|v| v != &kind.kind)
        || item.get("apiVersion").is_some_and(|v| v != &version)
        || string(&meta["uid"]).is_none()
        || string(&meta["name"]).is_none()
        || string(&meta["namespace"]).is_some() != kind.namespaced
    {
        return Err(invalid());
    }
    with_type(item, kind)
}

fn flux_node(kind: &Kind, object: &Value) -> FluxNode {
    let row = resource_row(object, None);
    let status = &object["status"];
    let revision = [
        ("Artifact", &status["artifact"]["revision"]),
        ("Applied", &status["lastAppliedRevision"]),
        ("Attempted", &status["lastAttemptedRevision"]),
    ]
    .into_iter()
    .find_map(|(label, v)| string(v).map(|s| format!("{label}: {s}")));
    let reason = if row.status == "Failed" {
        ["Stalled", "Ready"].iter().find_map(|name| {
            status["conditions"]
                .as_array()?
                .iter()
                .find(|c| {
                    c["type"] == *name
                        && c["status"] == if *name == "Stalled" { "True" } else { "False" }
                        && object["metadata"]["generation"]
                            .as_i64()
                            .zip(
                                c["observedGeneration"]
                                    .as_i64()
                                    .or(status["observedGeneration"].as_i64()),
                            )
                            .is_none_or(|(g, o)| g == o)
                })
                .and_then(|c| string(&c["reason"]))
                .map(|s| s.chars().take(128).collect())
        })
    } else {
        None
    };
    FluxNode {
        resource: kind.id,
        row,
        revision,
        reason,
        expandable: matches!(kind.group.as_str(), HELM | KUSTOMIZE),
    }
}

#[derive(Hash, PartialEq, Eq)]
struct SourceKey {
    kind: String,
    namespace: String,
    name: String,
}

fn source_key(object: &Value, reference: &Value) -> Option<SourceKey> {
    if let Some(api) = reference.get("apiVersion") {
        if api.as_str()?.split('/').next()? != SOURCE {
            return None;
        }
    }
    let namespace = reference
        .get("namespace")
        .unwrap_or(&object["metadata"]["namespace"]);
    Some(SourceKey {
        kind: string(&reference["kind"])?.into(),
        name: string(&reference["name"])?.into(),
        namespace: string(namespace)?.into(),
    })
}

fn references(object: &Value) -> Vec<&Value> {
    let spec = &object["spec"];
    match object["kind"].as_str() {
        Some("Kustomization" | "HelmChart") => vec![&spec["sourceRef"]],
        Some("HelmRelease") => {
            let chart = &spec["chart"]["spec"]["sourceRef"];
            let direct = &spec["chartRef"];
            match (chart.is_null(), direct.is_null()) {
                (false, false) => vec![chart, direct],
                (false, true) => vec![chart],
                _ => vec![direct],
            }
        }
        _ => vec![],
    }
}

impl Cluster {
    pub fn flux(
        &self,
        generation: u64,
        parent: Option<ObjectRef>,
        cancel: CancellationToken,
    ) -> Feed {
        let cluster = self.clone();
        self.snapshot_feed(generation, cancel, async move {
            let snapshot = match parent {
                Some(parent) => cluster.flux_branch(&parent).await?,
                None => {
                    cluster
                        .flux_summary(Instant::now() + SNAPSHOT_TIMEOUT)
                        .await?
                }
            };
            Ok(Payload::Flux { snapshot })
        })
    }

    pub(crate) async fn flux_list<T>(
        &self,
        kind: &Kind,
        namespace: Option<&str>,
        project: impl FnMut(KResult<Value>) -> KResult<T>,
    ) -> KResult<Vec<T>> {
        self.flux_pages(kind, namespace, || true, project).await
    }

    async fn flux_pages<T>(
        &self,
        kind: &Kind,
        namespace: Option<&str>,
        can_read: impl Fn() -> bool,
        mut project: impl FnMut(KResult<Value>) -> KResult<T>,
    ) -> KResult<Vec<T>> {
        let mut results = Vec::new();
        let mut cursors = HashSet::new();
        let mut cursor = String::new();
        for _ in 0..128 {
            if !can_read() {
                return Err(invalid());
            }
            let mut page = self.json(Read::List(kind, namespace, &cursor)).await?;
            for item in page["items"].as_array_mut().ok_or_else(invalid)? {
                // Count every item, including invalid siblings skipped by a branch.
                if results.len() >= ITEM_LIMIT {
                    return Err(invalid());
                }
                let object = typed(item.take(), kind).and_then(|object| {
                    if namespace.is_some_and(|ns| object["metadata"]["namespace"] != ns) {
                        return Err(invalid());
                    }
                    Ok(object)
                });
                results.push(project(object)?);
            }
            if page.get("metadata").is_some_and(|m| !m.is_object()) {
                return Err(invalid());
            }
            let next = &page["metadata"]["continue"];
            if next.is_null() || next == "" {
                let remaining = &page["metadata"]["remainingItemCount"];
                if !remaining.is_null() && remaining.as_u64() != Some(0) {
                    return Err(invalid());
                }
                return Ok(results);
            }
            cursor = next
                .as_str()
                .filter(|s| s.len() <= 16_384)
                .ok_or_else(invalid)?
                .into();
            if !cursors.insert(cursor.clone()) {
                return Err(invalid());
            }
        }
        Err(invalid())
    }

    async fn flux_summary(&self, deadline: Instant) -> KResult<FluxSnapshot> {
        let catalog = timeout_at(
            deadline,
            self.catalog.get_or_try_init(|| self.discover(READ_LIMIT)),
        )
        .await
        .map_err(|_| failure(0))??;
        let mut snapshot = FluxSnapshot::default();
        for (group, reason) in &catalog.group_errors {
            if matches!(group.as_str(), SOURCE | KUSTOMIZE | HELM | "API groups") {
                snapshot.issues.push(FluxIssue {
                    parent: None,
                    label: group.clone(),
                    reason: reason.clone(),
                });
            }
        }

        let kinds = catalog
            .kinds()
            .iter()
            .filter(|kind| supported(kind))
            .cloned()
            .collect::<Vec<_>>();
        let requests = kinds.clone().into_iter().map(|kind| async move {
            let result = self
                .flux_list(&kind, None, |obj| {
                    let obj = obj?;
                    let refs = references(&obj)
                        .into_iter()
                        .map(|r| source_key(&obj, r))
                        .collect::<Vec<_>>();
                    Ok((flux_node(&kind, &obj), refs))
                })
                .await;
            (kind.id, result)
        });
        // Collect completions immediately, then project in discovery order for stable trees.
        let mut completed = HashMap::new();
        let mut reads = stream::iter(requests).buffer_unordered(READ_LIMIT);
        while let Ok(Some((id, result))) = timeout_at(deadline, reads.next()).await {
            completed.insert(id, result);
        }
        drop(reads);
        let mut uids = HashSet::new();
        let mut sources = HashMap::new();
        let mut pending = Vec::new();
        for kind in kinds {
            let list = match completed.remove(&kind.id) {
                Some(Ok(list)) => list,
                result => {
                    let reason = match result {
                        Some(Err(err)) => err.code,
                        _ => "timeout".into(),
                    };
                    snapshot.issues.push(FluxIssue {
                        parent: None,
                        label: kind.kind,
                        reason,
                    });
                    continue;
                }
            };
            for (node, refs) in list {
                let row = &node.row;
                if !uids.insert(row.uid.clone()) {
                    continue;
                }
                if kind.group == SOURCE {
                    sources.insert(
                        SourceKey {
                            kind: kind.kind.clone(),
                            namespace: row.namespace.clone().unwrap_or_default(),
                            name: row.name.clone(),
                        },
                        row.uid.clone(),
                    );
                }
                for reference in refs {
                    pending.push((row.uid.clone(), reference));
                }
                snapshot.nodes.push(node);
            }
        }
        let mut edges = HashSet::new();
        for (to, key) in pending {
            if let Some(from) = key.as_ref().and_then(|k| sources.get(k)) {
                let edge = FluxEdge {
                    from: from.clone(),
                    to,
                    relation: FluxRelation::Source,
                };
                if edges.insert(edge.clone()) {
                    snapshot.edges.push(edge);
                }
            } else {
                let label = key
                    .map(|k| format!("{}/{} ({})", k.kind, k.name, k.namespace))
                    .unwrap_or_else(|| "Source".into());
                snapshot.issues.push(FluxIssue {
                    parent: Some(to),
                    label,
                    reason: "unresolved".into(),
                });
            }
        }
        Ok(snapshot)
    }
}
