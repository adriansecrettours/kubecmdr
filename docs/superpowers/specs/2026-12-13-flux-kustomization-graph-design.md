# FluxCD Kustomization relationship graph

## Intent

Let an operator see what a single Flux Kustomization deployed, how the resources connect and where health breaks down. A Ready Kustomization can coexist with a crashing Pod. The operator should be able to trace that Pod to its controller and the Service selecting it, then open its logs without losing the graph.

## Approaches

The user chose the relationship graph (B) over a simpler inventory tree. Showing external dependencies adds context that a managed-only graph misses. Recursively opening every nested Flux inventory would make the selected deployment harder to distinguish. The scope is option 2, with nested Kustomizations accessible individually through the existing tree.

The user chose React Flow and ELK for interactive navigation and automatic layout of intersecting paths. React Flow with Dagre would simplify integration but offer less routing control. Custom SVG would avoid those dependencies at the cost of building navigation and accessibility controls ourselves.

## Interaction

Add a Graph button beside every Kustomization in the FluxCD tree. Open a full-width left-to-right graph in the main pane. Show the selected namespace/name, independent Flux health and a labeled group of directly applied resources. Include isolated resources. Keep descendants and external dependencies visually distinct. Back restores tree expansion, scroll and keyboard focus.

    Applied by flux-system/checkout
    Ingress   ⇢ Service ─ ─ selects ─ ─ ─ ─ ⇢ Pod (Ready)
                     └ ─ ─ selects ─ ─ ─ ─ ⇢ Pod (CrashLoopBackOff)
    Deployment ── owns ──▶ ReplicaSet ── owns both Pods
         └ ─ ─ reads ─ ─ ⇢ ConfigMap (External)

Render each object once even when several paths reach it. Use solid ownership arrows, dashed reference arrows with relationship labels, and dashed borders plus an External label for objects outside the inventory and its controller descendants. Include a legend. Each node shows kind, name, namespace or cluster scope, textual status with color, and a short reason when available. Reuse existing Flux branch and workload health classifiers. Show Unknown when health cannot be established. Never infer health from existence or propagate a child's status to its parent.

Support pan, zoom, fit, minimap, search, kind and health filters, and manual refresh. Clicking or keyboard-activating a live node opens the existing Details panel for that UID. Preserve graph position when it closes. Keep controls accessible on narrow screens. Refresh every 30 seconds while open.

## Proposed implementation decisions

These are design defaults for review.

- Use a dedicated typed graph snapshot request across the shared Rust cluster, core, engine, desktop and hosted web paths. Keep the existing tree lazy. Validate the selected Kustomization and UID on the active connection. Resolve its status.inventory.entries with existing discovery, namespace and read policy checks. Preserve the Flux Secret exclusion with an explicit omission notice. Never fetch Secret contents or send raw manifests in the graph payload. Do not resolve remote kubeConfig targets locally.
- Load all supported controller descendants automatically. Match controller owner references by UID in the parent namespace for Deployment → ReplicaSet → Pod, StatefulSet or DaemonSet → Pod, and CronJob → Job → Pod. Also connect controller links among already loaded objects. Show nested Kustomizations and HelmReleases as nodes without fetching their inventories.
- From applied resources and descendants, follow one hop of same-namespace references. Include Ingress default and rule Service backends, Services with nonempty selectors matching all specified labels on Pods, and workload Pod templates or standalone Pods referencing ConfigMaps or PVCs. Cover volumes, projected ConfigMaps, env and envFrom in regular and init containers. Show template references once on the top workload to avoid duplicate inherited edges. A selector match makes no claim about live traffic. Stop at external targets. Exclude arbitrary custom references, upstream Flux sources, dependsOn chains and cluster-wide reverse lookups.
- Deduplicate by connection and UID and by directed endpoint pair and relationship. Direct inventory membership takes precedence over descendant and external classification. Resolve named targets by group, kind, namespace and name. Show unavailable targets as labeled issues on their origin without inventing live nodes. Distinguish missing, denied, incomplete, unsupported remote, absent inventory and confirmed empty inventory. Keep successful results visible with a partial indicator and retry.
- Share paginated lists per kind and namespace within each refresh and cache named reads. Apply existing Flux concurrency, item and timeout limits across the graph. Cap edge growth and mark truncation. Cancel obsolete reads and layout work on navigation or connection change. Reject late generations. Mark retained data stale after refresh failure. Clear a removed root or selection on confirmed UID loss.
- Lazy-load @xyflow/react and elkjs. Run layered layout off the UI thread, fit initially and preserve the viewport across refreshes. Reuse positions on status-only updates. Apply case-insensitive name or namespace search and combined filters by highlighting matches and dimming context. Show matches and total count, support jumping between matches and clearing filters. Keep nodes and links read-only. Add no graph mutation or reconciliation actions.

### Rollouts and packaging

Compare references down each ownership path. Suppress a duplicate only if the immediate parent template contains that same reference. Keep distinct references on the first descendant where they appear. For example, when a Deployment uses config-v2 and an older ReplicaSet still uses config-v1, show both ConfigMaps and link config-v1 to the older ReplicaSet. Test this case with a failing old Pod. Never attribute an old reference to the current Deployment template.

Bundle layout code and worker assets locally and verify both production builds under their existing content security policies.

## Verification and builder discretion

Exercise desktop and hosted web with the same fixture. A Ready root, two Pods including one crashing, a Service selecting both and an external ConfigMap must show unique nodes, correct edges and independent statuses. Verify opening Pod details, returning to the tree, keyboard navigation, narrow layouts, filtering, minimap, fit and refresh without viewport jumps. Test isolated objects, nested Flux leaves, selector mismatches, same names across namespaces, shared references, denied and missing targets, Secret exclusions, empty and remote inventory, limits, stale UIDs and cancellation. Check a large synthetic graph for responsive navigation and explicit truncation.

Leave exact module names, layout spacing, worker packaging, numeric edge budget and test organization to the builder.
