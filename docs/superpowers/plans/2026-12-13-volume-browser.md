# Read-only Volume Browser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Inspect a bound filesystem PV or PVC in a separate read-only window without modifying its application.

**Architecture:** Rust owns preflight, consent, watches and a temporary BusyBox Job per connection and claim. Only a verified helper receives fixed exec operations. React shares the Pod Files tree and previews across native and browser windows.

**Tech Stack:** Rust, Tokio, Kubernetes batch/v1, Tauri 2, React, TypeScript, Vitest.

**Spec:** [Approved volume browser design](../specs/2026-12-13-volume-browser-design.md) at 123c7be. Read both documents.

## Global Constraints

- Start execution in a clean isolated checkout containing main (inspected at 912c3ce), the approved spec and this plan. The current feature checkout lacks Pod Files and has unrelated staged and unstaged work. Bring across only these two documents by path. Never reset, stash or merge the dirty checkout. Verify `git status --short`, `git show HEAD:src/PodFiles.tsx` and `npm test -- --run src/PodFiles.test.tsx` before editing. Build web assets with `npm run build:web` before embedded server tests. Record baseline failures.
- Use the connected identity and existing Rust API transports. No application exec, workload mutations, binding changes, forced detach, automatic retries or broader shell/Files consent. Enforce every restriction in Rust.
- One Linux Pod, restartPolicy Never, backoffLimit 0, activeDeadlineSeconds 1800, ttlSecondsAfterFinished 60. UID and GID 65532. Both readOnly flags true.
- Startup 90 seconds, renewal every 10 seconds, watchdog 45 seconds, explicit extensions of 30 minutes. Resource release can lag during outages.
- Limit listing to 5,000 entries or 2 MiB and preview to 1 MiB. No recursive usage scans, downloads, uploads, edits, terminal or execution of file content.
- Commit only task files, inspecting the staged diff first. Keep repository signing enabled.

## Review Focus

1. A watch expires between list and readiness. Deny reads and close the session (T4).
2. A create response is lost after admission. Reconcile one unique name without creating twice or deleting a stranger (T4).
3. An ephemeral volume claim generated for a Pod can look unused. Include it in consumer detection (T1).
4. A stale browser window replays its handoff after reconnect. Reject it before cluster traffic (T6).
5. A late preview arrives after a claim switch. Discard it and clear cached bytes (T7).

---

## File structure and test conventions

Paths below are relative to the repository. Cluster modules own Kubernetes decisions and transport, engine modules own lifecycle, adapters own window identity and React owns presentation. Brace groups enumerate exact filenames. Create new volume modules and tests, editing existing files in place. Use inline Rust unit tests in the named modules unless a test file is listed. Add each new module to its parent, including support/volume.rs from explorer.rs. Use camelCase JSON matching src/host.ts. In test snippets, implement small fixture builders in the named test scope using main's existing fake cluster and host conventions. Assertions describe observable results. For every red run verify the named test ran or failed to compile only at the new interface. Green runs must include those same tests.

### Task 1 — Classify the binding and consumers

**Files:** `crates/cluster/src/{lib.rs,volume.rs,volume/placement.rs}`

**Interfaces:** In placement.rs expose `assess(pv: &Value, pvc: &Value, pods: &[Value], node: Option<&Value>, helper_uid: Option<&str>) -> KResult<Placement>` and `compatible(initial: &Placement, next: &Placement) -> bool`. Placement holds both UIDs, namespace, claim name and `Shared | ExclusiveIdle | SinglePodIdle | SameNode { name: String, consumers: BTreeSet<String> }`.

- [ ] Write `volume_placement` tests in the listed test files or module. Cover both entry points, default Filesystem, missing or replaced claimRef, terminating objects, Block, mixed modes, RWX/ROX, idle to used, multi-node, pending, terminating, completed, unrelated Pods and cordon/NotReady.

```rust
assert_eq!(rwo(&[running("a","n")]).node(), Some("n"));
assert!(!compatible(&rwo(&[running("a","n")]), &rwo(&[running("a","n"),running("b","n")])));
assert!(rwop(&[ephemeral_consumer()]).is_err());
```

- [ ] Run `cargo test --locked -p kubecmdr-cluster volume_placement`. Expect a missing interface or failed assertion.
- [ ] Implement the interfaces above. Reject ambiguous bindings and unsupported modes. Match claimRef UID/name/namespace and volumeName. Count namespace PVC references and generated ephemeral claim names. Ignore completed Pods and only the verified helper UID. Reject uncertain active exclusive placements. Compare the entire exclusive placement including original UIDs. Shared sessions still require unchanged binding.
- [ ] Repeat `cargo test --locked -p kubecmdr-cluster volume_placement`. Expect all named tests to pass with no empty test selections.
- [ ] Stage the listed files and commit with `git commit -m "Classify the binding and consumers"`.

### Task 2 — Build and verify a constrained Job

**Files:** `crates/cluster/src/{volume.rs,volume/job.rs}`

**Interfaces:** In job.rs define `HelperImage::parse(raw: &str) -> KResult<HelperImage>`, `manifest(p: &Placement, image: &HelperImage, name: &str, nonce: &str) -> Value` and `verify(job: &Value, pod: &Value, expected: &Value) -> KResult<HelperTarget>`. HelperTarget privately carries namespace, Job/Pod names and UIDs, container and restart identity.

- [ ] Write `volume_job` tests in the listed test files or module. Snapshot both readOnly fields, security settings, owner UID, scheduler affinity, extra mounts, injected env, replacement Pod, token projection, invalid digest and registry with port.

```rust
assert_eq!(j["spec"]["activeDeadlineSeconds"],1800);
assert_eq!(j["spec"]["ttlSecondsAfterFinished"],60);
assert!(HelperImage::parse("busybox:latest").is_err());
assert!(verify(&j,&injected_sidecar(),&expected).is_err());
```

- [ ] Run `cargo test --locked -p kubecmdr-cluster volume_job`. Expect a missing interface or failed assertion.
- [ ] Implement the interfaces above. Resolve the official BusyBox stable multi-platform index at execution, verify linux/amd64 and linux/arm64 and required applets, record registry evidence and pin the literal digest. Accept only repository@sha256 plus colon and 64 hex digits. Generate one completion, one parallel worker, no retries, node affinity via metadata.name for SameNode, no nodeName, tolerations for drain or host namespaces. Apply all spec security settings, preemptionPolicy Never, requests 10m/16Mi, limits 100m/64Mi. Mount /volume and a 1 MiB memory emptyDir at /run/browser. Run a constant /bin/busybox sh script using monotonic uptime, consuming a marker every second and exiting after 45 seconds without one. Compare admitted security-relevant fields including command, volumes, init containers, credentials and controller UID while allowing normal scheduler defaults. Reject hostPath. Require recursiveReadOnly Enabled and verify status when nested mounts cannot be ruled out.
- [ ] Repeat `cargo test --locked -p kubecmdr-cluster volume_job`. Expect all named tests to pass with no empty test selections.
- [ ] Stage the listed files and commit with `git commit -m "Build and verify a constrained Job"`.

### Task 3 — Restrict file reads and heartbeats

**Files:** `crates/cluster/src/{files.rs,files/exec.rs,volume.rs,volume/read.rs,policy.rs}`

**Interfaces:** In read.rs define `ReadOp::{List,Preview}` and `Cluster::volume_read(&self, target: &HelperTarget, op: ReadOp, path: &str, cancel: CancellationToken) -> KResult<FileResult>` and `Cluster::pulse(&self, target: &HelperTarget) -> KResult<()>` (both async).

- [ ] Write `volume_read` tests in the listed test files or module. Exercise symlink ancestors, link leaves, FIFO, devices, shell punctuation, leading dash, newline, permission denied, 5,001 entries, 2 MiB listing, replacement UID, timeout and cancellation.

```rust
assert_eq!(physical("/").unwrap(),"/volume");
for p in ["/../x","/a//b","/a/.","/a\0b"] { assert!(physical(p).is_err()); }
assert_eq!(preview_bytes(&oversize),1_048_576);
```

- [ ] Run `cargo test --locked -p kubecmdr-cluster volume_read`. Expect a missing interface or failed assertion.
- [ ] Implement the interfaces above. Reuse validate_path, listing, preview and capped WebSocket framing. Check ownership and running identity before exec. Use absolute /bin/busybox applets with separate argv, lstat each component, allow link metadata only and regular file previews only. Remap physical names to logical root. No Pod Files fallback shell. Limit to two reads per session, 10 seconds each. Pulse only touches /run/browser/alive, with independent 5 second timeout. Test that neither arbitrary argv nor application targets can be supplied by callers.
- [ ] Repeat `cargo test --locked -p kubecmdr-cluster volume_read`. Expect all named tests to pass with no empty test selections.
- [ ] Stage the listed files and commit with `git commit -m "Restrict file reads and heartbeats"`.

### Task 4 — Own monitoring and cleanup in Rust

**Files:** `crates/cluster/src/{volume.rs,volume/session.rs,policy.rs,lib.rs}`, `crates/cluster/tests/volume_session.rs`

**Interfaces:** In session.rs expose async `Cluster::inspect_volume(&self, object: &ObjectRef) -> KResult<Inspection>` and `Cluster::start_volume(&self, checked: Inspection, image: HelperImage, cancel: CancellationToken) -> KResult<VolumeSession>`. Inspection contains placement, object and extension permission. VolumeSession exposes async `read(&self, op: ReadOp, path: &str) -> KResult<FileResult>`, `extend(&self) -> KResult<u64>` (seconds remaining), `close(&self) -> Cleanup` and synchronous `status(&self) -> watch::Receiver<VolumeStatus>`.

- [ ] Write `volume_session` tests in the listed test files or module. Use fake API and controlled time for list/watch gaps, silent stalls, 410, pending timeout at 90s, mount failure, replacement during creation, deletion precondition failure, node drain, blocked patch and simultaneous cancellation.

```rust
assert_eq!(lost_create_response().await.posts,1);
assert_eq!(foreign_job().await.deletes,0);
assert_eq!(expired_watch().await.reads,0);
assert_eq!(deadline_after_extension(),3600);
```

- [ ] Run `cargo test --locked -p kubecmdr-cluster --test volume_session`. Expect a missing interface or failed assertion.
- [ ] Implement the interfaces above. Check get/watch PV, PVC, Job and active node, list/get/watch Pods, create/delete Jobs, exec get/create as applicable, optional patch via authorization reviews. Use narrow policy methods. Establish resourceVersion watches before POST, refresh binding and placement before POST and readiness, bound watch freshness with periodic relists. Run cleanup in an independent supervisor surviving request cancellation. Generate random name and nonce, reconcile ambiguous POST via GET and verify nonce, template and UID. Never repeat POST. Check returned Job before Pod readiness. Stop on duplicate helpers. Feed progress via watch. Pulse only after verification and while healthy. On any failure revoke reads first, cancel operations, foreground DELETE with UID precondition, observe Pod disappearance or report Cleanup::Pending with namespace and name after 15s. Patch only activeDeadlineSeconds using UID/resourceVersion tests after reassessment. Keep old deadline on denial.
- [ ] Repeat `cargo test --locked -p kubecmdr-cluster --test volume_session`. Expect all named tests to pass with no empty test selections.
- [ ] Stage the listed files and commit with `git commit -m "Own monitoring and cleanup in Rust"`.

### Task 5 — Bind confirmation and reads to the owner

**Files:** `crates/core/src/protocol.rs`, `crates/engine/src/{lib.rs,commands.rs,streams.rs,volume.rs}`, `crates/engine/tests/{explorer.rs,support/volume.rs}`, `src/host.ts`

**Interfaces:** Extend Command/Reply and TS mirrors with `inspectVolume(object: ObjectRef) → VolumeOffer`, `startVolume(offer: string, trusted: boolean) → {ticket:string}`, `claimVolume(ticket:string) → {handle:string}`, `extendVolume(handle:string) → {remaining:number}`, `endVolume(handle:string) → Cleanup`. Add Subscription/Payload `volumeStatus(handle)` and `volumeRead(handle,path,action: 'list'|'preview') → FileResult`. VolumeOffer includes opaque offer, cluster, namespace, claim, PV, mode, consumers, image, canExtend and hosted flag. Cleanup is Released or Pending { namespace, name }. Status includes phase, remaining seconds, reason and optional cleanup.

- [ ] Write `volume_owner` tests in the listed test files or module. Reject wrong session, expired ticket, untrusted local confirmation, changed generation, usage action, forged target fields and stale subscriptions. Assert pulses stop on window loss and logout.

```rust
assert_eq!(cancelled_offer().await.posts,0);
assert!(second_claim().await.is_err());
assert_eq!(two_simultaneous_starts().await.posts,1);
assert!(!after_volume_consent().pod_files_enabled);
```

- [ ] Run `cargo test --locked -p kubecmdr-engine --test explorer volume_owner`. Expect a missing interface or failed assertion.
- [ ] Implement the interfaces above. Define VolumePolicy in crates/engine/src/volume.rs with disabled default and Local and Hosted variants. Use Engine::call and existing stream ownership. Bind random single-use 60s offers and 30s tickets to SessionId, generation and claim UID. Reserve atomically on confirm. Create the Job only after ticket redemption. Tie the handle to that window via a private capability held in memory. Require attachment within 10 seconds. Status subscription lifetime controls cancellation, including dropped transport. Keep a supervisor reference for cleanup after owner expiry. Deliver startup, ready, ending and terminal states. Avoid locks across network awaits. Log lifecycle and cleanup only, redact paths, preview data, tokens and exec URLs.
- [ ] Repeat `cargo test --locked -p kubecmdr-engine --test explorer volume_owner`. Expect all named tests to pass with no empty test selections.
- [ ] Stage the listed files and commit with `git commit -m "Bind confirmation and reads to the owner"`.

### Task 6 — Configure policy and isolate window launch

**Files:** `crates/local/src/profiles.rs`, `crates/server/src/{main.rs,hosted.rs,local.rs,routes.rs,stream.rs}`, `crates/server/tests/{local.rs,hosted.rs}`, `src-tauri/src/{commands.rs,lib.rs,volume.rs}`, `src-tauri/capabilities/{default.json,volume.json}`, `src/{host.ts,desktop.ts,web.ts,main.tsx,desktop.test.ts,hosted.test.ts,VolumeWindow.tsx}`

**Interfaces:** Add `Host.openVolumeWindow(): Promise<VolumeLauncher>` with `deliver(ticket:string): Promise<void>`, `close():void`, `focus():void`. Add `VolumeWindow({host,ticket}:{host:Host;ticket:string})`. Consume T5 commands and status. Implement the shared policy type in T5 with deny-by-default constructors. Configure engine via `VolumePolicy::{Local,Hosted}` carrying validated image and hosted cluster/namespace pairs.

- [ ] Write `volume_window` tests in the listed test files or module. Test launch cancellation, wrong opener/source, reused nonce, reconnect, native close, disallowed pair, default hosted denial and malformed override. Verify no ticket appears in URLs or browser storage.

```ts
expect(blocked.startVolume).not.toHaveBeenCalled();
expect(replayed.clusterRequests).toBe(0);
expect(wrongOrigin.deliveries).toEqual([]);
```

- [ ] Run `cargo test --locked -p kubecmdr-server --test local --test hosted volume_window && cargo test --locked -p kubecmdr-desktop volume_window && npm test -- --run src/desktop.test.ts src/hosted.test.ts`. Expect a missing interface or failed assertion.
- [ ] Implement the interfaces above. Read optional local profile volumeHelperImage and server KUBECMDR_VOLUME_IMAGE. Hosted KUBECMDR_VOLUME_ALLOWLIST is a JSON array of exact trusted cluster identity and namespace pairs, empty by default. Reject malformed configuration. Check resolved identity before disclosure and again at start. Open a same-origin child synchronously before awaiting start, use origin/source-checked MessageChannel handshake and a dedicated child bootstrap without normal login or launch fragment. Preserve the existing web session through a volume-only parent bridge. Bind Tauri handoff to a generated window label, restrict child IPC to volume operations, avoid broadening main permissions. On lost channel, close or pagehide cancel status and request end. Surface pending cleanup to the parent.
- [ ] Repeat `cargo test --locked -p kubecmdr-server --test local --test hosted volume_window && cargo test --locked -p kubecmdr-desktop volume_window && npm test -- --run src/desktop.test.ts src/hosted.test.ts`. Expect all named tests to pass with no empty test selections.
- [ ] Stage the listed files and commit with `git commit -m "Configure policy and isolate window launch"`.

### Task 7 — Connect both menus and the shared viewer

**Files:** `src/{Explorer.tsx,Explorer.test.tsx,PodFiles.tsx,usePodFiles.ts,FileBrowser.tsx,VolumeBrowse.tsx,VolumeWindow.tsx,VolumeWindow.test.tsx,PodFiles.css,fixtureHost.test-support.ts}`

**Interfaces:** Extract `FileBrowser({source}:{source:FileSource})` with `FileSource = {kind:'pod';host:Host;object:ObjectRef;container:string} | {kind:'volume';host:Host;handle:string}`. Use `useFileBrowser(source:FileSource)` in usePodFiles.ts. Add `VolumeBrowse({host,object}:{host:Host;object:ObjectRef})`.

- [ ] Write `volume_browser` tests in the listed test files or module. Test PV and PVC menu visibility, cancellation, focus existing window, blocked popup, missing permissions, 90s failure, preview truncation, link metadata, expiry, extension denied and late response after switching sessions. Retain all Pod Files regressions.

```ts
expect(screen.getByText('Read-only')).toBeVisible();
expect(screen.queryByText(/calculate usage/i)).toBeNull();
expect(screen.queryByText('late preview')).toBeNull();
```

- [ ] Run `npm test -- --run src/Explorer.test.tsx src/PodFiles.test.tsx src/VolumeWindow.test.tsx && npm run typecheck`. Expect a missing interface or failed assertion.
- [ ] Implement the interfaces above. Show the spec confirmation fields including trusted namespace attestation, subpaths, live file races, I/O and relocation risk. Launch on confirm via T6, focus by connection and resolved claim. Render progress with Cancel, then title, countdown, warning at two minutes, Extend when permitted and End session. Reuse FilePreview, refresh, metadata, hidden toggle and lazy expansion. Keep Pod usage and consent unchanged. Key by handle, abort outstanding reads and clear caches on terminal state. Present errors with concrete reason and pending cleanup details.
- [ ] Repeat `npm test -- --run src/Explorer.test.tsx src/PodFiles.test.tsx src/VolumeWindow.test.tsx && npm run typecheck`. Expect all named tests to pass with no empty test selections.
- [ ] Stage the listed files and commit with `git commit -m "Connect both menus and the shared viewer"`.

### Task 8 — Verify the complete lifecycle and document operation

**Files:** `README.md`, `docs/guides/{acceptance,hosted,local-web}.md`, `crates/engine/tests/support/volume.rs`.

**Interfaces:** Exercise the T5 protocol through the T6 adapters. Use the existing acceptance guide for native and browser launch procedures.

- [ ] Add a combined fake cluster test `volume_lifecycle` with the real supervisor and fake Kubernetes transport. Include a lost client while waiting for scheduling and a lost client after readiness.

```rust
assert_eq!(trace.application_mutations, 0);
assert_eq!(trace.application_execs, 0);
assert_eq!(trace.job_creates, 1);
assert!(trace.pulses_after_disconnect.is_empty());
assert_eq!(trace.delete_uid, Some(trace.created_uid));
```

- [ ] Run `cargo test --locked -p kubecmdr-engine --test explorer volume_lifecycle`. Confirm the fixture observes the whole trace. Break one expected UID locally to demonstrate failure, then restore it.
- [ ] Document exact digest, override examples, admission and trust requirements, least-privilege verbs, hosted opt-in, read limitations, expiry and how to verify ownership and cleanup by namespace, name and UID. Note that disconnect before startup may leave a pending Job until deadline.
- [ ] Run `npm run build:web && npm run typecheck && npm test -- --run && npm run build:desktop && npm run build:web && cargo test --workspace --locked`. Expect zero failures. Confirm all new filtered suites actually ran.
- [ ] In an authorized disposable namespace only, follow the guide on desktop, local web and hosted web. Check both flags in the actual Pod, unchanged application UID, restart count and fixture checksum, same-node RWO, RWOP denial, preview bounds, extension, window close and consumer change. Observe the helper exiting after missed renewals independently of controller cleanup. With an isolated client loss, verify the Job becomes eligible for TTL deletion 60 seconds after finishing. Record timestamps and actual removal. Never drain a shared node or use production claims. Record unavailable environments as unverified.
- [ ] Commit only the guide and test changes with `git commit -m "Verify and document volume browsing lifecycle"`.
