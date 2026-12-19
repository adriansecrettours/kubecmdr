mod delta;
mod document;
mod patch;
mod target;

pub use patch::{Conflicts, Outcome, Review, RowDiff};

use std::sync::Arc;

use kubecmdr_core::{KResult, ObjectRef, Target};
use serde_json::Value;

use crate::Cluster;

#[derive(Clone, Copy, PartialEq, Eq)]
enum ReviewMode {
    Server,
    Local,
}

/// A snapshot of the editable fields and their immutable Kubernetes target.
#[derive(Clone)]
pub struct Edit {
    marker: Arc<()>,
    target: Arc<Target>,
    object: ObjectRef,
    base: Value,
    baseline: String,
    yaml: String,
}

impl std::fmt::Debug for Edit {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Edit").finish_non_exhaustive()
    }
}

impl Edit {
    pub fn yaml(&self) -> &str {
        &self.yaml
    }

    pub fn baseline(&self) -> &str {
        &self.baseline
    }
}

impl Cluster {
    pub async fn begin_yaml(&self, object: &ObjectRef) -> KResult<Edit> {
        let raw = self.edit_target(object).await?.current;
        let base = document::project(&raw)?;
        let yaml = document::encode(&base)?;
        Ok(Edit {
            marker: Arc::new(()),
            target: self.target.clone(),
            object: object.clone(),
            base,
            baseline: yaml.clone(),
            yaml,
        })
    }
}
