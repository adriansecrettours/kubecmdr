# Edit resource YAML

Select a resource and open **YAML → Edit YAML**. Check the name, kind, cluster and namespace in the editor. kubecmdr loads a fresh copy. The editable YAML omits status and generated metadata so the patch can preserve those fields. You can copy the YAML from the viewer or the draft from the editor.

To find a field such as `image:`, click the search box or press **Cmd+F** on Mac or **Ctrl+F** on Windows and Linux. The count updates as you edit the draft. Select **Aa** for an exact case match. With the search box focused, press **Enter** or **Shift+Enter** to move between matches and **Escape** to clear the search. Searching leaves your draft unchanged. Typing in the search box keeps your draft’s undo history intact.

1. Make your changes and choose **Review changes**. For a Deployment, for example, change `spec.replicas` and the image of one named container.
2. Check the field paths and before and after values. With a server preview, Kubernetes checks the patch with a dry run and kubecmdr shows any additional admission changes separately. If admission rewrites or drops a field you edited, revise the draft and review again.
3. Choose **Apply** after a server preview. If you see **Local review only**, read the warning below before choosing **Apply without preview**. **Back to editor** keeps your draft and requires a fresh review. Reviews expire after five minutes. After a successful patch, the YAML viewer shows the server’s result. Check workload status separately if you need to verify the rollout.

## Latest YAML edit time

After Apply, look in the resource's top-level annotations for the latest edit made through kubecmdr's YAML editor.

```yaml
metadata:
  annotations:
    kubecmdr.io/last-edited-at: "2026-12-19T14:32:08Z"
```

kubecmdr includes this annotation in the same patch as your changes. The UTC timestamp comes from the Kubernetes API response's `Date` header when Apply rereads the resource. It uses whole seconds and can precede the actual write. Review, cancellation and edits that already match the live object leave the saved timestamp unchanged.

The editor manages this key and omits it from drafts. You can edit other annotations as usual. The timestamp records no identity or history, and other tools can change or remove it.

If the date is missing or invalid at review or Apply, kubecmdr stops before writing. A server preview that changes or removes the timestamp also blocks Apply. If the live response differs from the expected result, check the returned YAML for adjustments. kubecmdr never sends a second patch to restore the timestamp.

## Local review only

For an eligible namespaced resource such as a KafkaConnector, kubecmdr can compare your draft with the live object even if Kubernetes returns HTTP 403 when reading the specific APIService. This review sends no PATCH. kubecmdr cannot tell which server handles the API. **Apply without preview** sends a live change that the server may reject or modify. If you need a server preview, choose **Back to editor** and ask your administrator about APIService read access before reviewing again.

kubecmdr checks routing and reads the object again when you apply. A switch between local and server review or a change to the local patch requires fresh confirmation. Even a status update can change the resource version while the displayed fields stay the same. Check the latest review before confirming again. If the server adjusts the result, inspect the returned YAML. If the outcome is unknown, read the current object before trying again.

## Access and limits

The Windows and Mac apps and local browser offer editing by default. Hosted upgrades retain disabled editing until the operator sets `allow_yaml_edits = true` in `hosted.toml` and restarts the server. The [hosted guide](hosted.md#network-and-proxy) explains the 8 MiB encoded review request limit. The draft itself is limited to 1 MiB of UTF-8.

Edit one existing resource at a time. Kubernetes discovery must advertise `get` and `patch`. Your current identity must have those permissions on the selected object. For APIs that require routing verification, a server preview needs `get` on the specific `apiservices.apiregistration.k8s.io` object named `<version>.<group>`. Known delegated APIs, missing or malformed registrations, other lookup failures and unverified cluster-scoped resources remain read-only. A denied object read or failed dry run never enables local review.

Editing excludes core Secrets, subresources, finalizers and objects pending deletion. The selected object’s identity stays fixed. kubecmdr accepts one YAML mapping and reports invalid or unsupported syntax before preview. Comments and formatting can help during drafting. Kubernetes stores the resource values.

Editing workload specs can change availability and the code running in the cluster, including its access to mounted data and workload credentials. Apply a change only after checking the target and reviewed changes.

## Conflicts and drafts

If the live object changed in a field you also edited, Review shows the original, current and draft values. Choose **Use current value** to drop that field’s edit while preserving your other edits, or return to the editor and revise manually. Review again before applying. If the object is deleted or replaced, copy the draft while the session is active.

Each tab or window holds one draft in memory. Discarding, reloading or closing the editor clears the visible draft. If the reply to **Use current value** is lost, the host may retain the reconciled draft in memory until you start another edit or end the session. Copy anything you need to keep beforehand. If Apply reports an unknown outcome after a lost response, Kubernetes may already have applied the patch. Review changes again to read the current object. If the editor says the edit is no longer active or a conflict resolution could not be confirmed, copy the draft for reference and reopen **Edit YAML** to read the current object. Recreate the changes you still want in the fresh draft. kubecmdr sends a persistent patch at most once per Apply.

## Verification

The checks below used synthetic Deployments and disposable sessions.

| Mode | Observed result |
| --- | --- |
| Mac app | Typed and undid changes in the native WebKit editor. Line numbers and caret stayed aligned. Cmd+W opened the discard prompt and **Keep editing** preserved both edits. Reviewed and applied replicas `2` → `3` and image `1.8.2` → `1.9.0`. The app refreshed the selected resource without a watch and restored focus to **Edit YAML**. |
| Local browser, 1280 × 720 and 390 × 780 | Exercised highlighting, scrolling, undo and invalid YAML. A long image value scrolled within the narrow editor. Reviewed a replica and image change, verified **Back to editor** preserved the draft and observed one persistent patch at Apply. The viewer refreshed on the same selection without a watch and restored focus to **Edit YAML**. Escape opened the discard prompt and the prompt retained focus. |
| Hosted browser API | A non-ignored test authenticated via the hosted router and used a synthetic Kubernetes TLS endpoint. With editing enabled it dry-ran the review and sent one guarded patch to `/spec/replicas` after Apply. With editing disabled it returned `editUnavailable` and sent zero PATCH requests. |

The same replica round trip passed through the Mac and local browser hosts. The local browser transport also rejected a Deployment replaced between preview and Apply, with one dry run and zero persistent patches. Automated tests exercised conflict resolution, unavailable targets, focus restoration, draft guards and refresh without a watch.

Both frontend builds and TypeScript checks passed. The frontend suite passed 158 tests. The Rust workspace passed 201 tests. The existing hosted streaming test requires the image harness and was skipped in this run.

Interactive conflict and deletion scenarios and an interactive hosted session remain unverified. Live Google sign-in, GKE authorization, cluster admission behavior and workload rollout were outside this synthetic pass. No live cluster was contacted.
