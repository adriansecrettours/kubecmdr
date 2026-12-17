# Troubleshoot a shared policy refresh

The App first posts a failing policy check on every open PR. If it cannot confirm all those writes, it stops before verifying reviews. A refresh checks existing evidence. It never requests another Codex review.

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

Compare the current head SHA, the base and the checks before deciding whether to request a review. Replace `123` with the PR number. These commands only read GitHub.

```sh
gh pr view 123 --json state,isDraft,baseRefName,baseRefOid,headRefOid,mergeStateStatus
gh pr checks 123
```

| What you see | Next step |
| --- | --- |
| The branch is behind main or has conflicts | [Update the branch](#review-after-a-branch-update). If GitHub is still computing mergeability, wait for the next refresh. |
| All three laptop checks are red | The App can mark all three failed while the single private job is pending. Check the [laptop job](review-operations.md#laptop-check-migration) for this PR, base and head. Refresh after it passes. |
| Laptop checks passed but the agent is idle | Confirm the PR is ready and the signed head includes the [automatic request lines](../../CONTRIBUTING.md#submit-and-review) for this PR. Check the agent log and [installed requester](review-operations.md#update-the-pinned-mac-copy) if Codex edited a previous summary. |
| A request or reservation exists but the receipt is missing | Check the timeline for delivery and the summary for findings. Keep the reservation. If delivery remains uncertain, [obtain fresh consent on a new head](#review-after-a-branch-update). Never retry the same commit. |
| The receipt matches the head but policy is red | Verify the [connector evidence](review-operations.md#how-to-verify-a-receipt), unresolved threads and App issuer. Wait for the refresh triggered by the receipt to finish. |

To refresh the evidence from protected main, run `gh workflow run openai-policy.yml --ref main` without inputs. Check the result on the PR itself. If the workflow reports incomplete verification, [identify the failed stage](#identify-the-failed-stage) and keep merges frozen.

## Review after a branch update

1. If a request is in flight, let it finish before changing the branch. Fetch main and integrate it on the topic branch with a [signed merge](../../CONTRIBUTING.md#submit-and-review). Resolve conflicts and rerun the relevant checks.
2. Review the updated diff and obtain fresh authorization for the new head. If the branch update was already committed without consent, use a signed empty commit with the [review declaration](../../CONTRIBUTING.md#submit-and-review) after approval. Include the request line only for automatic delivery.
3. Push the topic branch and wait for laptop CI on the final SHA. Verify the [new receipt](review-operations.md#how-to-verify-a-receipt) and all four App checks on that SHA. A refresh cannot move an earlier receipt to a new commit.

On [PR #72](https://github.com/dadasco/kubecmdr/pull/72), Codex issued a [clean receipt for `0f701df06e`](https://github.com/dadasco/kubecmdr/pull/72#issuecomment-7800061180). Integrating a documentation change from main changed the head. The final signed commit received [its own receipt for `97de44a851`](https://github.com/dadasco/kubecmdr/pull/72#issuecomment-7800763973) and passed the [policy refresh](https://github.com/dadasco/kubecmdr/actions/runs/50015933663).
