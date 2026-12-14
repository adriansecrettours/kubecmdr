use super::*;
use relations::Target;

pub(super) fn child_kind(kind: &Kind) -> Option<(&'static str, &'static str)> {
    match (kind.group.as_str(), kind.kind.as_str()) {
        ("apps", "Deployment") => Some(("apps", "ReplicaSet")),
        ("apps", "ReplicaSet" | "StatefulSet" | "DaemonSet") | ("batch", "Job") => {
            Some(("", "Pod"))
        }
        ("batch", "CronJob") => Some(("batch", "Job")),
        _ => None,
    }
}

pub(super) fn branch_node(kind: &Kind, object: &Value) -> FluxNode {
    let mut node = flux_node(kind, object);
    if supported(kind) {
        return node;
    }
    node.revision = None;
    node.expandable = kind.namespaced && child_kind(kind).is_some();
    if node.expandable || (kind.group.is_empty() && kind.kind == "Pod") {
        return node;
    }
    let status = &object["status"];
    let ready = status["conditions"].as_array().and_then(|conditions| {
        conditions.iter().find(|c| {
            c["type"] == "Ready"
                && object["metadata"]["generation"]
                    .as_i64()
                    .zip(
                        c["observedGeneration"]
                            .as_i64()
                            .or(status["observedGeneration"].as_i64()),
                    )
                    .is_none_or(|(g, o)| g == o)
        })
    });
    node.row.status = match ready.and_then(|c| c["status"].as_str()) {
        Some("True") => "Ready",
        Some("False") => "NotReady",
        _ => "Unknown",
    }
    .into();
    node.reason = ready
        .filter(|c| c["status"] == "False")
        .and_then(|c| string(&c["reason"]))
        .map(|s| s.chars().take(128).collect());
    node
}

pub(super) fn issue(parent: &ObjectRef, label: &str, reason: &str) -> FluxIssue {
    uid_issue(&parent.uid, label, reason)
}

pub(super) fn uid_issue(uid: &str, label: &str, reason: &str) -> FluxIssue {
    FluxIssue {
        parent: Some(uid.into()),
        label: label.chars().take(384).collect(),
        reason: reason.chars().take(128).collect(),
    }
}

pub(super) struct Inventory<T> {
    pub scanned: usize,
    pub nodes: Vec<T>,
    pub failures: Vec<(Target, String)>,
}

impl Cluster {
    pub(super) fn discovered(&self, group: &str, kind: &str) -> KResult<&Kind> {
        self.catalog
            .get()
            .and_then(|catalog| {
                catalog
                    .kinds()
                    .iter()
                    .find(|k| k.group == group && k.kind == kind)
            })
            .ok_or_else(|| failure(404))
    }

    pub(super) async fn named_object<T>(
        &self,
        target: &Target,
        project: fn(&Kind, &Value) -> T,
    ) -> KResult<T> {
        if target.kind == "Secret" {
            return Err(denied());
        }
        let kind = self.discovered(&target.group, &target.kind)?;
        let namespace = (!target.namespace.is_empty()).then_some(target.namespace.as_str());
        if kind.namespaced != namespace.is_some() {
            return Err(invalid());
        }
        let object = typed(
            self.json(Read::Object(kind, namespace, &target.name))
                .await?,
            kind,
        )?;
        let meta = &object["metadata"];
        if meta["name"] != target.name || meta["namespace"].as_str() != namespace {
            return Err(invalid());
        }
        Ok(project(kind, &object))
    }

    pub(super) async fn flux_branch(&self, parent: &ObjectRef) -> KResult<FluxSnapshot> {
        let deadline = Instant::now() + SNAPSHOT_TIMEOUT;
        let kind = self.selected(parent)?;
        let namespace = parent.namespace.as_deref().ok_or_else(denied)?;
        let child = child_kind(&kind);
        if child.is_none() && !(supported(&kind) && matches!(kind.group.as_str(), KUSTOMIZE | HELM))
        {
            return Err(denied());
        }
        let object = typed(
            timeout_at(deadline, self.get(&kind, parent))
                .await
                .map_err(|_| failure(0))??,
            &kind,
        )?;
        let mut snapshot = FluxSnapshot::default();
        let relation = if let Some((group, name)) = child {
            match self.discovered(group, name) {
                Ok(child) if child.namespaced => {
                    let list = self.flux_list(child, Some(namespace), |obj| {
                        let obj = match obj {
                            Ok(obj) => obj,
                            Err(err) => {
                                snapshot.issues.push(issue(parent, name, &err.code));
                                return Ok(());
                            }
                        };
                        if obj["metadata"]["ownerReferences"]
                            .as_array()
                            .is_some_and(|refs| {
                                refs.iter()
                                    .any(|r| r["controller"] == true && r["uid"] == parent.uid)
                            })
                        {
                            snapshot.nodes.push(branch_node(child, &obj));
                        }
                        Ok(())
                    });
                    match timeout_at(deadline, list).await {
                        Ok(Ok(_)) => (),
                        Ok(Err(err)) => snapshot.issues.push(issue(parent, name, &err.code)),
                        Err(_) => snapshot.issues.push(issue(parent, name, "timeout")),
                    }
                }
                _ => snapshot.issues.push(issue(parent, name, "notFound")),
            }
            FluxRelation::Owner
        } else {
            snapshot.nodes = self
                .inventory(
                    parent,
                    &kind,
                    &object,
                    deadline,
                    &mut snapshot.issues,
                    branch_node,
                )
                .await
                .nodes;
            FluxRelation::Inventory
        };
        let mut seen = HashSet::new();
        snapshot
            .nodes
            .retain(|node| seen.insert(node.row.uid.clone()));
        snapshot.edges = snapshot
            .nodes
            .iter()
            .map(|node| FluxEdge {
                from: parent.uid.clone(),
                to: node.row.uid.clone(),
                relation,
            })
            .collect();
        Ok(snapshot)
    }

    pub(super) async fn inventory<T>(
        &self,
        parent: &ObjectRef,
        kind: &Kind,
        object: &Value,
        deadline: Instant,
        issues: &mut Vec<FluxIssue>,
        project: fn(&Kind, &Value) -> T,
    ) -> Inventory<T> {
        let mut inventory = Inventory {
            scanned: 0,
            nodes: vec![],
            failures: vec![],
        };
        if object["spec"].get("kubeConfig").is_some() {
            issues.push(issue(parent, "Inventory", "remote"));
            return inventory;
        }
        let Some(entries) = object["status"]["inventory"]["entries"].as_array() else {
            issues.push(issue(parent, "Inventory", "unavailable"));
            return inventory;
        };
        let mut seen = HashSet::new();
        inventory.scanned = entries.len().min(ITEM_LIMIT);
        let mut targets = Vec::new();
        for entry in entries.iter().take(ITEM_LIMIT) {
            let Some(id) = string(&entry["id"]) else {
                issues.push(issue(parent, "Inventory", "invalidResponse"));
                continue;
            };
            if !seen.insert(id) {
                continue;
            }
            let Ok(target) = inventory_target(id) else {
                issues.push(issue(parent, id, "invalidResponse"));
                continue;
            };
            if target.kind == "Secret" {
                issues.push(issue(parent, id, "secretOmitted"));
                continue;
            }
            if target.group == kind.group
                && target.kind == kind.kind
                && Some(&target.namespace) == parent.namespace.as_ref()
                && target.name == parent.name
            {
                continue;
            }
            targets.push((id, target));
        }
        if entries.len() > ITEM_LIMIT {
            issues.push(issue(parent, "Inventory", "incomplete"));
        }
        // Unordered completion preserves fast siblings behind a stalled read.
        let mut results = HashMap::new();
        let requests = (0..targets.len()).map(|index| {
            let (id, target) = &targets[index];
            async move { (*id, self.named_object(target, project).await) }
        });
        let mut reads = stream::iter(requests).buffer_unordered(READ_LIMIT);
        while Instant::now() < deadline {
            let Ok(Some((id, result))) = timeout_at(deadline, reads.next()).await else {
                break;
            };
            results.insert(id, result);
        }
        drop(reads);
        for (id, target) in targets {
            let reason = match results.remove(id) {
                Some(Ok(node)) => {
                    inventory.nodes.push(node);
                    continue;
                }
                Some(Err(err)) => err.code,
                None => "timeout".into(),
            };
            issues.push(issue(parent, id, &reason));
            inventory.failures.push((target, reason));
        }
        inventory
    }
}

fn inventory_target(id: &str) -> KResult<Target> {
    let mut parts = id.split('_');
    let (Some(ns), Some(name), Some(group), Some(kind), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return Err(invalid());
    };
    Ok(Target {
        group: group.into(),
        kind: kind.into(),
        namespace: ns.into(),
        name: name.into(),
    })
}
