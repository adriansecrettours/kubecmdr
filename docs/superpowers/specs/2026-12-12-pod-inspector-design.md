# Pod details with nine tabs

Developers investigating a failing Pod should be able to identify the affected container, see why it stopped and inspect its configuration, usage and logs without searching YAML. Use FreeLens as the reference for information coverage. Apply this to core Pods in the shared desktop and web explorer. Preserve other resource inspectors and the existing Pod list.

## Approaches

The user liked option B after trying the tabbed mockup. It groups related information in predictable places and keeps each view short, at the cost of more tab switches. Option A put all sections in a scrolling overview, which made comparisons easy but buried later sections on complex Pods. Option C emphasized failure triage with a separate configuration view, which offered fewer direct routes to networking, storage and scheduling.

## Inspector

Keep the resizable bottom panel and list selection. Expand fills the explorer content area, Restore returns to the previous split. Keep Close, Escape and keyboard access. The persistent header shows Pod name, namespace, watched status, readiness and restart count. Keep tabs reachable at narrow widths by wrapping or scrolling, with the selected tab visible. Use compact columns that stack when space runs out. Allow long values to wrap or expand. Reset selection to Overview and clear old content when Pod identity changes.

1. **Overview** shows a concise failure summary when applicable. Link to the affected container, or Events for scheduling failures. Distinguish current state from previous termination, and show all affected names. Include phase, reason, message, UID, creation and start times, owners, node, IPs, service account, QoS, restart policy, grace period, priority, runtime class, Pod security context, conditions with reasons, messages and transition times, labels and annotations. Reuse existing metadata formatting.
2. **Containers** groups application, init and ephemeral containers in declaration order. Match each to its corresponding status array by name. Open the linked or first failing container by default, otherwise the first application container. Each expandable row summarizes state, readiness and restarts. Include current and previous reasons, messages, timestamps, exit code and signal, image, digest, pull policy, container ID, command, arguments, working directory, ports, resource requests and limits, probes with thresholds and timings, lifecycle hooks, environment and envFrom sources, mounts, devices and security settings. Include restartable init sidecars and ephemeral target names. Provide direct links to Metrics and the selected container's current or previous logs.
3. **Networking** shows Pod and host addresses including dual stack, host networking, hostname, subdomain, DNS policy and configuration, host aliases and ports by container with names, protocols and host bindings.
4. **Storage** connects volumes to consuming containers, mount paths, subpaths, read-only flags and devices. Show source type and available configuration including claims, projected sources, ConfigMaps, Secret references, emptyDir limits and CSI driver. Preserve unmounted volumes and provide a structured fallback for unfamiliar sources.
5. **Scheduling** covers node, scheduler, priority class, priority, preemption, selectors, tolerations, node and Pod affinity and anti-affinity, topology spread, scheduling gates and runtime class. Distinguish preferred and required rules.
6. **Events** retains UID-filtered related events with time, type, reason, count, source and message, newest first where timestamps exist.
7. **Metrics** reuses current Pod and container readings, refresh, history, cloud graphs and warnings. Highlight the linked container when available. The mockup's historical chart is illustrative. Show actual available time ranges and scope. Never attribute Pod totals or a time window to a previous instance without supporting data.
8. **Logs** retains current logs, container selection, follow, stop and bounded output. Add a clearly labeled Previous instance mode for a single fetch of the most recently terminated instance. Disable follow there. Report unavailable logs locally without silently substituting current logs.
9. **YAML** retains the complete existing manifest view and snapshot disclosure. This change adds no editing behavior.

## Proposed implementation decisions

Use the existing details object for structured views. Label the snapshot time and offer manual refresh. Keep the watched header distinct from snapshot values. Preserve the active tab and valid expansion state on refresh. On failure mark any retained snapshot stale and offer retry. Discard stale responses on identity or scope changes. Treat missing values as unavailable and preserve false and zero. Show useful empty states. Avoid requesting referenced resources. Display Secret names and keys only, never resolve them. Conceal literal environment values until individually revealed. Render all cluster text as text. Existing YAML and logs may contain sensitive text.

Load events, metrics and logs only on demand. Clean up streams and timers on exit. The current log request supports follow only. Add an optional previous flag defaulting to false through the host types, Rust protocol, engine, cluster log reader and restricted request builder. Permit only the existing Pod log endpoint with a validated previous query, rejecting previous with follow. Retain scope, UID, container, cancellation and output safeguards. No new cluster permissions, arbitrary queries, Secret reads, workload actions or metrics providers.

Leave component boundaries, visual spacing and field formatting to the builder. Follow the existing React, TypeScript and Rust patterns.

## Verification

Exercise a multi-container CrashLoopBackOff with prior OOMKilled exit 137, a pending unscheduled Pod, a completed init container, ephemeral containers and missing or reordered statuses. Verify all tabs, cross-tab links, stale refreshes, identity changes, long metadata, masked values, empty data, inaccessible events, missing metrics and previous logs. Test current and previous log requests, invalid combinations, stream cleanup and replacement Pod rejection. Check desktop and narrow browser layouts, keyboard navigation, expand and restore, and non-Pod regressions. Run frontend tests, type checking and affected Rust suites.
