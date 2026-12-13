use super::{string, Kind, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(super) struct Target {
    pub group: String,
    pub kind: String,
    pub namespace: String,
    pub name: String,
}

#[derive(Default, Debug)]
pub(super) struct Facts {
    pub controller_uid: Option<String>,
    pub labels: BTreeMap<String, String>,
    pub selector: BTreeMap<String, String>,
    pub backends: BTreeSet<Target>,
    pub reads: BTreeSet<Target>,
}

// Retain each template's raw reads for comparisons further down the owner chain.
pub(super) fn distinct_reads(child: &Facts, parent: Option<&Facts>) -> BTreeSet<Target> {
    match parent {
        Some(parent) => child.reads.difference(&parent.reads).cloned().collect(),
        None => child.reads.clone(),
    }
}

fn items(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

fn labels(value: &Value) -> BTreeMap<String, String> {
    // A partially parsed selector could match unrelated Pods.
    serde_json::from_value(value.clone()).unwrap_or_default()
}

pub(super) fn facts(kind: &Kind, object: &Value) -> Facts {
    let meta = &object["metadata"];
    let mut result = Facts {
        controller_uid: items(&meta["ownerReferences"])
            .find(|owner| owner["controller"] == true)
            .and_then(|owner| string(&owner["uid"]))
            .map(str::to_owned),
        ..Facts::default()
    };
    let Some(namespace) = string(&meta["namespace"]) else {
        return result;
    };
    let spec = &object["spec"];
    let pod = match (kind.group.as_str(), kind.kind.as_str()) {
        ("", "Service") => {
            result.selector = labels(&spec["selector"]);
            return result;
        }
        ("networking.k8s.io", "Ingress") => {
            let rules = items(&spec["rules"])
                .flat_map(|rule| items(&rule["http"]["paths"]))
                .map(|path| &path["backend"]);
            for backend in std::iter::once(&spec["defaultBackend"]).chain(rules) {
                add(
                    &mut result.backends,
                    namespace,
                    "Service",
                    &backend["service"]["name"],
                );
            }
            return result;
        }
        ("", "Pod") => {
            result.labels = labels(&meta["labels"]);
            spec
        }
        ("apps", "Deployment" | "ReplicaSet" | "StatefulSet" | "DaemonSet") | ("batch", "Job") => {
            &spec["template"]["spec"]
        }
        ("batch", "CronJob") => &spec["jobTemplate"]["spec"]["template"]["spec"],
        _ => return result,
    };

    let reads = &mut result.reads;
    for container in items(&pod["containers"]).chain(items(&pod["initContainers"])) {
        for env in items(&container["env"]) {
            add(
                reads,
                namespace,
                "ConfigMap",
                &env["valueFrom"]["configMapKeyRef"]["name"],
            );
        }
        for source in items(&container["envFrom"]) {
            add(
                reads,
                namespace,
                "ConfigMap",
                &source["configMapRef"]["name"],
            );
        }
    }
    for volume in items(&pod["volumes"]) {
        add(
            reads,
            namespace,
            "PersistentVolumeClaim",
            &volume["persistentVolumeClaim"]["claimName"],
        );
        for source in std::iter::once(volume).chain(items(&volume["projected"]["sources"])) {
            add(reads, namespace, "ConfigMap", &source["configMap"]["name"]);
        }
    }
    result
}

fn add(targets: &mut BTreeSet<Target>, namespace: &str, kind: &str, name: &Value) {
    if let Some(name) = string(name) {
        targets.insert(Target {
            group: String::new(),
            kind: kind.into(),
            namespace: namespace.into(),
            name: name.into(),
        });
    }
}

#[cfg(test)]
mod flux_graph_facts {
    use super::*;
    use kubecmdr_core::{Kind, ResourceId};
    use serde_json::{json, Value};

    fn kind(group: &str, name: &str) -> Kind {
        Kind {
            id: ResourceId::new(),
            group: group.into(),
            version: "v1".into(),
            kind: name.into(),
            plural: format!("{}s", name.to_lowercase()),
            namespaced: true,
            watchable: true,
            section: String::new(),
        }
    }

    fn names(child: &Facts, parent: Option<&Facts>) -> Vec<String> {
        distinct_reads(child, parent)
            .into_iter()
            .map(|t| t.name)
            .collect()
    }

    #[test]
    fn crashing_old_pod_inherits_only_from_its_own_replica_set() {
        let template = |config: &str| {
            json!({"volumes":[
                {"configMap":{"name":config}},
                {"persistentVolumeClaim":{"claimName":"data"}}
            ]})
        };
        let workload = |name, config| {
            facts(
                &kind("apps", name),
                &json!({
                    "metadata":{"namespace":"shop"},
                    "spec":{"template":{"spec":template(config)}}
                }),
            )
        };
        let deploy = workload("Deployment", "config-v2");
        let old_rs = workload("ReplicaSet", "config-v1");
        let pod = facts(
            &kind("", "Pod"),
            &json!({
                "metadata":{"namespace":"shop","ownerReferences":[
                    {"uid":"other"},{"controller":true,"uid":"old-rs"}
                ]},
                "spec":template("config-v1"),
                "status":{"containerStatuses":[{"state":{"waiting":{"reason":"CrashLoopBackOff"}}}]}
            }),
        );
        assert_eq!(pod.controller_uid.as_deref(), Some("old-rs"));
        assert_eq!(names(&old_rs, Some(&deploy)), ["config-v1"]);
        assert!(names(&pod, Some(&old_rs)).is_empty());
        assert_eq!(names(&deploy, None), ["config-v2", "data"]);
        assert!(deploy
            .reads
            .iter()
            .any(|t| t.kind == "PersistentVolumeClaim" && t.name == "data"));
    }

    #[test]
    fn bare_pod_and_templates_read_config_maps_from_all_supported_paths() {
        let container = |key, source| {
            json!({
                "env":[{"valueFrom":{"configMapKeyRef":{"name":key}}}],
                "envFrom":[{"configMapRef":{"name":source}},{"secretRef":{"name":"private"}}]
            })
        };
        let pod = json!({
            "containers":[container("a","b")],"initContainers":[container("c","d")],
            "volumes":[{"projected":{"sources":[{"configMap":{"name":"e"}},{"secret":{"name":"private"}}]}},
                       {"configMap":{"name":""}}]
        });
        let job = json!({"template":{"spec":pod}});
        for (group, name, spec) in [
            ("", "Pod", pod),
            ("apps", "DaemonSet", job.clone()),
            ("apps", "StatefulSet", job.clone()),
            ("batch", "Job", job.clone()),
            ("batch", "CronJob", json!({"jobTemplate":{"spec":job}})),
        ] {
            let object = json!({"metadata":{"namespace":"app"},"spec":spec});
            let result = facts(&kind(group, name), &object);
            assert_eq!(names(&result, None), ["a", "b", "c", "d", "e"], "{name}");
            assert!(result
                .reads
                .iter()
                .all(|t| t.group.is_empty() && t.kind == "ConfigMap" && t.namespace == "app"));
            assert!(facts(&kind("other.example", name), &object)
                .reads
                .is_empty());
        }
    }

    #[test]
    fn ingress_deduplicates_default_and_rule_services_in_its_namespace() {
        let object = json!({"metadata":{"namespace":"shop"},"spec":{
            "defaultBackend":{"service":{"name":"web"}},
            "rules":[{"http":{"paths":[
                {"backend":{"service":{"name":"web"}}},
                {"backend":{"service":{"name":"api"}}},
                {"backend":{"service":{"name":""}}}
            ]}}]
        }});
        let ingress = facts(&kind("networking.k8s.io", "Ingress"), &object);
        assert_eq!(
            ingress
                .backends
                .iter()
                .map(|t| t.name.as_str())
                .collect::<Vec<_>>(),
            ["api", "web"]
        );
        assert!(ingress
            .backends
            .iter()
            .all(|t| t.group.is_empty() && t.kind == "Service" && t.namespace == "shop"));
        assert!(facts(&kind("custom", "Ingress"), &object)
            .backends
            .is_empty());
        let mut default_only = object;
        default_only["spec"]["rules"] = Value::Null;
        let fallback = facts(&kind("networking.k8s.io", "Ingress"), &default_only);
        assert_eq!(fallback.backends.len(), 1);
        assert_eq!(fallback.backends.first().unwrap().name, "web");
    }

    #[test]
    fn preserves_every_selector_label_and_rejects_partial_malformed_selectors() {
        let mut object = json!({"metadata":{"namespace":"shop","labels":{"tier":"","app":"web"}},
            "spec":{"selector":{"tier":"","app":"web"}}});
        let service = facts(&kind("", "Service"), &object);
        assert_eq!(service.selector.len(), 2);
        assert_eq!(service.selector, facts(&kind("", "Pod"), &object).labels);
        assert!(facts(&kind("custom", "Service"), &object)
            .selector
            .is_empty());
        object["spec"]["selector"]["tier"] = Value::Null;
        assert!(facts(&kind("", "Service"), &object).selector.is_empty());
    }
}
