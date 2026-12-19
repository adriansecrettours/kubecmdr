# Local YAML review for namespace-scoped users

A user with access to selected namespaces should be able to review and apply a KafkaConnector edit even when Kubernetes denies the APIService lookup. Keep the existing YAML editor and Kubernetes identity across supported hosts. No new cluster grants or changes to hosted editing policy are required.

## Approaches

The user chose local review with explicit confirmation. It works across resource types but cannot predict server validation, defaults or admission changes. A trusted resource list needs maintenance and assumes routing stays fixed. Granting access to each APIService preserves dry runs but requires administrator help.

## Proposed behavior

Offer local review only when the APIService read returns 403 for an otherwise eligible namespaced resource. This cannot distinguish a local API from a delegated one. Keep known delegated APIs, missing or malformed registrations, other lookup failures and unverified cluster-scoped resources read-only. Keep existing built-in and verified server previews. Never downgrade a failed dry run or a denied object read to local review.

Read the live object and reuse the existing YAML checks, field diff, conflict resolution and UID and resourceVersion tests. Local review sends no PATCH. Show the proposed changes with a warning and a distinct confirmation button.

> Local review only. kubecmdr could not verify which server handles this API. Applying sends a live change without a server preview. The server may reject or modify it.
>
> Back to editor · Apply without preview

Bind the mode to the single-use, five-minute review on the host. Require an explicit local confirmation in the apply request so older clients cannot accidentally approve it. Recheck routing and the live object on apply. Require fresh review if the mode or local patch changes, including a changed version. Preserve conflict, no-op and blocked outcomes. Send at most one live patch per confirmation. Compare the returned object with the expected local result and report differences. Never retry an uncertain write automatically.

## Verification and scope

Test 403 fallback with a synthetic KafkaConnector, zero preview writes, confirmation enforcement, version and routing changes, conflicts, expired or reused reviews, server adjustments and unchanged exclusions. Cover host protocol and editor behavior, including the Windows browser flow. Update the YAML guide, architecture and release notes. Leave internal type names and test fixture structure to implementation.
