# Browse persistent volumes read-only

Proposed design for kubecmdr · 13 December 2026

## Intent and decisions

Inspect files independently of the application, including when it is stopped or using the volume. Open a separate window with the Pod Files tree and viewer. The application takes priority. Never restart, modify, detach or exec into an application to obtain access. Reads still compete for storage bandwidth and live files can change under the viewer. This is neither a snapshot nor a guarantee of uninterrupted failover.

The user chose concurrent access where supported, including monitored ReadWriteOnce, a temporary Job with automatic cleanup and BusyBox pinned by digest with an image override. The remaining defaults below are proposals.

## Approaches

A standalone Pod requires fewer API operations but can leave a terminated object behind after a crash. A Job adds controller and permission requirements but gives the session a deadline and automatic cleanup. Use the Job. Reusing an application's writable mount through exec would depend on its tools and permissions and lose the independent read-only mount. Do not fall back to it. A dedicated image would give more control over file operations but requires separate distribution. Use the selected BusyBox image and a fixed set of commands.

## User experience

Offer **Browse Files** from both PV and PVC row menus. Resolve the current binding before confirmation. Show cluster, namespace, claim, PV, access mode, active consumers, image, lifetime and the temporary Job and exec permissions. Explain relocation risk for exclusive storage and that this exposes the entire claim including files outside application subpaths. Cancel makes no changes. Confirm once per session.

    production / orders / data-0     Read-only    24m left   Extend   End session
    /                                | /logs/startup.log
      logs/                          | 2026-12-13 08:14 Ready
        startup.log                  |
      config/                        |

Open a Tauri child window or same-origin browser window directly from confirmation. If blocked, create no Job. Show progress through scheduling, mounting and readiness with cancellation. Focus an existing session for the same connection and claim. Show actionable errors for unsupported storage, permissions, policy, scheduling, image pulls, mount failures and inaccessible paths. Never retry by changing workload or volume settings.

Share the tree, refresh, hidden files, metadata and text/binary previews from main's src/PodFiles.tsx and FilePreview. Load one directory on demand, cap at 5,000 entries or 2 MiB and preview at most 1 MiB. Indicate truncation. No recursive usage scans, downloads, editing, upload, terminal or execution of file content. Clear in-memory previews on session end.

## Storage checks

Rust resolves a fresh Bound filesystem claim and matching Bound PV, checking namespace, names, UIDs, claimRef, volumeName and deletion state. Reject raw block, unbound, mismatched and uncertain targets. Require trusted storage and namespace admission policy. Never alter bindings. Monitor Pods referencing the claim in its namespace from a consistent list and watch, excluding only the verified helper. Include pending and terminating consumers, ignore completed Pods. Recheck before creation and before enabling reads. Close on identity changes or loss of reliable monitoring.

- ReadWriteMany and ReadOnlyMany allow shared browsing subject to scheduling and driver support.
- ReadWriteOncePod requires no other consumer. Close immediately if one appears.
- For ReadWriteOnce with active consumers, require all on one known node with none terminating or pending. Use required node affinity matching the node name through the scheduler. Record consumer UIDs. End on any change to this set, even a new consumer on the same node. End on deletion, termination, replacement, relocation, conflicting placement or node drain signal. Watch the node for unschedulability or loss of readiness. Do not tolerate drain taints or bypass scheduling.
- For unused ReadWriteOnce let Kubernetes schedule normally. End on any new consumer. Apply the strictest applicable restriction for mixed modes. Decline ambiguous cases.

A new consumer can race with creation or unmount. Stop reads, cancel exec and request immediate cleanup on conflict. Never force detach. Report potential delay until the helper releases the mount, especially during network or node failures.

## Job and cleanup

Create a uniquely named batch/v1 Job in the claim namespace with one Linux Pod, restartPolicy Never, backoffLimit 0, activeDeadlineSeconds 1800 and ttlSecondsAfterFinished 60. Set both PVC source and container mount readOnly at /volume. Use a fixed UID and GID of 65532 with no identity override, no fsGroup or ownership changes, no privilege escalation, drop all capabilities, RuntimeDefault seccomp, read-only root, no service account token, no host access, no preemption and modest CPU and memory bounds. Respect unreadable files. Require a trusted namespace without automatic sidecars or injected credentials. Reject hostPath PVs and storage with nested mounts unless recursive read-only protection is verified for nested mounts. [Linux read-only mounts](https://kubernetes.io/docs/concepts/storage/volumes/#read-only-mounts) alone do not protect writable submounts. Validate admitted Job and actual owned Pod before exec and reject unexpected changes. Admission must enforce allowed templates because verification after scheduling cannot undo mutations.

Pin a verified multi-platform BusyBox digest at build time. Accept only trusted operator or local profile overrides of the form repository@sha256:<64 hex digits>. Require compatible applets. No per-request image, command or manifest. Use fixed argv and an absolute BusyBox path. Keep credentials and user paths out of shell scripts.

The connected backend cancels startup after 90 seconds. If lost before the helper starts, only the Job deadline protects a pending mount until the helper can run. Use a short helper watchdog so a lost client need not hold a mount for the full deadline. A fixed BusyBox loop consumes a heartbeat marker in a separate tiny memory-backed emptyDir. Only the backend refreshes it every 10 seconds via fixed exec while the window and consumer monitoring are healthy. Exit after 45 seconds without renewal, including an initial grace period after container start. Stop if helper identity changes. Warn before expiry. Extend by 30 minutes only on explicit request after rechecking safety, patching only the owned Job deadline with identity and version checks. If patch permission is missing, keep the original deadline.

On window close, cancellation, disconnect, expiry, failure or safety trigger stop renewals, revoke access and delete the Job with UID precondition and foreground propagation. Verify release of the helper Pod where reachable. Show pending cleanup and namespace/Job name if unconfirmed. Never delete by label alone. The watchdog releases the running process, the Job deadline bounds stalled sessions and [Kubernetes TTL cleanup](https://kubernetes.io/docs/concepts/workloads/controllers/job/#ttl-mechanism-for-finished-jobs) removes finished Jobs and dependents asynchronously. Controller or node outages can delay cleanup.

## Integration and trust

The current feature checkout lacks main's Pod Files implementation. Base implementation on integrated sources including main's crates/cluster/src/files.rs and existing transport and window ownership rules. Keep this capability separately consented and disabled by default on hosted servers until operator opt-in. Never enable general Pod Files or shell access as a side effect.

For hosted use, require an operator allowlist of cluster and namespace pairs attesting that storage and writers are trusted and admission controls enforce the helper restrictions. For local and desktop use, require the connected user to attest to those conditions during confirmation. Document the required controls. Do not install admission policies or claim to verify them automatically. Reject untrusted environments before creating a Job.

Use the connected identity. Check PV/PVC get and watch, namespace Pod list/get/watch, Job create/get/watch/delete, exec get/create as required by the cluster and node get/watch for monitored active ReadWriteOnce. Extension requires Job patch. Fail closed if required access is denied. Bind opaque handles to the authenticated owner, connection generation, window, claim, Job and Pod UIDs. Use single-use window handoff with no credentials in URLs. Validate ownership on every operation. Never accept arbitrary exec targets. Record lifecycle and cleanup results without file contents or names of browsed files.

Map logical root to /volume. Reject traversal, NUL, malformed components and symlink ancestors. Display links without following them. Preview regular files only. Recheck types before reads and bound output, time and concurrency. BusyBox path checks cannot eliminate races against malicious concurrent writers. Restrict use to trusted workloads, explain this before consent and keep sensitive mounts out of the helper.

## Verification and builder choices

Test binding replacement, all modes, conflicting consumers during startup and browsing, drain, watch failure, cancellation, stale handles, denied permissions, injected templates, image validation, hostile paths, special files, truncation and cleanup after lost clients. Exercise native, local and hosted window flows including blocked popups. On a disposable test claim confirm two read-only flags, unchanged application and files, same-node placement, release on relocation and expiry after client loss. Verify TTL separately from Pod termination.

The builder selects the verified digest, configuration keys, exact resource limits, transport types and component boundaries. Document configuration, permission requirements, limitations and manual cleanup verification before release.
