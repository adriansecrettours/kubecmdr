mod resolve;
use super::*;
use branch::branch_node;
use kubecmdr_core::{FluxGraphSnapshot, GraphNode, GraphScope};
use relations::{facts, Facts, Target};
use resolve::Resolution;

const EDGE_LIMIT: usize = 128_000;

fn scaled_down(group: &str, kind: &str, object: &Value) -> bool {
    group == "apps"
        && kind == "ReplicaSet"
        && object["spec"]["replicas"].as_u64() == Some(0)
        && object["status"]["replicas"].as_u64() == Some(0)
}

struct GraphObject {
    scaled_down: bool,
    node: FluxNode,
    facts: Facts,
    target: Target,
    child: Option<(&'static str, &'static str)>,
}

fn graph_object(kind: &Kind, object: &Value) -> GraphObject {
    GraphObject {
        scaled_down: scaled_down(&kind.group, &kind.kind, object),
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
        if !supported(&kind) || !matches!(kind.group.as_str(), KUSTOMIZE | HELM) {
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

#[test]
fn scaled_down_requires_confirmed_zero_replicas() {
    use serde_json::json;
    let zero = json!({"spec":{"replicas":0},"status":{"replicas":0}});
    assert!(scaled_down("apps", "ReplicaSet", &zero));
    assert!(!scaled_down("apps", "StatefulSet", &zero));
    for field in ["spec", "status"] {
        let mut object = zero.clone();
        object[field]["replicas"] = json!(1);
        assert!(!scaled_down("apps", "ReplicaSet", &object));
        object[field] = json!({});
        assert!(!scaled_down("apps", "ReplicaSet", &object));
    }
}
