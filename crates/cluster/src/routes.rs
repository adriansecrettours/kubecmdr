use crate::{
    client::{failure, invalid},
    flux::typed,
    policy::{collection, Read},
    Cluster,
};
use futures_util::{stream, StreamExt};
use kubecmdr_core::{Feed, KResult, Kind, Payload, RouteIssue, RouteSnapshot};
use kubecmdr_model::routes::{attach_gateway, project_route};
use std::collections::{BTreeSet, HashMap};
use tokio::time::{timeout_at, Duration, Instant};
use tokio_util::sync::CancellationToken;
const GROUP: &str = "gateway.networking.k8s.io";
const LIMIT: usize = 64000;

fn supported(k: &Kind) -> bool {
    k.namespaced
        && matches!(
            (k.group.as_str(), k.kind.as_str(), k.plural.as_str()),
            ("networking.k8s.io", "Ingress", "ingresses")
                | (GROUP, "Gateway", "gateways")
                | (GROUP, "HTTPRoute", "httproutes")
                | (GROUP, "GRPCRoute", "grpcroutes")
        )
}
fn relevant(group: &str) -> bool {
    matches!(group, "API groups" | "networking.k8s.io" | GROUP)
}
fn issue(s: &mut RouteSnapshot, k: &str, ns: Option<String>, reason: &str) {
    if s.issues.len() < 256 {
        s.issues.push(RouteIssue {
            kind: k.into(),
            namespace: ns,
            reason: reason.into(),
        })
    } else {
        s.truncated = true
    }
}
impl Cluster {
    pub fn route_discovery_incomplete(&self) -> bool {
        self.catalog
            .get()
            .is_some_and(|c| c.group_errors.iter().any(|(g, _)| relevant(g)))
    }
    pub fn routes(
        &self,
        generation: u64,
        namespaces: Vec<String>,
        cancel: CancellationToken,
    ) -> Feed {
        let cluster = self.clone();
        self.snapshot_feed(generation, cancel, async move {
            let snapshot = cluster.route_snapshot(namespaces).await?;
            Ok(Payload::Routes { snapshot })
        })
    }
    async fn route_snapshot(&self, namespaces: Vec<String>) -> KResult<RouteSnapshot> {
        let deadline = Instant::now() + Duration::from_secs(20);
        let catalog = timeout_at(deadline, self.catalog.get_or_try_init(|| self.discover(4)))
            .await
            .map_err(|_| failure(0))??;
        let mut result = RouteSnapshot {
            match_limit: LIMIT,
            ..Default::default()
        };
        for (g, reason) in &catalog.group_errors {
            if relevant(g) {
                issue(&mut result, g, None, reason)
            }
        }
        let selected: BTreeSet<_> = namespaces.into_iter().collect();
        let scoped = (1..=8).contains(&selected.len());
        let scopes = if scoped {
            selected.iter().cloned().map(Some).collect()
        } else {
            vec![None]
        };
        let mut requests = vec![];
        let mut gateway = None;
        for kind in catalog.kinds().iter().filter(|k| supported(k)) {
            if kind.kind == "Gateway" {
                gateway = Some(kind)
            }
            for ns in &selected {
                collection(kind, Some(ns))?;
            }
            for ns in &scopes {
                requests.push((kind.clone(), ns.clone()))
            }
        }
        let mut gateways = HashMap::new();
        let mut remaining = LIMIT;
        let mut matches = 0usize;
        let mut reads = stream::iter(requests)
            .map(|(k, ns): (Kind, Option<String>)| async move {
                let list = timeout_at(deadline, self.flux_list(&k, ns.as_deref(), Ok))
                    .await
                    .unwrap_or_else(|_| Err(failure(0)));
                (k, ns, list)
            })
            .buffered(4);
        while let Some((kind, scope, list)) = reads.next().await {
            let items = match list {
                Ok(items) => items,
                Err(e) => {
                    issue(&mut result, &kind.kind, scope, &e.code);
                    continue;
                }
            };
            for item in items {
                if remaining == 0 {
                    result.truncated = true;
                    break;
                }
                remaining -= 1;
                let Ok(o) = item else {
                    issue(&mut result, &kind.kind, scope.clone(), "Invalid object");
                    continue;
                };
                let ns = o["metadata"]["namespace"].as_str().unwrap_or_default();
                if kind.kind != "Gateway" && !selected.is_empty() && !selected.contains(ns) {
                    continue;
                }
                if kind.kind == "Gateway" {
                    gateways.insert(
                        (
                            ns.to_owned(),
                            o["metadata"]["name"].as_str().unwrap().to_owned(),
                        ),
                        o,
                    );
                    continue;
                }
                match project_route(&kind.id.to_string(), &o) {
                    Ok(src) => {
                        if matches >= LIMIT {
                            result.truncated = true;
                            continue;
                        }
                        for rule in &src.rules {
                            matches = matches.saturating_add(
                                rule.hosts
                                    .len()
                                    .saturating_mul(rule.matches.len())
                                    .saturating_mul(src.parents.len()),
                            );
                        }
                        result.truncated |= matches > LIMIT;
                        result.sources.push(src)
                    }
                    Err(reason) => issue(&mut result, &kind.kind, Some(ns.into()), &reason),
                }
            }
        }
        let keys: BTreeSet<_> = result
            .sources
            .iter()
            .flat_map(|src| src.parents.iter())
            .filter(|p| p.kind == "Gateway")
            .map(|p| (p.namespace.clone(), p.name.clone()))
            .collect();
        if let Some(k) = gateway {
            let external = keys
                .iter()
                .filter(|key| {
                    !selected.is_empty()
                        && !selected.contains(&key.0)
                        && !gateways.contains_key(*key)
                })
                .cloned()
                .collect::<Vec<_>>();
            result.truncated |= external.len() > remaining;
            let mut reads = stream::iter(external.into_iter().take(remaining))
                .map(|key| async move {
                    let read = self.json(Read::Object(k, Some(&key.0), &key.1));
                    let obj = timeout_at(deadline, read)
                        .await
                        .unwrap_or_else(|_| Err(failure(0)))
                        .and_then(|v| typed(v, k))
                        .and_then(|v| {
                            if v["metadata"]["name"] == key.1 && v["metadata"]["namespace"] == key.0
                            {
                                Ok(v)
                            } else {
                                Err(invalid())
                            }
                        });
                    (key, obj)
                })
                .buffered(4);
            while let Some((key, obj)) = reads.next().await {
                match obj {
                    Ok(v) => {
                        gateways.insert(key.clone(), v);
                    }
                    Err(e) => issue(
                        &mut result,
                        "Gateway",
                        Some(key.0.clone()),
                        &format!("{} · {}", key.1, e.code),
                    ),
                }
            }
        }
        for (ns, name) in &keys {
            if !gateways.contains_key(&(ns.clone(), name.clone()))
                && !result
                    .issues
                    .iter()
                    .any(|i| i.kind == "Gateway" && i.namespace.as_ref() == Some(ns))
            {
                issue(
                    &mut result,
                    "Gateway",
                    Some(ns.clone()),
                    &format!("{name} unavailable"),
                )
            }
        }
        let mut listener_budget = LIMIT;
        for src in &mut result.sources {
            let refs: BTreeSet<_> = src
                .parents
                .iter()
                .filter(|p| p.kind == "Gateway")
                .map(|p| (p.namespace.clone(), p.name.clone()))
                .collect();
            for key in refs {
                if let Some(g) = gateways.get(&key) {
                    result.truncated |= !attach_gateway(src, g, &mut listener_budget);
                }
            }
        }
        Ok(result)
    }
}
