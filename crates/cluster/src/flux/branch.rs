use super::*;

fn child_kind(kind: &Kind) -> Option<(&'static str, &'static str)> {
    match (kind.group.as_str(), kind.kind.as_str()) {
        ("apps", "Deployment") => Some(("apps", "ReplicaSet")),
        ("apps", "ReplicaSet" | "StatefulSet" | "DaemonSet") | ("batch", "Job") => {
            Some(("", "Pod"))
        }
        ("batch", "CronJob") => Some(("batch", "Job")),
        _ => None,
    }
}

fn branch_node(kind: &Kind, object: &Value) -> FluxNode {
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

fn issue(parent: &ObjectRef, label: &str, reason: &str) -> FluxIssue {
    FluxIssue {
        parent: Some(parent.uid.clone()),
        label: label.chars().take(384).collect(),
        reason: reason.into(),
    }
}

impl Cluster {
    fn discovered(&self, group: &str, kind: &str) -> KResult<&Kind> {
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

    async fn inventory_node(&self, id: &str) -> KResult<FluxNode> {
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
        if kind == "Secret" {
            return Err(denied());
        }
        let kind = self.discovered(group, kind)?;
        let namespace = (!ns.is_empty()).then_some(ns);
        if kind.namespaced != namespace.is_some() {
            return Err(invalid());
        }
        let object = typed(self.json(Read::Object(kind, namespace, name)).await?, kind)?;
        let meta = &object["metadata"];
        if meta["name"] != name || meta["namespace"].as_str() != namespace {
            return Err(invalid());
        }
        Ok(branch_node(kind, &object))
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
            if object["spec"].get("kubeConfig").is_some() {
                snapshot.issues.push(issue(parent, "Inventory", "remote"));
            } else if let Some(entries) = object["status"]["inventory"]["entries"].as_array() {
                self.inventory(parent, entries, deadline, &mut snapshot)
                    .await;
            } else {
                snapshot
                    .issues
                    .push(issue(parent, "Inventory", "unavailable"));
            }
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

    async fn inventory(
        &self,
        parent: &ObjectRef,
        entries: &[Value],
        deadline: Instant,
        snapshot: &mut FluxSnapshot,
    ) {
        let mut seen = HashSet::new();
        let mut ids = Vec::new();
        for entry in entries.iter().take(ITEM_LIMIT) {
            match string(&entry["id"]) {
                Some(id) if seen.insert(id) => ids.push(id),
                Some(_) => (),
                None => snapshot
                    .issues
                    .push(issue(parent, "Inventory", "invalidResponse")),
            }
        }
        if entries.len() > ITEM_LIMIT {
            snapshot
                .issues
                .push(issue(parent, "Inventory", "incomplete"));
        }
        // Unordered completion preserves fast siblings behind a stalled read.
        let mut results = HashMap::new();
        let requests = (0..ids.len()).map(|index| {
            let id = ids[index];
            async move { (id, self.inventory_node(id).await) }
        });
        let mut reads = stream::iter(requests).buffer_unordered(READ_LIMIT);
        while let Ok(Some((id, result))) = timeout_at(deadline, reads.next()).await {
            results.insert(id, result);
        }
        drop(reads);
        for id in ids {
            match results.remove(id) {
                Some(Ok(node)) => snapshot.nodes.push(node),
                Some(Err(err)) => snapshot.issues.push(issue(parent, id, &err.code)),
                None => snapshot.issues.push(issue(parent, id, "timeout")),
            }
        }
    }
}
