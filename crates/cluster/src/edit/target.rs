use super::ReviewMode;
use kubecmdr_core::{AppError, KResult, Kind, ObjectRef};
use serde_json::Value;

use crate::{
    client::{failure, invalid},
    policy::Read,
    Cluster,
};

fn edit_unavailable(message: &str) -> AppError {
    AppError::new("editUnavailable", "edit_yaml", message, false)
}

fn known_builtin(kind: &Kind) -> bool {
    matches!(
        (
            kind.group.as_str(),
            kind.version.as_str(),
            kind.plural.as_str(),
            kind.kind.as_str(),
            kind.namespaced,
        ),
        ("", "v1", "pods", "Pod", true)
            | ("", "v1", "services", "Service", true)
            | ("", "v1", "configmaps", "ConfigMap", true)
            | ("", "v1", "persistentvolumes", "PersistentVolume", false)
            | (
                "",
                "v1",
                "persistentvolumeclaims",
                "PersistentVolumeClaim",
                true
            )
            | ("", "v1", "nodes", "Node", false)
            | ("", "v1", "namespaces", "Namespace", false)
            | ("", "v1", "events", "Event", true)
            | ("apps", "v1", "deployments", "Deployment", true)
            | ("apps", "v1", "statefulsets", "StatefulSet", true)
            | ("apps", "v1", "daemonsets", "DaemonSet", true)
            | ("batch", "v1", "jobs", "Job", true)
            | ("batch", "v1", "cronjobs", "CronJob", true)
            | ("networking.k8s.io", "v1", "ingresses", "Ingress", true)
    )
}

pub(super) struct EditTarget {
    pub kind: Kind,
    pub current: Value,
    pub mode: ReviewMode,
    pub date: Option<String>,
}

impl Cluster {
    pub(super) async fn edit_target(&self, object: &ObjectRef) -> KResult<EditTarget> {
        // Selection validates the catalog and object path and excludes Secrets and subresources.
        let kind = self.selected(object)?;
        if !self.supports_edit_verbs(kind.id) {
            return Err(edit_unavailable(
                "Kubernetes discovery must advertise both get and patch for this resource.",
            ));
        }
        let mode = if known_builtin(&kind) {
            ReviewMode::Server
        } else {
            if kind.group.is_empty() {
                return Err(edit_unavailable(
                    "Editing this core resource is unavailable.",
                ));
            }
            let unverified = || {
                edit_unavailable("Could not verify local API handling. Editing this resource requires access to its APIService.")
            };
            match self.edit_api_service(&kind.group, &kind.version).await {
                Ok(None) if kind.namespaced => ReviewMode::Local,
                Ok(Some(service))
                    if service["apiVersion"] == "apiregistration.k8s.io/v1"
                        && service["kind"] == "APIService"
                        && service["metadata"]["name"]
                            == format!("{}.{}", kind.version, kind.group)
                        && service["spec"]["group"] == kind.group
                        && service["spec"]["version"] == kind.version
                        && service["spec"]["service"].is_null() =>
                {
                    ReviewMode::Server
                }
                _ => return Err(unverified()),
            }
        };
        let (current, date) = self
            .edit_json(Read::Object(
                &kind,
                object.namespace.as_deref(),
                &object.name,
            ))
            .await?;
        verify_target(&kind, object, &current)?;
        Ok(EditTarget {
            kind,
            current,
            mode,
            date,
        })
    }
}

pub(super) fn verify_target(kind: &Kind, object: &ObjectRef, value: &Value) -> KResult<()> {
    let api_version = if kind.group.is_empty() {
        kind.version.clone()
    } else {
        format!("{}/{}", kind.group, kind.version)
    };
    let metadata = &value["metadata"];
    let namespace_matches = match &object.namespace {
        Some(namespace) => metadata["namespace"] == *namespace,
        None => metadata["namespace"].is_null(),
    };
    if value["apiVersion"] != api_version
        || value["kind"] != kind.kind
        || metadata["name"] != object.name
        || metadata["uid"] != object.uid
        || object.uid.is_empty()
        || !namespace_matches
    {
        return Err(failure(404));
    }
    if !metadata["resourceVersion"]
        .as_str()
        .is_some_and(|v| !v.is_empty())
    {
        return Err(invalid());
    }
    if !metadata["deletionTimestamp"].is_null() {
        return Err(edit_unavailable("This resource is being deleted."));
    }
    Ok(())
}
