# Configuration explorer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the 15 approved Configuration kinds with useful live columns and deliberate, per-key Secret inspection.

**Architecture:** Keep Kubernetes discovery and stream sanitization in Rust. Project table cells in the shared model and render them in the existing React explorer. Use a separate authenticated command for one Secret value.

**Tech Stack:** Rust, serde_json, existing base64 crate, WASM, React, TypeScript, Vitest.

**Spec:** [Approved Configuration design](../specs/2026-12-12-configuration-design.md)

## Global Constraints

- Desktop, local web and hosted share behavior. Preserve preferred-version discovery, namespace controls, name search and sorting on name, namespace and age.
- Only canonical namespaced core v1 Secrets qualify. No automatic selection, generic reads, raw YAML, events, editing, related lookups or subresources for Secrets.
- No Secret values in streams, models, persistent storage, caches, logs, diagnostics or request histories. Reveal one key for 30 seconds. Never clear the system clipboard automatically.
- Treat the spec table as the exact column contract. Use an em dash for missing values, preserve zeroes and wrap long summaries.
- Work around existing staged and unstaged changes. For each commit below isolate only the task hunks, using a temporary Git index if paths overlap. Preserve signing settings and report unavailable signing.

## Review Focus

- Two HPA metrics in different orders must still pair by identity.
- A custom kind named Secret must retain normal behavior.
- Watch recovery after HTTP 410 must sanitize the replacement snapshot.
- Deletion and recreation under one name must invalidate old requests.
- A late reply after browser blur must never redisplay a value.

---

### Task 1 — Shared configuration columns

**Files:** Create `crates/model/src/configuration.rs`, modify `crates/model/src/lib.rs`, `crates/model/src/rows.rs`, `src/host.ts`. Test in `crates/model/tests/rows.rs` and `src/wasm.test.ts`.

**Interfaces:** Consume `project_row`'s resource. Produce `configuration(object: &Resource) -> Option<Configuration>` with camelCase `Configuration { cells: Vec<Cell>, secret: Option<SecretSummary> }`, `Cell { label: String, value: String }`, `SecretSummary { resource_version: String, keys: Vec<String> }`. Add optional `Row.configuration` on both sides.

- [ ] Add table-driven cases for every spec row using the existing projection harness. Pin assertions in `configuration_rows` and compare the WASM output on the same fixtures.

```rust
assert_eq!(cells["Disruptions allowed"], "0");
assert_eq!(cells["Last renewal"], "—");
assert_eq!(cells["Metrics"], "cpu 40% / 60%, memory 25% / 50%");
assert_eq!(cells["Match resources"], "Policy scope");
assert!(custom_secret.configuration.is_none());
```

- [ ] Run `cargo test -p kubecmdr-model --test rows configuration_rows` and confirm missing projection.
- [ ] Implement the interfaces above. Match exact group and kind. Pair quotas by sorted resource key and HPA metrics by source, metric name, selector and container or described object as applicable. Include legacy CPU fields, multi-container VPA targets, binding selectors and exclusions. Derive Secret cells only from sanitized type and sorted key names. Keep field order stable even with missing status.
- [ ] Repeat the Rust test and run `npm run build:web && npm test -- --run src/wasm.test.ts`. Expect passing parity checks.
- [ ] Commit as `Project resource-specific configuration cells in the shared model`.

### Task 2 — Discovery and explorer tables

**Files:** Modify `crates/core/src/registry.rs`, `crates/engine/tests/explorer.rs`, `src/Explorer.tsx`, `src/app.css`, `src/Explorer.test.tsx`, `src/fixtureHost.test-support.ts`.

**Interfaces:** Consume Task 1 cells and existing `Registry::register_view`. Produce `isCoreSecret(kind: Kind): boolean` in `src/host.ts` for the protected panel.

- [ ] Add `configuration_navigation` covering all spec group/kind pairs, absent VPA, custom groups, StorageClass and IngressClass. Add a live PDB update test in Explorer.

```tsx
expect(screen.getAllByText("PodDisruptionBudgets")).toHaveLength(1);
expect(screen.getByText("Disruptions allowed")).toBeVisible();
expect(await screen.findByText("0")).toBeVisible();
expect(screen.queryByText("VerticalPodAutoscalers")).toBeNull();
```

- [ ] Run `cargo test -p kubecmdr-engine --test explorer configuration_navigation` and `npm test -- --run src/Explorer.test.tsx`. Expect missing groups and headers.
- [ ] Register the exact spec pairs. Use correct Class and Policy plurals. Render cells between namespace and age with plain headers, retaining existing sortable controls and generic fallback. Reset obsolete sort fields when switching views. Keep the core Secret filter until Task 5. Verify cluster-wide kinds omit namespace and custom groups stay in Discovered.
- [ ] Repeat both commands and `npm run typecheck`. Expect success.
- [ ] Commit as `Group discovered configuration resources and render live summaries`.

### Task 3 — Protected Secret discovery and streams

**Files:** Modify `crates/cluster/src/{lib,policy,discovery,watch}.rs`, create `crates/cluster/src/secrets.rs`, test in `crates/cluster/tests/watch.rs` and `crates/engine/tests/explorer.rs`.

**Interfaces:** Consume existing Kind and View. Produce `is_secret(kind: &Kind) -> bool`, `Cluster::resolve_stream(&self, view: &View) -> KResult<Kind>` and `secret_summary(object: &Value) -> KResult<Value>` for core v1 Secret only.

- [ ] Add `secret_stream` cases for pagination, multi-namespace filtering, add, modify, delete, bookmark, 410 relist, malformed fields, 403 and forged kinds. Seed annotations and data with sentinel strings. Assert for every snapshot and upsert:

```rust
assert_eq!(object["keys"], json!(["password", "username"]));
assert!(object.get("data").is_none());
assert!(object["metadata"].get("annotations").is_none());
assert!(!frame_json.contains("SENTINEL"));
assert!(!frame_json.contains("U0VOVElORUw="));
```

- [ ] Run `cargo test -p kubecmdr-cluster --test watch secret_stream`. Expect discovery failure.
- [ ] Keep generic collection and resolve restrictive. Use a stream-only collection validator in discovery, watch start, namespace validation and List/Watch path construction. Enforce canonical identifiers and valid namespace segments. Preserve generic denials in details and Flux. Keep non-Secret streams unchanged.
- [ ] In list and watch upsert processing rebuild each Secret as fixed apiVersion/kind, string metadata fields name, namespace, uid, resourceVersion, creationTimestamp, string type and sorted keys. Drop unknown fields before accumulation or emission. Keep raw size limits and deletion/bookmark bookkeeping. Never echo response bodies on errors.
- [ ] Run `cargo test -p kubecmdr-cluster --test watch && cargo test -p kubecmdr-engine --test explorer`. Expect all tests green including no background reads and generic denial.
- [ ] Commit as `Restrict Secret streams to allowlisted summaries`.

### Task 4 — Authenticated single-key retrieval

**Files:** Modify `crates/cluster/src/{policy,secrets}.rs`, `crates/core/src/protocol.rs`, `crates/engine/src/commands.rs`, `src/host.ts`. Test in `crates/engine/tests/explorer.rs`, `crates/server/tests/hosted.rs`, `src/desktop.test.ts`, `src/hosted.test.ts`.

**Interfaces:** Consume Task 3 resolution. Add `Command::RevealSecret { object: ObjectRef, resource_version: String, key: String }` and `Reply::SecretValue { value: String, encoding: String }` mirrored as revealSecret and secretValue with resourceVersion in TypeScript.

- [ ] Add `secret_reveal` tests covering foreign sessions, mismatched namespace, UID replacement, version change, missing key, denied GET, malformed base64 and binary bytes. Pin successful transport and no-store behavior.

```rust
assert_eq!(response.headers()["cache-control"], "no-store");
assert_eq!(body, json!({"type":"secretValue","value":"/w==","encoding":"base64"}));
assert!(!format!("{reply:?}").contains("SENTINEL"));
```

- [ ] Run `cargo test -p kubecmdr-engine -p kubecmdr-server secret_reveal`. Expect missing command.
- [ ] Implement `Cluster::reveal_secret(&self, object: &ObjectRef, resource_version: &str, key: &str) -> KResult<(String, String)>`. Resolve the session-owned connection, require canonical Secret and a valid explicit namespace/name consistent with the view. Use a dedicated Read variant for a fresh named GET. Match returned identity and version before exact key lookup. Decode standard base64 and return utf8 or labeled base64. Reject malformed input with safe errors.
- [ ] Redact value-bearing Debug output, preserve existing no-store headers and check both host adapters pass only the requested result. Add no shared reply cache.
- [ ] Repeat Rust tests plus `npm test -- --run src/desktop.test.ts src/hosted.test.ts`. Expect success.
- [ ] Commit as `Authorize and return a single Secret key per request`.

### Task 5 — Masked details and acceptance

**Files:** Modify `src/Explorer.tsx`, `src/Explorer.test.tsx`, `src/app.css`, `docs/guides/acceptance.md`. Create `src/SecretDetails.tsx` and `src/SecretDetails.test.tsx`.

**Interfaces:** Consume Tasks 1–4 in `SecretDetails({host, view, row, close}: {host: Host; view: View; row: Row; close: () => void})`.

- [ ] Replace the blanket hidden-Secret assertion with tests for canonical discovery, malformed entries and a Secrets-only catalog with no automatic subscription. Add fake-timer tests for reveal, hide, copy failure, binary label, second key, blur before resolution, close, logout and version changes.

```tsx
expect(screen.queryByText("YAML")).toBeNull();
expect(screen.queryByText("Events")).toBeNull();
expect(writeText).toHaveBeenCalledWith("line one\n");
act(() => vi.advanceTimersByTime(30_000));
expect(screen.queryByText("line one")).toBeNull();
```

- [ ] Run `npm test -- --run src/SecretDetails.test.tsx src/Explorer.test.tsx`. Expect missing component or hidden navigation.
- [ ] Expose canonical Secrets only on deliberate selection. Route to the separate panel before mounting Details. Bind to the latest row by UID and remount on connection, generation or resourceVersion change. Close on disappearance. Preserve resize, focus and Escape behavior.
- [ ] Render masked keys and Reveal. Keep one local result, with Hide and Copy. Invalidate pending request tokens and clear state on replacement, timeout, blur, hidden document and unmount. Copy exact displayed text only on click. Surface safe errors.
- [ ] Document synthetic desktop and web checks for restricted permissions and redaction. Run `cargo test --locked --workspace`, `npm run typecheck`, `npm run build:web`, `npm run build:desktop` and `npm test -- --run`. Expect passing builds and suites. Record any unavailable platform checks separately.
- [ ] Commit as `Expose masked Secret inspection with short-lived per-key reveal`.
