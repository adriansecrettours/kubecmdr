# FluxCD source tree and resource health

## Intent and scope

Give operators a read-only cluster view that traces a failed reconciliation from its source to the individual unhealthy Kubernetes object. Include Kustomizations, HelmReleases and sources. Keep relationships reusable for a future graph. Exclude graph rendering, controller monitoring, notification and image automation dashboards, writes and reconciliation actions.

## Approaches

The user chose a source tree over grouped tables with a separate hierarchy because it keeps the path from source to workload visible. The user chose on-demand expansion over eager traversal to limit initial API traffic. Eager traversal could expose all child failures immediately. With lazy loading the summary describes Flux objects only and cannot certify the health of unseen descendants.

## Interaction

Add FluxCD beside Info in Cluster and in the compact selector when discovery finds any supported Flux API group and kind pair. Discovery indicates available APIs, independent of controller health. Show all namespaces. Start with sources expanded one level and workload branches collapsed. For example, after expansion

    GitRepository/platform                         Ready
      Kustomization/checkout                       Failed
        Deployment/checkout-api                    Not ready
          ReplicaSet/checkout-api-74c9             Not ready
            Pod/checkout-api-74c9-r7k2p            CrashLoopBackOff

Show unique Flux object counts by state above the tree. Each row shows kind, name, namespace or cluster scope, textual state with color, and revision when available. Show a short failure reason and expose full condition text and accurately labeled timestamps in details. Never infer last reconciliation time from condition transitions. Keep parent health independent of children.

Use separate keyboard-accessible expand buttons with expanded state and name buttons opening the existing Overview, YAML and Events panel for the exact object, including existing Pod tabs. Closing restores focus and preserves expansion and scroll. Keep names and states readable on narrow screens. Show Flux state in ordinary resource tables and details too.

## Proposed implementation decisions

Use the shared Rust cluster, core, engine and model layers with typed desktop and hosted web requests and React rendering. Keep graph data separate from tree presentation. Identify nodes by connection and UID with discovered resource, namespace and name for navigation. Use typed source, inventory and owner edges. Match references within the active cluster by exact API group, kind, namespace and name. Distinguish unresolved references from live objects. Deduplicate edges and counts, allow multiple paths to a node and stop cycles with a labeled reference.

- Initially list discovered GitRepository, HelmRepository, OCIRepository, Bucket and HelmChart in source.toolkit.fluxcd.io, Kustomization in kustomize.toolkit.fluxcd.io and HelmRelease in helm.toolkit.fluxcd.io. Use preferred discovered versions. Follow spec.sourceRef, HelmRelease spec.chart.spec.sourceRef or spec.chartRef, defaulting omitted namespaces to the referring namespace. Show chart sources and direct references without inventing links. Include unused sources and group otherwise unreachable objects under Unlinked with reasons.
- Expand [Kustomization](https://fluxcd.io/flux/components/kustomize/kustomizations/#inventory) and [HelmRelease](https://fluxcd.io/flux/components/helm/helmreleases/#inventory) using status.inventory.entries. Resolve validated inventory IDs against discovery, including cluster-scoped objects. Fetch only the requested branch. Missing inventory means unavailable, an explicit empty inventory means empty. Do not infer ownership by name or labels, read Helm storage Secrets or resolve remote kubeConfig targets against the local cluster. Mark remote branches unsupported.
- Expand Deployments to ReplicaSets, ReplicaSets, StatefulSets, DaemonSets and Jobs to Pods, and CronJobs to Jobs. List only the relevant kind in the parent namespace and match controller owner references by UID. No arbitrary recursive cluster scans.
- Derive Flux state in priority order from suspension, current Stalled true (Failed), Reconciling true, Ready false (Failed), Ready true, otherwise Unknown. Ignore stale generations and show Unknown if freshness is known to be invalid. Use existing workload classifiers and detailed reasons for children. For other kinds use a meaningful current Ready condition or Unknown. Existence alone does not imply health.
- Use bounded, cancellable paginated reads and concurrency limits through existing cluster policy. Validate parent identity and resolve allowed children server-side. Never accept arbitrary paths. Preserve Secret exclusions. Distinguish denied, missing, incomplete, loading and empty results. Keep successful siblings visible, flag partial counts and allow retry. Revalidate UID before details. Avoid sending raw manifests in summary payloads.
- Refresh on entry, manual refresh and the existing Info cadence of 30 seconds for the summary and expanded branches only. Share reads across repeated paths within a refresh. Preserve expansion for unchanged UIDs. Cancel obsolete requests and discard late replies after collapse, refresh, navigation or connection changes. Mark retained stale data clearly.

## Verification and builder discretion

Cover discovery gating, partial APIs, namespace collisions, chart references, multi-parent paths, cycles, stale conditions, missing inventory, denied reads, Secret exclusions, remote targets, stale UIDs, pagination and cancellation. Verify no child reads before expansion, accurate counts, drill-down through a failed Deployment to a crashing Pod, HelmRelease inventory, keyboard navigation, narrow layouts and both transports with fixtures. Leave component names, exact styles, request limits and test organization to the builder.
