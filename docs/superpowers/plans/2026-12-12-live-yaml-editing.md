# Live YAML Editing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Edit one existing resource in kubecmdr, preview the exact changes and apply a conditional patch with the active user's permissions.

**Architecture:** React owns the editor text and presentation. The Rust engine owns the edit session and single-use review. The cluster crate compares the original, draft and current object, performs a dry run and sends a guarded JSON Patch only after Apply.

**Tech Stack:** React, TypeScript, Vitest, Tauri, Axum, Tokio, kube-client, serde_json, serde_yaml_ng and a bounded YAML event parser.

**Spec:** [Approved live YAML editing design](../specs/2026-12-12-live-yaml-editing-design.md). Read both documents before execution.

## Global Constraints

- One selected, existing object per edit. Keep existing session, connection, catalog, namespace, UID and TLS checks. No new credentials, OAuth scopes, CLIs, arbitrary request paths, force, replace, create, delete, subresources or core Secrets.
- Mac and local browser enabled. Hosted requires `allow_yaml_edits = true`. No per-connection toggle. Enforce in Rust even for direct calls.
- One active edit per owner. Draft limit 1 MiB UTF-8. Review POST limit 8 MiB encoded. Existing calls and subscriptions stay at 64 KiB. Reviews expire after five minutes.
- Drafts, manifests and patch values stay in memory and out of logs. Retain origin, CSRF, no-store, CSP, cancellation and timeout protections. Bundle all assets.
- Tests use synthetic data only. No live writes without a separately authorized disposable target. No automatic retry of any persistent patch.
- Use the existing trusted Cargo cache where available. Build web assets before web parity and embedded server tests. Stage and commit only files or hunks owned by each task. Preserve unrelated work, especially the concurrent Pod Files changes. Keep repository signing enabled. If signing is unavailable, record pending commits and continue tests.

## Review Focus

1. A quoted large integer in a ConfigMap or a numeric custom field must survive a round trip without JavaScript number coercion (task 1).
2. A key containing a slash or tilde and a missing key versus JSON null must target exactly the intended field (task 2).
3. Reordering two containers with identical images must never retarget an edit by array index (task 2).
4. Loss of the response after a successful upstream write must produce an unknown outcome and no replay (task 4).
5. A watch deletion followed by recreation under the same name must leave a copyable, unsendable draft (task 8).

---

## File map and execution order

Paths in tasks are relative to the repository root. Tasks 1–4 build the cluster operations. Task 5 connects them to an owner. Task 6 exposes the browser and desktop contracts. Tasks 7–8 build the editor and integrate the resource lifecycle. Task 9 verifies both transports end to end. These form one feature. Keep the existing read path usable at every step. For each commit use `git add -- <task paths>` and `git commit -m "<task message>" -- <task paths>` for exclusively owned files. If paths overlap with concurrent work, isolate the owned hunks first and avoid including other staged files.

### Task 1: Parse a bounded editable projection

**Files:** Create `crates/cluster/src/edit/mod.rs` and `crates/cluster/src/edit/document.rs`. Modify `crates/cluster/src/lib.rs`, `crates/cluster/Cargo.toml`, `Cargo.lock`. Unit tests live beside the parser.

**Interfaces:** Consume `serde_json::Value` and `kubecmdr_core::KResult`. In document.rs expose to the edit module `project(raw: &Value) -> KResult<Value>`, `encode(projected: &Value) -> KResult<String>`, `parse(base: &Value, yaml: &str) -> KResult<Value>`. Base is the projected original. Internal `decode(yaml: &str) -> KResult<Value>` handles syntax and limits.

- [ ] Write failing tests using a Deployment with UID, version, status and finalizers and a ConfigMap with quoted numbers. Use the same input fixture for the protected-field tests.

```rust
// round_trip_preserves_types
assert_eq!(decode(&encode(&visible)?)?, visible);
assert_eq!(visible["data"]["id"], "9007199254740993");
assert_eq!(decode("n: 9007199254740993")?["n"].as_u64(), Some(9007199254740993));
assert!(visible.get("status").is_none());
assert!(visible["metadata"].get("finalizers").is_none());
// invalid_documents
for bad in ["a: 1\na: 2", "a: 1\n---\nb: 2", "a: &x 1\nb: *x", "a: !t 1", "1: a", "a: .inf", "[]"] {
    assert!(decode(bad).is_err());
}
assert!(decode(&"é".repeat(524_289)).is_err());
assert!(parse(&visible, "metadata: null").is_err());
```

- [ ] Run `cargo test -p kubecmdr-cluster edit::document`. Expect missing functions after wiring the test module.
- [ ] Implement projection and protected-field comparisons using the full exclusion list in the spec, including finalizers. Reject changed identity, metadata removal, reintroduced hidden fields and lossy round trips. Serialize with serde_yaml_ng. Use a safe event parser such as yaml-rust2 for a preflight that rejects tags, anchors, aliases, duplicate decoded keys, merge keys and depth over 64 or more than 100,000 nodes before materializing JSON. Decode typed scalars without converting integers through floating point. Limit original JSON to 4 MiB, projected YAML and draft each to 1 MiB. Return bounded errors with safe line and column, never excerpts.
- [ ] Add cases for exactly 1 MiB, every excluded field, quoted string keys, nested duplicates, UTF-8, numeric overflow, comments and depth 65. Run `cargo test --locked -p kubecmdr-cluster edit::document` and expect all cases to pass.
- [ ] Commit this task's files with message `Parse bounded editable Kubernetes YAML projections`.

### Task 2: Reconcile changes without overwriting live edits

**Files:** Create `crates/cluster/src/edit/delta.rs` with unit tests. Modify `crates/cluster/src/edit/mod.rs`.

**Interfaces:** Consume projected JSON from task 1. In delta.rs define `Delta { path: String, before: Option<Value>, after: Option<Value> }`, `Conflict { change: Delta, current: Option<Value> }` and `Merge { changes: Vec<Delta>, conflicts: Vec<Conflict> }`. Produce `reconcile(base: &Value, draft: &Value, live: &Value) -> KResult<Merge>` and `operations(changes: &[Delta], uid: &str, version: &str) -> KResult<Value>`. Use JSON Pointer internally.

- [ ] Write tests with serde_json::json and the sample Deployment from task 1.

```rust
// paths_distinguish_absent_and_null
let a = json!({"a/b~":null});
let b = json!({"new":null});
let m = reconcile(&a, &b, &a)?;
assert_eq!(m.changes[0].path, "/a~1b~0");
let ops = operations(&m.changes, "u", "7")?;
assert_eq!(ops[0], json!({"op":"test","path":"/metadata/uid","value":"u"}));
assert_eq!(ops[1]["value"], "7");
assert_eq!(ops[2]["op"], "remove");
assert_eq!(ops[3], json!({"op":"add","path":"/new","value":null}));
// container_reorder_conflicts
assert_eq!(reconcile(&original, &edited_image, &reordered_same_images)?.conflicts.len(), 1);
assert!(reconcile(&original, &edited_image, &edited_image)?.changes.is_empty());
```

- [ ] Run `cargo test --locked -p kubecmdr-cluster edit::delta`. Expect missing types or functions.
- [ ] Walk the sorted union of keys changed between base and draft. Skip equal or already-satisfied values. For a changed leaf or removed subtree, emit an operation only if the live value still equals base. Otherwise record all three values. A changed parent shape conflicts at the nearest invalid parent. Escape each pointer segment. Treat absence separately from null.
- [ ] Recurse by index only when all three arrays share the same ordered, unique, nonempty string `name` sequence. Otherwise reconcile the whole array as one field. Emit UID and resourceVersion tests before disjoint add/remove/replace operations. Reject root changes, more than 5,000 operations including tests, or serialized patches over 2 MiB.
- [ ] Cover same-key additions, removed parents, null, label keys, unrelated status and sidecar changes, duplicate names, renamed or inserted elements, reorder and whole-array review. Rerun task 2 tests and expect PASS.
- [ ] Commit as `Reconcile YAML edits against live resource values`.

### Task 3: Verify targets before any preview

**Files:** Modify `crates/cluster/src/discovery.rs`, `crates/cluster/src/policy.rs`, `crates/cluster/src/edit/mod.rs`. Create `crates/cluster/src/edit/target.rs`, `crates/cluster/tests/yaml.rs`, `crates/cluster/tests/support/yaml.rs`. Use the TLS fixture pattern from `tests/watch.rs` within that crate.

**Interfaces:** Consume `Cluster::selected(&ObjectRef)`, `Cluster::get(&Kind, &ObjectRef)` and task 1. Expose opaque `Edit` with `Edit::yaml(&self) -> &str` and `Edit::baseline(&self) -> &str`, `Cluster::begin_yaml(&self, object: &ObjectRef) -> KResult<Edit>` (async). Internal async `Cluster::edit_target(&self, object: &ObjectRef) -> KResult<Value>` returns verified raw JSON.

- [ ] Add a scripted TLS test harness recording requests with method, path, content type and body, consuming the complete body before replying. Test `eligibility_before_preview` with a current object and a matrix of missing verbs, UID mismatch, deletion, missing version, wrong scope, denied APIService GET and delegated service.

```rust
assert!(cluster.begin_yaml(&object).await.is_err());
assert!(trace.lock().unwrap().iter().all(|r| r.method == "GET"));
// eligible_local_custom_resource
assert!(cluster.begin_yaml(&custom).await?.yaml().contains("kind: Widget"));
assert!(trace.lock().unwrap().iter().any(|r| r.path == "/apis/apiregistration.k8s.io/v1/apiservices/v1.example.org"));
```

- [ ] Run `cargo test --locked -p kubecmdr-cluster --test yaml` and expect missing begin_yaml.
- [ ] Store get-and-patch eligibility privately by discovered ResourceId in Catalog. Match the exact group/version/plural/kind/scope of core v1 Pods, Services, ConfigMaps, PVs, PVCs, Nodes, Namespaces and Events, apps/v1 Deployments, StatefulSets and DaemonSets, batch/v1 Jobs and CronJobs and networking.k8s.io/v1 Ingresses. Reject core Secrets and subresources first. For other non-core groups add a fixed, validated APIService read to policy.rs. Verify APIService kind, name, group, version and absent or null service. Reject unverified targets. For other core resources fail closed.
- [ ] Verify object identity, apiVersion, kind, nonempty UID and version and absent or null deletion timestamp on each fresh read. Begin returns the editable projection and retains immutable target plus base. Preserve existing discovery for readers. Rerun task 3 and `cargo test --locked -p kubecmdr-cluster --test watch`. Expect PASS with zero new calls on ordinary reads.
- [ ] Commit as `Check Kubernetes edit eligibility and resource identity`.

### Task 4: Preview and apply one guarded patch

**Files:** Create `crates/cluster/src/edit/patch.rs`. Modify `crates/cluster/src/client.rs`, `crates/cluster/src/edit/mod.rs` and task 3's TLS tests.

**Interfaces:** Consume tasks 1–3. Expose opaque cloneable `Review` and `Conflicts`. Return `Outcome::Ready(Review)`, `Outcome::Blocked(Conflicts)`, or `Outcome::Finished { object: Value, written: bool, adjusted: bool }`. Expose `Review::rows(&self) -> &[RowDiff]` and `Conflicts::rows(&self) -> &[RowDiff]` with `RowDiff { path: String, before: Option<String>, after: Option<String>, current: Option<String>, server: bool }` using YAML snippets, None for absence. Produce async `Cluster::review_yaml(&self, edit: &Edit, draft: &str) -> KResult<Outcome>`, async `Cluster::apply_yaml(&self, edit: &Edit, review: Review) -> KResult<Outcome>` and `Edit::accept_current(&self, conflicts: &Conflicts, index: usize) -> KResult<Edit>`. The new Edit retains separate baseline and reconciled draft. Export types through `edit`.

- [ ] Add TLS cases `preview_then_apply`, `repreview_on_change`, `dropped_response_never_retries`. Filter the trace into PATCH requests.

```rust
assert_eq!(patches[0].content_type, "application/json-patch+json");
assert!(patches[0].path.ends_with("?dryRun=All&fieldValidation=Strict"));
assert!(patches[1].path.ends_with("?fieldValidation=Strict"));
assert_eq!(patches[1].body[1]["path"], "/metadata/resourceVersion");
// after losing the final response
assert_eq!(error.code, "outcomeUnknown");
assert_eq!(patches.iter().filter(|r| !r.path.contains("dryRun")).count(), 1);
```

- [ ] Run task 3's YAML integration command. Expect missing review and apply APIs.
- [ ] In client.rs share authentication and bounded response reading with the existing GET path. Restrict PATCH to the validated object path and the two exact query forms above. No redirects or retry on write, including credential refresh. Keep target cancellation and 45-second send and 60-second body deadlines. Limit edit responses to 4 MiB. Map errors to sanitized codes, distinguishing permission denial, deletion, stale state, invalid fields and unknown outcome after dispatch.
- [ ] In patch.rs parse and reconcile after a fresh target check. Block conflicts before PATCH. Accepting a conflict updates only that path in the baseline and draft, retaining the rest. Recheck unresolved conflicts on the next review. Render absent values distinctly. If no operations remain, return Finished with written false. Dry-run the conditional patch, verify identity and every intended value and removal, reject any dropped or rewritten edit, and include other projected server changes as server rows. Bound serialized rows to 4 MiB.
- [ ] Apply rechecks the target and reconciles the stored intent. If version changed, rebuild and dry-run. Require new confirmation for any changed review rows. Stop on conflicts or an already satisfied edit. Otherwise dispatch once with current preconditions. On a rejected test or ambiguous 409/422, read to classify without resending. Verify identity on success and flag differences from preview. On missing or untrustworthy success response return outcomeUnknown.
- [ ] Exercise 401/403/404/409/422, blocked dry run, dropped field, additional admission change, object replacement, cancellation, status-only race, version test failure, conflict resolution preserving the image, changed preview, no-op, redirect and truncated response. Run `cargo test --locked -p kubecmdr-cluster`. Expect PASS.
- [ ] Commit as `Preview Kubernetes YAML patches and apply reviewed changes once`.

### Task 5: Bind reviews to a session and connection

**Files:** Modify `crates/core/src/protocol.rs`, `crates/engine/src/lib.rs`, `crates/engine/src/commands.rs`, `crates/engine/Cargo.toml`, `Cargo.lock`, `crates/engine/tests/explorer.rs`. Create `crates/engine/src/yaml.rs`, `crates/engine/tests/yaml/mod.rs`, `crates/core/tests/yaml.rs`.

**Interfaces:** Consume task 4 via `Engine::call`. Add UUID EditId and ReviewId. The following camelCase wire shapes define the Rust variants here and TypeScript unions in task 6. IDs are strings on the wire. Wrap sensitive fields with transparent, Debug-redacted types. Use the existing Resource and ObjectRef types.

```ts
type EditCommand =
  | {type:"beginYaml", object:ObjectRef}
  | {type:"reviewYaml", edit:string, yaml:string}
  | {type:"acceptYamlCurrent", edit:string, conflictSet:string, index:number}
  | {type:"backToYaml"|"cancelYaml", edit:string}
  | {type:"applyYaml", review:string}
type FieldDiff = {path:string, before:string|null, after:string|null, current:string|null, server:boolean}
type EditReply =
  | {type:"yamlDraft", edit:string, baseline:string, yaml:string}
  | {type:"yamlReview", review:string, rows:FieldDiff[]}
  | {type:"yamlConflict", conflictSet:string, rows:FieldDiff[]}
  | {type:"yamlResult", object:Resource, yaml:string, written:boolean, adjusted:boolean}
  | {type:"yamlCleared"}
```

- [ ] Add tests `yaml_owner_scope`, `yaml_review_is_single_use`, `yaml_expiry` and `yaml_debug_redaction`. Use the engine Fake provider with task 3's scripted TLS approach and Tokio paused time. Construct a fresh review for each invalidation case.

```rust
assert!(engine.call(other, apply.clone()).await.is_err());
let (a,b) = tokio::join!(engine.call(owner, apply.clone()), engine.call(owner, apply));
assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1);
tokio::time::advance(std::time::Duration::from_secs(300)).await;
assert!(engine.call(owner, expired_apply).await.is_err());
assert!(!format!("{draft_command:?}").contains("synthetic-private-value"));
```

- [ ] Run `cargo test -p kubecmdr-core -p kubecmdr-engine yaml`. Expect missing protocol variants. Enable tokio time and test-util as needed. Add the engine's serialization dependencies for result YAML and test fixtures. Regenerate the workspace lockfile only for the changed dependencies before locked checks.
- [ ] Implement the strict command/reply types, including `yamlEdits: boolean` in capabilities. Add `Engine::register_with_yaml(&self, registry: Registry, enabled: bool) -> SessionId`. Existing register defaults true for Desktop and LocalWeb, false for Hosted. Check the owner flag before all edit operations.
- [ ] Add one edit slot to State. Store connection, edit ID, Edit, optional Review with issue time or Conflicts with fresh ReviewId, operation generation and cancellation token. Reserve state under the owner lock, release for I/O and compare generation and connection on completion. Serialize mutations and reject overlapping Apply. Consume the matching review atomically before any network call. Reject after 300 seconds. New Begin, Review, Back, resolution, Cancel or connection teardown invalidate prior confirmation. Back and Cancel reply with yamlCleared. Back retains the editable baseline. Cancel releases the edit. A finished outcome ends the edit. Revoke stale operations before dispatch. Never share edits across owners.
- [ ] Map outcomes to the wire types. Send YAML serialized in Rust for actual results. Keep AppError safe and nonretryable for edit failures. Check redaction on both commands and replies, malformed fields, foreign ID, expired review, late preview, disabled hosted mode, replay, logout, switch, close and account revocation. Run `cargo test --locked -p kubecmdr-core -p kubecmdr-engine` and expect PASS.
- [ ] Commit as `Bind single-use YAML reviews to the active engine owner`.

### Task 6: Expose the same guarded operations on both transports

**Files:** Modify `crates/server/src/{routes,hosted,sessions}.rs`, `crates/server/tests/{routes,hosted,local}.rs`, `deploy/hosted.example.toml`, `src/host.ts`, `src/web.ts`, `src/fixtureHost.test-support.ts`, `src/Explorer.test.tsx`, `src/hosted.test.ts`, `src/launch.test.ts`, `src/desktop.test.ts`, `src-tauri/tests/desktop.rs`.

**Interfaces:** Extend Command and Reply with task 5's exact unions. Keep `Host.call(cmd: Command): Promise<Reply>` and Tauri's existing call command. New authenticated route `POST /api/v1/yaml/review` accepts only reviewYaml.

- [ ] Add `yaml_route_guards` using the existing app and call helpers, checking invalid authorization, CSRF, command type and size. Add adapter tests for review and apply.

```rust
assert_eq!(app().oneshot(call("yaml/review", r#"{"type":"capabilities"}"#)).await.unwrap().status(), 400);
assert_eq!(app().oneshot(call("yaml/review", &"x".repeat(8*1024*1024+1))).await.unwrap().status(), 413);
```

```ts
expect(fetchMock).toHaveBeenCalledWith("/api/v1/yaml/review", expect.objectContaining({method:"POST",redirect:"error"}));
expect(invoke).toHaveBeenCalledWith("call",{command:reviewCommand});
```

- [ ] Build web assets first if missing. Run `cargo test --locked -p kubecmdr-server --test routes yaml` and `npm test -- --run src/launch.test.ts src/desktop.test.ts`. Expect missing route and routing mismatch.
- [ ] Default hosted Config.allow_yaml_edits to false, pass it through sessions::tab into register_with_yaml. Add a separate route with 8 MiB limit, same guard and Web::check before decoding. Reject reviewYaml on /call, other commands on the dedicated route and all unknown fields. Retain the existing 64 KiB limits elsewhere. Share reply, expiry and error handling. Gate desktop and browser draft size in Rust.
- [ ] Route only reviewYaml to the new path in webHost, leaving signed-out capabilities false. Update explicit fixture capabilities and calls, including disabled hosted mode. Verify the 1 MiB UTF-8 limit, >64 KiB review, existing limits, duplicate headers, expired tabs and native command parity. Run `npm run build:web`, `npm run typecheck`, `cargo test --locked -p kubecmdr-server -p kubecmdr-desktop` and the adapter suites including hosted.test.ts. Expect PASS.
- [ ] Commit as `Transport bounded YAML reviews with optional hosted access`.

### Task 7: Build the editor and review dialog

**Files:** Create `src/YamlEditor.tsx`, `src/YamlReview.tsx`, `src/YamlEditor.css`, `src/YamlEditor.test.tsx`. Modify `src/Yaml.tsx`, `src/Yaml.css`, `src/Yaml.test.tsx`. Follow the spec's Interaction section. Keep the approved layout with a persistent target heading, Edit YAML and Review changes steps, status and footer actions.

**Interfaces:** Consume task 6's host commands via request. Export `YamlEditor(props: {host: Host, object: ObjectRef, kind: Kind, cluster: string, unavailable: boolean, close: () => void, finish: (result: ResultOf<"yamlResult">) => void})` and `YamlReview(props: {rows: FieldDiff[], conflict: boolean, accept: (index: number) => void})`. Return React elements. Convert pointer paths to readable labels and preserve literal dots and escaped keys using bracket notation.

- [ ] Write `keeps draft through review, conflict and error` and `sends only the approved review once` using a scripted fixtureHost, userEvent, a deferred Apply and the existing dialog shim.

```ts
expect(screen.getByRole("textbox",{name:"Deployment YAML"})).toHaveValue(draft);
expect(screen.getByRole("button",{name:"Apply"})).toBeDisabled(); // conflict
expect(screen.getByText("spec.replicas")).toBeVisible();
expect(host.call.mock.calls.filter(([c])=>c.type==="applyYaml")).toEqual([[{type:"applyYaml",review:"r1"}]]);
```

- [ ] Run `npm test -- --run src/YamlEditor.test.tsx`. Expect missing component.
- [ ] Open a named modal dialog and Begin once for the captured object. Keep baseline, draft, pending state, errors and current review in the dialog. Use a labeled native textarea with a synchronized aria-hidden highlight layer and numbered gutter, matching the existing palette. Reuse the bounded highlighter and plain-text fallback. Match font metrics, whitespace, scrolling and selection. Provide two-space indentation and newline indentation with keyboard escape from the field, browser undo/redo and visible focus. Mark dirty lines. Disable review for empty, unchanged, oversized or unavailable drafts. No network calls on typing.
- [ ] Render before/after blocks with path labels, explicit absence, server labels and conflict values. Keep raw text escaped. Back calls backToYaml and retains the draft. Use current value sends the conflict set ID and index, then loads the returned baseline and draft. Require another Review. Handle all outcomes of both Review and Apply, including updated preview, expiry, unknown outcome and validation errors. Guard Apply synchronously and ignore stale results. Offer fresh review after failure. Confirm dirty Cancel and Escape. Restore focus, cancel abandoned edits and remove browser unload protection on cleanup.
- [ ] Exercise keyboard navigation, scroll alignment, line errors, no calls while typing, injection-like input rendered as text, discard confirmation, server adjustments, stale callbacks, unknown outcome and invalidated reviews. Rerun task 7 tests plus `src/Yaml.test.tsx`. Expect PASS. Verify native editing history and highlight alignment in real browser and Mac checks in task 9.
- [ ] Commit as `Add the YAML editor and field-level review dialog`.

### Task 8: Integrate editing into resource details and guard navigation

**Files:** Modify `src/App.tsx`, `src/Explorer.tsx`, `src/Details.tsx`, `src/host.ts`, `src/desktop.ts`, `src-tauri/capabilities/default.json`, `src/fixtureHost.test-support.ts`, `src/Explorer.test.tsx`, `src/Connections.test.tsx`, `src/desktop.test.ts`.

**Interfaces:** Consume task 7's YamlEditor and existing useRows. Pass `yamlEdits: boolean` and a stable cluster display string from App to Explorer. Add `editYaml?: (object: ObjectRef) => void` to Details. Provide `Host.onCloseRequest?(prevent: () => boolean): Promise<() => void>` for main-window close interception, calling prevent synchronously to determine whether to prevent default.

- [ ] In `keeps the original draft after a same-name recreation`, deliver a delete and replacement UID through the fixture subscription after opening Edit YAML. In `refreshes selection without a watch` return a successful yamlResult and a new snapshot.

```ts
expect(screen.getByRole("textbox",{name:"Pod YAML"})).toHaveValue(draft);
expect(screen.getByRole("button",{name:"Review changes"})).toBeDisabled();
expect(host.call.mock.calls.some(([cmd])=>cmd.type==="applyYaml")).toBe(false);
// successful manual refresh
expect(await screen.findByText("Changes applied")).toBeVisible();
expect(screen.getByRole("button",{name:"YAML"})).toHaveAttribute("aria-pressed","true");
```

- [ ] Run `npm test -- --run src/Explorer.test.tsx -t 'same-name|without a watch'`. Expect missing Edit YAML.
- [ ] Display the actual editing capability without implying RBAC permission. Keep the viewer available with explanatory copy if disabled or Begin fails. Add Edit YAML to the YAML tab. Mount the modal in Table outside the conditional Details branch. Capture immutable target and label. Use unfiltered model state to detect disappearance and replacement. Guard navigation using the modal. Clear immediately on owner expiry. Use main-window-only Tauri close-request handling with minimal event permissions and listener cleanup. Preserve the existing title-bar restrictions.
- [ ] On finish, show the Rust YAML and overview from yamlResult. Refresh using a new generation with the same filters and a one-time pending UID for reselection on the next snapshot. Reopen YAML only for that UID. Distinguish applied, no-op and server-adjusted outcomes. Guard against stale details promises. Restore focus to the edit control or table when the row disappears.
- [ ] Test dirty close, stale Begin, expiry, unavailable selection in review, disabled hosted mode, successful refresh and copy fallback. Run `npm run typecheck` and `npm test -- --run src/Explorer.test.tsx src/Connections.test.tsx src/desktop.test.ts src/YamlEditor.test.tsx`. Expect PASS.
- [ ] Commit as `Keep YAML drafts and selection safe across explorer updates`.

### Task 9: Exercise the complete workflow and document deployment

**Files:** Extend `crates/server/tests/local.rs`, `crates/server/tests/support/image.rs` (where the test-only hosted provider is available), `src-tauri/tests/desktop.rs` with synthetic end-to-end cases. Share the task 3 TLS harness from `crates/cluster/tests/support/yaml.rs` via test-only path imports. Add matching rcgen, tokio-rustls and Tokio net/io-util dev dependencies to `crates/server/Cargo.toml` and `src-tauri/Cargo.toml` and update `Cargo.lock`. Modify `README.md`, `docs/guides/local-web.md`, `docs/guides/hosted.md`, `docs/guides/google.md`. Record results separately in `docs/guides/yaml-editing.md`.

**Interfaces:** Drive task 5's Begin → Review → Apply via the real host entry points in task 6 with task 3's synthetic response sequence. No new public interfaces.

- [ ] Add `yaml_round_trip` tests using each mode's existing session harness and a shared synthetic Deployment script. Use an ephemeral kubeconfig with the test CA for local and desktop. Inject the hosted test provider via test_cluster in a non-ignored test. Decode browser responses into Reply. Change only replicas. Run a failing control first by returning a stale UID from the mock server. Expect the success assertion to fail before any persistent write.

```rust
assert!(matches!(reply, Reply::YamlResult { written: true, adjusted: false, .. }));
assert_eq!(persistent_patches.len(), 1);
assert_eq!(persistent_patches[0].body[2]["path"], "/spec/replicas");
```

- [ ] Keep the stale UID case as a rejection test. Return matching UID for the success case. Check disabled hosted configuration sends zero patches. Run `cargo test --locked -p kubecmdr-server -p kubecmdr-desktop yaml_round_trip` and expect all cases to pass.
- [ ] Update user documentation, replacing blanket read-only claims. Explain permissions for GET, PATCH and optional APIService verification, hosted opt-in, proxy review body limit, workload risks, preview, conflicts, draft lifetime, uncertain outcomes and limits. Preserve historical release records.
- [ ] Run `npm run build:desktop`, `npm run build:web`, `npm run typecheck`, `npm test -- --run`, `cargo test --locked --workspace` and `git diff --check`. Expect each to exit zero. Record failures or blocked checks explicitly.
- [ ] Exercise the sample two-field edit at desktop and narrow browser widths against synthetic endpoints. Check keyboard, undo, focus, long lines, review, conflict, unavailable targets, window close and refresh in each mode. Record actual evidence and remaining live checks in the guide.
- [ ] Commit as `Verify and document live YAML editing across kubecmdr hosts`.
