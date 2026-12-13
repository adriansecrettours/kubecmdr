# Deployment Scale and Delete

Operators can adjust replicas or remove one Deployment from its row in desktop, local web and hosted web. Keep Restart unchanged. Exclude bulk actions, other resource kinds and changes to cluster privileges.

## Approaches

The user chose a Scale dialog with numeric input and −/+ controls over faster inline controls so operators can review the target before submitting. For Delete, the user chose exact name entry over a single confirmation click to reduce accidental deletions.

## Interaction

Show Restart, Scale, then a divider and red Delete in the existing ⋮ menu. Both dialogs identify the cluster, namespace and Deployment and offer Cancel. Opening a dialog makes no changes.

- Scale starts at the current desired replica count. Allow whole numbers from zero through 2147483647. Disable submission for invalid or unchanged values. Warn at zero that all replicas will stop. Apply only on explicit Scale.
- Delete warns that Kubernetes will also remove managed ReplicaSets and Pods. Enable Delete only when the input exactly matches the Deployment name, case-sensitive with no trimming. Require an explicit Delete action.

## Proposed implementation

Use the existing React menu and Rust host. Check each action independently under the current identity. Explain disabled actions when access is denied or unknown. Read and update the Deployment scale subresource with get and update permissions. Check the UID and use the scale resource version to reject concurrent changes. Require delete permission and use a UID precondition with background cascading deletion. Never act on a same-name replacement.

Dismiss stale dialogs, prevent duplicate submissions, report acceptance or failure and let live updates show progress. After an ambiguous response, prompt the operator to check live state before retrying. Leave component structure and protocol naming to implementation.

## Verification

Cover independent permissions, numeric and stepper boundaries, zero warnings, exact name matching, cancellation, stale targets, conflicts, duplicate submissions and request payloads. Verify Restart still works.
