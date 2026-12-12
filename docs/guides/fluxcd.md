# Trace a FluxCD failure

Open **Cluster → FluxCD** to inspect all namespaces on the current connection. With the sidebar hidden, choose **FluxCD** from the resource selector. The entry appears when discovery finds at least one supported API. If Flux was installed after you connected, reconnect to refresh discovery.

## Follow a source to a Pod

1. Find the GitRepository, HelmRepository, OCIRepository, Bucket or HelmChart. Sources start expanded one level. Look under **Unlinked** if a reference cannot be resolved.
2. Select a Kustomization or HelmRelease **name** to inspect its conditions in **Overview**. Check **YAML** for the source reference and **Events** for recent activity. Press Escape to return to the same place in the tree.
3. Select the **arrow** beside the resource to load its inventory. For example, expand a Deployment, then its ReplicaSet, to find a Pod in `CrashLoopBackOff`. Open the Pod to inspect its logs or metrics if available.

A source can be Ready while a Kustomization fails. Each row shows that object's own state. The summary counts each Flux object once, even if it appears on several paths. Expanding workloads does not change those counts.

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
