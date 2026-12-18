use std::{fmt, sync::Arc};

use kubecmdr_core::{AppError, KResult, Kind};
use serde_json::{json, Value};

use crate::{
    client::{failure, outcome_unknown, PatchError},
    Cluster,
};

use super::{
    delta::{self, Conflict, Delta},
    document,
    target::verify_target,
    Edit, ReviewMode,
};

const MAX_REVIEW_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, PartialEq, Eq)]
pub struct RowDiff {
    pub path: String,
    pub before: Option<String>,
    pub after: Option<String>,
    pub current: Option<String>,
    pub server: bool,
}

#[derive(Clone)]
pub struct Review {
    mode: ReviewMode,
    marker: Arc<()>,
    draft: Value,
    patch: Value,
    projected: Value,
    rows: Vec<RowDiff>,
}

#[derive(Clone)]
pub struct Conflicts {
    marker: Arc<()>,
    resolvable: Option<(Value, Vec<Conflict>)>,
    rows: Vec<RowDiff>,
}

pub enum Outcome {
    Ready(Review),
    Blocked(Conflicts),
    Finished {
        object: Value,
        written: bool,
        adjusted: bool,
    },
}

macro_rules! redacted_debug {
    ($($kind:ty),+) => {$(
        impl fmt::Debug for $kind {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.debug_struct(stringify!($kind)).finish_non_exhaustive()
            }
        }
    )+};
}

redacted_debug!(RowDiff, Review, Conflicts, Outcome);

impl Review {
    pub fn local_only(&self) -> bool {
        self.mode == ReviewMode::Local
    }

    pub fn rows(&self) -> &[RowDiff] {
        &self.rows
    }
}

impl Conflicts {
    pub fn rows(&self) -> &[RowDiff] {
        &self.rows
    }
}

impl Edit {
    pub fn accept_current(&self, conflicts: &Conflicts, index: usize) -> KResult<Edit> {
        if !Arc::ptr_eq(&self.marker, &conflicts.marker) {
            return Err(stale_review());
        }
        let (draft, entries) = conflicts.resolvable.as_ref().ok_or_else(|| {
            edit_error(
                "invalidFields",
                "Update the draft to address the Kubernetes preview.",
            )
        })?;
        let conflict = entries.get(index).ok_or_else(stale_review)?;
        let mut base = self.base.clone();
        let mut draft = draft.clone();
        set_at(&mut base, &conflict.change.path, conflict.current.clone())?;
        set_at(&mut draft, &conflict.change.path, conflict.current.clone())?;
        Ok(Edit {
            marker: Arc::new(()),
            baseline: document::encode(&base)?,
            yaml: document::encode(&draft)?,
            base,
            object: self.object.clone(),
            target: self.target.clone(),
        })
    }
}

impl Cluster {
    pub async fn review_yaml(&self, edit: &Edit, draft: &str) -> KResult<Outcome> {
        self.check_edit(edit)?;
        let (kind, current, mode) = self.edit_target(&edit.object).await?;
        let draft = document::parse(&edit.base, draft)?;
        self.evaluate(edit, &kind, mode, current, draft, None).await
    }

    pub async fn apply_yaml(&self, edit: &Edit, review: Review) -> KResult<Outcome> {
        self.check_edit(edit)?;
        if !Arc::ptr_eq(&edit.marker, &review.marker) {
            return Err(stale_review());
        }
        let (kind, current, mode) = self.edit_target(&edit.object).await?;
        self.evaluate(
            edit,
            &kind,
            mode,
            current,
            review.draft.clone(),
            Some(review),
        )
        .await
    }

    fn check_edit(&self, edit: &Edit) -> KResult<()> {
        if !Arc::ptr_eq(&self.target, &edit.target) {
            return Err(stale_review());
        }
        Ok(())
    }

    async fn evaluate(
        &self,
        edit: &Edit,
        kind: &Kind,
        mode: ReviewMode,
        current: Value,
        draft: Value,
        previous: Option<Review>,
    ) -> KResult<Outcome> {
        let version = current["metadata"]["resourceVersion"]
            .as_str()
            .ok_or_else(crate::client::invalid)?;
        let live = document::project(&current)?;
        let merge = delta::reconcile(&edit.base, &draft, &live)?;
        let mut rows = Rows::new();
        if !merge.conflicts.is_empty() {
            for conflict in &merge.conflicts {
                rows.push(&conflict.change, conflict.current.as_ref(), false)?;
            }
            return Ok(Outcome::Blocked(Conflicts {
                marker: edit.marker.clone(),
                resolvable: Some((draft, merge.conflicts)),
                rows: rows.items,
            }));
        }
        if merge.changes.is_empty() {
            return Ok(Outcome::Finished {
                object: current,
                written: false,
                adjusted: false,
            });
        }
        let patch = delta::operations(&merge.changes, &edit.object.uid, version)?;
        let preview = match previous {
            Some(review) if review.mode == mode && review.patch == patch => review,
            previous => {
                let mut expected = live;
                for change in &merge.changes {
                    set_at(&mut expected, &change.path, change.after.clone())?;
                }
                let (projected, server_changes) = if mode == ReviewMode::Local {
                    (expected, Vec::new())
                } else {
                    // Admission can undo an edit that the live object already satisfies.
                    let intent = delta::reconcile(&edit.base, &draft, &edit.base)?;
                    let dry_run = self.send_edit(edit, &patch, version, true).await?;
                    verify_target(kind, &edit.object, &dry_run)?;
                    let projected = document::project(&dry_run)?;
                    for change in &intent.changes {
                        if !matches_intent(&expected, &projected, &change.path) {
                            rows.push(change, projected.pointer(&change.path), true)?;
                        }
                    }
                    if !rows.items.is_empty() {
                        return Ok(Outcome::Blocked(Conflicts {
                            marker: edit.marker.clone(),
                            resolvable: None,
                            rows: rows.items,
                        }));
                    }
                    let changes = delta::reconcile(&expected, &projected, &expected)?.changes;
                    (projected, changes)
                };
                for change in &merge.changes {
                    rows.push(change, None, false)?;
                }
                for change in server_changes {
                    rows.push(&change, None, true)?;
                }
                let review = Review {
                    mode,
                    marker: edit.marker.clone(),
                    draft,
                    patch,
                    projected,
                    rows: rows.items,
                };
                if mode == ReviewMode::Local
                    || !previous
                        .is_some_and(|earlier| earlier.mode == mode && earlier.rows == review.rows)
                {
                    return Ok(Outcome::Ready(review));
                }
                review
            }
        };
        let object = self.send_edit(edit, &preview.patch, version, false).await?;
        verify_target(kind, &edit.object, &object).map_err(|_| outcome_unknown())?;
        let actual = document::project(&object).map_err(|_| outcome_unknown())?;
        Ok(Outcome::Finished {
            object,
            written: true,
            adjusted: actual != preview.projected,
        })
    }

    async fn send_edit(
        &self,
        edit: &Edit,
        patch: &Value,
        version: &str,
        dry_run: bool,
    ) -> KResult<Value> {
        match self.patch_edit(&edit.object, patch, dry_run).await {
            Ok(value) => Ok(value),
            Err(PatchError::Failed(error)) => Err(error),
            Err(PatchError::Rejected(409 | 422)) => {
                let (_, latest, _) = self.edit_target(&edit.object).await?;
                if latest["metadata"]["resourceVersion"] == version {
                    Err(edit_error(
                        "invalidFields",
                        "Kubernetes rejected the requested fields. Check the draft.",
                    ))
                } else {
                    Err(edit_error("staleState", "The resource changed before the patch could be applied. Review the draft again."))
                }
            }
            Err(PatchError::Rejected(400 | 415)) => Err(edit_error(
                "invalidFields",
                if dry_run {
                    "Kubernetes rejected the YAML patch or does not support strict dry runs."
                } else {
                    "Kubernetes rejected the YAML patch. Check the draft."
                },
            )),
            Err(PatchError::Rejected(status)) => Err(failure(status)),
        }
    }
}

fn edit_error(code: &str, message: &str) -> AppError {
    AppError::new(code, "edit_yaml", message, false)
}

fn stale_review() -> AppError {
    edit_error(
        "staleState",
        "This review is obsolete. Review the current draft again.",
    )
}

fn pointer_key(token: &str) -> String {
    token.replace("~1", "/").replace("~0", "~")
}

fn set_at(root: &mut Value, path: &str, value: Option<Value>) -> KResult<()> {
    let (parent, token) = path.rsplit_once('/').ok_or_else(stale_review)?;
    let parent = root.pointer_mut(parent).ok_or_else(stale_review)?;
    let key = pointer_key(token);
    match (parent, value) {
        (Value::Object(map), Some(value)) => {
            map.insert(key, value);
        }
        (Value::Object(map), None) => {
            map.remove(&key);
        }
        (Value::Array(items), Some(value)) => {
            let item = key
                .parse::<usize>()
                .ok()
                .and_then(|index| items.get_mut(index));
            *item.ok_or_else(stale_review)? = value;
        }
        // The reconciler represents array insertion and removal as a whole-array edit.
        _ => return Err(stale_review()),
    }
    Ok(())
}

fn matches_intent(expected: &Value, returned: &Value, path: &str) -> bool {
    let mut expected_parent = Some(expected);
    let mut returned_parent = Some(returned);
    for token in path.split('/').skip(1) {
        let key = pointer_key(token);
        if matches!(expected_parent, Some(Value::Array(_))) {
            let Ok(index) = token.parse::<usize>() else {
                return false;
            };
            expected_parent = expected_parent.and_then(|value| value.get(index));
            returned_parent = returned_parent.and_then(|value| value.get(index));
            // An equal value at the same index is insufficient if admission moved
            // the field to a different named element.
            if expected_parent.and_then(|value| value.get("name"))
                != returned_parent.and_then(|value| value.get("name"))
            {
                return false;
            }
        } else {
            expected_parent = expected_parent.and_then(|value| value.get(&key));
            returned_parent = returned_parent.and_then(|value| value.get(&key));
        }
    }
    expected_parent == returned_parent
}

struct Rows {
    items: Vec<RowDiff>,
    remaining: usize,
}

impl Rows {
    fn new() -> Self {
        Self {
            items: Vec::new(),
            remaining: MAX_REVIEW_BYTES - 2,
        }
    }

    fn push(&mut self, change: &Delta, current: Option<&Value>, server: bool) -> KResult<()> {
        let mut remaining = self.remaining;
        let mut render = |value: Option<&Value>| -> KResult<_> {
            value
                .map(|value| {
                    let snippet = document::snippet(value, remaining)?;
                    remaining -= snippet.len();
                    Ok(snippet)
                })
                .transpose()
        };
        let row = RowDiff {
            path: change.path.clone(),
            before: render(change.before.as_ref())?,
            after: render(change.after.as_ref())?,
            current: render(current)?,
            server,
        };
        let encoded = json!({
            "path": row.path,
            "before": row.before,
            "after": row.after,
            "current": row.current,
            "server": row.server,
        })
        .to_string();
        self.remaining = self
            .remaining
            .checked_sub(encoded.len() + usize::from(!self.items.is_empty()))
            .ok_or_else(|| {
                edit_error(
                    "invalid_yaml",
                    "The YAML review exceeds the 4 MiB display limit.",
                )
            })?;
        self.items.push(row);
        Ok(())
    }
}
