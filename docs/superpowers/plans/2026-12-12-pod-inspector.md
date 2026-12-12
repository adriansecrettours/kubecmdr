# Pod Inspector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Diagnose a failing Pod in nine tabs, from watched health to previous logs.

**Architecture:** Keep the existing Details shell and route core Pods to a dedicated React inspector. Derive fields from the fetched object, retain existing tab services and extend the typed log subscription end to end.

**Tech Stack:** React 19, TypeScript, CSS, Vitest, Testing Library, Rust, serde, Tokio.

**Spec:** [Approved Pod inspector design](../specs/2026-12-12-pod-inspector-design.md)

## Integration with main

The release branch already includes Pod Files and live YAML editing. Keep Files between Logs and YAML, preserve the access prompt and reuse the YAML viewer for both Pod and generic details. The nine planned tabs and the existing Files tab are available together. The original task commits were deferred to avoid mixing unrelated changes. The isolated PR contains the combined implementation.

## Global Constraints

- Shared desktop and web explorer, core Pods only. Preserve the Pod list, other inspectors, resizing, Close and Escape.
- Overview, Containers, Networking, Storage, Scheduling, Events, Metrics, Logs, YAML in that order. No edits or referenced resource fetches.
- Render text safely. Keep false and zero. Mask literal environment values individually. Secret references only. Existing YAML and logs may contain sensitive text.
- On-demand events, metrics and logs. Preserve identity checks, limits and cleanup. No new permissions or providers.
- The checkout has unrelated changes, including in target files. Record the baseline first. For each commit below stage only task hunks, inspect the staged diff and commit only isolated task changes. Defer commits where pre-existing edits cannot be separated safely.

## Review Focus

- Same name with a new UID while a refresh is outstanding must never show the old response.
- Out-of-order status arrays and successfully completed init containers must select the correct failing container.
- A refreshed literal must never inherit an earlier reveal.
- Unknown volume sources and unmounted volumes must remain inspectable without exposing projected credentials.
- Switching log modes during follow must discard late chunks and never fall back to current output.

---

### Task 1. Previous log transport

**Files** — Modify `src/host.ts`, `crates/core/src/protocol.rs`, `crates/engine/src/streams.rs`, `crates/cluster/src/logs.rs`, `crates/cluster/src/policy.rs`. Test in `crates/engine/tests/explorer.rs`.

**Interfaces** — Consume existing ObjectRef. Produce `podLogs.previous?: boolean`, `Subscription::PodLogs.previous: bool` with serde default and `Cluster::logs(&self, object: &ObjectRef, container: &str, follow: bool, previous: bool, cancel: CancellationToken) -> KResult<Feed>` (async).

- [x] Extend the existing log test helper with previous false. Add `previous_logs_are_scoped` using the existing server trace and `assert!(trace.iter().any(|line| line.contains("/log?container=worker&tailLines=200&follow=false&previous=true ")))`. Test omitted previous deserializes false, both flags true fail before network access, and replacement UID during setup returns an error.
- [x] Run `cargo test --locked -p kubecmdr-engine --test explorer` and confirm the missing field failure.
- [x] Thread the flag through the listed files. Append a final bool to Read::Logs. Reject simultaneous follow and previous in path construction, append previous only when true, preserve current query order, both UID checks and container validation.
- [x] Repeat the explorer command and run `npm run typecheck`. Expect both green including unchanged current log URLs.
- [x] Commit as `Support bounded previous Pod logs`.

### Task 2. Inspector shell and snapshot lifecycle

**Files** — Modify `src/Details.tsx`, create `src/PodInspector.tsx`, `src/PodInspector.css`, `src/PodInspector.test.tsx`. Reuse ResizeHandle and fixtureHost.

**Interfaces** — Export the existing Details props as `DetailsProps`. Produce `PodInspector(props: DetailsProps): React.JSX.Element` and `type PodTab` from the nine ordered labels. Move Events to `src/ResourceEvents.tsx` and Logs including tail to `src/PodLogs.tsx` with existing props. Re-export tail from Details for Explorer tests. Import the extracted views directly in PodInspector.

- [x] In `resets on replacement` render Details with a deferred host, refresh and rerender with another UID, resolve old data last and assert `expect(screen.queryByText("old-owner")).toBeNull()` using a unique old annotation in the delayed request and the Overview tab. In `preserves split and selection` assert `expect(screen.getByRole("button",{name:"YAML"})).toHaveAttribute("aria-pressed","true")` after refresh and Restore. Verify stale warning, retry, Escape, header row updates and unchanged non-Pod tabs.
- [x] Run `npm test -- --run src/PodInspector.test.tsx`. Expect missing Refresh and Expand.
- [x] Branch before mounting generic details hooks. Key by connection, resource, generation, namespace and UID. Keep only one details fetch per open or manual refresh, with a request sequence and unmount guard. Timestamp success, retain stale state on error, keep Events and Metrics accessible independently.
- [x] Build the persistent header and nine keyboard-accessible buttons. Keep existing Overview and service views working during the split. Override the inline resized height only while expanded, hide the handle then, and restore the same element. Use scoped responsive styles for scrolling tabs and stacking fields.
- [x] Repeat the focused command plus `npm test -- --run src/Explorer.test.tsx src/Namespaces.test.tsx`. Expect all green.
- [x] Commit as `Add resizable tabbed Pod inspector and snapshot refresh`.

### Task 3. Pod model and failure overview

**Files** — Create `src/podDetails.ts`, `src/podDetails.test.ts`, `src/PodOverview.tsx`. Modify `src/PodInspector.tsx`, `src/PodInspector.test.tsx` and `src/PodInspector.css`.

**Interfaces** — Export Fields from `src/PodOverview.tsx`, OpenPodTab from `src/PodInspector.tsx` and model types from `src/podDetails.ts`. Produce `podContainers(pod: Resource): PodContainer[]` with `{group: "app" | "init" | "ephemeral", name: string, spec: Resource, status?: Resource, failing: boolean}`, `Fields({rows}: {rows: [string, unknown][]})` and `PodOverview({pod,open}: {pod: Resource, open: OpenPodTab})`. Define `type OpenPodTab = (tab: PodTab, name?: string, previous?: boolean) => void`.

- [x] Test `matches status within each group` with reversed status order, completed init, restartable init, ephemeral and missing statuses. Assert `expect(podContainers(pod).filter(c=>c.failing).map(c=>c.name)).toEqual(["api"])`. Test `distinguishes last exit` with CrashLoopBackOff, OOMKilled and 137. Assert `expect(screen.getByText(/OOMKilled/)).toBeVisible()` and unscheduled Pod link selects Events. Cover multiple failing names and a healthy restarted container.
- [x] Run `npm test -- --run src/podDetails.test.ts src/PodInspector.test.tsx`. Expect missing model failure.
- [x] Pair declared names with the matching status group. Prefer current waiting errors, unsuccessful termination and running unready app or sidecar states. Exclude normal initialization, missing status and successful completion from failure claims. Keep previous termination separate.
- [x] Render all Overview fields in spec item 1 using Fields, existing Metadata and condition formatting. Use PodScheduled false for scheduling diagnostics. Store navigation target in the inspector and clear invalid names on refresh. Format structured values as escaped text, wrap long content, skip absent values only.
- [x] Repeat focused tests and run `npm test -- --run src/Metadata.test.tsx`. Expect all green.
- [x] Commit as `Explain Pod failures and expose Pod configuration`.

### Task 4. Container inspection

**Files** — Create `src/PodContainers.tsx`, `src/PodContainers.test.tsx`. Modify `src/PodInspector.tsx`, `src/PodInspector.css`.

**Interfaces** — Consume task 3 types. Produce `PodContainers({items,expanded,toggle,open}: {items: PodContainer[], expanded: Set<string>, toggle: (name:string)=>void, open: OpenPodTab})`.

- [x] Test `opens failing api and routes previous logs` with successful init, sidecar and api. Assert `expect(open).toHaveBeenCalledWith("Logs","api",true)`. Test `masks refreshed literals` by revealing one of two values then replacing the snapshot. Assert `expect(screen.queryByText("replacement-value")).toBeNull()` and `expect(screen.getByText(/checkout-db/)).toBeVisible()`. Check threshold zero, false security flags, target name and absent status.
- [x] Run `npm test -- --run src/PodContainers.test.tsx`. Expect missing component.
- [x] Build grouped disclosure rows covering every field in spec item 2. Use explicit env and envFrom rendering, never dump the whole container. Reset reveal state on snapshot replacement. Keep expansion in the inspector by valid names, opening the linked, first failing or first app container in that order. Route current logs, previous logs and Metrics by name.
- [x] Repeat focused tests together with PodInspector tests. Expect green and no referenced object requests.
- [x] Commit as `Inspect application, init and ephemeral containers`.

### Task 5. Networking, storage and scheduling

**Files** — Create `src/PodConfiguration.tsx`, `src/PodConfiguration.test.tsx`. Modify `src/PodInspector.tsx`.

**Interfaces** — Produce `PodConfiguration({pod,tab}: {pod: Resource, tab: "Networking" | "Storage" | "Scheduling"})` using Fields and podContainers.

- [x] Test `shows dual stack and host bindings` with `expect(screen.getByText(/fd00::18/)).toBeVisible()`. Test `joins volumes by name` with shared mounts, devices, projected references and unmounted unknown sources. Assert `expect(screen.getByText(/futureDriver/)).toBeVisible()` and `expect(screen.queryByText("token-content")).toBeNull()` for an unexpected token field in a projected source. Test `separates hard and soft placement` with both required and preferred affinity plus zero toleration seconds.
- [x] Run `npm test -- --run src/PodConfiguration.test.tsx`. Expect missing component.
- [x] Implement spec items 3–5. Prefer plural IP arrays with singular fallback. Index consumers by volume name across all groups. Allowlist projected reference fields, display unfamiliar source structures with sensitive values withheld, and show empty states. Label affinity directions, strengths and scheduling constraints explicitly.
- [x] Repeat focused tests plus PodInspector tests. Expect green.
- [x] Commit as `Expose Pod network, storage and scheduling details`.

### Task 6. Link live views and verify integration

**Files** — Modify `src/ResourceEvents.tsx`, `src/PodLogs.tsx`, `src/PodInspector.tsx`, `src/PodMetrics.tsx`, `src/PodInspector.css`, `src/fixtureHost.test-support.ts`, `src/PodInspector.test.tsx`, `src/PodMetrics.test.tsx`, `docs/guides/acceptance.md`.

**Interfaces** — Keep Events host and object props, add `pod?: boolean` for enriched presentation. Extend Logs with `initialContainer?: string` and `initialPrevious?: boolean`, PodMetrics with `highlight?: string`.

- [x] Test `switching to Previous aborts follow` by emitting a late chunk. Assert `expect(screen.queryByText("late-current")).toBeNull()` and `expect(req).toMatchObject({container:"api",previous:true,follow:false})`. Check no fallback on failure, Follow disabled, bounded output and disposal on tab change. Test `filters and orders events` with wrong UID and missing timestamps. Test `highlights linked metrics` with `expect(row).toHaveAttribute("aria-current","true")` and absent samples. Verify no service reads before selection and complete YAML rendered as text.
- [x] Run `npm test -- --run src/PodInspector.test.tsx src/PodMetrics.test.tsx`. Expect missing previous mode and metric highlight.
- [x] Route task 3 targets to the moved components. Remount stream on container or mode change, preserve abort guards, keep current mode wire shape and request previous once with follow false. Sort Pod events by latest available timestamp descending, unknown last, using both Kubernetes event shapes. Mark matching metric row without relabeling graphs. Retain existing YAML rendering and warnings.
- [x] Repeat focused tests. Expect green.
- [x] Run `npm test -- --run`, `npm run typecheck`, `cargo test --locked -p kubecmdr-core -p kubecmdr-cluster -p kubecmdr-engine`, `npm run build:desktop` and `npm run build:web`. Require zero unexpected failures.
- [x] Record the fixture walkthrough in the acceptance guide. Check all nine tabs at 390px and 1280px, long annotations, keyboard focus, Expand and Restore after resizing, previous log errors, unavailable metrics, denied events, replacement Pod and a non-Pod inspector. Record actual results and any unavailable environments.
- [x] Commit as `Connect Pod diagnostics to events, metrics and previous logs`.
