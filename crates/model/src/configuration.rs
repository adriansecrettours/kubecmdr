use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{items, text, Resource};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Configuration {
    pub cells: Vec<Cell>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secret: Option<SecretSummary>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cell {
    pub label: String,
    pub value: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretSummary {
    pub resource_version: String,
    pub keys: Vec<String>,
}

const MISSING: &str = "—";
const ADMISSION: &str = "admissionregistration.k8s.io";

fn cell(label: &str, value: String) -> Cell {
    Cell {
        label: label.into(),
        value: if value.is_empty() {
            MISSING.into()
        } else {
            value
        },
    }
}

fn scalar(value: &Value) -> String {
    match value {
        Value::Bool(_) | Value::Number(_) => value.to_string(),
        _ => text(value).unwrap_or(MISSING).into(),
    }
}

fn count(value: &Value) -> String {
    value
        .as_array()
        .map(|list| list.len().to_string())
        .unwrap_or_default()
}

fn suffix(value: &Value, suffix: &str) -> String {
    let value = scalar(value);
    if value == MISSING {
        value
    } else {
        format!("{value}{suffix}")
    }
}

fn summary(list: &[Value], format: impl Fn(&Value) -> String) -> String {
    list.iter().map(format).collect::<Vec<_>>().join(", ")
}

fn reference(target: &Value) -> String {
    match (text(&target["kind"]), text(&target["name"])) {
        (Some(kind), Some(name)) => format!("{kind}/{name}"),
        (_, name) => name.unwrap_or(MISSING).into(),
    }
}

pub fn configuration(object: &Resource) -> Option<Configuration> {
    let api = text(&object["apiVersion"])?;
    let group = match api.split_once('/') {
        Some((group, version)) if !group.is_empty() && !version.is_empty() => group,
        None if api == "v1" => "",
        _ => return None,
    };
    let spec = &object["spec"];
    let status = &object["status"];
    let mut secret = None;
    let cells = match (group, text(&object["kind"])?) {
        ("", "Secret") => {
            let metadata = &object["metadata"];
            text(&metadata["namespace"])?;
            let mut keys: Vec<_> = object["keys"]
                .as_array()?
                .iter()
                .map(|key| text(key).map(str::to_owned))
                .collect::<Option<_>>()?;
            keys.sort();
            let cells = vec![
                cell("Type", text(&object["type"]).unwrap_or(MISSING).into()),
                cell("Keys", keys.len().to_string()),
            ];
            secret = Some(SecretSummary {
                resource_version: text(&metadata["resourceVersion"])?.into(),
                keys,
            });
            cells
        }
        ("", "ResourceQuota") => {
            let used = &status["used"];
            let hard = &status["hard"];
            let desired = &spec["hard"];
            let names: BTreeSet<_> = [used, hard, desired]
                .into_iter()
                .filter_map(Value::as_object)
                .flat_map(|map| map.keys())
                .collect();
            let quantities = names
                .iter()
                .map(|name| {
                    let limit = hard.get(*name).unwrap_or(&desired[*name]);
                    format!("{name} {} / {}", scalar(&used[*name]), scalar(limit))
                })
                .collect::<Vec<_>>();
            vec![cell("Used / hard", quantities.join(", "))]
        }
        ("", "LimitRange") => {
            let limits = items(&spec["limits"]);
            let mut cells = vec![cell(
                "Item type",
                summary(limits, |item| scalar(&item["type"])),
            )];
            for (label, key) in [
                ("Min", "min"),
                ("Max", "max"),
                ("Default limit", "default"),
                ("Default request", "defaultRequest"),
            ] {
                let values = limits
                    .iter()
                    .map(|item| {
                        let quantities = entries(&item[key], " ");
                        let quantities = if quantities.is_empty() {
                            MISSING
                        } else {
                            &quantities
                        };
                        if limits.len() > 1 {
                            format!("{} {quantities}", scalar(&item["type"]))
                        } else {
                            quantities.into()
                        }
                    })
                    .collect::<Vec<_>>();
                cells.push(cell(label, values.join("; ")));
            }
            cells
        }
        ("autoscaling", "HorizontalPodAutoscaler") => vec![
            cell("Target", reference(&spec["scaleTargetRef"])),
            cell("Metrics", metrics(spec, status)),
            cell("Min", scalar(&spec["minReplicas"])),
            cell("Max", scalar(&spec["maxReplicas"])),
            cell("Current", scalar(&status["currentReplicas"])),
            cell("Desired", scalar(&status["desiredReplicas"])),
        ],
        ("autoscaling.k8s.io", "VerticalPodAutoscaler") => {
            let recommendations = items(&status["recommendation"]["containerRecommendations"]);
            let targets = |key: &str| {
                summary(recommendations, |item| {
                    format!(
                        "{} {}",
                        scalar(&item["containerName"]),
                        scalar(&item["target"][key])
                    )
                })
            };
            vec![
                cell("Target", reference(&spec["targetRef"])),
                cell("Update mode", scalar(&spec["updatePolicy"]["updateMode"])),
                cell("Recommended CPU", targets("cpu")),
                cell("Recommended memory", targets("memory")),
            ]
        }
        ("policy", "PodDisruptionBudget") => vec![
            cell("Current healthy", scalar(&status["currentHealthy"])),
            cell("Desired healthy", scalar(&status["desiredHealthy"])),
            cell("Disruptions allowed", scalar(&status["disruptionsAllowed"])),
        ],
        ("scheduling.k8s.io", "PriorityClass") => vec![
            cell("Value", scalar(&object["value"])),
            cell("Global default", scalar(&object["globalDefault"])),
        ],
        ("node.k8s.io", "RuntimeClass") => vec![cell("Handler", scalar(&object["handler"]))],
        ("coordination.k8s.io", "Lease") => vec![
            cell("Holder", scalar(&spec["holderIdentity"])),
            cell("Duration", suffix(&spec["leaseDurationSeconds"], "s")),
            cell("Last renewal", scalar(&spec["renewTime"])),
        ],
        (ADMISSION, "MutatingWebhookConfiguration" | "ValidatingWebhookConfiguration") => vec![
            cell("Webhooks", count(&object["webhooks"])),
            cell(
                "Failure policies",
                summary(items(&object["webhooks"]), |hook| {
                    scalar(&hook["failurePolicy"])
                }),
            ),
        ],
        (ADMISSION, kind @ ("MutatingAdmissionPolicy" | "ValidatingAdmissionPolicy")) => {
            let counts = if kind == "MutatingAdmissionPolicy" {
                cell("Mutations", count(&spec["mutations"]))
            } else {
                cell("Validations", count(&spec["validations"]))
            };
            vec![
                counts,
                cell("Failure policy", scalar(&spec["failurePolicy"])),
            ]
        }
        (ADMISSION, "MutatingAdmissionPolicyBinding" | "ValidatingAdmissionPolicyBinding") => vec![
            cell("Policy name", scalar(&spec["policyName"])),
            cell("Match resources", binding(&spec["matchResources"])),
        ],
        _ => return None,
    };
    Some(Configuration { cells, secret })
}

fn entries(map: &Value, separator: &str) -> String {
    map.as_object()
        .into_iter()
        .flatten()
        .collect::<BTreeMap<_, _>>()
        .into_iter()
        .map(|(key, value)| format!("{key}{separator}{}", scalar(value)))
        .collect::<Vec<_>>()
        .join(", ")
}

fn selector(value: &Value) -> String {
    let mut terms = vec![entries(&value["matchLabels"], "=")];
    for expr in items(&value["matchExpressions"]) {
        let key = scalar(&expr["key"]);
        let values = summary(items(&expr["values"]), scalar);
        terms.push(match text(&expr["operator"]) {
            Some("Exists") => key,
            Some("DoesNotExist") => format!("!{key}"),
            Some("In") => format!("{key} in ({values})"),
            Some("NotIn") => format!("{key} notin ({values})"),
            _ => MISSING.into(),
        });
    }
    terms.retain(|term| !term.is_empty());
    terms.join(", ")
}

fn binding(resources: &Value) -> String {
    let mut parts = Vec::new();
    for (field, prefix) in [("resourceRules", ""), ("excludeResourceRules", "exclude ")] {
        for rule in items(&resources[field]) {
            let path = ["apiGroups", "apiVersions", "resources"].map(|key| {
                summary(items(&rule[key]), |v| {
                    if v == "" {
                        "core".into()
                    } else {
                        scalar(v)
                    }
                })
            });
            let path = path
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("/");
            let mut terms = vec![
                summary(items(&rule["operations"]), scalar),
                path,
                scalar(&rule["scope"]),
            ];
            if !items(&rule["resourceNames"]).is_empty() {
                terms.push(format!(
                    "names {}",
                    summary(items(&rule["resourceNames"]), scalar)
                ));
            }
            terms.retain(|s| !s.is_empty() && s != MISSING);
            if !terms.is_empty() {
                parts.push(format!("{prefix}{}", terms.join(" ")));
            }
        }
    }
    for (key, label) in [
        ("namespaceSelector", "namespaces"),
        ("objectSelector", "objects"),
    ] {
        let constraints = selector(&resources[key]);
        if !constraints.is_empty() {
            parts.push(format!("{label} {constraints}"));
        }
    }
    if parts.is_empty() {
        "Policy scope".into()
    } else {
        parts.join("; ")
    }
}

// MetricStatus order can differ from MetricSpec order. Compare only the
// identifying fields, since target and current use different value shapes.
fn source(metric: &Value) -> &Value {
    match text(&metric["type"]) {
        Some("ContainerResource") => &metric["containerResource"],
        Some("Resource") => &metric["resource"],
        Some("Pods") => &metric["pods"],
        Some("External") => &metric["external"],
        Some("Object") => &metric["object"],
        _ => &Value::Null,
    }
}

fn metric_name(source: &Value) -> &str {
    text(&source["name"])
        .or_else(|| text(&source["metric"]["name"]))
        .or_else(|| text(&source["metricName"]))
        .unwrap_or(MISSING)
}

fn metric_selector(source: &Value) -> &Value {
    source["metric"]
        .get("selector")
        .unwrap_or(&source["selector"])
}

fn same_metric(target: &Value, current: &Value) -> bool {
    let a = source(target);
    let b = source(current);
    target["type"] == current["type"]
        && metric_name(a) == metric_name(b)
        && a["container"] == b["container"]
        && a["describedObject"] == b["describedObject"]
        && metric_selector(a) == metric_selector(b)
}

fn metric_pair(current: &Value, target: &Value) -> String {
    // A status can report both utilization and quantity for a single metric.
    let field = match text(&target["type"]) {
        Some("Utilization") => "averageUtilization",
        Some("AverageValue") => "averageValue",
        Some("Value") => "value",
        None if !target["averageUtilization"].is_null() => "averageUtilization",
        None if !target["averageValue"].is_null() => "averageValue",
        _ => "value",
    };
    let display = |metric: &Value| {
        if field == "averageUtilization" {
            suffix(&metric[field], "%")
        } else {
            scalar(&metric[field])
        }
    };
    format!("{} / {}", display(current), display(target))
}

fn metrics(spec: &Value, status: &Value) -> String {
    let targets = items(&spec["metrics"]);
    let current = items(&status["currentMetrics"]);
    let cpu = &spec["targetCPUUtilizationPercentage"];
    let usage = &status["currentCPUUtilizationPercentage"];
    if targets.is_empty() && (!cpu.is_null() || !usage.is_null()) {
        return format!("cpu {} / {}", suffix(usage, "%"), suffix(cpu, "%"));
    }
    summary(targets, |target| {
        let expected = source(target);
        let mut label = metric_name(expected).to_owned();
        if let Some(container) = text(&expected["container"]) {
            label = format!("{container}/{label}");
        }
        if expected["describedObject"].is_object() {
            label = format!("{}/{label}", reference(&expected["describedObject"]));
        }
        let constraints = selector(metric_selector(expected));
        if !constraints.is_empty() {
            label.push_str(&format!("{{{constraints}}}"));
        }
        let actual = current
            .iter()
            .find(|item| same_metric(target, item))
            .map(source)
            .unwrap_or(&Value::Null);
        format!(
            "{label} {}",
            metric_pair(&actual["current"], &expected["target"])
        )
    })
}
