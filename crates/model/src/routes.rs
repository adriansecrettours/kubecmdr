//! Compact, display-only route data. Never forward raw spec or header values.
use serde_json::Value;
mod evidence;
pub use evidence::{attach_gateway, intersection};
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteSource {
    pub resource: String,
    pub kind: String,
    pub row: crate::Row,
    pub addresses: Vec<String>,
    pub parents: Vec<RouteParent>,
    pub rules: Vec<Rule>,
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteParent {
    pub section: String,
    pub port: Option<u64>,
    pub listeners: Vec<ListenerEvidence>,
    pub listeners_partial: bool,
    pub gateway_known: bool,
    pub kind: String,
    pub name: String,
    pub namespace: String,
    pub status: String,
    pub evidence: Vec<String>,
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub hosts: Vec<String>,
    pub matches: Vec<RouteMatch>,
    pub backends: Vec<Backend>,
    pub filters: Vec<String>,
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteMatch {
    pub path: String,
    pub mode: String,
    pub method: String,
    pub conditions: Vec<String>,
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Backend {
    /// Only core Service destinations can be joined to pod selectors.
    pub service_name: Option<String>,
    pub label: String,
    pub namespace: String,
    pub weight: Option<i64>,
    pub filters: Vec<String>,
}

fn items(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn s(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn default<'a>(v: &'a Value, d: &'a str) -> &'a str {
    v.as_str().unwrap_or(d)
}
fn destination(v: &Value) -> String {
    let name = default(&v["name"], "Missing destination");
    let mut label = match default(&v["kind"], "Service") {
        "Service" => name.to_string(),
        k => format!("{k}/{name}"),
    };
    let port = &v["port"];
    if let Some(p) = port.as_i64().or_else(|| port["number"].as_i64()) {
        label.push_str(&format!(":{p}"))
    } else if let Some(p) = port["name"].as_str() {
        label.push_str(&format!(":{p}"))
    }
    label
}
fn filters(v: &Value) -> Vec<String> {
    items(v)
        .iter()
        .map(|f| {
            let t = s(&f["type"]);
            match t {
                "RequestHeaderModifier" | "ResponseHeaderModifier" => {
                    let h = &f[if t == "RequestHeaderModifier" {
                        "requestHeaderModifier"
                    } else {
                        "responseHeaderModifier"
                    }];
                    let mut names = vec![];
                    for op in ["add", "set", "remove"] {
                        for a in items(&h[op]) {
                            names.push(format!("{op} {}", a.as_str().unwrap_or(s(&a["name"]))))
                        }
                    }
                    format!("{t} · {}", names.join(", "))
                }
                "RequestMirror" => {
                    let b = &f["requestMirror"]["backendRef"];
                    format!(
                        "{t} {}/{}",
                        default(&b["namespace"], "local"),
                        destination(b)
                    )
                }
                "RequestRedirect" | "URLRewrite" => {
                    let a = &f[if t == "RequestRedirect" {
                        "requestRedirect"
                    } else {
                        "urlRewrite"
                    }];
                    let mut fields = vec![t.to_owned()];
                    for key in [
                        "scheme",
                        "hostname",
                        "port",
                        "statusCode",
                        "replaceFullPath",
                        "replacePrefixMatch",
                    ] {
                        let x = a.get(key).unwrap_or(&a["path"][key]);
                        if let Some(val) = x.as_str() {
                            fields.push(format!("{key}={val}"))
                        } else if let Some(val) = x.as_u64() {
                            fields.push(format!("{key}={val}"))
                        }
                    }
                    fields.join(" ")
                }
                _ => format!("Unsupported filter: {t}"),
            }
        })
        .collect()
}
fn route_match(m: &Value, grpc: bool) -> RouteMatch {
    let method = &m["method"];
    let mut conditions = vec![];
    for h in items(&m["headers"]) {
        conditions.push(format!(
            "Header {} ({}, value hidden)",
            s(&h["name"]),
            default(&h["type"], "Exact")
        ))
    }
    for q in items(&m["queryParams"]) {
        conditions.push(format!(
            "Query {} ({}) {}",
            s(&q["name"]),
            default(&q["type"], "Exact"),
            s(&q["value"])
        ))
    }
    let path = &m["path"];
    RouteMatch {
        path: if grpc {
            format!(
                "/{}/{}",
                default(&method["service"], "*"),
                default(&method["method"], "*")
            )
        } else {
            default(&path["value"], "/").into()
        },
        mode: if grpc {
            format!("gRPC {}", default(&method["type"], "Exact"))
        } else {
            default(&path["type"], "PathPrefix").into()
        },
        method: s(method).into(),
        conditions,
    }
}
fn ingress_rule(host: &str, path: Option<&Value>, backend: &Value, ns: &str) -> Rule {
    let b = backend
        .get("service")
        .or_else(|| backend.get("resource"))
        .unwrap_or(backend);
    let mut label = destination(b);
    if let Some(port) = backend.get("servicePort") {
        label = format!(
            "{}:{}",
            s(&backend["serviceName"]),
            port.as_str()
                .map(String::from)
                .unwrap_or_else(|| port.to_string())
        )
    }
    Rule {
        hosts: vec![host.into()],
        matches: vec![RouteMatch {
            path: path
                .map_or("Fallback", |p| default(&p["path"], "Unspecified"))
                .into(),
            mode: path
                .map_or("Default backend", |p| {
                    default(&p["pathType"], "Unspecified")
                })
                .into(),
            ..Default::default()
        }],
        backends: vec![Backend {
            service_name: backend["service"]["name"]
                .as_str()
                .or_else(|| backend["serviceName"].as_str())
                .map(str::to_owned),
            label,
            namespace: ns.into(),
            ..Default::default()
        }],
        filters: vec![],
    }
}
pub fn project_route(resource: &str, o: &Value) -> Result<RouteSource, String> {
    let row = crate::resource_row(o, None);
    let ns = row.namespace.as_deref().ok_or("Missing namespace")?;
    let kind = s(&o["kind"]);
    let spec = &o["spec"];
    let mut rules = vec![];
    let mut addresses = vec![];
    let parents = if kind == "Ingress" {
        for r in items(&spec["rules"]) {
            for p in items(&r["http"]["paths"]) {
                rules.push(ingress_rule(
                    default(&r["host"], "Any host"),
                    Some(p),
                    &p["backend"],
                    ns,
                ))
            }
        }
        if let Some(b) = spec.get("defaultBackend").or_else(|| spec.get("backend")) {
            rules.push(ingress_rule("Any host", None, b, ns))
        }
        for a in items(&o["status"]["loadBalancer"]["ingress"]) {
            addresses.push(default(&a["ip"], s(&a["hostname"])).into())
        }
        let class = default(
            &spec["ingressClassName"],
            default(
                &o["metadata"]["annotations"]["kubernetes.io/ingress.class"],
                "Unclassified",
            ),
        );
        vec![RouteParent {
            kind: "IngressClass".into(),
            name: class.into(),
            status: "Unknown".into(),
            ..Default::default()
        }]
    } else if matches!(kind, "HTTPRoute" | "GRPCRoute") {
        let mut hosts: Vec<String> = items(&spec["hostnames"])
            .iter()
            .map(|h| s(h).to_owned())
            .collect();
        if hosts.is_empty() {
            hosts.push("Listener-defined".into())
        }
        for r in items(&spec["rules"]) {
            let mut matches: Vec<_> = items(&r["matches"])
                .iter()
                .map(|m| route_match(m, kind == "GRPCRoute"))
                .collect();
            if matches.is_empty() {
                matches.push(route_match(&Value::Null, kind == "GRPCRoute"))
            }
            let backends = items(&r["backendRefs"])
                .iter()
                .map(|b| Backend {
                    service_name: if default(&b["kind"], "Service") == "Service"
                        && s(&b["group"]).is_empty()
                    {
                        b["name"].as_str().map(str::to_owned)
                    } else {
                        None
                    },
                    label: destination(b),
                    namespace: default(&b["namespace"], ns).into(),
                    weight: b["weight"].as_i64(),
                    filters: filters(&b["filters"]),
                })
                .collect();
            rules.push(Rule {
                hosts: hosts.clone(),
                matches,
                backends,
                filters: filters(&r["filters"]),
            })
        }
        evidence::parents(o, ns)
    } else {
        return Err("Unsupported kind".into());
    };
    if rules.is_empty() {
        return Err("No readable rules".into());
    }
    Ok(RouteSource {
        resource: resource.into(),
        kind: kind.into(),
        row,
        addresses,
        parents,
        rules,
    })
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct ListenerEvidence {
    pub host: String,
    pub description: String,
}
