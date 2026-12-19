use std::collections::{BTreeSet, HashSet};

use kubecmdr_core::{AppError, KResult};
use serde_json::{json, Value};

const MAX_OPERATIONS: usize = 5_000;
const MAX_PATCH_BYTES: usize = 2 * 1024 * 1024;
const MAX_REVIEW_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, PartialEq)]
pub(super) struct Delta {
    pub path: String,
    pub before: Option<Value>,
    pub after: Option<Value>,
}

#[derive(Clone)]
pub(super) struct Conflict {
    pub change: Delta,
    pub current: Option<Value>,
}

pub(super) struct Merge {
    pub changes: Vec<Delta>,
    pub conflicts: Vec<Conflict>,
}

pub(super) fn reconcile(base: &Value, draft: &Value, live: &Value) -> KResult<Merge> {
    if !(base.is_object() && draft.is_object() && live.is_object()) {
        return Err(invalid("The resource root must stay a mapping."));
    }
    let mut reconciliation = Reconciliation {
        merge: Merge {
            changes: Vec::new(),
            conflicts: Vec::new(),
        },
        remaining_path_bytes: MAX_REVIEW_BYTES,
    };
    reconciliation.walk(&mut String::new(), Some(base), Some(draft), Some(live))?;
    Ok(reconciliation.merge)
}

struct Reconciliation {
    merge: Merge,
    remaining_path_bytes: usize,
}

impl Reconciliation {
    fn walk(
        &mut self,
        path: &mut String,
        base: Option<&Value>,
        draft: Option<&Value>,
        live: Option<&Value>,
    ) -> KResult<()> {
        if base == draft || draft == live {
            return Ok(());
        }

        let parent_len = path.len();
        match (base, draft, live) {
            (Some(Value::Object(base)), Some(Value::Object(draft)), Some(Value::Object(live))) => {
                let keys: BTreeSet<_> = base.keys().chain(draft.keys()).collect();
                for key in keys {
                    let before = base.get(key);
                    let after = draft.get(key);
                    if before == after {
                        continue;
                    }
                    path.push('/');
                    path.push_str(&key.replace('~', "~0").replace('/', "~1"));
                    self.walk(path, before, after, live.get(key))?;
                    path.truncate(parent_len);
                }
            }
            (Some(Value::Array(base)), Some(Value::Array(draft)), Some(Value::Array(live)))
                if same_named_elements(base, draft, live) =>
            {
                for (index, ((before, after), current)) in
                    base.iter().zip(draft).zip(live).enumerate()
                {
                    path.push('/');
                    path.push_str(&index.to_string());
                    self.walk(path, Some(before), Some(after), Some(current))?;
                    path.truncate(parent_len);
                }
            }
            _ => {
                // Repeated paths can exceed the review budget even when the input fits.
                self.remaining_path_bytes = self
                    .remaining_path_bytes
                    .checked_sub(path.len())
                    .ok_or_else(|| invalid("The YAML review exceeds the 4 MiB display limit."))?;
                let change = Delta {
                    path: path.clone(),
                    before: base.cloned(),
                    after: draft.cloned(),
                };
                if live == base {
                    self.merge.changes.push(change);
                } else {
                    self.merge.conflicts.push(Conflict {
                        change,
                        current: live.cloned(),
                    });
                }
            }
        }
        Ok(())
    }
}

fn element_name(element: &Value) -> Option<&str> {
    element
        .get("name")?
        .as_str()
        .filter(|name| !name.is_empty())
}

fn same_named_elements(base: &[Value], draft: &[Value], live: &[Value]) -> bool {
    if base.is_empty() || base.len() != draft.len() || base.len() != live.len() {
        return false;
    }
    let mut names = HashSet::new();
    base.iter()
        .zip(draft)
        .zip(live)
        .all(|((before, after), current)| {
            let Some(name) = element_name(before) else {
                return false;
            };
            element_name(after) == Some(name)
                && element_name(current) == Some(name)
                && names.insert(name)
        })
}

pub(super) fn operations<'a>(
    changes: impl IntoIterator<Item = &'a Delta>,
    uid: &str,
    version: &str,
) -> KResult<Value> {
    let mut patch = vec![
        json!({"op":"test","path":"/metadata/uid","value":uid}),
        json!({"op":"test","path":"/metadata/resourceVersion","value":version}),
    ];
    for change in changes {
        if patch.len() >= MAX_OPERATIONS {
            return Err(invalid("The YAML patch exceeds 5,000 operations."));
        }
        if !change.path.starts_with('/') {
            return Err(invalid("The YAML patch contains an invalid field path."));
        }
        let operation = match (&change.before, &change.after) {
            (None, Some(value)) => json!({"op":"add","path":change.path,"value":value}),
            (Some(_), Some(value)) => json!({"op":"replace","path":change.path,"value":value}),
            (Some(_), None) => json!({"op":"remove","path":change.path}),
            (None, None) => return Err(invalid("The YAML patch contains an empty change.")),
        };
        patch.push(operation);
    }
    let patch = Value::Array(patch);
    let encoded = serde_json::to_vec(&patch)
        .map_err(|_| invalid("The YAML patch could not be serialized."))?;
    if encoded.len() > MAX_PATCH_BYTES {
        return Err(invalid("The YAML patch exceeds the 2 MiB limit."));
    }
    Ok(patch)
}

fn invalid(message: &str) -> AppError {
    AppError::new("invalid_yaml", "edit_yaml", message, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edit::document::project;
    use kubecmdr_core::KResult;
    use serde_json::{json, Value};

    fn deployment() -> KResult<Value> {
        project(&json!({
            "apiVersion": "apps/v1",
            "kind": "Deployment",
            "metadata": {
                "name": "example",
                "namespace": "default",
                "uid": "synthetic-uid",
                "resourceVersion": "42",
                "generation": 2,
                "managedFields": [],
                "creationTimestamp": "2026-12-12T00:00:00Z",
                "deletionTimestamp": null,
                "deletionGracePeriodSeconds": null,
                "selfLink": "/synthetic",
                "finalizers": ["example.com/finalizer"],
                "labels": {"keep": "true"}
            },
            "spec": {
                "replicas": 1,
                "template": {"spec": {"containers": [
                    {"name": "app", "image": "image:1"},
                    {"name": "sidecar", "image": "image:1"}
                ]}}
            },
            "status": {"replicas": 1}
        }))
    }

    #[test]
    fn paths_distinguish_absent_and_null() -> KResult<()> {
        let a = json!({"a/b~":null});
        let b = json!({"new":null});
        let m = reconcile(&a, &b, &a)?;
        assert_eq!(m.changes[0].path, "/a~1b~0");
        assert_eq!(m.changes[0].before, Some(Value::Null));
        assert_eq!(m.changes[0].after, None);
        assert_eq!(m.changes[1].before, None);
        assert_eq!(m.changes[1].after, Some(Value::Null));
        let ops = operations(&m.changes, "u", "7")?;
        assert_eq!(
            ops[0],
            json!({"op":"test","path":"/metadata/uid","value":"u"})
        );
        assert_eq!(
            ops[1],
            json!({"op":"test","path":"/metadata/resourceVersion","value":"7"})
        );
        assert_eq!(ops[2], json!({"op":"remove","path":"/a~1b~0"}));
        assert_eq!(ops[3], json!({"op":"add","path":"/new","value":null}));
        Ok(())
    }

    #[test]
    fn container_reorder_conflicts() -> KResult<()> {
        let original = deployment()?;
        let mut edited_image = original.clone();
        edited_image["spec"]["template"]["spec"]["containers"][0]["image"] = json!("image:2");
        let mut reordered_same_images = original.clone();
        reordered_same_images["spec"]["template"]["spec"]["containers"]
            .as_array_mut()
            .unwrap()
            .swap(0, 1);
        let merge = reconcile(&original, &edited_image, &reordered_same_images)?;
        assert!(merge.changes.is_empty());
        assert_eq!(merge.conflicts.len(), 1);
        assert_eq!(
            merge.conflicts[0].change.path,
            "/spec/template/spec/containers"
        );
        let satisfied = reconcile(&original, &edited_image, &edited_image)?;
        assert!(satisfied.changes.is_empty());
        assert!(satisfied.conflicts.is_empty());
        Ok(())
    }

    #[test]
    fn concurrent_additions_at_one_key_conflict_as_a_whole() -> KResult<()> {
        let base = json!({});
        let draft = json!({"new": {"draft": true}});
        let live = json!({"new": {"current": true}});
        let merge = reconcile(&base, &draft, &live)?;
        assert!(merge.changes.is_empty());
        assert_eq!(merge.conflicts.len(), 1);
        let conflict = &merge.conflicts[0];
        assert_eq!(conflict.change.path, "/new");
        assert_eq!(conflict.change.before, None);
        assert_eq!(conflict.change.after, Some(json!({"draft": true})));
        assert_eq!(conflict.current, Some(json!({"current": true})));
        Ok(())
    }

    #[test]
    fn removed_or_retyped_live_parent_conflicts_at_that_parent() -> KResult<()> {
        let base = json!({"outer": {"parent": {"name": "old", "nullable": null}}});
        let draft = json!({"outer": {"parent": {"name": "new"}}});
        for live in [json!({"outer": {}}), json!({"outer": {"parent": null}})] {
            let merge = reconcile(&base, &draft, &live)?;
            assert!(merge.changes.is_empty());
            assert_eq!(merge.conflicts.len(), 1);
            let conflict = &merge.conflicts[0];
            assert_eq!(conflict.change.path, "/outer/parent");
            assert_eq!(
                conflict.change.before,
                Some(json!({"name": "old", "nullable": null}))
            );
            assert_eq!(conflict.change.after, Some(json!({"name": "new"})));
            assert_eq!(conflict.current.as_ref(), live.pointer("/outer/parent"));
        }
        Ok(())
    }

    #[test]
    fn subtree_removal_checks_all_of_its_live_children() -> KResult<()> {
        let base = json!({"parent": {"child": true}});
        let draft = json!({});
        let live = json!({"parent": {"child": true, "new": null}});
        let merge = reconcile(&base, &draft, &live)?;
        assert!(merge.changes.is_empty());
        assert_eq!(merge.conflicts.len(), 1);
        assert_eq!(merge.conflicts[0].change.path, "/parent");
        assert_eq!(merge.conflicts[0].change.after, None);
        assert_eq!(
            merge.conflicts[0].current,
            Some(json!({"child": true, "new": null}))
        );
        let merge = reconcile(&base, &draft, &base)?;
        assert_eq!(merge.changes.len(), 1);
        assert_eq!(merge.changes[0].path, "/parent");
        assert!(reconcile(&base, &draft, &draft)?.changes.is_empty());
        Ok(())
    }

    #[test]
    fn preserves_unrelated_live_status_labels_and_sidecar_changes() -> KResult<()> {
        let base = deployment()?;
        let mut draft = base.clone();
        let mut live = base.clone();
        draft["metadata"]["labels"]["example.com/managed"] = json!("yes");
        draft["spec"]["template"]["spec"]["containers"][0]["image"] = json!("image:2");
        live["metadata"]["labels"]["new"] = json!("keep");
        live["spec"]["template"]["spec"]["containers"][1]["image"] = json!("sidecar:2");
        live["status"] = json!({"replicas": 2});
        let merge = reconcile(&base, &draft, &live)?;
        assert!(merge.conflicts.is_empty());
        let ops = operations(&merge.changes, "synthetic-uid", "43")?;
        assert_eq!(ops.as_array().unwrap().len(), 4);
        assert_eq!(
            ops[2],
            json!({"op":"add","path":"/metadata/labels/example.com~1managed","value":"yes"})
        );
        assert_eq!(
            ops[3],
            json!({"op":"replace","path":"/spec/template/spec/containers/0/image","value":"image:2"})
        );
        Ok(())
    }

    #[test]
    fn nonunique_or_invalid_names_use_whole_arrays() -> KResult<()> {
        for names in [
            [json!("app"), json!("app")],
            [json!(""), json!("sidecar")],
            [Value::Null, json!("sidecar")],
        ] {
            let base = json!({"containers": [
                {"name": names[0], "image": "old"},
                {"name": names[1], "image": "sidecar"}
            ]});
            let mut draft = base.clone();
            draft["containers"][0]["image"] = json!("new");
            let mut live = base.clone();
            live["containers"][1]["image"] = json!("other");
            let merge = reconcile(&base, &draft, &base)?;
            assert_eq!(merge.changes.len(), 1);
            assert_eq!(merge.changes[0].path, "/containers");
            let merge = reconcile(&base, &draft, &live)?;
            assert_eq!(merge.conflicts.len(), 1);
            assert_eq!(merge.conflicts[0].change.path, "/containers");
        }
        Ok(())
    }

    #[test]
    fn renamed_inserted_removed_or_reordered_elements_use_whole_array() -> KResult<()> {
        let base = json!({"containers": [{"name": "app"}, {"name": "sidecar"}]});
        for containers in [
            json!([{"name": "renamed"}, {"name": "sidecar"}]),
            json!([{"name": "app"}, {"name": "extra"}, {"name": "sidecar"}]),
            json!([{"name": "app"}]),
            json!([{"name": "sidecar"}, {"name": "app"}]),
        ] {
            let draft = json!({"containers": containers});
            let merge = reconcile(&base, &draft, &base)?;
            assert!(merge.conflicts.is_empty());
            assert_eq!(merge.changes.len(), 1);
            assert_eq!(merge.changes[0].path, "/containers");
            assert_eq!(merge.changes[0].before.as_ref(), base.get("containers"));
            assert_eq!(merge.changes[0].after.as_ref(), draft.get("containers"));
            let ops = operations(&merge.changes, "u", "7")?;
            assert_eq!(
                ops[2],
                json!({"op":"replace","path":"/containers","value":containers})
            );
        }
        Ok(())
    }

    #[test]
    fn rejects_root_changes_but_accepts_empty_key() -> KResult<()> {
        assert!(reconcile(&json!({}), &Value::Null, &json!({})).is_err());
        let root = Delta {
            path: String::new(),
            before: Some(json!({})),
            after: Some(Value::Null),
        };
        assert!(operations(&[root], "u", "7").is_err());
        let merge = reconcile(&json!({}), &json!({"": 0}), &json!({}))?;
        assert_eq!(operations(&merge.changes, "u", "7")?[2]["path"], "/");
        Ok(())
    }

    #[test]
    fn rejects_changes_whose_paths_alone_exceed_review_limit() {
        let parent = "x".repeat(128 * 1024);
        let base = json!({(&parent): {"a": 0}});
        let children: serde_json::Map<String, Value> = (0..32)
            .map(|index| (format!("k{index}"), json!(1)))
            .collect();
        let draft = json!({(&parent): children});
        assert!(reconcile(&base, &draft, &base).is_err());
    }

    #[test]
    fn patch_operation_limit_includes_identity_tests() -> KResult<()> {
        let changes: Vec<_> = (0..4999)
            .map(|index| Delta {
                path: format!("/k{index}"),
                before: None,
                after: Some(json!(0)),
            })
            .collect();
        assert_eq!(
            operations(&changes[..4998], "u", "7")?
                .as_array()
                .unwrap()
                .len(),
            5000
        );
        assert!(operations(&changes, "u", "7").is_err());
        Ok(())
    }

    #[test]
    fn patch_byte_limit_counts_exact_serialized_bytes() -> KResult<()> {
        let mut change = Delta {
            path: "/a".into(),
            before: None,
            after: Some(json!("")),
        };
        let overhead = operations(std::slice::from_ref(&change), "u", "7")?
            .to_string()
            .len();
        change.after = Some(json!("x".repeat(2 * 1024 * 1024 - overhead)));
        assert!(operations(std::slice::from_ref(&change), "u", "7").is_ok());
        change.after = Some(json!("x".repeat(2 * 1024 * 1024 - overhead + 1)));
        assert!(operations(&[change], "u", "7").is_err());
        Ok(())
    }
}
