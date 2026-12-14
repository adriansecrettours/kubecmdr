# Branch and release protection

**Planned only.** Preview the [settings](../../governance/rules.mjs) offline with `node governance/rules.mjs 10 20`. Both numbers are examples. Use verified GitHub App IDs for the policy issuer and a separate release integration, in that order. Installation IDs and bot account IDs are unsuitable.

## Activation and verification

Keep merges and releases frozen during the approved cutover. First complete [review deployment](review-operations.md) and publication clearance. A designated administrator can then apply the repository fields through [repository settings](https://docs.github.com/en/rest/repos/repos#update-a-repository) and each of the other three objects as separate [repository rulesets](https://docs.github.com/en/rest/repos/rules#create-a-repository-ruleset). Activate tag immutability before granting creation access.

- Main requires a PR, a current base, verified signatures, resolved discussions and a merge commit. Nobody can bypass these rules, force push or delete main. Native approvals stay at zero so the trusted App can enforce conditional human review. Only its `kubecmdr-policy` result counts. It verifies all three PR jobs listed in review operations. External merges remain blocked pending approved terms and verification.
- Only the release App may create v* tags. Before granting it access, verify that it checks the [release contract](../releasing.md), including exact version and reviewed main commit. Even that App cannot replace or delete a matching tag.
- GitHub automatically deletes eligible merged branches in this repository. Fork owners should check for outstanding work and remove their own merged branches. Always start with a fresh name.

Read back repository details and each full ruleset by ID with administration access. Pass these responses as `{ repository, main, creation, immutable }` to `drift(desiredRules(appId, releaseActorId), actual)`. Investigate every returned field path, missing response or hidden bypass list. Inspect inherited and additional rules separately. Record IDs and results privately. On a disposable repository verify a valid merge, blocked stale and unsigned PRs, rejection of a wrong issuer and denial of unauthorized tag creation and all tag modifications. Confirm effective blocking on a fresh test PR before resuming.

## Incident recovery

Freeze merges and releases on drift or outage. Preserve evidence privately, revoke compromised access and restore the last reviewed settings and service. Repeat readback, refresh affected PRs and retest before lifting the freeze. Never bypass checks. Revert faulty changes through a signed PR and correct a bad release with a new reviewed version.
