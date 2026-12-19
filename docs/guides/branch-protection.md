# Branch and release protection

**Verify the live protection profile before rollout.** Preview the [settings](../../governance/rules.mjs) offline with `node governance/rules.mjs --source-only 10 20` for source publication. Omit `--source-only` only for a separately authorized release configuration. Both numbers are examples. Use verified GitHub App IDs for the policy issuer and a separate release integration, in that order. Installation IDs and bot account IDs are unsuitable.

## Check the live settings

This repository is public. For private organization repositories, [rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) require GitHub Team or Enterprise Cloud. GitHub Free supports these rulesets on public repositories. Follow [publication clearance](publication.md) before changing visibility. Only its [controlled cutover](publication.md#controlled-source-only-cutover) permits staging enforcement across the switch. Increasing the Actions budget does not change plan features.

Use a trusted checkout and an authenticated GitHub CLI with read access to repository administration and Actions. The [setup check](../../governance/release-setup.mjs) makes only GET requests to GitHub.com for `dadasco/kubecmdr`.

- Run `node governance/release-setup.mjs --source-only` to list initial gaps. Without verified App IDs the command always exits nonzero.
- During the approved [laptop-only period](review-operations.md#laptop-check-migration), run `node governance/release-setup.mjs --source-only --laptop-only "$POLICY_APP_ID" "$RELEASE_APP_ID"`. This requires GitHub workflow 451626181 at `.github/workflows/quality.yml` to be manually disabled. A missing, replaced, active or automatically disabled workflow fails this check. All other source-only requirements still apply. Verify [laptop coverage](review-operations.md#verify-replacement-coverage) separately. Resume the standard check after re-enabling external builds.
- Verify the review installation on this repository and the designated private build repository only. Verify the private release registration, its permissions, absence of credentials and absence of an installation. The source-only rules deny all v* tag creation, including by the release App. Run `node governance/release-setup.mjs --source-only "$POLICY_APP_ID" "$RELEASE_APP_ID"` to check the repository identity, default branch, merge settings, main protection and all three permanent rulesets. The check also verifies both OpenAI review workflows, both activation variables and the main-only policy environment. It requires the Windows, macOS and versioned packaging workflows to be manually disabled. Account for temporary freeze rules separately during cutover.
- Investigate every unexpected ruleset or failed read. Verify live policy decisions, issuer identity and tag enforcement. A matching configuration grants no authority to publish or resume work.

Source-only protection blocks release tag creation even for the release App. [Production Windows signing](windows.md#configure-release-signing) has a separate identity and verification process.

## Activation and verification

Check the two private Apps against the [review profiles](review-operations.md#prepare-the-service). The rules generator rejects the GitHub Actions issuer for either role. Verify the App identities and installation scope before rendering the final rules.

Keep merges and releases frozen during the approved cutover. First complete the private [review prerequisites](review-operations.md) and isolated tests. Follow the [controlled sequence](publication.md#protect-immediately-and-verify-before-resuming) for production activation after protection. During a controlled cutover, verify both temporary locks before applying permanent settings. A designated administrator can then apply the repository fields through [repository settings](https://docs.github.com/en/rest/repos/repos#update-a-repository) and each of the other three objects as separate [repository rulesets](https://docs.github.com/en/rest/repos/rules#create-a-repository-ruleset). Activate tag immutability before granting creation access.

- Main requires a PR, a current base, verified signatures, resolved discussions and a merge commit. Nobody can bypass these rules, force push or delete main. Set the required GitHub approval count to zero and dismiss stale reviews. GitHub applies this count to every PR, so activate the mandatory App check in the same ruleset under the cutover freeze. Require a fresh native Codex pass for each signed, authorized head. Require `laptop/docs-release`, `laptop/unit-tests`, `laptop/dependencies` and `kubecmdr-policy` from the review App, plus both native checks from GitHub Actions. A human approval cannot replace the App check. The App admits only signed, same-repository PRs by the sole maintainer. Verify that a missing App result, a same-name status from another issuer, an external PR and a new push without a fresh result all block merging. Freeze merges before changing the App requirement or opening external contributions.
- While source-only, nobody may create, update or delete v* tags. Keep the release App uninstalled. For a separately authorized release, verify permanent protection and install the release App only on this repository with contents write and read-only checks, metadata and pull requests. Only then may the creation rule grant that App an exception. Before granting it access, verify that it checks the [release contract](../releasing.md), including exact version and reviewed main commit. Even that App cannot replace or delete a matching tag.
- Enable automatic deletion of eligible merged branches during cutover. Fork owners should check for outstanding work and remove their own merged branches. Always start with a fresh name.

Read back repository details and each full ruleset by ID with administration access. Pass these responses as `{ repository, main, creation, immutable }` to `drift(sourceRules(appId, releaseActorId), actual)` for publication or `drift(desiredRules(appId, releaseActorId), actual)` for release. Investigate every returned field path, missing response or hidden bypass list. Inspect inherited and additional rules separately. Record IDs and results privately. On a disposable repository verify a valid merge, blocked stale and unsigned PRs, rejection of a wrong issuer and denial of unauthorized tag creation and all tag modifications. Confirm effective blocking on a fresh test PR before resuming.

## Native parity checks

Require successful `parity-macos` and `parity-windows` results from the [Native parity workflow](../../.github/workflows/parity.yml) for the current revision of every eligible same-repository maintainer PR. Verify both jobs actually ran. A skipped job, missing result or disabled workflow blocks merge. Keep all existing App and laptop requirements. Both native suites must also pass in the versioned build before packaging.

The default comparison requires six checks. The explicit `--native-parity` flag remains equivalent. Native parity runs independently of the external Quality workflow. The policy App verifies the workflow file on main and the PR against the protected blob ID, the active workflow, the unique run for the head, the PR association and both successful job and test-step results. A rerun needs a fresh signed head. A workflow change requires a separately reviewed transition of the trusted definition. Never disable verification to edit the workflow.

On [synthetic lab PR 11](https://github.com/dadasco/kubecmdr-policy-rehearsal/pull/11), GitHub returned a successful workflow with one skipped job. The verifier rejected that evidence, rejected a failed job and accepted a clean pair with the lab identities substituted offline. The lab used Linux fixtures. Production still requires the pinned macOS and Windows jobs.

```sh
node governance/rules.mjs 6214250 6214253
node governance/release-setup.mjs 6214250 6214253
node governance/parity-proof.mjs "$PR" "$BASE_SHA" "$HEAD_SHA" "$RUN_ID"
```

For a source-only deployment use `--source-only` on both settings tools. Keep existing `--laptop-only` or `--check-windows-signing` options on the source-only setup check. Stop on any difference in release authority.

1. For the four-to-six transition, compare the pre-rollout commit's default and explicit parity renderings. Only the required check list may differ. Add the two native contexts bound to GitHub Actions (15368). Keep strict updates, signatures, no bypass, all four App contexts and both tag protections.
2. While the PR is open, independently record the current main and signed PR revisions. Capture the [native evidence](../../governance/parity-proof.mjs) before merging or deleting a branch. GitHub may omit the PR association later. Require both successful jobs from the same attempt, workflow and check suite. Recheck refs and review threads immediately before merging. This diagnostic cannot authorize a merge or establish that a workflow's contents are trusted.
3. Before activation, protect the workflow definition and require the trusted policy App to reject missing, skipped, neutral, failed, stale, spoofed or mixed-attempt results. Exercise those failures and a clean pass on an authorized rehearsal repository. A matching check name alone cannot establish that tests ran. Keep external merges blocked. Forks currently skip native jobs and need a separate isolated test path and review policy.
4. Obtain separate administrator approval. Freeze merges and releases, save the current settings privately, update the default comparison and live rules together, then verify readback and repeat positive and negative probes. On drift or incomplete evidence, retain the freeze, investigate and require approval for recovery. Never weaken a check to unblock a PR.

Require equivalent Windows and macOS functionality for every new or changed feature. Each difference needs explicit maintainer agreement in advance. Record its scope and approval in the PR and review evidence. An exception never waives either test run.

## Incident recovery

Freeze merges and releases on drift or outage. Preserve evidence privately, revoke compromised access and restore the last reviewed settings and policy workflows. Repeat readback, refresh affected PRs and retest before lifting the freeze. Never bypass checks. Revert faulty changes through a signed PR and correct a bad release with a new reviewed version.

## Integration build cache

The native workflow skips the shared download and compiler cache action for integration branches on both platforms. Local compiler caching lasts only for the job. Verify the skipped cache step and successful suites independently. Keep external merges closed until the complete integration path is verified. Reject changes to workflows before pushing any contributor tree to a same-repository branch.
