# Review operations

The [GitHub workflow](../../.github/workflows/openai-policy.yml) verifies [native Codex reviews](#native-review-verification). The private review App authenticates GitHub reads and signs checks with a distinct issuer. No review API key is required.

## How approval works

1. Keep the PR in draft while preparing it. After disclosure approval, include the [signed declaration](../../CONTRIBUTING.md#submit-and-review) on every new head. Only ready, same-repository maintainer PRs qualify. External work stays blocked.
2. The private laptop job finishes independently of the public policy workflow. [Review notifications](../../.github/workflows/openai-signal.yml), completed Native parity, Quality or Dependencies runs, pushes to main and a 15-minute schedule trigger refreshes. After the private job finishes or a draft becomes ready, wait for the next refresh or run `gh workflow run openai-policy.yml --ref main` without inputs. This refresh checks all eligible PRs without requesting a review.
3. The job checks out its trusted main revision. It ignores PR artifacts and never runs PR code. It posts a failing policy check before inspecting current GitHub evidence, including signatures, author, branch freshness, competing heads, objections, threads, pinned workflows and all three CI jobs.
4. Check the revision for private data before consenting. The GitHub connector receives the changes and revision identifiers, uses Codex capacity and publishes findings. Treat the results as untrusted input.
5. The App rechecks PR evidence before and after publishing **kubecmdr-policy**. The [branch rules](branch-protection.md) require four checks from the same App on the current head, listed under [laptop checks](#laptop-check-migration). No human approval is required for the sole maintainer. Existing change requests and unresolved threads still block merging. The App checks the pinned maintainer ID against the PR author and every incoming commit’s author and committer before approval. Any co-author trailer or fork blocks review.

## Native review verification

Follow the [repository review rules](../../AGENTS.md#code-review-rules) when assessing [Codex feedback](https://developers.openai.com/codex/integrations/github/). Check the affected callers and tests against the reviewed commit. Keep credentials and real cluster data out of public comments. Resolving a thread does not replace the required App checks.

Keep both `NATIVE_REVIEW_ENABLED=true` and `OPENAI_REVIEW_ENABLED=true`. The latter also runs the policy App. Marking a PR ready alone does not start a review.

1. Choose one delivery method before signing. Both require explicit authorization and `Review-OpenAI: native` on the signed head. Only automatic delivery uses `Review-Request`. See the [complete commit message example](../../CONTRIBUTING.md#submit-and-review).
2. For automatic delivery, mark the PR ready. After the private laptop checks pass, the Mac agent posts one public `@codex review` as the maintainer. Keep the revision and comments stable. GitHub targets the PR, so a push during delivery could send a different revision.
3. Wait for the [summary and separate receipt](#how-to-verify-a-receipt) and all four App checks on the current commit. If the branch changes, follow [Review after a branch update](review-refresh.md#review-after-a-branch-update).

On [PR #69](https://github.com/dadasco/kubecmdr/pull/69), the connector supplied a [separate receipt](https://github.com/dadasco/kubecmdr/pull/69#issuecomment-7788921690) for `225b654b2c` before the [policy check passed](https://github.com/dadasco/kubecmdr/actions/runs/49929664136).

### Request a review manually

Use this procedure when the Mac cannot deliver a request, for example when the fix for the requester itself is still under review. For ordinary maintainer PRs, start with a signed, authorized head without a `Review-Request` line. For a [signed integration](cla-review.md#review-a-signed-integration), pause the requester before marking the PR ready and retain the mandatory `Review-Request` line naming the integration PR. Verify that nobody has sent or reserved a request before proceeding.

1. Wait for the three [laptop checks](#laptop-check-migration) to pass. Pause the idle [Mac requester](#operate-the-mac-requester). Confirm the ready PR still targets current main and the head matches the authorized SHA.
2. Check the PR timeline, local log and attempts directory. If any request may already have been sent or is pending, stop. Keep any reservation and wait for evidence.
3. Reserve the full head SHA by creating its directory in the same owner-only attempts directory the agent uses. Stop if creation fails, including when the directory already exists. Post `@codex review` once as the maintainer. Keep the reservation even on timeout.
4. Resume the agent on every exit path. Verify the [receipt](#how-to-verify-a-receipt) before relying on the result.

### Operate the Mac requester

Use one awake Mac with Node 26 and the maintainer’s GitHub CLI login. The login agent `com.dadasco.kubecmdr.native-review` runs `governance/native-request.mjs --send /absolute/private/attempts KEYID` every two minutes. Supply the 16 uppercase hex digits of the approved signing key ID.

The agent reads GitHub metadata without running PR code. It skips forks, drafts, mismatched signatures, changed main, ambiguous history, comments after the head and timelines over 97 selected events. A directory named for the full head SHA reserves the attempt before sending. Never clear a reservation or retry that head.

Use these commands to pause and resume the agent. Wait until it is idle before stopping it.

| Action | Command |
| --- | --- |
| Check state and loaded arguments | `launchctl print gui/$(id -u)/com.dadasco.kubecmdr.native-review` |
| Pause | `launchctl bootout gui/$(id -u)/com.dadasco.kubecmdr.native-review` |
| Resume | `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.dadasco.kubecmdr.native-review.plist` |

### Update the pinned Mac copy

Merging a requester fix into main leaves the installed Mac copy unchanged. For example, [PR #72](https://github.com/dadasco/kubecmdr/pull/72) fixed how the requester handles a summary edited in place. GitHub keeps the original comment position even when Codex updates the summary to name a later commit. The requester accepts a completed summary edited by the connector for an earlier signed revision of the PR. A summary for the current head still blocks a duplicate.

1. From a clean checkout of a verified protected main revision containing the fix, run `node --test scripts/native-request.test.mjs`. These tests use synthetic data and send no requests.
2. Record the paths to the current copy and attempts directory, then [pause the idle agent](#operate-the-mac-requester).
3. Install the requester and its local imports from that same revision outside PR checkouts. Point the login agent at the new copy. Preserve the signing key ID and the existing owner-only attempts directory, including all reservations.
4. Resume the agent. Verify the loaded arguments point to the new copy and the original attempts directory. Avoid a live test request.

### How to verify a receipt

The App reads GitHub directly. It requires the pinned bot and integration, a bot-edited v1 summary with the full head SHA and no findings, and one unedited clean receipt. The security review must either have all four fields set to null (unused) or be complete on that same commit with both finding flags false. Partial or unknown results block the check.

A code or security review command from any commenter, including an edit, must predate the clean receipt. The verifier ignores command examples in the authenticated summary and receipt. The receipt displays ten characters. The App checks its authenticated comment ID against GitHub’s PR timeline. The last full commit ID before the receipt must match both the current head and the connector summary. Any duplicate prefix, rewritten branch, missing commit or incomplete timeline blocks approval. The verifier supports up to 100 combined commit, issue comment and comment deletion events. A deletion must precede the receipt in both timeline order and time. A non-summary comment edited at or after the receipt also blocks approval, even when no review command remains visible. Obtain a fresh authorized review after such an event.

If a matching receipt is rejected, compare the summary’s GraphQL `lastEditedAt` and REST `updated_at`. Even a one-second difference blocks verification. The App separately checks that the PR includes current main and that its CI results are current. It rereads both the PR head and main after connector verification and immediately before publishing success. A retargeted PR, ambiguous result, missing editor or changed format blocks verification.

### Test and recover verification

Verify rejection with no review, a stale head, copied comments, findings, unresolved threads and failed CI. Verify success on a clean eligible head, then push another signed change and confirm the old result cannot clear it. Check the ruleset and issuer IDs. Never merge a test PR to demonstrate rejection.

The connector format is observed behavior. In native mode every PR conversation comment creation, edit or deletion requests a refresh regardless of author or text. The notification job runs a fixed command without reading comment bodies. Wait for the refreshed App result before merging after any comment change. During an incident pause merges, disable native verification, run a fresh policy workflow on protected main and verify affected checks are failing. Changing the variable alone does not revoke previous successes.

## Prepare the service

1. Run npm run test:scripts and node governance/prepare.mjs from trusted main. Verify both private Apps separately. Leave webhooks off. Limit the review installation to this repository and the designated private build repository with checks write and read-only metadata, contents, pull requests and Actions. Issue separate scoped tokens. Only the public token may request checks write.
2. Rehearse with separate test credentials before production provisioning. Require effective main protection and activation approval before creating the App key. Keep the release App uninstalled during source-only operation.
3. Restrict **openai-policy** to main alone, exclude tags and disable administrator bypass. Store only POLICY_PRIVATE_KEY as a secret and POLICY_INSTALLATION_ID as a variable. Leave the retired API credentials absent. Disable automatic code review on ready for this repository so only the explicit request consumes capacity.
4. Rehearse on an authorized disposable repository with separate test credentials, synthetic files and reviewed test identity pins. Test rejection of unsigned, stale, competing, fork, missing-consent, human-only and wrong-issuer evidence. Confirm failed reviews block merging, a fresh signed head gets a fresh review and repeated refreshes reuse the receipt.
5. Keep the retired OPENAI_POLICY_ENABLED variable absent from repository and organization scopes so historical runs cannot activate. Reject inherited activation settings. Review jobs accept first attempts only. Dispatch a fresh run from current protected main instead of rerunning old jobs. Only after approval set the repository variables OPENAI_REVIEW_ENABLED and NATIVE_REVIEW_ENABLED to true during the [controlled cutover](publication.md). Verify environment restrictions, issuer IDs, the positive path and all mandatory checks before allowing merges.

## Trust boundaries and recovery

If the workflow reports incomplete verification, [identify the failed stage](review-refresh.md#identify-the-failed-stage). If one PR stays blocked while others receive results, [troubleshoot the shared refresh](review-refresh.md). A merge conflict on one PR does not require moving it to draft.

The Responses API and API-backed Codex Action are retired. Historical release verification can still read their checks. New PRs using the old selectors cannot pass. A policy refresh only reads existing review evidence.

On interruption, missing evidence, unexpected output or configuration drift, freeze merges. Disable new requests, inspect the App checks and Actions run privately and rotate exposed keys. Disabling the job does not revoke prior successes. Restore trusted settings and verify on a fresh signed head before resuming. Never bypass a failed check.

## Laptop check migration

The [main ruleset](https://github.com/dadasco/kubecmdr/rules/29527607) requires four App-issued checks and two GitHub Actions checks on a branch up to date with main. There is no bypass.

| Check | What to verify |
| --- | --- |
| `laptop/docs-release` | Documentation, formatting, script tests and release structure |
| `laptop/unit-tests` | Web build, type checking, Vitest and Rust library tests |
| `laptop/dependencies` | Dependency comparison against protected main, with a full scan when inputs change |
| `kubecmdr-policy` | Eligible signed commits, current CI evidence and authorized review |
| `parity-macos` and `parity-windows` | Successful native suites on both platforms in one pinned run for the current PR head and base |

The public policy workflow runs on GitHub. The private controller starts a one-job runner on the Mac. An idle Mac need not show an online runner. Never register the laptop on the public repository.

The App uses a separate installation token scoped to the private build
repository with Actions and metadata read access. It checks the latest
matching dispatch, immutable controller revision, exact public PR number,
base and head, actor, first attempt, runner slot and successful job steps.
One job runs all three checks sequentially, so a failed step blocks all
three results. The public checks expose no private logs. A missing laptop,
incomplete API response or unavailable runner cannot clear the gate.
Refresh on protected main after a job finishes or wait for the next policy
schedule. Do not retry an old dispatch. Start a fresh private job.

### Controller transition

Require the pinned controller commit on both the private run and its job. A matching source tree alone cannot authorize either a maintainer or a guest build. Keep guest evidence separate.

For a controller change, freeze other merges, releases and controller edits. Review the replacement and verify the private merge parents, signature and tree before switching the Mac launcher and native review agent. Verify a fresh run against the exact new pin and remove any temporary migration allowance before resuming merges. Stop on drift or incomplete evidence. Leave external merges closed.

### Laptop isolation

Both the controller and the policy App treat the entire `cla-integration/` branch namespace as external, including mixed-case names and drafts. Verify the three laptop checks against the integration revision’s guest job. A successful guest job never clears the external policy hold.

The Mac launcher verifies every incoming maintainer commit with GitHub
and the pinned local signing key before native execution. External work
runs inside a disposable Linux VM without host shares or credentials.
Guest results cannot qualify for a maintainer merge. During laptop-only
operation, the external Quality workflow is disabled. External web builds run inside the guest. Native Mac
builds for external changes wait until hosted builds resume. Never run
external code as the Mac user. External contributions remain on hold.
Use the [laptop-only settings check](branch-protection.md#check-the-live-settings)
during this pause. It checks GitHub configuration only. Verify the runner
and current job results separately. To resume external builds, enable
Quality without changing the workflow pins or required checks and rerun
the source-only settings check without `--laptop-only`.

### Verify replacement coverage

The verifier landed in [#79](https://github.com/dadasco/kubecmdr/pull/79).
On [the switch PR](https://github.com/dadasco/kubecmdr/pull/80), the
[initial check](https://github.com/dadasco/kubecmdr/actions/runs/49912489662)
reported all three laptop contexts as failed while the job was incomplete.
The [next check](https://github.com/dadasco/kubecmdr/actions/runs/49912895710)
verified all three on the same signed revision. The draft still failed policy.

On 16 December 2026 the maintainer verified that the [main ruleset](https://github.com/dadasco/kubecmdr/rules/29527607)
required all three App results alongside all four prior requirements,
with no bypass. The later six-check rollout retains these four App checks and adds both native jobs.

The private job runs the documentation and release checks, builds the
web assets, type checks, runs Vitest and the Rust library tests, and checks
the dependency diff with the protected base scanner. A separate local
daily scan checks the whole protected main branch even without a PR.
The private login agent checks for a successful scan on the current UTC
day every two minutes while the Mac is awake, including after sleep.
It runs the daily scanner first. The scanner records a success marker
only after the image checks. The agent then runs the read-only
[coverage check](../../.github/laptop-ci.mjs) before opening the PR queue.
Only a zero exit permits dispatch to the private signed or guest workflow.

Run `node .github/laptop-ci.mjs <daily-report-directory>` with GitHub CLI
authenticated for ruleset read access. The command checks the live App
requirements, dated marker, both target inventories and error list. It
prints the scanned commit on success. It needs no private controller code
and cannot launch a job. Install a reviewed, hash-pinned copy outside PR
checkouts for unattended use. Never execute a candidate copy with credentials.

The first successful scan of the day
covers the protected revision at scan time. The operator verified
a separate full scan at `0d15f4e` with 806 components and zero blockers.
Verify the UTC date, commit and report before cutover. After downtime
ensure a successful full scan for the current UTC day before resuming.
If either the daily scan or PR controller is unavailable, stop merges
and restore coverage. A passing PR comparison alone cannot establish
that the daily scan ran.

Before changing either public workflow, update the verifier to recognize
the new pair. A partial replacement or a return to hosted evidence blocks
approval. Verify the replacement on a signed PR before retiring any
required check. Keep the independent review gate and stop on rule drift.
