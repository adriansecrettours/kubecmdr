use serde::{Deserialize, Serialize};

use crate::{items, text, Resource};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum FluxState {
    Suspended,
    Failed,
    Reconciling,
    Ready,
    Unknown,
}

impl FluxState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Suspended => "Suspended",
            Self::Failed => "Failed",
            Self::Reconciling => "Reconciling",
            Self::Ready => "Ready",
            Self::Unknown => "Unknown",
        }
    }
}

/// Project the reconciliation state of a supported Flux object.
pub fn flux_state(object: &Resource) -> Option<FluxState> {
    let (group, _) = object["apiVersion"].as_str()?.split_once('/')?;
    let kind = object["kind"].as_str()?;
    if !matches!(
        (group, kind),
        (
            "source.toolkit.fluxcd.io",
            "GitRepository" | "HelmRepository" | "OCIRepository" | "Bucket" | "HelmChart"
        ) | ("kustomize.toolkit.fluxcd.io", "Kustomization")
            | ("helm.toolkit.fluxcd.io", "HelmRelease")
    ) {
        return None;
    }
    if object["spec"]["suspend"] == true {
        return Some(FluxState::Suspended);
    }

    let status = &object["status"];
    let generation = object["metadata"]["generation"].as_i64();
    let observed = status["observedGeneration"].as_i64();
    let current = |kind: &str| {
        items(&status["conditions"])
            .iter()
            .find(|condition| {
                condition["type"] == kind
                    && generation
                        .zip(condition["observedGeneration"].as_i64().or(observed))
                        .is_none_or(|(generation, observed)| observed == generation)
            })
            .and_then(|condition| text(&condition["status"]))
    };

    Some(if current("Stalled") == Some("True") {
        FluxState::Failed
    } else if current("Reconciling") == Some("True") {
        FluxState::Reconciling
    } else {
        match current("Ready") {
            Some("False") => FluxState::Failed,
            Some("True") => FluxState::Ready,
            _ => FluxState::Unknown,
        }
    })
}
