# Troubleshoot a shared policy refresh

The App first posts a failing policy check on every open PR. If it cannot confirm all those writes, it stops before requesting reviews. A missing declaration, stale base or incomplete CI keeps that PR blocked without a paid request.

An `AggregateError` with `Incomplete invalidation` means the App could not read or revoke every head. No reviews start in that batch. A subsequent refresh reads all open PRs again.

Once revocation succeeds, reviews run in queue order. If an evaluation throws, the App waits for the remaining queued work before propagating the original first error. This applies to both a shared `refresh` and a single-PR `reconcile`. The workflow logs a generic failure. Inspect each head for additional failures and follow the [recovery procedure](review-operations.md#trust-boundaries-and-recovery).

## Check a blocked PR

1. Confirm the PR is ready, targets main and has a current merge commit. If main advanced, integrate it with a signed merge on the topic branch.
2. Check the [signed declaration](../../CONTRIBUTING.md#submit-and-review) on the latest commit. Only consent after checking all changed files for private information.
3. Wait for the three required CI checks on that commit. Check the App issuer and the reviewed commit before relying on any result.
4. If the shared run failed, inspect all affected PRs. Never bypass a failed check or retry a paid attempt to recover from an outage.

If **OpenAI review** still shows **In progress** after the trusted job exits, check the exact head, App issuer and run timestamps. The receipt alone proves neither a verdict nor whether the provider charged for the attempt. Follow the recovery procedure before authorizing a fresh signed head. Leave the interrupted receipt intact.
