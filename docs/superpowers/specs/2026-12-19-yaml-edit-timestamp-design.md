# Record the latest kubecmdr YAML edit

People inspecting a live resource should be able to see when someone last edited it through [Edit YAML](../../guides/yaml-editing.md). Keep one timestamp on the resource across desktop, local browser and hosted sessions. Store no user identity or edit history. Other tools can change the annotation, so it cannot prove who changed a resource.

```yaml
metadata:
  annotations:
    kubecmdr.io/last-edited-at: "2026-12-19T14:32:08Z"
```

## Approaches

The user chose the Kubernetes API response's HTTP `Date` header from the existing object read at Apply. It approximates the time of the patch without relying on the workstation clock or requiring another write. The kubecmdr host clock is simpler but can drift. Kubernetes audit logs can track request history but require cluster configuration and leave no visible timestamp on the resource.

## Proposed behavior

Use the shared Rust editor to set the top-level annotation in the same UID and resourceVersion guarded patch as the user's changes. Format the time as RFC 3339 UTC to whole seconds. A missing or invalid date on a required read blocks the write with a clear error. Never substitute local time. Preserve unrelated annotations, including edits to them. Treat this key as generated metadata in the draft and show its saved value in the YAML viewer.

Explain in both review modes that Apply will refresh the annotation. Only generate it after reconciliation finds a real change. Include a representative timestamp from the review read in server dry runs. Block a preview that strips or rewrites the key. Local review still sends no PATCH.

At Apply, use the fresh object read's date. Only the generated timestamp may vary without affecting review comparisons. Preserve all [existing confirmation and conflict checks](../../../ARCHITECTURE.md#operations-beyond-ordinary-reads). Compare the returned object against the expected result with the actual timestamp sent. Report any server adjustment, including a removed timestamp. Never send a corrective patch or retry an uncertain write.

## Verification

Use synthetic responses to cover dates changing between review and Apply, missing or malformed dates, new and existing annotations, user edits to other keys, no-ops, conflicts, admission changes and both review modes. Verify one guarded live patch per confirmed change and no writes on cancellation or blocked review. Check equivalent behavior on Windows and macOS. Update the YAML guide and release notes with the feature. Leave parser and internal type choices to implementation.
