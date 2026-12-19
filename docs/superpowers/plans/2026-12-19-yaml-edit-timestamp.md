# YAML edit timestamp implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the latest kubecmdr YAML edit time on the resource.

**Architecture:** Read Date with the selected object. Compare user operations separately from the generated annotation and include both in the guarded patch.

**Tech Stack:** Rust, HTTP, chrono via k8s-openapi, React and Vitest.

**Spec:** [Record the latest kubecmdr YAML edit](../specs/2026-12-19-yaml-edit-timestamp-design.md)

## Global Constraints

- Use `kubecmdr.io/last-edited-at`, RFC 3339 UTC to whole seconds. Store no identity or history.
- Preserve confirmation, patch limits, conflict detection and one live write across all hosts.
- Use synthetic resources only. Sign path-scoped commits.

## Review Focus

- A delay between Review and Apply must refresh the time without extra confirmation.
- A missing or malformed Date must prevent a live write.
- Removing the final user annotation must retain the timestamp.
- A draft cannot set the generated key or force a timestamp-only write.
- Admission stripping the key must block preview or flag a live adjustment.

---

### Task 1. Guard the timestamped patch

**Files and interfaces** — In `crates/cluster/src/client.rs` return `KResult<(Value, Option<String>)>` from `edit_json`. Carry the time via `edit/target.rs` and update `edit/mod.rs`. Use `edit/document.rs` for generated metadata, `edit/patch.rs` for confirmation and admission, and `edit/delta.rs` for bounded operations. Preserve the public review and apply interfaces.

- [ ] Extend `crates/cluster/tests/support/yaml.rs` with synthetic Date headers. In `crates/cluster/tests/yaml.rs` cover all five review cases, both modes and preserving other annotations. Assert the live request uses the new date, e.g. `assert_eq!(writes(&trace), 1)` and `assert_eq!(object["metadata"]["annotations"]["kubecmdr.io/last-edited-at"], "2026-12-19T14:32:08Z")`.
- [ ] Run `cargo test --locked -p kubecmdr-cluster --test yaml` and confirm missing stamp failures.
- [ ] Parse the object response Date. Exclude the reserved key from editable projections. After reconciliation, compose the timestamp with the user operations before enforcing patch limits. Check the returned stamp separately from the projected user fields. Preserve version and mode comparisons.
- [ ] Update `crates/engine/tests/{support/cluster.rs,yaml/mod.rs}` and `crates/server/tests/support/yaml.rs` to return realistic stamped resources. Verify the precise Deployment patch and result.
- [ ] Rerun the cluster suite and engine YAML tests. Expect successful reviews, no duplicate writes and no changes on no-ops. Review the diff and sign a commit scoped to these Rust files.

### Task 2. Explain the automatic change

**Files and interfaces** — Use the existing `yamlReview` result in `src/YamlEditor.tsx` for both modes. Keep the conflict view unchanged.

- [ ] In `src/YamlEditor.test.tsx` assert `screen.getByText(/kubecmdr\.io\/last-edited-at/)` on server and local reviews. Run `npm test -- --run src/YamlEditor.test.tsx` and confirm the missing notice.
- [ ] Explain the annotation and server time at Apply. Update `docs/guides/yaml-editing.md`, `ARCHITECTURE.md` and `CHANGELOG.md` with timing and failure behavior.
- [ ] Run the [workstation checks](../../../CONTRIBUTING.md#prepare-a-workstation), YAML transport tests and `node scripts/docs.mjs` with all changed Markdown paths. Verify desktop and browser builds, record unavailable platforms and sign the reviewed changes by path.
