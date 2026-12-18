# Local YAML Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let namespace-scoped users review and explicitly apply KafkaConnector edits when APIService access is denied.

**Architecture:** The cluster classifies each lookup and builds the diff. The engine binds confirmation to its stored review. The shared React editor displays the risk and sends explicit consent through the existing desktop and web commands.

**Tech Stack:** Rust, Serde, Tokio, TypeScript, React, Vitest.

**Spec:** [Approved local review design](../specs/2026-12-18-local-yaml-review-design.md)

## Global Constraints

- Limit fallback to HTTP 403 on the exact APIService GET for otherwise eligible namespaced resources. Keep existing hosted policy, credentials and exclusions.
- Local review sends no PATCH. Retain UID and resourceVersion tests, single-use five-minute reviews and at most one live PATCH per confirmation. Never automatically retry uncertain writes.
- Use synthetic fixtures only. Keep Windows and macOS behavior identical. Continue the isolated branch. For each commit set positional arguments to the task's listed paths, then run `git add -- "$@"`, `git diff --cached --check -- "$@"` and `git commit -S -m "MESSAGE" -- "$@"` with the indicated message.

## Review Focus

- A forbidden object read or rejected dry run must never enable fallback (task 2).
- A status-only version bump requires a new local review even with identical rows (task 2).
- Routing can change in either direction while a review is open (task 2).
- A stale client can submit a valid review ID without local consent (tasks 1 and 2).
- A changed review can replace a pending Apply response and must never inherit consent (task 3).

---

### Task 1. Bind explicit confirmation to the host review

**Files** — Wire definitions in `crates/core/src/protocol.rs`, stored review in `crates/cluster/src/edit/patch.rs`, enforcement in `crates/engine/src/yaml.rs`. Tests in `crates/core/tests/yaml.rs`, `crates/engine/tests/yaml/mod.rs`, `crates/server/tests/support/yaml.rs` and `src-tauri/tests/desktop.rs`.

**Interfaces** — Add `Review::local_only(&self) -> bool`, `Reply::YamlReview.local_only: bool` and `Command::ApplyYaml.confirm_local: bool`. Wire keys are `localOnly` and `confirmLocal`. Default absent flags to false and omit false on serialization to preserve existing round trips.

- [ ] Add `yaml_local_confirmation_wire` to round-trip both true flags and reject string consent. In `yaml_confirmation_mismatch` submit true against a server review and retry with false. Assert both fail and `assert_eq!(persistent(&trace), 0)`.
- [ ] Run `cargo test --locked -p kubecmdr-core --test yaml` and `cargo test --locked -p kubecmdr-engine --test explorer yaml`. Expect unknown fields or missing Rust members.
- [ ] Add the wire fields and private review flag, initially false on server previews. Update Rust constructors and destructuring in listed tests. Preserve strict unknown-field rejection.
- [ ] Emit the flag in `finish_outcome`. Pass consent into `Engine::apply_yaml(&self, id: SessionId, owner: &Owner, review: ReviewId, confirm_local: bool) -> KResult<Reply>`. After taking the matching confirmation, reject mode mismatch as stale alongside expiry before reserving any IO.
- [ ] Repeat both suites. Expect green including ownership, expiry, hosted policy and replay tests.
- [ ] Commit “Bind YAML apply consent to the stored review”.

### Task 2. Produce and revalidate local reviews

**Files** — Eligibility in `crates/cluster/src/edit/target.rs`, begin in `crates/cluster/src/edit/mod.rs`, reconciliation in `crates/cluster/src/edit/patch.rs`. Test with `crates/cluster/tests/yaml.rs` and `crates/engine/tests/yaml/mod.rs`.

**Interfaces** — Return `KResult<(Kind, Value, ReviewMode)>` from `Cluster::edit_target(&self, object: &ObjectRef)`. Define internal `ReviewMode::{Server, Local}` in the edit module. Pass mode into `evaluate` and implement task 1's accessor from that mode.

- [ ] Split the namespaced 403 cases out of `eligibility_before_preview` and `api_service_is_rechecked_before_preview_and_apply`. Add `local_connector_review` with scripted discovery of namespaced `kafka.strimzi.io/v1beta2` KafkaConnector, changing spec.tasksMax from 1 to 2. Assert `assert!(review.local_only())`, one non-server row at `/spec/tasksMax`, zero PATCH requests through review and exactly one persistent PATCH with UID and version tests after confirmation.
- [ ] Add `fallback_boundaries` for cluster scope, delegated or malformed registration, 401, 404, timeout, object 403 and dry-run 403. Assert no ready local review and zero live writes.
- [ ] Add `local_recheck` for status-only change and both mode transitions. Require a new ready review with the current mode and zero live writes. Verified routes still dry-run. Also assert blocked conflicts, no-op for satisfied intent, refusal on replacement or deletion, adjusted result on server mutation and unknown outcome without retry on disconnect.
- [ ] In engine test `local_consent_required`, check omitted consent, replay, five-minute expiry and a fresh explicit confirmation. Assert `persistent(&trace)` stays zero until the final call and ends at one.
- [ ] Run `cargo test --locked -p kubecmdr-cluster --test yaml` and the task 1 engine suite. Expect begin to reject APIService 403.
- [ ] Classify only the APIService read's `forbidden` error with `kind.namespaced` as Local. Preserve registration validation and existing object checks. Discard mode at begin and in the 409 or 422 follow-up read in `send_edit`. Recompute on review and apply. Test 400 and 415 live rejections for a patch error without dry-run wording and 409 or 422 for the existing version classification. Assert one write attempt each.
- [ ] In `evaluate`, keep reconciliation, conflicts and no-ops ahead of dispatch. Build expected state by applying merged changes to the projected live object. For Local store expected as projected and only user rows. For Server retain admission checks. Reuse an approved patch only on equal mode and patch. Permit automatic re-preview with equal rows only for Server to Server. Otherwise return a fresh review before writing. Keep the existing single write and result comparison.
- [ ] Repeat both suites. Check traces count all PATCH requests separately from persistent writes. Expect all green.
- [ ] Commit “Review namespace edits locally on denied APIService reads”.

### Task 3. Show the warning and verify both clients

**Files** — Contracts in `src/host.ts`, review and apply in `src/YamlEditor.tsx`. Test in `src/YamlEditor.test.tsx`, `src/desktop.test.ts` and `src/launch.test.ts`. Update `docs/guides/yaml-editing.md`, `ARCHITECTURE.md` and `CHANGELOG.md`.

**Interfaces** — Add `localOnly?: boolean` to yamlReview and `confirmLocal?: true` to applyYaml. Omission retains server behavior.

- [ ] Add “requires a new click for each local review” with a server Apply returning a local review. Assert the warning and `getByRole("button", { name: "Apply without preview" })`, no automatic second submission, then `{type:"applyYaml", review:"local-2", confirmLocal:true}` on click. Cover Back, expiry, double clicks, conflicts and return to server mode. Assert both transports preserve true flags and existing server payloads omit consent.
- [ ] Run `npm test -- --run src/YamlEditor.test.tsx src/desktop.test.ts src/launch.test.ts`. Expect the local action to be missing.
- [ ] Extend host types. Derive local state only from the current ready review. Render the exact warning from the spec above the field diff as an accessible alert. Label the action “Apply without preview” and include consent only on that action. Keep pending, conflict and expiry guards. Reuse the current adjusted-result notice.
- [ ] Repeat focused tests and `npm run typecheck`. Expect green.
- [ ] Document the narrow fallback, unverifiable routing, possible rejection or mutation, re-review and recovery in the guide, architecture and release notes.
- [ ] Run `node scripts/docs.mjs docs/guides/yaml-editing.md ARCHITECTURE.md CHANGELOG.md docs/superpowers/plans/2026-12-18-local-yaml-review.md docs/superpowers/specs/2026-12-18-local-yaml-review-design.md` and all [workstation checks](../../../CONTRIBUTING.md#prepare-a-workstation). Require zero exit codes. Review the full branch diff against fetched main.
- [ ] Commit “Show and confirm local YAML reviews on desktop and web”.
- [ ] Run [native parity checks](../../../CONTRIBUTING.md#windows-and-macos-parity) on both systems. Exercise the synthetic connector in the Windows browser and desktop app. Confirm no PATCH before explicit consent and one after. Record any unavailable runner as untested and keep merge pending.
