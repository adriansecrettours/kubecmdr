//! A released volume stays reserved throughout recovery. Never clear claimRef,
//! change reclaim policy, create a PV, or allow a different namespace while the former one exists.
use super::*;
use crate::policy::ClaimRecord;
use kubecmdr_core::valid_resource_name;
use kubecmdr_model::saved_claim;

pub(super) const MARKER: &str = "kubecmdr.io/temporary-claim";

#[derive(Clone, Debug)]
pub(super) struct Recovery {
    version: String,
    previous: Value,
    record: Option<ClaimRecord>,
    spec: Value,
    marker: String,
    created_uid: Option<String>,
    namespace_uid: Option<String>,
}

fn unsafe_volume() -> AppError {
    error("Released volume browsing requires a retained filesystem volume with its original claim reference, capacity and access modes. No binding changes are allowed for other volumes.")
}

fn generated_name(name: &str) -> bool {
    let hex = |s: &str, len| s.len() == len && s.bytes().all(|c| c.is_ascii_hexdigit());
    name.strip_prefix("kubecmdr-volume-")
        .is_some_and(|s| hex(s, 32))
        || name
            .rsplit_once("-kubecmdr-")
            .is_some_and(|(_, s)| hex(s, 24))
}

fn temporary_name(original: &str) -> String {
    // The PVC and Job share a name. Keep the Job a DNS label of at most
    // 63 characters even when the PVC was a longer DNS subdomain.
    let suffix = format!("-kubecmdr-{:024x}", rand::random::<u128>() >> 32);
    let base = original.replace('.', "-");
    format!(
        "{}{}",
        base[..base.len().min(63 - suffix.len())].trim_end_matches('-'),
        suffix
    )
}

impl Recovery {
    pub(super) fn plan(pv: &Value) -> KResult<(Placement, Self)> {
        let spec = &pv["spec"];
        let previous = &spec["claimRef"];
        let namespace = previous["namespace"].as_str().unwrap_or_default();
        let storage = &spec["capacity"]["storage"];
        if spec["persistentVolumeReclaimPolicy"] != "Retain"
            || pv["status"]["phase"] != "Released"
            || !pv["metadata"]["deletionTimestamp"].is_null()
            || !spec["hostPath"].is_null()
            || !valid_resource_name(namespace)
            || namespace.len() > 63
            || namespace.contains('.')
            || !valid_resource_name(previous["name"].as_str().unwrap_or_default())
            || previous["uid"].as_str().is_none_or(str::is_empty)
            || storage.as_str().is_none_or(str::is_empty)
            || !spec["volumeAttributesClassName"].is_null()
        {
            return Err(unsafe_volume());
        }
        let old_name = field(&previous["name"])?;
        // Older versions replaced claimRef without saving the original.
        // An anonymous helper is not evidence of the original application claim.
        let origin = saved_claim(pv)
            .or_else(|| (!generated_name(old_name)).then_some((namespace, old_name)));
        let record = origin.map(|(ns, name)| ClaimRecord {
            namespace: ns.to_owned(),
            name: name.to_owned(),
            initialize_annotations: pv["metadata"]["annotations"].is_null(),
        });
        if record.as_ref().is_some_and(|r| {
            !valid_resource_name(&r.name)
                || !valid_resource_name(&r.namespace)
                || r.namespace.len() > 63
                || r.namespace.contains('.')
        }) {
            return Err(error(
                "Invalid saved PVC name or namespace on the retained volume.",
            ));
        }
        let modes = placement::access_modes([pv])?;
        let p = Placement {
            namespace: namespace.to_owned(),
            claim: match &record {
                Some(r) => temporary_name(&r.name),
                None => format!("kubecmdr-volume-{:032x}", rand::random::<u128>()),
            },
            pv: field(&pv["metadata"]["name"])?.to_owned(),
            pv_uid: uid(pv)?.to_owned(),
            // The replacement UID is only known after admission.
            claim_uid: field(&previous["uid"])?.to_owned(),
            policy: placement::idle_policy(&modes),
            modes,
            consumer_names: Default::default(),
        };
        let recovery = Self {
            previous: previous.clone(),
            record,
            version: rv(pv)?.to_owned(),
            marker: format!("{:032x}", rand::random::<u128>()),
            created_uid: None,
            namespace_uid: None,
            spec: json!({
                "volumeName":p.pv,
                "volumeMode":"Filesystem",
                "storageClassName":spec["storageClassName"].as_str().unwrap_or(""),
                "accessModes":spec["accessModes"],
                "resources":{"requests":{"storage":storage}}
            }),
        };
        Ok((p, recovery))
    }

    fn manifest(&self, p: &Placement) -> Value {
        json!({"apiVersion":"v1","kind":"PersistentVolumeClaim",
            "metadata":{"name":p.claim,"namespace":p.namespace,
                "annotations":{(MARKER):self.marker}},
            "spec":self.spec})
    }

    fn check_claim(&self, p: &Placement, claim: &Value) -> KResult<()> {
        let meta = &claim["metadata"];
        if meta["name"] != p.claim
            || meta["namespace"] != p.namespace
            || meta["annotations"][MARKER] != self.marker
            || !meta["ownerReferences"].is_null()
            || self
                .created_uid
                .as_deref()
                .is_some_and(|id| meta["uid"] != id)
            || claim["spec"] != self.spec
        {
            return Err(error("Cannot verify ownership and settings of the temporary claim. Check admission controls."));
        }
        uid(claim)?;
        rv(claim)?;
        Ok(())
    }

    fn check_disk(&self, p: &Placement, pv: &Value) -> KResult<()> {
        if uid(pv)? != p.pv_uid
            || pv["metadata"]["name"] != p.pv
            || !pv["metadata"]["deletionTimestamp"].is_null()
            || pv["spec"]["persistentVolumeReclaimPolicy"] != "Retain"
        {
            return Err(error("The retained volume or its reclaim policy changed. Check the temporary claim before cleanup."));
        }
        Ok(())
    }

    pub(super) fn verify_binding(&self, p: &Placement, pv: &Value, claim: &Value) -> KResult<()> {
        self.check_disk(p, pv)?;
        if let Some(record) = &self.record {
            if saved_claim(pv) != Some((record.namespace.as_str(), record.name.as_str())) {
                return Err(error(
                    "The PV did not retain the original claim annotations. Browsing stopped.",
                ));
            }
        }
        self.check_claim(p, claim)?;
        let reference = &pv["spec"]["claimRef"];
        if !claim["metadata"]["deletionTimestamp"].is_null()
            || reference["uid"] != p.claim_uid
            || reference["name"] != p.claim
            || reference["namespace"] != p.namespace
        {
            return Err(changed());
        }
        Ok(())
    }
}

impl Cluster {
    async fn unused_claim(&self, p: &Placement, previous: Option<&str>) -> KResult<()> {
        let list = self.volume_json(Get(Pods(&p.namespace))).await?;
        if list["metadata"]["continue"]
            .as_str()
            .is_some_and(|s| !s.is_empty())
        {
            return Err(invalid());
        }
        for pod in list["items"].as_array().ok_or_else(invalid)? {
            if matches!(
                pod["status"]["phase"].as_str(),
                Some("Succeeded" | "Failed")
            ) {
                continue;
            }
            let references_old = match previous {
                Some(name) => placement::references(pod, name)?,
                None => false,
            };
            if placement::references(pod, &p.claim)? || references_old {
                return Err(error(
                    "A Pod references the old or temporary claim. Browsing stopped.",
                ));
            }
        }
        Ok(())
    }

    async fn recovery_namespace(&self, name: &str) -> KResult<Option<Value>> {
        match self.volume_json(RecoveryNamespace(name)).await {
            Err(e) if e.code == "notFound" => Ok(None),
            Err(e) if e.code == "forbidden" => {
                Err(error(&format!("Missing permission to get namespace {name}. Ask the cluster operator for read access.")))
            }
            result => result.map(Some),
        }
    }

    pub(super) async fn check_released(&self, p: &Placement, r: &mut Recovery) -> KResult<()> {
        self.check_browser_priority().await?;
        let original = field(&r.previous["namespace"])?;
        let former = self.recovery_namespace(original).await?;
        let target = if p.namespace == original {
            former.ok_or_else(|| {
                AppError::new(
                    "volumeNamespaceMissing",
                    "browseVolume",
                    &format!("The former namespace {original} no longer exists."),
                    false,
                )
            })?
        } else {
            if former.is_some() {
                return Err(error("The former namespace exists. Reopen Browse Files to check the original binding."));
            }
            self.recovery_namespace(&p.namespace)
                .await?
                .ok_or_else(|| {
                    error(&format!(
                        "Namespace {} was not found. Choose an existing namespace.",
                        p.namespace
                    ))
                })?
        };
        if target["metadata"]["name"] != p.namespace
            || !target["metadata"]["deletionTimestamp"].is_null()
            || target["status"]["phase"] != "Active"
        {
            return Err(error(
                "The target namespace must be active and not terminating.",
            ));
        }
        let id = uid(&target)?;
        if r.namespace_uid
            .as_deref()
            .is_some_and(|expected| expected != id)
        {
            return Err(error(
                "The target namespace was replaced. Reopen Browse Files.",
            ));
        }
        r.namespace_uid = Some(id.to_owned());
        // A claim with the same name in another namespace is unrelated.
        let previous = if p.namespace == original {
            let old = field(&r.previous["name"])?;
            match self.volume_json(Get(Claim(original, old))).await {
                Err(e) if e.code == "notFound" => {}
                Err(e) => return Err(e),
                Ok(_) => {
                    return Err(error(
                        "The former claim name is in use. Rebinding was refused.",
                    ))
                }
            }
            Some(old)
        } else {
            None
        };
        self.unused_claim(p, previous).await?;
        let pv = self.volume_json(Get(Pv(&p.pv))).await?;
        r.check_disk(p, &pv)?;
        if rv(&pv)? != r.version
            || pv["status"]["phase"] != "Released"
            || pv["spec"]["claimRef"] != r.previous
        {
            return Err(changed());
        }
        Ok(())
    }
}

impl Supervisor {
    pub(super) async fn bind_temporary(&mut self) -> KResult<()> {
        let p = &mut self.checked.placement;
        let r = self.checked.recovery.as_mut().ok_or_else(invalid)?;
        self.cluster.check_released(p, r).await?;
        let request = r.manifest(p);
        self.claim_attempted = true;
        let claim = match self
            .cluster
            .volume_json(CreateClaim(&p.namespace, &request))
            .await
        {
            Ok(claim) => claim,
            Err(e) => {
                if matches!(
                    e.code.as_str(),
                    "forbidden" | "unauthorized" | "rejected" | "notFound" | "volumeConflict"
                ) {
                    self.claim_attempted = false;
                }
                return Err(missing("Kubernetes could not create the temporary PVC. Check that the selected namespace still exists.")(e));
            }
        };
        r.check_claim(p, &claim)?;
        let id = uid(&claim)?.to_owned();
        r.created_uid = Some(id.clone());
        // Re-read after admission. The PV patch atomically checks the exact
        // released binding, phase, policy and resourceVersion inspected earlier.
        self.cluster.check_released(p, r).await?;
        let actual = self
            .cluster
            .volume_json(Get(Claim(&p.namespace, &p.claim)))
            .await?;
        r.check_claim(p, &actual)?;
        if !actual["metadata"]["deletionTimestamp"].is_null()
            || actual["status"]["phase"] != "Pending"
        {
            return Err(changed());
        }
        let next = json!({"apiVersion":"v1","kind":"PersistentVolumeClaim",
            "namespace":p.namespace,"name":p.claim,"uid":id});
        let pv = self
            .cluster
            .volume_json(Reserve(
                &p.pv,
                &p.pv_uid,
                &r.version,
                &r.previous,
                &next,
                r.record.as_ref(),
            ))
            .await?;
        p.claim_uid = id;
        r.verify_binding(p, &pv, &actual)?;
        loop {
            let snapshot = self.cluster.volume_snapshot(p).await?;
            r.verify_binding(p, &snapshot.pv, &snapshot.claim)?;
            if snapshot.pv["status"]["phase"] == "Bound"
                && snapshot.claim["status"]["phase"] == "Bound"
            {
                snapshot.check(&self.checked, None)?;
                return Ok(());
            }
            if !matches!(
                snapshot.pv["status"]["phase"].as_str(),
                Some("Released" | "Bound" | "Available")
            ) || !matches!(
                snapshot.claim["status"]["phase"].as_str(),
                Some("Pending" | "Bound")
            ) {
                return Err(changed());
            }
            sleep(Duration::from_millis(500)).await;
        }
    }

    // Do not cascade PVC deletion from Job TTL: a changed reclaim policy
    // could destroy the disk. Prefer a pending cleanup warning to that risk.
    pub(super) async fn cleanup_claim(&self) -> KResult<()> {
        let r = self.checked.recovery.as_ref().ok_or_else(invalid)?;
        let p = &self.checked.placement;
        let mut deleting = false;
        let mut retried = false;
        loop {
            let claim = match self
                .cluster
                .volume_json(Get(Claim(&p.namespace, &p.claim)))
                .await
            {
                Err(e) if e.code == "notFound" && (deleting || r.created_uid.is_some()) => {
                    let pv = self.cluster.volume_json(Get(Pv(&p.pv))).await?;
                    r.check_disk(p, &pv)?;
                    if pv["status"]["phase"] == "Released" {
                        return Ok(());
                    }
                    sleep(Duration::from_millis(300)).await;
                    continue;
                }
                Err(e) if e.code == "notFound" => {
                    // A cancelled POST could still arrive. Bound reconciliation
                    // by the supervisor timeout, without making another POST.
                    sleep(Duration::from_millis(300)).await;
                    continue;
                }
                Err(e) => return Err(e),
                Ok(claim) => claim,
            };
            r.check_claim(p, &claim)?;
            if !deleting && claim["metadata"]["deletionTimestamp"].is_null() {
                self.cluster.unused_claim(p, None).await?;
                let pv = self.cluster.volume_json(Get(Pv(&p.pv))).await?;
                r.check_disk(p, &pv)?;
                let reference = &pv["spec"]["claimRef"];
                if reference != &r.previous
                    && !(reference["uid"] == uid(&claim)?
                        && reference["namespace"] == p.namespace
                        && reference["name"] == p.claim)
                {
                    return Err(changed());
                }
                let result = self
                    .cluster
                    .volume_send(DeleteClaim(
                        &p.namespace,
                        &p.claim,
                        uid(&claim)?,
                        rv(&claim)?,
                    ))
                    .await;
                // Binding can advance the claim RV during shutdown. Recheck
                // all identities and policy once before trying the new RV.
                match result {
                    Err(e) if e.code == "volumeConflict" && !retried && r.created_uid.is_some() => {
                        retried = true;
                        continue;
                    }
                    Err(e) if e.code == "notFound" => {}
                    Err(e) => return Err(e),
                    Ok(_) => {}
                }
            }
            deleting = true;
            sleep(Duration::from_millis(250)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn temporary_claim_name_is_bounded_and_recognizable() {
        for name in ["data".to_owned(), "db.logs".to_owned(), "a".repeat(253)] {
            let temporary = temporary_name(&name);
            assert!(
                temporary.len() <= 63
                    && !temporary.contains('.')
                    && valid_resource_name(&temporary)
            );
            assert!(generated_name(&temporary));
        }
        assert!(generated_name(
            "kubecmdr-volume-0123456789abcdef0123456789abcdef"
        ));
        assert!(!generated_name("kubecmdr-volume-backup"));
    }
}
