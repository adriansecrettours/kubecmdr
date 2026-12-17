# Trace a FluxCD failure

Open **Cluster → FluxCD** to inspect all namespaces on the current connection. With the sidebar hidden, choose **FluxCD** from the resource selector. The entry appears when discovery finds at least one supported API. If Flux was installed after you connected, reconnect to refresh discovery.

## Follow a source to a Pod

1. Find the GitRepository, HelmRepository, OCIRepository, Bucket or HelmChart. Sources start expanded one level. Look under **Unlinked** if a reference cannot be resolved.
2. Select a Kustomization or HelmRelease **name** to inspect its conditions in **Overview**. Check **YAML** for the source reference and **Events** for recent activity. Press Escape to return to the same place in the tree.
3. Select the **arrow** beside the resource to load its inventory. For example, expand a Deployment, then its ReplicaSet, to find a Pod in `CrashLoopBackOff`. Open the Pod to inspect its logs or metrics if available.

A source can be Ready while a Kustomization fails. Each row shows that object's own state. The summary counts each Flux object once, even if it appears on several paths. Expanding workloads does not change those counts.

## Explore a Kustomization graph

Choose **Graph** beside a Kustomization or HelmRelease. The header shows its own reconciliation state. A **Ready** Kustomization can still have a crashing Pod.

1. Choose **Pod** under **All kinds** and **CrashLoopBackOff** under **All statuses** if that status is present. Other resources dim so you can still follow their connections.
2. Follow the solid ownership arrows from a Deployment through its ReplicaSet to the Pod. A dashed **selects** arrow from a Service means the Pod matches its selector. The match alone cannot tell you whether the Pod receives traffic.
3. Select the Pod and open **Logs**. Close details to resume exploring. **Back** returns to the same place in the FluxCD tree.

To find a resource, enter part of its name or namespace. Press **Enter** for the next match or **Shift+Enter** for the previous one. Use **Clear filters** to restore all matches. Drag the background to pan, use the minimap to navigate, or select **Fit view** to see the entire graph.

### Read the connections

| Visual cue | Meaning |
| --- | --- |
| **Applied by** group | Resources listed directly in the selected inventory, including objects without links. |
| **Descendant** | A resource created by a controller, such as a ReplicaSet or Pod. |
| Solid arrow | The source controller owns the target. |
| Dashed arrow | An Ingress routes to a Service, a Service selects Pods, or a workload reads a ConfigMap or uses a persistent volume claim. |
| Dashed border and **External** | A referenced resource outside the inventory and its controller descendants. The graph follows one hop and stops there. |

Select **Expand** on a HelmRelease card to see its inventory in the current graph. Select **Collapse** in the box header to return to the compact view. If the release has no reported inventory, the graph shows a warning. Open nested Kustomizations from the tree. Secrets are omitted and remote clusters are unsupported.

Pods with the same controller and scaled-down ReplicaSets under a Deployment appear in groups of two or more. Select a group to inspect individual resources. A label such as **selects 1/2** means the Service selects one of the two Pods. Close Details before collapsing a group that contains the selected resource.

### Check for missing or stale data

The graph refreshes every 30 seconds while open. Use **Refresh** to check immediately. A **Partial graph** shows the resources that loaded and lists problems such as missing targets, denied reads or a traversal limit. The graph needs permission to get referenced objects and list controller children and matching Pods in their namespaces. Check the warning before treating a missing link as evidence that no relationship exists.

A **Stale graph** shows the last successful snapshot after a temporary failure. Select **Retry** to read it again. If the Kustomization was removed or replaced, go **Back** and select the current object.

## Interpret Flux states

| State | Meaning |
| --- | --- |
| Suspended | Reconciliation is paused in the resource spec. |
| Failed | Flux reports a stalled reconciliation or a negative Ready condition without an active retry. |
| Reconciling | Flux reports reconciliation in progress. |
| Ready | Flux reports a current positive Ready condition. |
| Unknown | No usable current condition is available. |

Kubecmdr checks suspension first, then Stalled, Reconciling and Ready. A condition from an older generation cannot establish readiness. Other Kubernetes resources use their own workload states or Ready condition. **Unknown** can be normal for objects such as Services.

The tree checks for updates every 30 seconds and skips a check while a read is in progress. **Refresh** starts a new read immediately. Only expanded branches reload. Conditions, metadata and YAML are snapshots taken when you open details. Close and reopen the panel to fetch them again. A condition transition time records when that condition changed, not the most recent reconciliation.

## When a branch is incomplete

- **Partial results** means some data could not be read. Inspect the warning and use **Retry**. Reconnect if API discovery failed.
- **No managed resources** indicates an empty result. An unavailable inventory means Flux did not supply a usable list. Kubecmdr does not infer ownership from names or labels, read Helm storage Secrets or follow remote cluster references.
- The summary uses cluster-wide `list` on supported Flux kinds. Expansion uses `get` on the parent and inventory objects, then namespace-scoped `list` on supported child kinds. Kubernetes controller UIDs determine which children belong to the parent.
- The FluxCD tree is read-only. For supported edits, open the resource from its ordinary table and follow the [YAML editing guide](yaml-editing.md).
