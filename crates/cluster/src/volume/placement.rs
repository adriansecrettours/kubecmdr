use kubecmdr_core::{valid_resource_name, AppError, KResult};
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Policy {
    Shared,
    ExclusiveIdle,
    SinglePodIdle,
    SameNode {
        name: String,
        consumers: BTreeSet<String>,
    },
}

#[derive(Clone, Debug)]
pub struct Placement {
    pub namespace: String,
    pub claim: String,
    pub pv: String,
    pub claim_uid: String,
    pub pv_uid: String,
    pub policy: Policy,
    pub modes: BTreeSet<String>,
    pub consumer_names: BTreeSet<String>,
}

impl Placement {
    pub fn node(&self) -> Option<&str> {
        match &self.policy {
            Policy::SameNode { name, .. } => Some(name),
            _ => None,
        }
    }
}

pub fn compatible(initial: &Placement, next: &Placement) -> bool {
    // Consumer names are for display. Only exclusive placements pin consumer UIDs.
    initial.namespace == next.namespace
        && initial.claim == next.claim
        && initial.pv == next.pv
        && initial.pv_uid == next.pv_uid
        && initial.claim_uid == next.claim_uid
        && initial.policy == next.policy
        && initial.modes == next.modes
}

fn denied(reason: &str) -> AppError {
    AppError::new("volumePlacement", "inspectVolume", reason, false)
}

fn name(field: &Value) -> KResult<&str> {
    field
        .as_str()
        .filter(|s| valid_resource_name(s))
        .ok_or_else(|| denied("Missing or invalid Kubernetes resource name."))
}

fn uid(object: &Value) -> KResult<&str> {
    object["metadata"]["uid"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| denied("Cannot verify resource identity without a UID."))
}

pub(super) fn require_bound(object: &Value) -> KResult<()> {
    if !object["metadata"]["deletionTimestamp"].is_null() {
        return Err(denied(
            "The volume or claim is being deleted. Browsing is unavailable.",
        ));
    }
    match object["status"]["phase"].as_str() {
        Some("Bound") => Ok(()),
        Some("Released") => Err(denied(
            "This volume is Released. Its previous claim was deleted. Browse Files needs a bound claim and cannot mount the disk directly.",
        )),
        Some("Available") => Err(denied(
            "This volume is Available and has no bound claim. Browse Files requires a bound claim.",
        )),
        Some("Pending") => Err(denied(
            "The volume or claim is Pending. Wait for it to become Bound, then try again.",
        )),
        _ => Err(denied("Browse Files requires a Bound volume and a matching Bound claim.")),
    }
}

pub(super) fn access_modes<const N: usize>(objects: [&Value; N]) -> KResult<BTreeSet<String>> {
    let mut modes = BTreeSet::new();
    for object in objects {
        let mode = &object["spec"]["volumeMode"];
        if !mode.is_null() && mode != "Filesystem" {
            return Err(denied("Only filesystem volumes can be browsed."));
        }
        let access = object["spec"]["accessModes"]
            .as_array()
            .filter(|a| !a.is_empty())
            .ok_or_else(|| denied("Volume access modes are missing."))?;
        for entry in access {
            match entry.as_str() {
                Some(
                    mode
                    @ ("ReadWriteOncePod" | "ReadWriteOnce" | "ReadWriteMany" | "ReadOnlyMany"),
                ) => {
                    modes.insert(mode.to_owned());
                }
                _ => return Err(denied("Unsupported volume access mode.")),
            }
        }
    }
    Ok(modes)
}

pub(super) fn references(pod: &Value, claim: &str) -> KResult<bool> {
    let volumes = &pod["spec"]["volumes"];
    if volumes.is_null() {
        return Ok(false);
    }
    for volume in volumes
        .as_array()
        .ok_or_else(|| denied("Cannot determine Pod volumes."))?
    {
        if !volume["persistentVolumeClaim"].is_null()
            && name(&volume["persistentVolumeClaim"]["claimName"])? == claim
        {
            return Ok(true);
        }
        if !volume["ephemeral"].is_null()
            && format!(
                "{}-{}",
                name(&pod["metadata"]["name"])?,
                name(&volume["name"])?
            ) == claim
        {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn idle_policy(modes: &BTreeSet<String>) -> Policy {
    if modes.contains("ReadWriteOncePod") {
        Policy::SinglePodIdle
    } else if modes.contains("ReadWriteOnce") {
        Policy::ExclusiveIdle
    } else {
        Policy::Shared
    }
}

fn classify(
    pv: &Value,
    pvc: &Value,
    pods: &[Value],
    helper_uid: Option<&str>,
) -> KResult<Placement> {
    let namespace = name(&pvc["metadata"]["namespace"])?;
    let claim = name(&pvc["metadata"]["name"])?;
    let volume = name(&pv["metadata"]["name"])?;
    let claim_uid = uid(pvc)?;
    let pv_uid = uid(pv)?;
    let target = &pv["spec"]["claimRef"];
    if target["namespace"] != namespace
        || target["name"] != claim
        || target["uid"] != claim_uid
        || pvc["spec"]["volumeName"] != volume
    {
        return Err(denied("Volume and claim bindings do not match."));
    }
    if !pv["spec"]["hostPath"].is_null() {
        return Err(denied("HostPath volumes cannot be browsed."));
    }
    require_bound(pv)?;
    require_bound(pvc)?;
    let modes = access_modes([pv, pvc])?;
    let mut policy = idle_policy(&modes);
    let mut consumer_names = BTreeSet::new();
    for pod in pods {
        let metadata = &pod["metadata"];
        let phase = pod["status"]["phase"].as_str();
        if name(&metadata["namespace"])? != namespace
            || matches!(phase, Some("Succeeded" | "Failed"))
            || !references(pod, claim)?
        {
            continue;
        }
        let id = uid(pod)?;
        if Some(id) == helper_uid {
            continue;
        }
        consumer_names.insert(name(&metadata["name"])?.to_owned());
        match &mut policy {
            Policy::Shared => continue,
            Policy::SinglePodIdle => {
                return Err(denied("ReadWriteOncePod claim already has a consumer."))
            }
            _ => {}
        }
        if phase != Some("Running") || !metadata["deletionTimestamp"].is_null() {
            return Err(denied(
                "ReadWriteOnce consumers must be running and not terminating.",
            ));
        }
        let node = name(&pod["spec"]["nodeName"])?;
        if let Policy::SameNode { name, consumers } = &mut policy {
            if name != node {
                return Err(denied("ReadWriteOnce consumers span multiple nodes."));
            }
            consumers.insert(id.to_owned());
        } else {
            policy = Policy::SameNode {
                name: node.to_owned(),
                consumers: BTreeSet::from([id.to_owned()]),
            };
        }
    }
    Ok(Placement {
        namespace: namespace.into(),
        claim: claim.into(),
        pv: volume.into(),
        claim_uid: claim_uid.into(),
        pv_uid: pv_uid.into(),
        modes,
        policy,
        consumer_names,
    })
}

/// Identify the only node that needs a get/watch before assessment.
pub fn required_node(
    pv: &Value,
    pvc: &Value,
    pods: &[Value],
    helper_uid: Option<&str>,
) -> KResult<Option<String>> {
    Ok(classify(pv, pvc, pods, helper_uid)?
        .node()
        .map(str::to_owned))
}

pub fn assess(
    pv: &Value,
    pvc: &Value,
    pods: &[Value],
    node: Option<&Value>,
    helper_uid: Option<&str>,
) -> KResult<Placement> {
    let placement = classify(pv, pvc, pods, helper_uid)?;
    if let Some(expected) = placement.node() {
        let node = node.ok_or_else(|| denied("Cannot verify the consumer node."))?;
        let ready = node["status"]["conditions"]
            .as_array()
            .and_then(|conditions| conditions.iter().find(|c| c["type"] == "Ready"));
        let cordon = &node["spec"]["unschedulable"];
        if node["metadata"]["name"] != expected
            || !node["metadata"]["deletionTimestamp"].is_null()
            || (!cordon.is_null() && cordon != false)
            || !ready.is_some_and(|c| c["status"] == "True")
        {
            return Err(denied("The consumer node must be Ready and schedulable."));
        }
    }
    Ok(placement)
}

#[cfg(test)]
mod volume_placement {
    use super::*;
    use serde_json::{json, Value};

    fn binding(mode: &str) -> (Value, Value) {
        (
            json!({"metadata":{"name":"disk","uid":"pv"},
            "spec":{"accessModes":[mode],"claimRef":{"name":"app-data","namespace":"ns","uid":"pvc"}},
            "status":{"phase":"Bound"}}),
            json!({"metadata":{"name":"app-data","namespace":"ns","uid":"pvc"},
            "spec":{"accessModes":[mode],"volumeName":"disk","volumeMode":"Filesystem"},
            "status":{"phase":"Bound"}}),
        )
    }

    fn running(uid: &str, node: &str) -> Value {
        json!({"metadata":{"name":uid,"namespace":"ns","uid":uid},
            "spec":{"nodeName":node,"volumes":[{"persistentVolumeClaim":{"claimName":"app-data"}}]},
            "status":{"phase":"Running"}})
    }

    fn ready() -> Value {
        json!({"metadata":{"name":"n"},"status":{"conditions":[{"type":"Ready","status":"True"}]}})
    }

    fn rwo(pods: &[Value]) -> Placement {
        let (pv, pvc) = binding("ReadWriteOnce");
        assess(&pv, &pvc, pods, Some(&ready()), None).unwrap()
    }

    #[test]
    fn checks_binding_in_both_directions_and_defaults_to_filesystem() {
        let (pv, pvc) = binding("ReadWriteOnce");
        let p = assess(&pv, &pvc, &[], None, None).unwrap();
        assert_eq!((p.pv.as_str(), p.claim.as_str()), ("disk", "app-data"));
        assert_eq!(p.policy, Policy::ExclusiveIdle);
        for path in [
            "/spec/claimRef",
            "/spec/claimRef/name",
            "/spec/claimRef/namespace",
            "/spec/claimRef/uid",
            "/metadata/uid",
        ] {
            let mut bad = pv.clone();
            *bad.pointer_mut(path).unwrap() = Value::Null;
            assert!(assess(&bad, &pvc, &[], None, None).is_err(), "{path}");
        }
        let mut bad = pvc.clone();
        bad["spec"]["volumeName"] = json!("other");
        assert!(assess(&pv, &bad, &[], None, None).is_err());
        let mut replaced = pv.clone();
        replaced["spec"]["claimRef"]["uid"] = json!("new");
        assert!(assess(&replaced, &pvc, &[], None, None).is_err());
        replaced["spec"]["hostPath"] = json!({"path":"/"});
        replaced["spec"]["claimRef"]["uid"] = json!("pvc");
        assert!(assess(&replaced, &pvc, &[], None, None).is_err());
    }

    #[test]
    fn rejects_unsafe_or_unknown_storage_on_either_side() {
        for (field, key, value) in [
            ("metadata", "deletionTimestamp", json!("now")),
            ("status", "phase", json!("Pending")),
            ("spec", "volumeMode", json!("Block")),
            ("spec", "accessModes", json!([])),
            ("spec", "accessModes", json!(["Other"])),
        ] {
            let (pv, pvc) = binding("ReadWriteMany");
            let mut bad = pv.clone();
            bad[field][key] = value.clone();
            assert!(assess(&bad, &pvc, &[], None, None).is_err());
            let mut bad = pvc.clone();
            bad[field][key] = value;
            assert!(assess(&pv, &bad, &[], None, None).is_err());
        }
    }

    #[test]
    fn shared_allows_consumer_churn_but_not_rebinding() {
        for mode in ["ReadOnlyMany", "ReadWriteMany"] {
            let (mut pv, mut pvc) = binding(mode);
            let p = assess(&pv, &pvc, &[], None, None).unwrap();
            assert_eq!(p.policy, Policy::Shared);
            let next = assess(
                &pv,
                &pvc,
                &[running("a", "n"), running("b", "m")],
                None,
                None,
            )
            .unwrap();
            assert_eq!(next.consumer_names.len(), 2);
            assert!(compatible(&p, &next));
            pv["metadata"]["uid"] = json!("new");
            assert!(!compatible(
                &p,
                &assess(&pv, &pvc, &[], None, None).unwrap()
            ));
            pv["metadata"]["uid"] = json!("pv");
            pv["spec"]["claimRef"]["uid"] = json!("other");
            pvc["metadata"]["uid"] = json!("other");
            assert!(!compatible(
                &p,
                &assess(&pv, &pvc, &[], None, None).unwrap()
            ));
        }
    }

    #[test]
    fn strongest_mode_wins_and_ephemeral_claims_count() {
        let (mut pv, mut pvc) = binding("ReadWriteMany");
        pv["spec"]["accessModes"] = json!(["ReadWriteMany", "ReadWriteOnce"]);
        assert_eq!(
            required_node(&pv, &pvc, &[running("a", "n")], None)
                .unwrap()
                .as_deref(),
            Some("n")
        );
        pvc["spec"]["accessModes"] = json!(["ReadWriteOncePod"]);
        let mut pod = running("app", "n");
        pod["spec"]["volumes"] = json!([{"name":"data","ephemeral":{"volumeClaimTemplate":{}}}]);
        assert!(assess(&pv, &pvc, &[pod], Some(&ready()), None).is_err());
        assert_eq!(
            assess(&pv, &pvc, &[], None, None).unwrap().policy,
            Policy::SinglePodIdle
        );
    }

    #[test]
    fn exclusive_tracks_original_uids() {
        let a = running("a", "n");
        let p = rwo(std::slice::from_ref(&a));
        assert_eq!(p.node(), Some("n"));
        assert!(!compatible(&rwo(&[]), &p));
        assert!(!compatible(&p, &rwo(&[a.clone(), running("b", "n")])));
        let mut new = a;
        new["metadata"]["uid"] = json!("replacement");
        assert!(!compatible(&p, &rwo(&[new])));
    }

    #[test]
    fn ignores_only_finished_unrelated_and_verified_helper() {
        let (pv, pvc) = binding("ReadWriteOncePod");
        let mut pods = vec![
            running("helper", "n"),
            running("other", "m"),
            running("x", "m"),
            running("y", "n"),
            running("z", "n"),
        ];
        pods[1]["metadata"]["namespace"] = json!("elsewhere");
        pods[2]["spec"]["volumes"][0]["persistentVolumeClaim"]["claimName"] = json!("another");
        pods[3]["status"]["phase"] = json!("Succeeded");
        pods[4]["status"]["phase"] = json!("Failed");
        assert!(assess(&pv, &pvc, &pods, None, Some("helper")).is_ok());
        assert!(assess(&pv, &pvc, &pods, None, Some("other")).is_err());
    }

    #[test]
    fn rejects_uncertain_consumer_or_node() {
        let (pv, pvc) = binding("ReadWriteOnce");
        let pod = running("a", "n");
        assert!(assess(
            &pv,
            &pvc,
            &[pod.clone(), running("b", "m")],
            Some(&ready()),
            None
        )
        .is_err());
        for (field, key, value) in [
            ("status", "phase", json!("Pending")),
            ("status", "phase", json!("Unknown")),
            ("metadata", "deletionTimestamp", json!("now")),
            ("metadata", "uid", Value::Null),
            ("spec", "nodeName", json!("")),
        ] {
            let mut bad = pod.clone();
            bad[field][key] = value;
            assert!(assess(&pv, &pvc, &[bad], Some(&ready()), None).is_err());
        }
        let mut cordoned = ready();
        cordoned["spec"]["unschedulable"] = json!(true);
        let mut unready = ready();
        unready["status"]["conditions"][0]["status"] = json!("False");
        let mut wrong = ready();
        wrong["metadata"]["name"] = json!("other");
        for node in [None, Some(&cordoned), Some(&unready), Some(&wrong)] {
            assert!(assess(&pv, &pvc, std::slice::from_ref(&pod), node, None).is_err());
        }
    }
}
