# Cluster Info workloads and node allocation implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show seven interactive workload donuts and combined CPU and memory bars on Cluster Info, with status selections opening filtered explorer tables.

**Architecture:** One shared Rust classifier drives both snapshot counts and native/WASM row queries. A cancellable workload snapshot computes node allocations during the same Pod pass, independently of node metrics. React joins aggregates by node name and routes selections through Explorer.

**Tech Stack:** Rust, serde, kube-client, Tokio, React, TypeScript, inline SVG/CSS, Vitest and Testing Library.

**Spec:** [Approved cluster design](../specs/2026-12-12-cluster-workloads-design.md)

## Global Constraints

- Read-only, all namespaces, desktop and web. Preserve GKE graphs, trends, readiness, sample times and Refresh.
- Refresh on entry, manual refresh and the existing 30-second cadence. No new watches or permissions.
- Use the existing resource table. No modal, editing, historical workload charts or alerting.
- Return only aggregate counts, errors and per-node allocations. Never report incomplete lists as zero.
- Use cores and GiB, sum before rounding and preserve stale sample warnings.

## Review Focus

1. A custom kind named Pod must never contribute to built-in totals or receive navigation (tasks 1, 3, 5).
2. A restartable init sidecar overlapping a later init container increases the peak exactly once (task 2).
3. A failed second page must discard all first-page allocations and counts for that kind (task 3).
4. Switching clusters with identical node names must never show the previous cluster's allocation (task 4).
5. Live status transitions can empty the filtered list while leaving a working clear action (task 5).

---

## File map and execution

Tasks 1 and 2 own model semantics and allocation arithmetic. Task 3 joins them at discovery and the protocol boundary. Tasks 4 and 5 consume that contract in Cluster Info and Explorer. Paths below are repository-relative. Test snippets are assertions within the named tests using the described fixtures. Commit only the named changes after each green run, using hunk staging for shared edits and checking the index for unrelated work. Keep signing enabled.

### Task 1 — Shared workload categories and query

**Files**

- Create `crates/model/src/workload.rs`
- Modify `crates/model/src/lib.rs`, `crates/model/src/rows.rs`
- Test in `crates/model/tests/rows.rs`

**Interfaces**

Consume Resource and existing rows(&State, &Query). Export workload_status(&Resource) -> Option<WorkloadStatus> and Query.workload_status: Option<WorkloadStatus> with default None. Serialize as workloadStatus and camelCase enum values.

- [ ] Write the failing test. workload_query_matches_snapshot uses snapshot() and reduce() per built-in fixture with name api in payments. For each expected category assert the following, then repeat with search xyz and expect no rows.

```rust
assert_eq!(workload_status(&object), Some(expected));
let q = Query { workload_status: Some(expected), search: "api".into(), namespace: Some("payments".into()), ..Default::default() };
assert_eq!(rows(&state, &q).len(), 1);
assert_eq!(workload_status(&json!({"apiVersion":"other.io/v1","kind":"Pod"})), None);
```

- [ ] Run `cargo test -p kubecmdr-model --test rows`. Expect failure from missing classifier and query field.
- [ ] Define Running, Succeeded, Failed, Pending, Error, NotReady, Ready, Suspended, Scheduled, Terminating and Unknown in workload.rs. Match core Pod, apps controllers and batch jobs only. Apply the spec's precedence, including deletion before terminal states, terminal pods before waiting reasons, CrashLoopBackOff, ErrImagePull and ImagePullBackOff before phase, and missing readiness evidence as Unknown. Test each category including unready Running, zero desired, failed and complete Jobs, suspended CronJobs and missing DaemonSet desired count.
- [ ] Filter in rows.rs before sorting. Preserve detailed health.status and retain all objects in State so clearing the filter and live upserts work. Test an upsert from Pending to Running removes the match and a namespace mismatch yields none.
- [ ] Repeat `cargo test -p kubecmdr-model --test rows`. Expect all selected tests to pass.
- [ ] Commit this task only. Use these commands only for files containing solely task changes.

```bash
git add -- crates/model/src/workload.rs crates/model/src/lib.rs crates/model/src/rows.rs crates/model/tests/rows.rs
git commit -m "Share workload status across summaries and explorer queries" -- crates/model/src/workload.rs crates/model/src/lib.rs crates/model/src/rows.rs crates/model/tests/rows.rs
```

### Task 2 — Effective resource accounting

**Files**

- Create `crates/cluster/src/allocation.rs`
- Modify `crates/cluster/src/lib.rs`, `crates/cluster/src/info.rs`, `crates/core/src/protocol.rs`
- Test in `crates/cluster/src/allocation.rs`

**Interfaces**

Expose existing info::quantity(&Value) -> Option<f64> as pub(crate). Expose allocation::add_pod(&mut BTreeMap<String, NodeAllocation>, &Value). Export NodeAllocation { cpu, memory: Allocation } in core. Allocation has requested and limit as Option<f64>, missing_limits: u32 and invalid_limit: bool, camelCase over the wire. Default to Some(0), None, 0, false.

- [ ] Write the failing test. effective_peak_and_coverage builds a pod on n with 250m restartable init then 1 CPU init, 500m app, 50m overhead and 512Mi app memory. Only the app has a 2 CPU limit. Repeat with a pod CPU limit of 3.

```rust
add_pod(&mut nodes, &pod);
assert_eq!(nodes["n"].cpu.requested, Some(1.3));
assert_eq!(nodes["n"].memory.requested, Some(0.5));
assert_eq!(nodes["n"].cpu.missing_limits, 1);
assert_eq!(nodes["n"].cpu.limit, Some(2.05));
pod["spec"]["resources"]["limits"]["cpu"] = json!("3");
nodes.clear();
add_pod(&mut nodes, &pod);
assert_eq!(nodes["n"].cpu.missing_limits, 0);
assert_eq!(nodes["n"].cpu.limit, Some(3.05));
```

- [ ] Run `cargo test -p kubecmdr-cluster allocation`. Expect failure from unresolved allocation types in the new module registered for the test.
- [ ] Add the protocol structs and parser extraction. Keep the node and metrics parsing paths unchanged. Compute each dimension independently. For each init stage compare the accumulated restartable prefix plus that stage against the peak, then retain restartable stages in the prefix. Compare peak with prefix plus regular sum, apply resource-specific pod overrides, then overhead to requests and nonzero limits. Convert bytes to GiB once.
- [ ] Skip unassigned and terminal pods. Include deleting nonterminal pods. Count incomplete coverage once per pod per dimension across all containers unless overridden. Preserve configured subtotals. Test two partially covered pods give missing_limits 2, entirely absent limits give None, and malformed CPU poisons only the affected value. Never let a later valid pod reset invalid totals.
- [ ] Repeat `cargo test -p kubecmdr-cluster allocation`. Expect all selected tests to pass.
- [ ] Commit this task only. Use these commands only for files containing solely task changes.

```bash
git add -- crates/cluster/src/allocation.rs crates/cluster/src/lib.rs crates/cluster/src/info.rs crates/core/src/protocol.rs
git commit -m "Aggregate effective pod requests and configured limits by node" -- crates/cluster/src/allocation.rs crates/cluster/src/lib.rs crates/cluster/src/info.rs crates/core/src/protocol.rs
```

### Task 3 — Bounded workload reads and routing

**Files**

- Create `crates/cluster/src/workloads.rs`
- Modify `crates/cluster/src/lib.rs`, `crates/cluster/src/watch.rs`, `crates/core/src/protocol.rs`, `crates/engine/src/streams.rs`
- Test in `crates/cluster/tests/watch.rs`, `crates/engine/tests/explorer.rs`

**Interfaces**

Consume tasks 1–2 and Cluster::kinds(). Add Subscription::Workloads { view: ClusterView }, Cluster::workloads(&self, generation: u64, cancel: CancellationToken) -> Feed and Payload::Workloads { charts: Vec<WorkloadChart>, allocations: Option<BTreeMap<String, NodeAllocation>> }. WorkloadChart carries kind: String (singular), resource: Option<ResourceId>, counts: BTreeMap<WorkloadStatus,u32> and error: Option<String>. Use serde Serialize and Deserialize on nested structs with camelCase fields. Derive Ord for status.

- [ ] Write the failing test. workloads_discard_failed_pages uses the watch mock API with typeless pods, second-page 403, a successful empty Jobs list and an unrelated custom Pod. Serialize the first payload as body.

```rust
assert_eq!(body["type"], "workloads");
assert_eq!(body["charts"].as_array().unwrap().len(), 7);
assert_eq!(body["charts"][0]["error"], "forbidden");
assert_eq!(body["charts"][0]["counts"], json!({}));
assert!(body["allocations"].is_null());
assert!(body["charts"][5]["error"].is_null());
```

- [ ] Run `cargo test -p kubecmdr-cluster -p kubecmdr-engine workloads`. Expect failure from unknown subscription or missing method.
- [ ] Resolve namespaced core pods, apps deployments/daemonsets/statefulsets/replicasets and batch jobs/cronjobs in that order. Match plural, group and kind exactly. Reuse watch::with_type via pub(crate) and Read::List(kind, None, cursor). Bound each list to 128 pages, 64,000 unique UIDs, 16,384-byte cursors and 10 seconds. Reject repeated cursors, duplicate UIDs and malformed pages. Fold page items immediately using tasks 1–2. Discard local accumulators on failure. Use stable unavailable codes for missing kinds.
- [ ] Use buffered(4) over ordered futures inside snapshot_feed. Route both Engine match arms through existing session ownership and cancellation. Verify two successful Pod pages produce one combined count and allocation with no extra list or raw objects. Test repeated cursor, denied non-Pod kind, timeouts, wrong session, cancellation and exactly one payload followed by End.
- [ ] Repeat `cargo test -p kubecmdr-cluster -p kubecmdr-engine workloads`. Expect all selected tests to pass.
- [ ] Commit this task only. Use these commands only for files containing solely task changes.

```bash
git add -- crates/cluster/src/workloads.rs crates/cluster/src/lib.rs crates/cluster/src/watch.rs crates/core/src/protocol.rs crates/engine/src/streams.rs crates/cluster/tests/watch.rs crates/engine/tests/explorer.rs
git commit -m "Stream independent workload summaries through the cluster engine" -- crates/cluster/src/workloads.rs crates/cluster/src/lib.rs crates/cluster/src/watch.rs crates/core/src/protocol.rs crates/engine/src/streams.rs crates/cluster/tests/watch.rs crates/engine/tests/explorer.rs
```

### Task 4 — Workload refresh and node bars

**Files**

- Create `src/useWorkloads.ts`, `src/NodeAllocation.tsx`
- Modify `src/host.ts`, `src/stream.ts`, `src/fixtureHost.test-support.ts`, `src/ClusterInfo.tsx`, `src/app.css`
- Test in `src/ClusterInfo.test.tsx`, `src/stream.test.ts`, `src/desktop.test.ts`

**Interfaces**

Mirror task 3 as WorkloadSnapshot with type workloads, charts and allocations keyed by node. Use Partial<Record<WorkloadStatus, number>> for counts. Extend Subscription and Frame. Export useWorkloads(host: Host, connection: string): {data?: WorkloadSnapshot, error?: string, refresh: () => void} and NodeAllocation({usage, capacity, allocation}: {usage: number | null, capacity: number | null, allocation?: Allocation}): ReactElement. Use nullable number fields requested and limit, numeric missingLimits and boolean invalidLimit. Use string | null for resource and error, and null for unavailable allocations.

- [ ] Write the failing test. node_bar_keeps_overcommit renders usage 5.6, capacity 8, requested 6 and limit 10. In the same render add a partial example with two missing pods.

```tsx
expect(screen.getByText(/125%/)).toBeVisible();
expect(screen.getByText(/2 pods missing some or all limits/)).toBeVisible();
expect(screen.getByText(/partial/i)).toBeVisible();
```

- [ ] Run `npm test -- --run ClusterInfo stream desktop`. Expect failure from missing component or snapshot type.
- [ ] Recognize workloads as a one-shot snapshot in stream.ts and respond in fixtureHost. Test web framing, mismatched generation and desktop forwarding. Use payloads with AbortController, a connection key and monotonically increasing generation. Trigger immediately, every 30,000 ms and on Refresh. Supersede pending reads, cancel on unmount and ignore late data. Test fake timers, reconnection with identical node names and a slow workload feed alongside visible GKE and node results.
- [ ] Pass allocations to Dashboard. Default a missing node to zero only on successful pod reads. Render usage / allocatable, Req and Lim with existing amount formatting, a shared legend and accessible text. Clamp positions, offset coincident ticks, show over-capacity percentages, No limit or partial counts as specified. Test missing usage, stale timestamps, zero capacity, invalid limit and denied Pod access. Keep numbers visible without hover.
- [ ] Repeat `npm test -- --run ClusterInfo stream desktop`. Expect all selected tests to pass.
- [ ] Commit this task only. Use these commands only for files containing solely task changes.

```bash
git add -- src/useWorkloads.ts src/NodeAllocation.tsx src/host.ts src/stream.ts src/fixtureHost.test-support.ts src/ClusterInfo.tsx src/app.css src/ClusterInfo.test.tsx src/stream.test.ts src/desktop.test.ts
git commit -m "Render node allocations from refreshable workload snapshots" -- src/useWorkloads.ts src/NodeAllocation.tsx src/host.ts src/stream.ts src/fixtureHost.test-support.ts src/ClusterInfo.tsx src/app.css src/ClusterInfo.test.tsx src/stream.test.ts src/desktop.test.ts
```

### Task 5 — Accessible donuts and filtered navigation

**Files**

- Create `src/Workloads.tsx`
- Modify `src/ClusterInfo.tsx`, `src/Explorer.tsx`, `src/host.ts`, `src/fixtureHost.test-support.ts`, `src/app.css`
- Test in `src/ClusterInfo.test.tsx`, `src/Namespaces.test.tsx`

**Interfaces**

Consume task 4 data and task 1 query via ModelInput.query.workloadStatus?: WorkloadStatus. Pass onSelect(resource: string, status: WorkloadStatus): void from Explorer through ClusterInfo to Workloads({data, error, onSelect}: ReturnType<typeof useWorkloads> & {onSelect: (resource: string, status: WorkloadStatus) => void}): ReactElement, spreading the hook result.

- [ ] Write the failing test. failed_pods_open_filtered_table starts on Info after a namespace selection with two failed pods. Focus the legend, activate it, then simulate both pods recovering.

```tsx
screen.getByRole("button", {name: "Pods, Failed, 2"}).focus();
await user.keyboard("{Enter}");
expect(await screen.findByRole("button", {name: "Clear Failed filter"})).toBeVisible();
expect(host.evaluate).toHaveBeenCalledWith(expect.objectContaining({query: expect.objectContaining({namespace: null, search: "", workloadStatus: "failed"})}));
```

- [ ] Run `npm test -- --run ClusterInfo Namespaces`. Expect failure from missing status button.
- [ ] Insert Workloads between graphs and Nodes even if nodes fail. Use seven responsive SVG rings with pathLength 100, cumulative offsets and center totals. Use the approved colors and labels. Map arcs and legend buttons to identical handlers. Test zero, unavailable, loading, tiny slices, forbidden errors and selecting by discovered ID despite a same-name custom resource.
- [ ] Store the optional category in Explorer. Enter via choose with all namespaces and a fresh table. Thread status through the memoized Table query into useRows. Preserve through details, refresh, sorting and namespace changes. Clear on explicit removal, Info, cluster or kind change. Test name intersection, recovery to empty results, clearing and restoring rows, with fixtureHost reflecting the query.
- [ ] Repeat `npm test -- --run ClusterInfo Namespaces`. Expect all selected tests to pass.
- [ ] Run cargo test --workspace --locked, npm run typecheck, npm test -- --run, npm run build:web and npm run build:desktop. Expect all green. Check desktop and web at 390 and 1280 px with fixtures, verifying wrapping, scrollable node columns, keyboard access, identical selection results and unchanged GKE fallback. Record failures separately from unavailable infrastructure.
- [ ] Commit this task only. Use these commands only for files containing solely task changes.

```bash
git add -- src/Workloads.tsx src/ClusterInfo.tsx src/Explorer.tsx src/host.ts src/fixtureHost.test-support.ts src/app.css src/ClusterInfo.test.tsx src/Namespaces.test.tsx
git commit -m "Open workload status selections in the filtered explorer" -- src/Workloads.tsx src/ClusterInfo.tsx src/Explorer.tsx src/host.ts src/fixtureHost.test-support.ts src/app.css src/ClusterInfo.test.tsx src/Namespaces.test.tsx
```
