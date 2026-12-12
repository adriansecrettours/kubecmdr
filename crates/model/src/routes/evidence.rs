use super::*;
const GROUP: &str = "gateway.networking.k8s.io";
fn identity<'a>(
    r: &'a Value,
    ns: &'a str,
) -> (&'a str, &'a str, &'a str, &'a str, &'a str, Option<u64>) {
    (
        default(&r["group"], GROUP),
        default(&r["kind"], "Gateway"),
        default(&r["namespace"], ns),
        s(&r["name"]),
        s(&r["sectionName"]),
        r["port"].as_u64(),
    )
}
fn current(c: &Value, o: &Value) -> bool {
    o["metadata"]["generation"].as_u64() == c["observedGeneration"].as_u64()
}
pub(super) fn parents(o: &Value, ns: &str) -> Vec<RouteParent> {
    let mut out = vec![];
    for r in items(&o["spec"]["parentRefs"]) {
        let key = identity(r, ns);
        let (group, kind, namespace, name, section, port) = key;
        let mut p = RouteParent {
            kind: if group == GROUP && kind == "Gateway" {
                "Gateway".into()
            } else {
                format!("Unsupported {group}/{kind}")
            },
            namespace: namespace.into(),
            name: name.into(),
            section: section.into(),
            port,
            status: "Unknown".into(),
            ..Default::default()
        };
        let mut summaries = std::collections::BTreeSet::new();
        for report in items(&o["status"]["parents"])
            .iter()
            .filter(|a| identity(&a["parentRef"], ns) == key)
        {
            let controller = s(&report["controllerName"]);
            let mut has_current = false;
            let mut accepted = "Unknown";
            let mut resolved = "Unknown";
            for c in items(&report["conditions"]) {
                let t = s(&c["type"]);
                let status = s(&c["status"]);
                let fresh = current(c, o);
                p.evidence.push(format!(
                    "{controller} · {t}={status} {}{}",
                    s(&c["reason"]),
                    if fresh {
                        has_current |= matches!(t, "Accepted" | "ResolvedRefs");
                        ""
                    } else {
                        " (stale)"
                    }
                ));
                if fresh {
                    has_current |= matches!(t, "Accepted" | "ResolvedRefs");
                    match t {
                        "Accepted" => accepted = status,
                        "ResolvedRefs" => resolved = status,
                        _ => (),
                    }
                }
            }
            if !has_current {
                continue;
            }
            if resolved == "Unknown" {
                p.evidence
                    .push(format!("{controller} · ResolvedRefs=Unknown"))
            }
            summaries.insert(match (accepted, resolved) {
                ("False", _) => "Rejected",
                (_, "False") => "Unresolved",
                ("True", _) => "Accepted",
                _ => "Unknown",
            });
        }
        p.status = if summaries.len() > 1 {
            "Mixed"
        } else {
            summaries.first().copied().unwrap_or("Unknown")
        }
        .into();
        out.push(p)
    }
    if out.is_empty() {
        out.push(RouteParent {
            kind: "Unattached".into(),
            status: "Unknown".into(),
            ..Default::default()
        })
    }
    out
}
pub fn intersection(route: &str, listener: &str) -> Option<String> {
    fn covers(a: &str, b: &str) -> bool {
        a.is_empty()
            || a == b
            || a.strip_prefix("*.").is_some_and(|suffix| {
                b.strip_suffix(suffix)
                    .is_some_and(|p| p.len() > 1 && p.ends_with('.'))
            })
    }
    if covers(route, listener) {
        Some(listener.into())
    } else if covers(listener, route) {
        Some(route.into())
    } else {
        None
    }
}
/// Returns false when listener evidence was cut short by the shared inventory budget.
pub fn attach_gateway(source: &mut RouteSource, g: &Value, remaining: &mut usize) -> bool {
    let mut complete = true;
    let hosts = source
        .rules
        .first()
        .map(|r| r.hosts.as_slice())
        .unwrap_or_default();
    for p in &mut source.parents {
        if p.kind != "Gateway"
            || p.namespace != g["metadata"]["namespace"]
            || p.name != g["metadata"]["name"]
        {
            continue;
        }
        p.gateway_known = true;
        for c in items(&g["status"]["conditions"]) {
            if c["type"] == "Programmed" {
                p.evidence.push(format!(
                    "Gateway Programmed={} {}{}",
                    s(&c["status"]),
                    s(&c["reason"]),
                    if current(c, g) { "" } else { " (stale)" }
                ))
            }
        }
        'listeners: for l in items(&g["spec"]["listeners"]) {
            let protocol = s(&l["protocol"]);
            let name = s(&l["name"]);
            let port = l["port"].as_u64();
            if !matches!(protocol, "HTTP" | "HTTPS")
                || (!p.section.is_empty() && p.section != name)
                || (p.port.is_some() && p.port != port)
            {
                continue;
            }
            let pattern = s(&l["hostname"]);
            for h in hosts {
                if *remaining == 0 {
                    complete = false;
                    p.listeners_partial = true;
                    break 'listeners;
                }
                *remaining -= 1;
                let overlap = intersection(if h == "Listener-defined" { "" } else { h }, pattern)
                    .unwrap_or_else(|| "No overlap".into());
                p.listeners.push(ListenerEvidence {
                    host: h.clone(),
                    description: format!(
                        "{name} · {protocol} {} · {} ∩ {h} → {}",
                        port.unwrap_or_default(),
                        if pattern.is_empty() {
                            "Any host"
                        } else {
                            pattern
                        },
                        if overlap.is_empty() {
                            "Any host"
                        } else {
                            &overlap
                        }
                    ),
                })
            }
        }
    }
    complete
}
