//! Portable Kubernetes list state and deterministic row projection.

mod configuration;
mod flux;
mod pod;
mod ports;
pub mod routes;
mod rows;
mod service;
mod workload;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub use configuration::{configuration, Cell, Configuration, SecretSummary};
pub use flux::{flux_state, FluxState};
pub use pod::{ContainerIndicator, PodFields};
pub use ports::PortEntry;
pub use rows::{resource_row, rows, NodeFields, Query, Row, Sort};
pub use service::ServiceFields;
pub use workload::{workload_status, WorkloadStatus};

/// A Kubernetes API object, including its type metadata and object metadata.
pub type Resource = serde_json::Value;

pub const ORIGINAL_CLAIM_NAME: &str = "kubecmdr.io/original-claim-name";
pub const ORIGINAL_CLAIM_NAMESPACE: &str = "kubecmdr.io/original-claim-namespace";
pub const TEMPORARY_CLAIM_UID: &str = "kubecmdr.io/temporary-claim-uid";

/// A later application binding must never inherit the browser's display identity.
pub fn saved_claim(pv: &Resource) -> Option<(&str, &str)> {
    let annotations = &pv["metadata"]["annotations"];
    if text(&annotations[TEMPORARY_CLAIM_UID])? != text(&pv["spec"]["claimRef"]["uid"])? {
        return None;
    }
    Some((
        text(&annotations[ORIGINAL_CLAIM_NAMESPACE])?,
        text(&annotations[ORIGINAL_CLAIM_NAME])?,
    ))
}

/// Changes arrive in feed order. Kubernetes resource versions are opaque strings.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Change {
    Snapshot {
        generation: u64,
        resource_version: String,
        objects: Vec<Resource>,
    },
    Upsert {
        generation: u64,
        resource_version: String,
        object: Resource,
    },
    Delete {
        generation: u64,
        resource_version: String,
        namespace: Option<String>,
        name: String,
        uid: String,
    },
}

/// The contents of one resource view. Each new view starts with a snapshot.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    generation: Option<u64>,
    resource_version: Option<String>,
    objects: BTreeMap<String, Resource>,
}

impl State {
    pub fn generation(&self) -> Option<u64> {
        self.generation
    }

    pub fn resource_version(&self) -> Option<&str> {
        self.resource_version.as_deref()
    }
}

/// Apply a snapshot or a delta for the active view. A delete must match the
/// UID currently stored under its scoped name.
pub fn reduce(state: &mut State, change: Change) {
    match change {
        Change::Snapshot {
            generation,
            resource_version,
            objects,
        } if state.generation.is_none_or(|current| generation >= current) => {
            state.generation = Some(generation);
            state.resource_version = Some(resource_version);
            state.objects = objects
                .into_iter()
                .filter_map(|object| Some((object_key(&object)?, object)))
                .collect();
        }
        Change::Upsert {
            generation,
            resource_version,
            object,
        } if state.generation == Some(generation) => {
            if let Some(key) = object_key(&object) {
                state.objects.insert(key, object);
                state.resource_version = Some(resource_version);
            }
        }
        Change::Delete {
            generation,
            resource_version,
            namespace,
            name,
            uid,
        } if state.generation == Some(generation) => {
            let key = scoped_name(namespace.as_deref(), &name);
            if state.objects.get(&key).and_then(object_uid) == Some(uid.as_str()) {
                state.objects.remove(&key);
            }
            state.resource_version = Some(resource_version);
        }
        _ => {}
    }
}

fn object_key(object: &Resource) -> Option<String> {
    object_uid(object)?;
    let metadata = &object["metadata"];
    let name = text(&metadata["name"])?;
    Some(scoped_name(text(&metadata["namespace"]), name))
}

fn object_uid(object: &Resource) -> Option<&str> {
    text(&object["metadata"]["uid"])
}

fn scoped_name(namespace: Option<&str>, name: &str) -> String {
    // Kubernetes names and namespaces cannot contain slashes.
    match namespace {
        Some(namespace) => format!("{namespace}/{name}"),
        None => name.to_owned(),
    }
}

fn text(value: &serde_json::Value) -> Option<&str> {
    value.as_str().filter(|value| !value.is_empty())
}

fn condition<'a>(status: &'a Resource, kind: &str) -> Option<&'a str> {
    items(&status["conditions"])
        .iter()
        .find(|condition| condition["type"] == kind)
        .and_then(|condition| text(&condition["status"]))
}

fn items(value: &Resource) -> &[Resource] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}
