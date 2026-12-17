# Troubleshoot a shared policy refresh

The App first posts a failing policy check on every open PR. If it cannot confirm all those writes, it stops before verifying reviews. A missing declaration, stale base or incomplete CI keeps that PR blocked without a paid request.

An `AggregateError` with `Incomplete invalidation` means the App could not read or revoke every head. No results are approved in that batch. A subsequent refresh reads all open PRs again.

Once revocation succeeds, verifications run in queue order. If GitHub returns a null merge commit, the App leaves that PR blocked and continues to the next PR. This can happen during a merge conflict or while GitHub computes mergeability. A maintainer can leave the conflicted PR open and ready while resolving it. If an evaluation throws, the App waits for the remaining queued work before propagating the original first error. The workflow reports a failure even if another PR received a passing check. A single-PR review still returns its own result. Inspect each head for additional failures and follow the [recovery procedure](review-operations.md#trust-boundaries-and-recovery).

## Identify the failed stage

When the workflow reports incomplete verification, freeze merges. The line above the warning names the failed stage. The command keeps exception text, PR contents and credentials out of these messages.

| Log message | What to check |
| --- | --- |
| `Configuration failed.` | Check the trusted main ref, workflow event, first attempt, activation, installation ID and presence of the private key. |
| `App authentication failed.` | Verify the App identity, installation scope, permissions and token issuance. |
| `PR discovery failed.` | Check GitHub access and pagination for the open PR list. Revocation has not started. |
| `Check revocation failed.` | Check PR reads and check writes. Earlier approvals may still be visible. The App did not start evaluating this batch. |
| `PR evaluation failed.` | Inspect each head for missing evidence or a failed publication. Other PRs may have received results. |

Follow the [recovery procedure](review-operations.md#trust-boundaries-and-recovery) before resuming merges. A blocked PR by itself does not mean the refresh failed.

## Check a blocked PR

1. Confirm the PR is ready and targets main. If GitHub is still computing mergeability, wait for the next refresh. Resolve any conflicts on the topic branch. If main advanced, integrate it with a signed merge on the topic branch.
2. Check the [signed declaration](../../CONTRIBUTING.md#submit-and-review) on the latest commit. Only consent after checking all changed files for private information.
3. Wait for the [three laptop checks](review-operations.md#laptop-check-migration) on that commit. For native review, verify the [connector receipt](review-operations.md#how-to-verify-a-receipt). Check the App issuer and the reviewed commit before relying on any result.
4. If the shared run failed, inspect all affected PRs. Never bypass a failed check or retry a paid attempt to recover from an outage.

If a connector request stalls, inspect the latest head and the Mac agent’s reservation. Leave the reservation intact. A policy refresh can verify a late receipt without sending a second request.
