# Troubleshoot a shared policy refresh

The App first posts a failing policy check on every open PR. If it cannot confirm all those writes, it stops before requesting reviews. A missing declaration, stale base or incomplete CI keeps that PR blocked without a paid request.

An `AggregateError` with `Incomplete invalidation` means the App could not read or revoke every head. No reviews start in that batch. A subsequent refresh reads all open PRs again.

Once revocation succeeds, reviews run in queue order. If GitHub returns a null merge commit, the App leaves that PR blocked and continues to the next PR. This can happen during a merge conflict or while GitHub computes mergeability. A maintainer can leave the conflicted PR open and ready while resolving it. If an evaluation throws, the App waits for the remaining queued work before propagating the original first error. The workflow reports a failure even if another PR received a passing check. A single-PR review still returns its own result. Inspect each head for additional failures and follow the [recovery procedure](review-operations.md#trust-boundaries-and-recovery).

## Check a blocked PR

1. Confirm the PR is ready and targets main. If GitHub is still computing mergeability, wait for the next refresh. Resolve any conflicts on the topic branch. If main advanced, integrate it with a signed merge on the topic branch.
2. Check the [signed declaration](../../CONTRIBUTING.md#submit-and-review) on the latest commit. Only consent after checking all changed files for private information.
3. Wait for the [three laptop checks](review-operations.md#laptop-check-migration) on that commit. For native review, verify the [connector receipt](review-operations.md#how-to-verify-a-receipt). Check the App issuer and the reviewed commit before relying on any result.
4. If the shared run failed, inspect all affected PRs. Never bypass a failed check or retry a paid attempt to recover from an outage.

If **OpenAI review** still shows **In progress** after the trusted job exits, check the exact head, App issuer and run timestamps. The receipt alone proves neither a verdict nor whether the provider charged for the attempt. Follow the recovery procedure before authorizing a fresh signed head. Leave the interrupted receipt intact.
