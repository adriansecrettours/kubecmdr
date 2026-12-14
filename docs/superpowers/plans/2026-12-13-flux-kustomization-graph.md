# FluxCD Kustomization Relationship Graph Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trace a Kustomization’s applied objects, controller descendants and immediate external dependencies to an unhealthy resource and its existing Details panel.

**Architecture:** A dedicated Rust snapshot subscription resolves one validated root and returns compact typed nodes, links and issues. React keeps the Flux tree mounted while a lazy React Flow view uses an ELK worker for layout. Desktop IPC and hosted NDJSON share the contract and fixture.

**Tech Stack:** Rust, Tokio, serde, React, TypeScript, @xyflow/react, elkjs, Vite, Vitest.

**Spec:** [Approved graph design](../specs/2026-12-13-flux-kustomization-graph-design.md)

## Global Constraints

- Read-only. No graph mutations, Secret reads, raw manifest payloads, remote cluster traversal, nested Flux inventories, upstream sources, dependsOn chains or cluster-wide reverse lookups.
- Scope all identities by connection and UID. Resolve named references by exact group, kind, namespace and name. Stop at one external hop.
- Preserve independent health and Unknown. Refresh every 30 seconds while open. Keep both production content security policies intact.

## Review Focus

- A rollout changes ConfigMap names while an older Pod crashes. Keep both dependency paths accurate (1).
- A selector with multiple labels matches only partially or in another namespace. Never draw that edge (3).
- A target first seen as external is also applied. Render one node with applied precedence (3).
- A same-name root is recreated while a previous request completes. Never reopen or retarget by name (5).
- A health-only refresh while viewing logs must preserve the viewport and open Pod (6–7).

---

## File map and execution order

Tasks 1–3 build the Rust projection, inventory reader and traversal. Task 4 exposes the tested snapshot to both hosts. Tasks 5–7 own the request lifecycle, layout and navigation respectively. Use the exact paths in each task. Keep the existing tree projection in `src/fluxGraph.ts` intact.

### Task 1 — Extract relationship evidence

**Files:** Create `crates/cluster/src/flux/relations.rs` with unit tests. Modify `crates/cluster/src/flux.rs` and `crates/cluster/src/flux/branch.rs`.

**Interfaces:** Consume discovered `Kind` and typed JSON. Expose `facts(kind: &Kind, object: &Value) -> Facts` and `distinct_reads(child: &Facts, parent: Option<&Facts>) -> BTreeSet<Target>`. `Target` holds group, kind, namespace, name as strings. `Facts` holds optional controller UID, labels, selector, backend and read target sets.

- [x] Add failing `flux_graph_facts` coverage. Use a crashing old Pod and its ReplicaSet. Cover duplicate default/rule Ingress backends, env, envFrom, regular and init containers, direct and projected ConfigMaps, PVC volumes, CronJob job templates, bare Pods and same-kind custom API groups.

```rust
assert_eq!(names(&old_rs, Some(&deploy)), ["config-v1"]);
assert!(names(&pod, Some(&old_rs)).is_empty());
assert_eq!(names(&deploy, None), ["config-v2", "data"]);
```

- [x] Run `cargo test -p kubecmdr-cluster flux_graph_facts`. Confirm failure on the missing graph behavior or API.
- [x] Extract only supported group/kind paths and nonempty names in the origin namespace. Compare raw immediate-parent targets before suppression. Keep labels and selectors internal. Share `branch_node`, `child_kind` and discovery helpers with sibling modules via `pub(super)`.
- [x] Repeat the command above. Require the named tests to run and all checks to pass.

### Task 2 — Read a validated inventory

**Files:** Modify `crates/core/src/protocol.rs`, `crates/cluster/src/flux.rs`, `crates/cluster/src/flux/branch.rs`. Create `crates/cluster/src/flux/graph.rs`. Test in `crates/cluster/tests/watch.rs`.

**Interfaces:** Consume task 1 and `Cluster::selected/get`. Produce `Cluster::flux_graph_snapshot(&self, object: &ObjectRef) -> KResult<FluxGraphSnapshot>` and internal `GraphObject { node: FluxNode, facts: Facts }`. Define `FluxGraphSnapshot { root: FluxNode, nodes: Vec<GraphNode>, edges: Vec<GraphEdge>, issues: Vec<FluxIssue>, truncated: bool }`. `GraphNode { node: FluxNode, scope: GraphScope }` uses Applied, Descendant or External. `GraphEdge { from: String, to: String, relation: GraphRelation }` uses Owner, RoutesTo, Selects or Reads. Derive camelCase serde like FluxSnapshot.

- [x] Add failing `flux_graph_inventory` coverage. Use the watch mock server. Assert isolated and cluster-scoped objects survive, Secret omission is explicit, missing inventory differs from empty, remote roots do no inventory reads, invalid kind and replaced UID fail, and denied or malformed entries preserve successful siblings.

```rust
assert_eq!(snapshot.root.row.status, "Ready");
assert_eq!(secret_reads, 0);
assert_eq!(nested_reads, 0);
assert!(!wire.contains("private-value"));
```

- [x] Run `cargo test -p kubecmdr-cluster --test watch flux_graph_inventory`. Confirm failure on the missing graph behavior or API.
- [x] Split validated inventory lookup from projection so tree and graph share parsing and read policy. Verify exact Flux Kustomization group, kind, namespace and UID. Retain projected facts only. Map issues to origin UID, label and bounded reason. Keep root separate even for self-inventory. Deduplicate named reads and keep nested Flux objects as leaves.
- [x] Repeat the command above. Require the named tests to run and all checks to pass.

### Task 3 — Resolve bounded ownership and references

**Files:** Modify `crates/cluster/src/flux/graph.rs` and `crates/cluster/src/flux.rs`. Create `crates/cluster/src/flux/graph/resolve.rs`. Test in `crates/cluster/tests/watch.rs`.

**Interfaces:** Consume tasks 1–2. Add `Resolution::expand(&mut self, cluster: &Cluster, deadline: Instant)` and `Resolution::finish(self) -> FluxGraphSnapshot`. Resolution owns the root, UID index, named read cache, paginated list cache, budgets and issues for one request.

- [x] Add failing `flux_graph_expand` coverage. Include partial and cross-namespace matches, empty selectors, shared targets, overlapping direct/descendant membership, old controller UIDs, cycles, nested leaves, shared failures, repeated cursors, deadline, cancellation and truncation. Assert unique edges and an issue per affected origin.

```rust
assert_eq!(selected_uids, ["bad", "good"]);
assert_eq!(pod_list_starts, 1);
assert_eq!(scope_of_shared, GraphScope::Applied);
assert_eq!(external_child_reads, 0);
```

- [x] Run `cargo test -p kubecmdr-cluster --test watch flux_graph`. Confirm failure on the missing graph behavior or API.
- [x] Walk controller descendants breadth-first with visited UIDs using the existing child_kind mapping. Index controller UIDs and Pod labels per namespace. Match every selector key/value on the same Pod. Collect named dependencies from the managed set only. Link already loaded controller pairs, then classify applied before descendant before external. Deduplicate directed triples and sort deterministically.
- [x] Use one 20-second deadline starting before root lookup, four concurrent reads, 64,000 scanned items including malformed results, existing 128-page cursor checks and a proposed 128,000 unique-edge ceiling. Share each kind/namespace list across controllers and selectors. Stop excess work, retain completed results and label limits as partial with truncated=true. Test with reduced injectable budgets and a paused clock.
- [x] Repeat the command above. Require the named tests to run and all checks to pass.

### Task 4 — Connect the engine and both transports

**Files:** Modify `crates/core/src/protocol.rs`, `crates/cluster/src/flux/graph.rs`, `crates/engine/src/streams.rs`, `src/host.ts`, `src/stream.ts`, `src/fixtureHost.test-support.ts`. Test in `crates/engine/tests/explorer.rs`, `src/desktop.test.ts`, `src/hosted.test.ts`, `src/stream.test.ts`.

**Interfaces:** Consume task 2 snapshot and task 3 traversal. Produce `Subscription::FluxGraph { object: ObjectRef }`, `Payload::FluxGraph { snapshot: FluxGraphSnapshot }`, `Cluster::flux_graph(&self, object: ObjectRef, cancel: CancellationToken) -> Feed`. Mirror as `type: "fluxGraph"` with the same fields in TypeScript. Export `graphRequest`, `graphFrame` and `graphSnapshot: FluxGraphSnapshot` from fixture support.

- [x] Add failing `flux_graph_transport (Rust) and graph transport (Vitest)` coverage. Adapt the existing Flux IPC and hosted tests with one fixture containing a Ready root, Ingress, Service, Deployment, ReplicaSet, Ready and crashing Pods, and one external ConfigMap. Assert both ownership paths, both selector edges, route and read edges. Reject wrong payloads, duplicate snapshots and missing end. In Rust assert foreign sessions fail before any reads and cancellation stops pending reads.

```ts
expect(request).toEqual(graphRequest);
expect(frames).toEqual([graphFrame, end]);
expect(graphSnapshot.nodes).toHaveLength(7);
```

- [x] Run `cargo test -p kubecmdr-engine --test explorer flux_graph && npm test -- --run src/desktop.test.ts src/hosted.test.ts src/stream.test.ts && npm run typecheck`. Confirm failure on the missing graph behavior or API.
- [x] Use object.view for owner-scoped connection lookup and generation, matching PodHistory. Wrap the reader with snapshot_feed. Add fluxGraph to the single-snapshot guard in stream.ts and fixture dispatch. Keep ordinary flux requests unchanged.
- [x] Repeat the command above. Require the named tests to run and all checks to pass.

### Task 5 — Own refresh, cancellation and stale state

**Files:** Create `src/useKustomizationGraph.ts` and `src/useKustomizationGraph.test.tsx`.

**Interfaces:** Consume `payloads(host, request, signal)` and task 4. Export `useKustomizationGraph(host: Host, root: ObjectRef): GraphState` with `snapshot?: FluxGraphSnapshot`, `generation: number`, `loading`, `stale`, `removed` booleans, `error?: string`, `refresh(): void`.

- [x] Add failing `refresh_and_replacement` coverage. Resolve the first read, start a manual refresh while the timer read is pending, replace the same-name root, return notFound on refresh and deliver a delayed old frame. Separately test interrupted streams, manual retry, partial success, stale retained data, connection changes, unmount and a slow request spanning a tick.

```ts
expect(requests).toHaveLength(1);
await vi.advanceTimersByTimeAsync(30000);
expect(requests).toHaveLength(2);
expect(result.current.removed).toBe(true);
expect(result.current.snapshot).toBeUndefined();
```

- [x] Run `npm test -- --run src/useKustomizationGraph.test.tsx`. Confirm failure on the missing graph behavior or API.
- [x] Create a session keyed by host, connection and root UID. Generate a fresh object.view.generation per request. Accept exactly one matching root snapshot followed by end. Skip overlapping timer ticks, abort superseded work and guard late completions. Clear confirmed root loss, stop polling and expose Back. Retain the previous snapshot on transient errors only with a stale warning.
- [x] Repeat the command above. Require the named tests to run and all checks to pass.

### Task 6 — Lay out and explore the graph

**Files:** Modify `package.json` and `package-lock.json`. Create `src/kustomizationLayout.ts`, `src/kustomizationLayout.worker.ts`, `src/GraphCanvas.tsx`, `src/GraphCanvas.css`, `src/kustomizationLayout.test.ts` and `src/GraphCanvas.test.tsx`.

**Interfaces:** Consume task 4 fixture and types. Export `layoutGraph(snapshot: FluxGraphSnapshot, signal: AbortSignal): Promise<Map<string, {x: number; y: number}>>`, `topologyKey(snapshot: FluxGraphSnapshot): string` and `GraphCanvas({snapshot, kinds, onOpen}: {snapshot: FluxGraphSnapshot; kinds: Kind[]; onOpen(node: FluxNode): void}): ReactElement`.

- [x] Add failing `layout_and_filter` coverage. Mock viewport operations and worker replies, including out-of-order results. Verify unique UID placement, isolated nodes, ownership and dashed labeled references, external borders, Unknown, long names, minimap, fit, keyboard activation, dimmed context, match counts, next/previous and clear. Exercise real ELK on a small fixture.

```ts
expect(topologyKey(healthy)).toBe(topologyKey(crashing));
expect(layoutCalls).toBe(1);
expect(fitCalls).toBe(1);
expect(onOpen).toHaveBeenCalledWith(badPod);
```

- [x] Run `npm test -- --run src/kustomizationLayout.test.ts src/GraphCanvas.test.tsx && npm run typecheck`. Confirm failure on the missing graph behavior or API.
- [x] Run `npm install @xyflow/react elkjs`. Bundle a local Vite module worker using ELK layered RIGHT layout with cross-hierarchy edges, fixed card sizes and a labeled compound group for applied resources. Send only IDs, membership, dimensions and links. Terminate on abort, provide retry on worker failure. Cache by sorted UID/scope and directed relation triples. Reuse coordinates on health changes, fit only on first placement or user request.
- [x] Use React Flow with read-only nodes, accessible controls, pan, zoom and minimap. Render kind, name, namespace or cluster scope, StatusBadge and short reason. Label descendant and External nodes, show a legend and separate selector matches from traffic claims. Combine case-insensitive name/namespace substring search with exact kind and status filters. Dim unmatched nodes and links without changing layout. Center the chosen match.
- [x] Repeat the command above. Require the named tests to run and all checks to pass.

### Task 7 — Integrate the graph, Details and return navigation

**Files:** Modify `src/FluxTree.tsx`, `src/FluxTree.css`, `src/useFlux.ts`, `src/FluxTree.test.tsx`, `src/useFlux.test.tsx` and `docs/guides/acceptance.md`. Create `src/KustomizationGraph.tsx` and `src/KustomizationGraph.test.tsx`.

**Interfaces:** Consume tasks 5–6, `fluxObject(node, view)` and existing Details. Export default `KustomizationGraph({host, root, kinds, gke, onBack}: {host: Host; root: ObjectRef; kinds: Kind[]; gke: boolean; onBack(): void}): ReactElement`. Extend `useFlux(host: Host, connection: string, paused = false): FluxController`.

- [x] Add failing `graph_round_trip` coverage. Assert sequentially before entry, after selecting the crashing Pod, after opening Logs and refreshing, and after Back. Cover only exact Kustomization rows, preserved expansion, repeated paths, missing triggers, partial/empty/remote/omitted states, retry, lost selections and connection switches.

```ts
expect(graphReadsBeforeOpen).toBe(0);
expect(opened.uid).toBe("bad");
expect(logPanel).toBeVisible();
expect(backTrigger).toHaveFocus();
expect(tree.scrollTop).toBe(180);
```

- [x] Run `npm test -- --run src/FluxTree.test.tsx src/useFlux.test.tsx src/KustomizationGraph.test.tsx && npm run typecheck`. Confirm failure on the missing graph behavior or API.
- [x] Lazy-load the graph on Graph activation. Keep tree state mounted, hide the tree, pause its requests and resume on Back. Store trigger and scroll per path with list focus fallback. Reset on connection change. Show root identity and health, manual refresh, partial and stale notices, per-origin issues and retry. Distinguish confirmed empty inventory from unavailable data.
- [x] Keep the canvas mounted behind Details. Hold the selected ObjectRef stable through health refreshes. Close on confirmed UID loss, never substitute a replacement. Restore focus without recentering. Document and exercise the release checks below before committing.
- [x] Repeat the command above. Require the named tests to run and all checks to pass.

## Release checks for task 7

- [x] Run `cargo test --locked -p kubecmdr-core -p kubecmdr-cluster -p kubecmdr-engine -p kubecmdr-server`, `npm test -- --run` and `npm run typecheck`. Require passing graph suites and investigate any regression against baseline.
- [ ] Run `npm run build:desktop` and `npm run build:web`. Inspect both dist outputs for lazy graph chunks and a local worker. Verify the worker actually lays out the fixture in the packaged desktop WebView and hosted browser under existing CSP, with no external requests or CSP errors. Use a test-only fixture host for the UI smoke test and real adapter tests from task 4 for transport parity.
- [ ] On both surfaces at desktop width and 375 px, trace Ready checkout → Deployment → ReplicaSet → crashing Pod → Logs. Confirm the Service selects both Pods, the external ConfigMap appears once, controls stay reachable, refresh preserves pan/zoom and Back restores focus. Repeat using keyboard navigation.
- [x] Generate 100 Deployments with one ReplicaSet and eight Pods each. During layout verify Back cancels promptly, then reopen, search, pan, fit and refresh statuses without restarting layout. Separately exceed the edge budget in a synthetic resolver test and confirm a partial warning and usable retry. Record results and any unavailable environment in the execution handoff.

## Implementation record

All seven tasks passed independent review. The final review fixes cover partial Pod lists, recovery of applied inventory membership and verification of missing selections. Cancellation was exercised through the subscription in task 4. The graph deliberately treats nested Flux nodes as leaves even when the shared tree metadata allows expansion.

The isolated PR branch passed 261 Rust tests and 297 frontend tests, TypeScript checks and both production builds. One existing container-image test requires a separate synthetic HTTPS cluster and was skipped.

During development, Chrome and a standalone macOS WKWebView exercised a production-mode fixture at 1200 and 375 px under the respective security policies. WebKit emitted style-src-attr warnings when creating native select controls including the existing Logs selector. All seven links rendered and Logs opened. The 1,000-resource fixture passed cancellation, retry, pan, fit, search and stable refresh checks. Packaged Tauri and live cluster verification remain outstanding.
