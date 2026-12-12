# Configuration explorer and protected Secret inspection

## Intent and scope

Make operational settings easy to compare in Configuration without opening YAML for each object. The user chose resource-specific tables and masked Secrets with individual reveal and copy. The following scope details and defaults are proposed for approval.

## Approaches

The user chose tailored columns over the cheaper generic table because quota usage, scaling targets and disruption headroom should be visible in the list. Reuse the explorer and its details panel to keep navigation consistent. Metadata-only Secrets would prevent inspection. Full YAML access would expose unrelated keys and introduce editing. The selected middle option keeps each disclosure deliberate.

## Navigation and tables

Use discovered, listable resources in desktop, local web and hosted modes. Register exact API group and kind in the existing registry, with normal discovery version selection. Move matches out of generic navigation without duplicates. Keep ConfigMaps in Configuration. Interpret classes as PriorityClass and RuntimeClass here. Group StorageClass under Storage and IngressClass under Network. Leave other classes alone.

Keep name, namespace where applicable and age, existing sorting on those fields, name search, namespace controls and live updates. Replace generic status for the following views with compact display columns derived in the shared Rust row model for native and WASM clients. Render missing values as an em dash, preserve zeroes, and allow long summaries to expand or wrap. Keep standard details for non-Secrets.

| Resource | Summary columns |
| --- | --- |
| core Secret | Type, key count |
| core ResourceQuota | Used and hard quantities paired by resource |
| core LimitRange | Item type, min, max, default limit and request by resource |
| autoscaling HorizontalPodAutoscaler | Target, current vs desired metrics, min/max and current/desired replicas |
| autoscaling.k8s.io VerticalPodAutoscaler when installed | Target, update mode, recommended CPU and memory by container |
| policy PodDisruptionBudget | Current healthy, desired healthy, disruptions allowed |
| scheduling.k8s.io PriorityClass | Value, global default |
| node.k8s.io RuntimeClass | Handler |
| coordination.k8s.io Lease | Holder, duration, last renewal |
| admissionregistration.k8s.io MutatingWebhookConfiguration and ValidatingWebhookConfiguration | Webhook count and failure policies |
| Same group, MutatingAdmissionPolicy and ValidatingAdmissionPolicy | Mutation or validation count, failure policy |
| Same group, MutatingAdmissionPolicyBinding and ValidatingAdmissionPolicyBinding | Policy name, explicit match resources or “Policy scope” when unrestricted by the binding |

Show one entry per kind with correct plurals such as PriorityClasses and ValidatingAdmissionPolicies. Summarize configured binding rules and selectors without claiming to resolve effective policy applicability. No new mutation operations, custom dashboards or installation of missing APIs.

## Secret boundary

Example detail panel

    payment-api    Opaque    2 keys
    username       ••••••    Reveal
    password       ••••••    Reveal

- This supersedes the original blanket Secret exclusion only for the protected explorer flow. Discover only canonical namespaced core v1 Secrets for this path. Preserve denials for generic object reads, YAML, edits, related-resource lookups and subresources. Use dedicated Rust operations within the existing authenticated connection and session. No background Secret reads before the user selects Secrets.
- Kubernetes list/watch responses can contain full values. Project them immediately in Rust before any shared stream, cache, model, UI or transport. Allow only name, namespace, UID, resource version, creation time, type and key names. Drop annotations, managed fields and all other fields. Preserve watch bookkeeping and apply the same projection on relist. No Secret YAML, events or generic details request. Render keys from the sanitized selection.
- Reveal makes a fresh namespaced GET under the current identity. Validate connection ownership, namespace scope, name, UID, resource version and exact key. Reject stale or replaced objects and missing keys. Return only that key, decoded as UTF-8 or explicitly labeled base64 for binary data. Keep responses out of HTTP caches, logs, diagnostics, persistent storage and generic payload histories. Allow list/watch and get permissions to fail independently with safe errors.
- Show one value at a time with Hide and Copy. Copy only on explicit click, preserving exact displayed content. Remask after 30 seconds, on focus loss, selection or version change, close, disconnect or logout. Discard late responses after invalidation. Do not clear the system clipboard automatically. Masking limits accidental display and does not change Kubernetes authorization.

## Verification and builder choices

Test discovery and grouping including absent optional APIs and same-name custom kinds, projections with partial data, live refresh, scope and unchanged generic views. Use synthetic sentinel values and sensitive annotations to check snapshots, deltas, errors, caches and transport. Verify denied GET, cross-session attempts, stale objects, binary keys, copy, timeout, late responses and blocked generic paths. Exercise native and web builds and update acceptance guidance. Leave exact protocol types, column widths, formatting and test fixture organization to the builder.
