# Branch and release protection

**Planned only.** Preview the [settings](../../governance/rules.mjs) offline with `node governance/rules.mjs --source-only 10 20` for source publication. Omit `--source-only` only for a separately authorized release configuration. Both numbers are examples. Use verified GitHub App IDs for the policy issuer and a separate release integration, in that order. Installation IDs and bot account IDs are unsuitable.

## Check the live settings

For this private organization repository, [rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) require GitHub Team or Enterprise Cloud. GitHub Free supports these rulesets on public repositories. Follow [publication clearance](publication.md) before changing visibility. Only its [controlled cutover](publication.md#controlled-source-only-cutover) permits staging enforcement across the switch. Increasing the Actions budget does not change plan features.

Use a trusted checkout and an authenticated GitHub CLI with read access to repository administration and Actions. The [setup check](../../governance/release-setup.mjs) makes only GET requests to GitHub.com for `dadasco/kubecmdr`.

- Run `node governance/release-setup.mjs --source-only` to list initial gaps. Without verified App IDs the command always exits nonzero.
- Verify the review installation on this repository alone. Verify the private release registration, its permissions, absence of credentials and absence of an installation. The source-only rules deny all v* tag creation, including by the release App. Run `node governance/release-setup.mjs --source-only "$POLICY_APP_ID" "$RELEASE_APP_ID"` to check the repository identity, default branch, merge settings, main protection and all three permanent rulesets. The check also verifies both OpenAI review workflows, the activation variable and the main-only policy environment. It requires the Windows, macOS and versioned packaging workflows to be manually disabled. Account for temporary freeze rules separately during cutover.
- Investigate every unexpected ruleset or failed read. Verify live policy decisions, issuer identity and tag enforcement. A matching configuration grants no authority to publish or resume work.

The release App controls tag creation. [Production Windows signing](windows.md#configure-release-signing) has a separate identity and verification process.

## Activation and verification

Check the two private Apps against the [review profiles](review-operations.md#prepare-the-service). The rules generator rejects the GitHub Actions issuer for either role. Verify the App identities and installation scope before rendering the final rules.

Keep merges and releases frozen during the approved cutover. First complete the private [review prerequisites](review-operations.md) and isolated tests. Follow the [controlled sequence](publication.md#protect-immediately-and-verify-before-resuming) for production activation after protection. During a controlled cutover, verify both temporary locks before applying permanent settings. A designated administrator can then apply the repository fields through [repository settings](https://docs.github.com/en/rest/repos/repos#update-a-repository) and each of the other three objects as separate [repository rulesets](https://docs.github.com/en/rest/repos/rules#create-a-repository-ruleset). Activate tag immutability before granting creation access.

- Main requires a PR, a current base, verified signatures, resolved discussions and a merge commit. Nobody can bypass these rules, force push or delete main. Set the required GitHub approval count to zero and dismiss stale reviews. GitHub applies this count to every PR, so activate the mandatory App check in the same ruleset under the cutover freeze. Require a fresh OpenAI pass for each signed, authorized head. Require `docs-release`, `unit-tests` and `dependencies` from GitHub Actions and `kubecmdr-policy` from the review App. A human approval cannot replace the App check. The App admits only signed, same-repository PRs by the sole maintainer. Verify that a missing App result, a same-name status from another issuer, an external PR and a new push without a fresh result all block merging. Freeze merges before changing the App requirement or opening external contributions.
- While source-only, nobody may create, update or delete v* tags. Keep the release App uninstalled. For a separately authorized release, verify permanent protection and install the release App only on this repository with contents write and read-only checks, metadata and pull requests. Only then may the creation rule grant that App an exception. Before granting it access, verify that it checks the [release contract](../releasing.md), including exact version and reviewed main commit. Even that App cannot replace or delete a matching tag.
- Enable automatic deletion of eligible merged branches during cutover. Fork owners should check for outstanding work and remove their own merged branches. Always start with a fresh name.

Read back repository details and each full ruleset by ID with administration access. Pass these responses as `{ repository, main, creation, immutable }` to `drift(sourceRules(appId, releaseActorId), actual)` for publication or `drift(desiredRules(appId, releaseActorId), actual)` for release. Investigate every returned field path, missing response or hidden bypass list. Inspect inherited and additional rules separately. Record IDs and results privately. On a disposable repository verify a valid merge, blocked stale and unsigned PRs, rejection of a wrong issuer and denial of unauthorized tag creation and all tag modifications. Confirm effective blocking on a fresh test PR before resuming.

## Incident recovery

Freeze merges and releases on drift or outage. Preserve evidence privately, revoke compromised access and restore the last reviewed settings and policy workflows. Repeat readback, refresh affected PRs and retest before lifting the freeze. Never bypass checks. Revert faulty changes through a signed PR and correct a bad release with a new reviewed version.
