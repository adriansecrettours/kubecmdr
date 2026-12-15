# Troubleshoot a shared policy refresh

The App first posts a failing policy check on every open PR. If it cannot confirm all those writes, it stops before requesting reviews. A missing declaration, stale base or incomplete CI keeps that PR blocked without a paid request.

After successful invalidation the App queues each PR separately. If one evaluation throws, the remaining evaluations finish before the shared run reports failure. The single-PR `reconcile` function and a `refresh` with one evaluation failure propagate the original error unchanged. When several evaluations fail, `refresh` throws an `AggregateError` with the message `Review errors`. Inspect its `errors` array privately in queue order. An `AggregateError` with `Incomplete invalidation` means verification stopped before evaluation. Treat either as a failed run and check every affected head. The workflow logs only a generic failure to avoid exposing private details. Follow the [recovery procedure](review-operations.md#trust-boundaries-and-recovery). A green check on a different PR does not clear the incident.

## Check a blocked PR

1. Confirm the PR is ready, targets main and has a current merge commit. If main advanced, integrate it with a signed merge on the topic branch.
2. Check the [signed declaration](../../CONTRIBUTING.md#submit-and-review) on the latest commit. Only consent after checking all changed files for private information.
3. Wait for the three required CI checks on that commit. Check the App issuer and the reviewed commit before relying on any result.
4. If the shared run failed, inspect all affected PRs. Never bypass a failed check or retry a paid attempt to recover from an outage.

If **OpenAI review** still shows **In progress** after the trusted job exits, check the exact head, App issuer and run timestamps. The receipt alone proves neither a verdict nor whether the provider charged for the attempt. Follow the recovery procedure before authorizing a fresh signed head. Leave the interrupted receipt intact.
