# FluxCD source tree Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trace Flux reconciliation failures to individual Kubernetes objects from Cluster → FluxCD.

**Architecture:** Rust emits one summary or one requested branch per cancellable subscription. React merges typed edges into a connection-scoped graph and projects it as a tree with the existing details panel.

**Tech Stack:** Rust, Tokio, serde, React, TypeScript, Vitest, desktop and hosted web transports.

**Spec:** [Approved source tree design](../specs/2026-12-12-fluxcd-source-tree-design.md)

## Global Constraints

- Read-only, all namespaces, preferred discovered versions, no Secret reads or remote cluster traversal.
- Count unique Flux objects only. Keep parent state independent of descendant health.

## Review Focus

- A stale Ready condition cannot make a newer generation green (task 1).
- Two sources with the same name must resolve by namespace (task 2).
- A recreated owner cannot acquire the previous owner's Pods (task 3).
- A shared resource expanded twice should survive collapse of one path (task 4).
- A refreshed view must never silently open a same-name replacement (task 5).

---

### Task 1 — Shared state and row projection

**Files:** crates/model/src/{flux,lib,rows}.rs

**Tests:** crates/model/tests/rows.rs

**Consumes:** Resource and existing health(object: &Resource) -> Health

**Produces:** `pub fn flux_state(object: &Resource) -> Option<FluxState> and pub fn resource_row(object: &Resource, now: Option<&str>) -> Row`

- [x] Add failing `flux_priority` coverage with these assertions across the relevant cases.

```rust
assert_eq!(states, ["Suspended", "Failed", "Reconciling", "Failed", "Ready", "Unknown", "Unknown"]);
assert_eq!(foreign_group, None);
assert_eq!(pod.status, "CrashLoopBackOff");
```

- [x] Run `cargo test -p kubecmdr-model` and confirm failure for the missing behavior or interface.
- [x] Build inputs for suspended plus stalled, stalled plus reconciling, reconciling plus Ready false, Ready false, Ready true, absent conditions and stale Ready true. Match only the seven approved group/kind pairs. Ignore stale condition generations and stale status when no condition generation exists. Use the same serialized state labels in ordinary rows and snapshots. Extract single-row projection preserving current age, sort and workload behavior.
- [x] Repeat `cargo test -p kubecmdr-model` and require all cases to pass.

### Task 2 — Flux snapshot and source edges

**Files:** crates/core/src/protocol.rs, crates/cluster/src/{flux,lib}.rs, crates/engine/src/streams.rs

**Tests:** crates/cluster/tests/watch.rs, crates/engine/tests/explorer.rs

**Consumes:** Task 1 projections, Cluster::kinds, Read::List and the workloads feed pattern

**Produces:** `Subscription::Flux { view: ClusterView, parent: Option<ObjectRef> }, Payload::Flux { snapshot: FluxSnapshot }, Cluster::flux(&self, generation: u64, parent: Option<ObjectRef>, cancel: CancellationToken) -> Feed`

- [x] Add failing `flux_summary` coverage with these assertions across the relevant cases.

```rust
assert_eq!(source_uid, "other-ns-git");
assert_eq!(chart_parents, ["repo", "oci"]);
assert_eq!(unique_count, 7);
assert!(partial);
assert_eq!(child_reads, 0);
```

- [x] Run `cargo test -p kubecmdr-cluster -p kubecmdr-engine` and confirm failure for the missing behavior or interface.
- [x] Define FluxSnapshot with nodes: Vec<FluxNode>, edges: Vec<FluxEdge>, issues: Vec<FluxIssue>. Nodes carry resource: ResourceId, row: Row, revision: Option<String>, reason: Option<String>, expandable: bool. Edges carry from and to UID strings and relation Source, Inventory or Owner. Issues carry optional parent UID, display label and safe reason. Use camelCase. Route by view connection, rejecting mismatched parent connection or generation. Initially reject non-null parents until task 3. For null parent list only discovered supported kinds across namespaces, restore type metadata and match the three spec reference paths including cross-namespace and default namespace. Extract artifact revision, lastAppliedRevision or lastAttemptedRevision with appropriate labels. Deduplicate by UID and edge. Report unresolved references and individual list errors. Test duplicate names, absent type metadata, forbidden kind, cursor repetition and cancellation. Limit to 4 concurrent reads, 128 pages per list and 20 seconds per snapshot. Return no raw objects.
- [x] Repeat `cargo test -p kubecmdr-cluster -p kubecmdr-engine` and require all cases to pass.

### Task 3 — Validated branch expansion

**Files:** crates/cluster/src/flux.rs, crates/cluster/src/flux/branch.rs

**Tests:** crates/cluster/tests/watch.rs

**Consumes:** Task 2 feed and types, Cluster::selected and Cluster::get

**Produces:** `Cluster::flux_branch(&self, parent: &ObjectRef) -> KResult<FluxSnapshot> under the task 2 cancellation and timeout wrapper`

- [x] Add failing `flux_branch` coverage with these assertions across the relevant cases.

```rust
assert_eq!(inventory_children, ["deploy", "service"]);
assert_eq!(owned_pods, ["pod-a"]);
assert_eq!(secret_reads + remote_reads + wrong_namespace_reads, 0);
assert!(replaced_parent.is_err());
```

- [x] Run `cargo test -p kubecmdr-cluster --test watch` and confirm failure for the missing behavior or interface.
- [x] Replace the temporary rejection. Re-read the parent by UID. For both Flux inventories split each ID into namespace, name, group and kind, validating scope and discovery before Read::Object. Validate returned identity and UID. Deduplicate entries. Test cluster-scoped targets, core empty groups, malformed IDs, forbidden and missing siblings, empty versus absent inventory, spec.kubeConfig and excluded Secrets. For supported workload parents list only the approved child kind in the same namespace and require controller=true and matching owner UID. Test every mapping from the spec and a same-name old owner. Use workload rows, current Ready or Unknown for other objects. Emit issues for partial failures.
- [x] Repeat `cargo test -p kubecmdr-cluster --test watch` and require all cases to pass.

### Task 4 — Graph projection and refresh lifecycle

**Files:** src/{host,stream,fluxGraph,useFlux,fixtureHost.test-support}.ts

**Tests:** src/{stream.test,desktop.test,hosted.test,fluxGraph.test}.ts, src/useFlux.test.tsx

**Consumes:** Task 2 wire types, payloads and AbortController

**Produces:** `projectFlux(snapshot: FluxSnapshot): FluxProjection and useFlux(host: Host, connection: string): FluxController. FluxProjection exposes roots, unlinked, childrenByUid and counts. FluxController exposes tree, loading, stale, issues, expanded: Set<string>, toggle(path: string): void and refresh(): void`

- [x] Add failing `flux lifecycle` coverage with these assertions across the relevant cases.

```ts
expect(tree.counts.Failed).toBe(1);
expect(branchRequests).toHaveLength(1);
expect(oldSignal.aborted).toBe(true);
expect(screen.queryByText("old-cluster")).toBeNull();
```

- [x] Run `npm test -- --run src/stream.test.ts src/desktop.test.ts src/hosted.test.ts src/fluxGraph.test.ts src/useFlux.test.tsx` and confirm failure for the missing behavior or interface.
- [x] Mirror Rust types in host.ts and recognize flux generations in stream.ts. Exercise real packet shapes in both transports. Build source roots and Unlinked, including disconnected cycles. Track expansion by path of UIDs, stop at repeated ancestors and share branch data per connection, generation and UID. Initially expand source roots only. Request a branch only on visible expansion, cancelling when its last visible path closes. Refresh summary on entry, manual retry and every 30000 ms, then reload still-visible branches for surviving UIDs. Keep stale data labeled within a connection only. Test fake timers, shared paths, interrupted replies, rapid collapse/reopen, parent recreation and connection switches.
- [x] Repeat `npm test -- --run src/stream.test.ts src/desktop.test.ts src/hosted.test.ts src/fluxGraph.test.ts src/useFlux.test.tsx` and require all cases to pass.

### Task 5 — Cluster navigation, accessible tree and details

**Files:** src/{Explorer,Details,FluxTree}.tsx, src/FluxTree.css, docs/guides/acceptance.md

**Tests:** src/Explorer.test.tsx, src/FluxTree.test.tsx

**Consumes:** Task 4 controller and existing Details props

**Produces:** `FluxTree({host, connection, kinds, gke}: {host: Host; connection: string; kinds: Kind[]; gke: boolean}): React.ReactElement`

- [x] Add failing `flux drill-down` coverage with these assertions across the relevant cases.

```ts
expect(screen.queryByRole("button",{name:"FluxCD"})).toBeNull();
expect(screen.getByText("CrashLoopBackOff")).toBeVisible();
expect(requestedUid).toBe("pod-a");
expect(trigger).toHaveFocus();
```

- [x] Run `npm test -- --run src/Explorer.test.tsx src/FluxTree.test.tsx` and confirm failure for the missing behavior or interface.
- [x] Use separate fixtures for absent APIs and installed Flux. Add FluxCD beside Info to both menus with explicit selection and reset on cluster change. Render labeled counts, partial warnings, revision, namespace, failure reason, retry and empty states. Separate name and aria-expanded controls. Use the current discovered kind and stable View for Details, restoring focus and scroll on close. Show condition message and lastTransitionTime as condition transition, preserving Pod tabs. Exercise keyboard expansion through Deployment and ReplicaSet, HelmRelease, errors and UID replacement. Document manual checks at 375px and desktop widths with sample data in web and desktop.
- [x] Repeat `npm test -- --run src/Explorer.test.tsx src/FluxTree.test.tsx` and require all cases to pass.
- [ ] Run `cargo test --workspace`, `npm run typecheck`, `npm test -- --run`, `npm run build:web` and `npm run build:desktop`. Verify both layouts and drill-down using the acceptance guide. Record any environment limitations separately.

## Verification record

On the integrated branch, 212 Rust tests passed and one was ignored. All 188 frontend tests, typechecking, web and desktop builds passed. Chrome fixture checks covered the source tree at 375px and desktop widths and the Pod details panel. Live cluster and native app checks remain unverified.
