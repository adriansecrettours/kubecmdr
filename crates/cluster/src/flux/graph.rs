mod resolve;
use super::*;
use branch::branch_node;
use kubecmdr_core::{FluxGraphSnapshot, GraphNode, GraphScope};
use relations::{facts, Facts, Target};
use resolve::Resolution;

const EDGE_LIMIT: usize = 128_000;

struct GraphObject {
    node: FluxNode,
    facts: Facts,
    target: Target,
    child: Option<(&'static str, &'static str)>,
}

fn graph_object(kind: &Kind, object: &Value) -> GraphObject {
    GraphObject {
        node: branch_node(kind, object),
        facts: facts(kind, object),
        child: branch::child_kind(kind),
        target: Target {
            group: kind.group.clone(),
            kind: kind.kind.clone(),
            namespace: object["metadata"]["namespace"]
                .as_str()
                .unwrap_or_default()
                .into(),
            name: object["metadata"]["name"]
                .as_str()
                .unwrap_or_default()
                .into(),
        },
    }
}

impl Cluster {
    pub fn flux_graph(&self, object: ObjectRef, cancel: CancellationToken) -> Feed {
        let cluster = self.clone();
        self.snapshot_feed(object.view.generation, cancel, async move {
            let snapshot = cluster.flux_graph_snapshot(&object).await?;
            Ok(Payload::FluxGraph { snapshot })
        })
    }

    pub async fn flux_graph_snapshot(&self, object: &ObjectRef) -> KResult<FluxGraphSnapshot> {
        let deadline = Instant::now() + SNAPSHOT_TIMEOUT;
        let kind = self.selected(object)?;
        if !kind.namespaced || kind.group != KUSTOMIZE || kind.kind != "Kustomization" {
            return Err(denied());
        }
        let value = typed(
            timeout_at(deadline, self.get(&kind, object))
                .await
                .map_err(|_| failure(0))??,
            &kind,
        )?;
        let root = flux_node(&kind, &value);
        let mut issues = Vec::new();
        let applied = self
            .inventory(object, &kind, &value, deadline, &mut issues, graph_object)
            .await;
        drop(value);
        let mut resolution = Resolution::new(root, ITEM_LIMIT - applied.scanned, EDGE_LIMIT);
        resolution.seed(applied, issues);
        resolution.expand(self, deadline).await;
        Ok(resolution.finish())
    }
}
