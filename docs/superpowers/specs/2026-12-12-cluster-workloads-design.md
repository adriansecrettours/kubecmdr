# Cluster Info workload health and node allocation

## Intent and scope

Help operators spot workload problems, open affected resources and compare node consumption with declared requests and limits. Keep existing cluster trends, GKE graphs, node readiness, sample times and refresh controls across desktop and web. This is a read-only cluster-wide view. Exclude historical workload charts, editing and alerting.

## Approaches

The user chose interactive status segments opening the existing filtered explorer (option A). This keeps search, sorting and details available. A popup would keep Info visible but duplicate list behavior. An overview or links to whole kinds would require manually finding affected objects. The user chose one combined bar per resource over three separate bars to keep rows compact.

## Approved layout and navigation

- Between the existing graphs and Nodes, show Workloads across all namespaces. In order, show Pods, Deployments, DaemonSets, StatefulSets, ReplicaSets, Jobs and CronJobs. Use a responsive row of donuts wrapping on narrow views. Each has a title, center total and color-matched status buttons with counts. Use proportional segments and accessible text equivalents, including for tiny slices. Distinguish zero (empty ring), loading and unavailable (reason, no count).
- Selecting a segment or its keyboard-accessible legend opens the corresponding resource table across all namespaces with a visible removable status filter. No modal. Start with empty search. Intersect the filter with name search and subsequent namespace selection. Preserve it through sorting, refresh, live changes and resource details. Clear on removal, changing kind, leaving the table for Info or changing cluster. Show a clearable empty state when matches disappear.
- Each CPU and memory cell shows usage / allocatable, requested and limit values in cores or GiB. Draw a green usage fill, blue request tick and amber limit tick against allocatable. Keep the shared legend and numbers readable without hover. Clamp graphics to the track, preserve actual numbers and label values above capacity with their percentage (e.g. 10 cores on 8 shows 125%). Offset coincident ticks vertically. Retain stale sample warnings.

## Proposed implementation decisions

Use the existing React UI and inline SVG/CSS. Extend the shared Rust model with a bounded workload category independent of free-text search. Apply it in row projection before sorting and use the same classifier for summary counts. Resolve exact built-in API groups and kinds from discovery, including when list items omit type metadata. Preserve detailed row reasons. Use one exclusive category per object, with deletion first (Terminating) and unknown data labeled Unknown.

- Pods use phase, with active crash loops and image pull failures grouped as Error before Pending or Running. Separate Running pods with unready containers as Not ready. Keep Succeeded and Failed distinct.
- Deployments use available replicas, StatefulSets and ReplicaSets use ready replicas, DaemonSets use number ready against desired scheduled. Follow existing readiness comparisons including zero desired as Ready. Use Not ready for a shortfall.
- Jobs use terminal Failed or Complete conditions, then suspension, active (Running), otherwise Pending. CronJobs use Suspended or Scheduled from spec.suspend. Use green for healthy, darker green for succeeded, amber for pending/suspended/terminating, red for failed/error/not ready and neutral for unknown.

Collect a separate cancellable workload snapshot alongside existing node reads on Info entry, manual refresh and the existing 30-second cadence. Avoid delaying node metrics. Use bounded parallel paginated lists through existing cluster read policy and discovery. Limit time and pages, reject repeated cursors, discard incomplete totals per kind, and cancel obsolete generations. No new watches or permissions. Return only aggregate counts, errors and per-node allocations through the shared protocol. Reuse the Pod pass for both features. Keep GKE and node reads independent. A forbidden or missing kind affects only that chart and its dependent values. A later live table may differ from the last snapshot.

For each named node aggregate assigned nonterminal pods including terminating pods until terminal or removed. Compute CPU and memory separately from admitted specs using Kubernetes effective resource accounting, including regular containers, concurrent restartable init sidecars, peak init requirements, applicable pod-level overrides and overhead. Use existing quantity parsing, sum before rounding. Missing requests contribute zero after API defaulting. Display a fully unset limit as “No limit” with no tick. For partial limits show the configured subtotal with a “partial” label and count of workloads without limits, never imply a hard node ceiling. A node without eligible pods shows zero requested and no configured limit. Missing or invalid input is unavailable for affected values. Without usage omit fill, without valid allocatable show numbers only. Without pod access keep live usage and mark requests and limits unavailable.

Track coverage separately for CPU and memory. A valid pod-level limit covers that resource for the pod. Otherwise count a pod once as missing coverage if any regular, init or sidecar container lacks that limit. Keep configured contributions in the effective subtotal. Even when every pod has some limits, any incomplete coverage means “partial” if a subtotal exists. Show the count as “N pods missing some or all limits”. Test a mixed pod with and without a pod-level override.

Use the Kubernetes guides to [resource management](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/) and [sidecar resource accounting](https://kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/) for calculation details.

## Verification and builder discretion

Test classifier and filter agreement for all seven kinds including zero desired, terminal jobs and unhealthy containers. Cover effective allocations, missing/partial limits, overcommit, pagination, denied reads, cancellation and cluster changes. Check both transports and fixtures, keyboard drill-down, clearing filters, mobile wrapping and existing GKE and metrics fallback behavior. Leave component names, exact colors, breakpoints, concurrency bounds and test organization to the builder.
