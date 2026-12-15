use super::*;
use kubecmdr_core::{GraphEdge, GraphRelation};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
struct ListKey(&'static str, &'static str, String);
type Item = Arc<GraphObject>;

fn take_item(remaining: &AtomicUsize) -> bool {
    remaining
        .try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_sub(1))
        .is_ok()
}

#[derive(Default)]
struct List {
    items: BTreeMap<String, Item>,
    children: HashMap<String, Vec<Item>>,
    labels: BTreeMap<(String, String), Vec<Item>>,
    error: Option<String>,
}

impl List {
    fn index(
        &mut self,
        kind: &Kind,
        object: KResult<Value>,
        remaining: &AtomicUsize,
    ) -> KResult<()> {
        if !take_item(remaining) {
            return Err(invalid());
        }
        let Ok(value) = object else {
            self.error = Some("invalidResponse".into());
            return Ok(());
        };
        self.add(Arc::new(graph_object(kind, &value)));
        Ok(())
    }

    fn add(&mut self, item: Item) {
        let uid = &item.node.row.uid;
        if self.items.contains_key(uid) {
            return;
        }
        self.items.insert(uid.clone(), item.clone());
        if let Some(uid) = &item.facts.controller_uid {
            self.children
                .entry(uid.clone())
                .or_default()
                .push(item.clone());
        }
        for (key, value) in &item.facts.labels {
            self.labels
                .entry((key.clone(), value.clone()))
                .or_default()
                .push(item.clone());
        }
    }

    async fn load(
        cluster: &Cluster,
        key: &ListKey,
        remaining: &AtomicUsize,
        deadline: Instant,
    ) -> Self {
        let mut list = List::default();
        let ListKey(group, name, ns) = key;
        let err = match cluster.discovered(group, name) {
            Ok(kind) if kind.namespaced => {
                if Instant::now() >= deadline {
                    Some("timeout".into())
                } else if remaining.load(Ordering::Relaxed) == 0 {
                    Some("incomplete".into())
                } else {
                    let pages = cluster.flux_pages(
                        kind,
                        Some(ns),
                        || remaining.load(Ordering::Relaxed) > 0 && Instant::now() < deadline,
                        |item| {
                            if Instant::now() >= deadline {
                                return Err(invalid());
                            }
                            list.index(kind, item, remaining)
                        },
                    );
                    match timeout_at(deadline, pages).await {
                        Ok(Ok(_)) => None,
                        Ok(Err(_)) if Instant::now() >= deadline => Some("timeout".into()),
                        Ok(Err(err)) if err.code == "invalidResponse" => Some("incomplete".into()),
                        Ok(Err(err)) => Some(err.code),
                        Err(_) => Some("timeout".into()),
                    }
                }
            }
            _ => Some("notFound".into()),
        };
        if err.is_some() {
            list.error = err;
        }
        list
    }

    fn candidates<'a>(
        &'a self,
        selector: &'a BTreeMap<String, String>,
    ) -> impl Iterator<Item = &'a Item> {
        // Start at the rarest label. Every other pair must match this same Pod.
        selector
            .iter()
            .map(|(k, v)| {
                self.labels
                    .get(&(k.clone(), v.clone()))
                    .map_or(&[][..], Vec::as_slice)
            })
            .min_by_key(|items| items.len())
            .unwrap_or_default()
            .iter()
    }
}

pub(super) struct Resolution {
    root: FluxNode,
    nodes: BTreeMap<String, (Item, GraphScope)>,
    named: BTreeMap<Target, Result<String, String>>,
    lists: BTreeMap<ListKey, Arc<List>>,
    remaining: AtomicUsize,
    edge_limit: usize,
    edges: HashSet<GraphEdge>,
    truncated_origins: HashSet<String>,
    issues: Vec<FluxIssue>,
}

impl Resolution {
    pub(super) fn new(root: FluxNode, items: usize, edge_limit: usize) -> Self {
        Self {
            root,
            nodes: BTreeMap::new(),
            named: BTreeMap::new(),
            lists: BTreeMap::new(),
            remaining: AtomicUsize::new(items),
            edge_limit,
            edges: HashSet::new(),
            truncated_origins: HashSet::new(),
            issues: vec![],
        }
    }

    pub(super) fn seed(
        &mut self,
        inventory: branch::Inventory<GraphObject>,
        issues: Vec<FluxIssue>,
    ) {
        self.issues = issues;
        self.named.extend(
            inventory
                .failures
                .into_iter()
                .map(|(target, err)| (target, Err(err))),
        );
        for node in inventory.nodes {
            self.insert(Arc::new(node), GraphScope::Applied);
        }
    }

    // Insert in scope order. Only first sightings enter the next breadth-first layer.
    fn insert(&mut self, item: Item, scope: GraphScope) -> bool {
        let uid = &item.node.row.uid;
        if uid == &self.root.row.uid || self.nodes.contains_key(uid) {
            return false;
        }
        self.named.insert(item.target.clone(), Ok(uid.clone()));
        self.nodes.insert(uid.clone(), (item, scope));
        true
    }

    fn truncate(&mut self, from: &str) {
        if self.truncated_origins.insert(from.into()) {
            self.issues
                .push(branch::uid_issue(from, "Relationships", "incomplete"));
        }
    }

    fn link(&mut self, from: &str, to: &str, relation: GraphRelation) -> bool {
        let edge = GraphEdge {
            from: from.into(),
            to: to.into(),
            relation,
        };
        if self.edges.len() >= self.edge_limit && !self.edges.contains(&edge) {
            self.truncate(from);
            return false;
        }
        self.edges.insert(edge);
        true
    }

    fn controller(&self, item: &GraphObject) -> Option<&GraphObject> {
        let uid = item.facts.controller_uid.as_ref()?;
        let (parent, _) = self.nodes.get(uid)?;
        (parent.node.row.namespace == item.node.row.namespace && uid != &item.node.row.uid)
            .then_some(parent)
    }

    async fn load_lists(
        &mut self,
        cluster: &Cluster,
        keys: BTreeSet<ListKey>,
        deadline: Instant,
        layer: &mut Vec<Item>,
    ) {
        let remaining = &self.remaining;
        let mut requests = stream::iter(keys.into_iter().map(|key| async move {
            let list = List::load(cluster, &key, remaining, deadline).await;
            (key, list)
        }))
        .buffer_unordered(READ_LIMIT);
        let mut recovered = Vec::new();
        while let Some((key, list)) = requests.next().await {
            // Before dependencies run, named errors are failed inventory GETs.
            // A LIST can recover even a controller with no known owner.
            for item in list.items.values() {
                if matches!(self.named.get(&item.target), Some(Err(_))) {
                    recovered.push(item.clone());
                }
            }
            self.lists.insert(key, Arc::new(list));
        }
        drop(requests);
        for item in recovered {
            if self.insert(item.clone(), GraphScope::Applied) {
                layer.push(item);
            }
        }
    }

    pub(super) async fn expand(&mut self, cluster: &Cluster, deadline: Instant) {
        let mut layer: Vec<_> = self.nodes.values().map(|(item, _)| item.clone()).collect();
        let mut selectors = Vec::new();
        while !layer.is_empty() {
            let mut keys = BTreeSet::new();
            let mut parents = Vec::new();
            for item in layer.drain(..) {
                let Some(ns) = item.node.row.namespace.clone() else {
                    continue;
                };
                let selecting = !item.facts.selector.is_empty();
                let (group, name) = if selecting {
                    ("", "Pod")
                } else if let Some(child) = item.child {
                    child
                } else {
                    continue;
                };
                let key = ListKey(group, name, ns);
                if !self.lists.contains_key(&key) {
                    keys.insert(key.clone());
                }
                if selecting {
                    selectors.push((key, item));
                } else {
                    parents.push((key, item));
                }
            }
            self.load_lists(cluster, keys, deadline, &mut layer).await;
            for (key, parent) in parents {
                let list = self.lists[&key].clone();
                let uid = &parent.node.row.uid;
                if let Some(err) = &list.error {
                    self.issues.push(branch::uid_issue(uid, key.1, err));
                }
                for child in list.children.get(uid).into_iter().flatten() {
                    if self.insert(child.clone(), GraphScope::Descendant) {
                        layer.push(child.clone());
                    }
                }
            }
        }
        // Freeze the managed origins before adding any external target.
        let managed: Vec<_> = self.nodes.values().map(|(item, _)| item.clone()).collect();
        // Supplement incomplete lists without spending the item budget twice.
        // All traversal handles have been dropped at this point.
        for item in &managed {
            let target = &item.target;
            if target.group.is_empty() && target.kind == "Pod" {
                let key = ListKey("", "Pod", target.namespace.clone());
                if let Some(list) = self.lists.get_mut(&key).and_then(Arc::get_mut) {
                    if list.error.is_some() {
                        list.add(item.clone());
                    }
                }
            }
        }
        // Preserve the managed ownership paths even when selectors reach the edge cap.
        for item in &managed {
            if let Some(parent) = self.controller(item) {
                let from = parent.node.row.uid.clone();
                self.link(&from, &item.node.row.uid, GraphRelation::Owner);
            }
        }
        // Finalize already indexed pages after a timeout, with bounded local work
        // even for many overlapping, partially matching selectors.
        let mut comparisons = 0;
        for (key, service) in selectors {
            let list = self.lists[&key].clone();
            let from = &service.node.row.uid;
            if let Some(err) = &list.error {
                self.issues.push(branch::uid_issue(from, key.1, err));
            }
            let selector = &service.facts.selector;
            for pod in list.candidates(selector) {
                comparisons += 1;
                if comparisons % 512 == 0 {
                    tokio::task::yield_now().await;
                }
                if comparisons > ITEM_LIMIT && Instant::now() >= deadline {
                    self.issues
                        .push(branch::uid_issue(from, "Selectors", "timeout"));
                    break;
                }
                if !selector
                    .iter()
                    .all(|(k, v)| pod.facts.labels.get(k) == Some(v))
                {
                    continue;
                }
                if pod.node.row.uid == self.root.row.uid {
                    continue;
                }
                if !self.link(from, &pod.node.row.uid, GraphRelation::Selects) {
                    break;
                }
                self.insert(pod.clone(), GraphScope::External);
            }
        }
        self.lists.clear();
        self.dependencies(cluster, managed, deadline).await;
        // Add any newly visible pairs involving external objects.
        let owners: Vec<_> = self
            .nodes
            .values()
            .filter_map(|(item, scope)| {
                let parent = self.controller(item)?;
                (*scope == GraphScope::External
                    || self.nodes[&parent.node.row.uid].1 == GraphScope::External)
                    .then(|| (parent.node.row.uid.clone(), item.node.row.uid.clone()))
            })
            .collect();
        for (from, to) in owners {
            self.link(&from, &to, GraphRelation::Owner);
        }
    }

    async fn dependencies(&mut self, cluster: &Cluster, managed: Vec<Item>, deadline: Instant) {
        let mut pending: BTreeMap<Target, Vec<(String, GraphRelation)>> = BTreeMap::new();
        // Bound fan-out and failure reports separately from successful edges.
        // A missing or denied target must never reserve an edge.
        let mut references_left = EDGE_LIMIT + ITEM_LIMIT;
        'origins: for item in managed {
            let from = &item.node.row.uid;
            let parent = self.controller(&item).map(|p| &p.facts);
            let reads = relations::distinct_reads(&item.facts, parent);
            for (targets, relation) in [
                (&reads, GraphRelation::Reads),
                (&item.facts.backends, GraphRelation::RoutesTo),
            ] {
                for target in targets {
                    if references_left == 0 {
                        self.truncate(from);
                        continue 'origins;
                    }
                    references_left -= 1;
                    match self.named.get(target).cloned() {
                        Some(Ok(uid)) => {
                            self.link(from, &uid, relation);
                        }
                        Some(Err(err)) => self.reference_issue(from, target, &err),
                        None if self.edges.len() == self.edge_limit => self.truncate(from),
                        None => pending
                            .entry(target.clone())
                            .or_default()
                            .push((from.clone(), relation)),
                    }
                }
            }
        }
        // Batch by remaining capacity. Failed reads leave room for the next batch.
        while !pending.is_empty() {
            let mut slots = self.edge_limit - self.edges.len();
            if slots == 0 || self.remaining.load(Ordering::Relaxed) == 0 {
                for (from, _) in pending.into_values().flatten() {
                    self.truncate(&from);
                }
                break;
            }
            let mut batch = BTreeMap::new();
            // One target can satisfy many origins. Never fetch the next
            // object if it could be left without a visible edge.
            while slots > 0 {
                let Some((target, origins)) = pending.pop_first() else {
                    break;
                };
                slots = slots.saturating_sub(origins.len());
                batch.insert(target, origins);
            }
            self.resolve_batch(cluster, deadline, batch).await;
        }
    }

    fn reference_issue(&mut self, from: &str, target: &Target, err: &str) {
        self.issues.push(branch::uid_issue(
            from,
            &format!("{}/{} ({})", target.kind, target.name, target.namespace),
            err,
        ));
    }

    async fn resolve_batch(
        &mut self,
        cluster: &Cluster,
        deadline: Instant,
        pending: BTreeMap<Target, Vec<(String, GraphRelation)>>,
    ) {
        let mut requests = Vec::new();
        for target in pending.keys() {
            if take_item(&self.remaining) {
                requests.push(target.clone());
            }
        }
        let mut reads = stream::iter(requests.into_iter().map(|target| async move {
            let result = cluster.named_object(&target, graph_object).await;
            (target, result)
        }))
        .buffer_unordered(READ_LIMIT);
        while Instant::now() < deadline {
            let Ok(Some((target, result))) = timeout_at(deadline, reads.next()).await else {
                break;
            };
            match result {
                Ok(item) => {
                    self.insert(Arc::new(item), GraphScope::External);
                }
                Err(err) => {
                    self.named.insert(target, Err(err.code));
                }
            }
        }
        drop(reads);
        for (target, origins) in pending {
            let result = self.named.get(&target).cloned().unwrap_or_else(|| {
                Err(if Instant::now() >= deadline {
                    "timeout"
                } else {
                    "incomplete"
                }
                .into())
            });
            for (from, relation) in origins {
                match &result {
                    Ok(uid) => {
                        self.link(&from, uid, relation);
                    }
                    Err(err) if err == "incomplete" => self.truncate(&from),
                    Err(err) => self.reference_issue(&from, &target, err),
                }
            }
        }
    }

    pub(super) fn finish(mut self) -> FluxGraphSnapshot {
        self.lists.clear();
        let mut edges: Vec<_> = self.edges.into_iter().collect();
        edges.sort_by(|a, b| {
            (&a.from, &a.to, a.relation as u8).cmp(&(&b.from, &b.to, b.relation as u8))
        });
        let nodes = self
            .nodes
            .into_values()
            .map(|(item, scope)| GraphNode {
                scaled_down: item.scaled_down,
                node: Arc::try_unwrap(item)
                    .map(|object| object.node)
                    .unwrap_or_else(|shared| shared.node.clone()),
                scope,
            })
            .collect();
        self.issues.sort_by(|a, b| {
            (&a.parent, &a.label, &a.reason).cmp(&(&b.parent, &b.label, &b.reason))
        });
        let truncated = self
            .issues
            .iter()
            .any(|issue| matches!(issue.reason.as_str(), "timeout" | "incomplete"));
        FluxGraphSnapshot {
            root: self.root,
            nodes,
            edges,
            issues: self.issues,
            truncated,
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use kubecmdr_core::ResourceId;
    use serde_json::json;

    fn kind(name: &str) -> Kind {
        Kind {
            id: ResourceId::new(),
            group: String::new(),
            version: "v1".into(),
            kind: name.into(),
            plural: format!("{}s", name.to_lowercase()),
            namespaced: true,
            watchable: true,
            section: String::new(),
        }
    }

    fn item(resource: &str, name: &str, spec: Value) -> Item {
        Arc::new(graph_object(
            &kind(resource),
            &json!({
                "metadata":{"namespace":"app","uid":name,"name":name}, "spec":spec
            }),
        ))
    }

    async fn expand(mut graph: Resolution) -> FluxGraphSnapshot {
        use kubecmdr_core::{AccessToken, Auth, Target as Endpoint, Trust};
        let cert = rcgen::generate_simple_self_signed(vec!["cluster.example".into()]).unwrap();
        let endpoint = Endpoint::new(
            "https://cluster.example",
            Trust::CaPem(cert.cert.pem().into_bytes()),
            Auth::Credential(Arc::new(AccessToken::new("synthetic"))),
        )
        .unwrap();
        let cluster = Cluster::new(Arc::new(endpoint)).unwrap();
        graph
            .expand(&cluster, Instant::now() + SNAPSHOT_TIMEOUT)
            .await;
        graph.finish()
    }

    #[tokio::test]
    async fn flux_graph_expand_denied_reference_does_not_spend_last_edge() {
        let root = item("ConfigMap", "root", json!({}));
        let mut graph = Resolution::new(root.node.clone(), 2, 1);
        graph.insert(
            item(
                "Pod",
                "origin",
                json!({"volumes":[
                    {"configMap":{"name":"denied"}},{"configMap":{"name":"loaded"}}
                ]}),
            ),
            GraphScope::Applied,
        );
        graph.insert(item("ConfigMap", "loaded", json!({})), GraphScope::Applied);
        graph.named.insert(
            item("ConfigMap", "denied", json!({})).target.clone(),
            Err("forbidden".into()),
        );
        let snapshot = expand(graph).await;
        assert_eq!(snapshot.edges.len(), 1);
        assert_eq!(snapshot.edges[0].to, "loaded");
        assert_eq!(snapshot.issues.len(), 1);
        assert_eq!(snapshot.issues[0].reason, "forbidden");
        assert!(!snapshot.truncated);
    }

    #[tokio::test]
    async fn flux_graph_expand_reports_each_truncated_selector_and_workload_once() {
        let root = item("ConfigMap", "root", json!({}));
        let mut graph = Resolution::new(root.node.clone(), 2, 1);
        let mut list = List::default();
        for name in ["one", "two"] {
            let pod = json!({"metadata":{
                "namespace":"app","name":name,"uid":format!("selected-{name}"),
                "labels":{"app":"web"}
            }});
            list.index(&kind("Pod"), Ok(pod), &graph.remaining).unwrap();
            graph.insert(
                item("Service", name, json!({"selector":{"app":"web"}})),
                GraphScope::Applied,
            );
            graph.insert(
                item("ConfigMap", &format!("cfg-{name}"), json!({})),
                GraphScope::Applied,
            );
            graph.insert(
                item(
                    "Pod",
                    &format!("pod-{name}"),
                    json!({"volumes":[
                        {"configMap":{"name":"cfg-one"}},{"configMap":{"name":"cfg-two"}}
                    ]}),
                ),
                GraphScope::Applied,
            );
        }
        graph
            .lists
            .insert(ListKey("", "Pod", "app".into()), Arc::new(list));
        let snapshot = expand(graph).await;
        assert_eq!(snapshot.edges.len(), 1);
        assert!(snapshot.truncated);
        assert_eq!(
            snapshot
                .issues
                .iter()
                .filter(|i| i.reason == "incomplete")
                .map(|i| i.parent.as_deref().unwrap())
                .collect::<Vec<_>>(),
            ["one", "pod-one", "pod-two", "two"]
        );
    }

    #[test]
    fn flux_graph_expand_limits_unique_edges_and_counts_malformed_items() {
        let kind = kind("Pod");
        let root = flux_node(
            &kind,
            &json!({"metadata":{"uid":"root","namespace":"app","name":"root"}}),
        );
        let mut graph = Resolution::new(root, 2, 1);
        let mut list = List::default();
        list.index(&kind, Err(invalid()), &graph.remaining).unwrap();
        list.index(&kind, Err(invalid()), &graph.remaining).unwrap();
        assert!(list.index(&kind, Err(invalid()), &graph.remaining).is_err());
        assert!(graph.link("a", "b", GraphRelation::Owner));
        assert!(graph.link("a", "b", GraphRelation::Owner));
        assert!(!graph.link("a", "b", GraphRelation::Reads));
        let snapshot = graph.finish();
        assert_eq!(snapshot.edges.len(), 1);
        assert!(snapshot.truncated);
        assert_eq!(snapshot.issues[0].reason, "incomplete");
    }
}
