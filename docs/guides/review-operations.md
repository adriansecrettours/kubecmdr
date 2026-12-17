# Review operations

The [GitHub workflow](../../.github/workflows/openai-policy.yml) verifies [native Codex reviews](#native-review-verification) and supports direct [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create) and opt-in [Codex reviews](#codex-review). The private review App authenticates GitHub reads and signs checks with a distinct issuer.

## How approval works

1. Keep the PR in draft while preparing it. After disclosure approval, include the [signed declaration](../../CONTRIBUTING.md#submit-and-review) on every new head. Only ready, same-repository maintainer PRs qualify. External work stays blocked.
2. The private laptop job finishes independently of the public policy workflow. [Review notifications](../../.github/workflows/openai-signal.yml), completed public Quality or Dependencies runs, pushes to main and a 15-minute schedule trigger refreshes. After the private job finishes or a draft becomes ready, wait for the next refresh or run `gh workflow run openai-policy.yml --ref main` without inputs. This refresh checks all eligible PRs and can start authorized direct reviews.
3. The job checks out its trusted main revision. It ignores PR artifacts and never runs PR code. It posts a failing policy check before inspecting current GitHub evidence, including signatures, author, branch freshness, competing heads, objections, threads, pinned workflows and all three CI jobs.
4. For direct API and Codex Action reviews the job sends paths, modes, complete old and new text of changed files and revision identifiers. It rejects incomplete trees, binary or unsupported content, or over 100 files. The combined old and new records may contain up to 96,000 serialized bytes for Codex or 1,000,000 bytes for a direct API review. Inspect both versions for private data before consenting. Direct requests disable response storage and tools. Provider retention policies still apply. Treat model findings as untrusted and potentially visible to everyone with repository access.
5. For direct API and Codex Action reviews inspect **OpenAI review** under Checks for blocking findings. Only a complete structured pass for this head can satisfy the review step. The App rechecks PR evidence before and after publishing **kubecmdr-policy**. The [branch rules](branch-protection.md) require four checks from the same App on the current head, listed under [laptop checks](#laptop-check-migration). No human approval is required for the sole maintainer. Existing change requests and unresolved threads still block merging. The App checks the pinned maintainer ID against the PR author and every incoming commit’s author and committer before disclosure. Any co-author trailer or fork blocks review.

## Native review verification

Follow the [repository review rules](../../AGENTS.md#code-review-rules) when assessing [Codex feedback](https://developers.openai.com/codex/integrations/github/). Check the affected callers and tests against the reviewed commit. Keep credentials and real cluster data out of public comments. Resolving a thread does not replace the required App checks.

Native verification is active. On [PR #69](https://github.com/dadasco/kubecmdr/pull/69), the connector supplied a [separate receipt](https://github.com/dadasco/kubecmdr/pull/69#issuecomment-7788921690) for `225b654b2c` before the [policy check passed](https://github.com/dadasco/kubecmdr/actions/runs/49929664136). Direct API review remains available by separate consent.

1. Keep both `NATIVE_REVIEW_ENABLED=true` and `OPENAI_REVIEW_ENABLED=true`. The latter also runs the policy App.
2. On the signed head, use one `Review-OpenAI: native` declaration with the usual impact and documentation lines. The App verifies GitHub evidence without falling back to the direct API. The connector has separate usage limits.
3. Automatic review on ready is off for this repository. Open a draft to get the PR number. With explicit authorization, add `Review-Request: 123` to the same signed commit as the native declaration, substituting the actual PR number. Mark it ready and leave the branch and comments unchanged. The Mac agent posts one public `@codex review` as the maintainer after the private checks pass. GitHub comments target a PR, so a push during delivery could send a different revision. Never run a parallel manual request.
4. Wait for a separate receipt and all four checks. A summary or reaction alone leaves the PR blocked. Without the request line the agent stays idle. For manual operation pause the agent first and confirm no request was attempted or pending before using separately authorized capacity.

### Operate the Mac requester

Use one awake Mac with the maintainer’s GitHub CLI login. Pin the requester and its local imports to a verified protected main commit outside PR checkouts. Run Node 26 with `governance/native-request.mjs --send /absolute/private/attempts KEYID` every two minutes under the user login agent `com.dadasco.kubecmdr.native-review`. Supply the 16 uppercase hex digits of the approved signing key ID. Preserve the same owner-only attempts directory across upgrades. Stop with `launchctl bootout gui/$(id -u)/com.dadasco.kubecmdr.native-review` and resume with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.dadasco.kubecmdr.native-review.plist`.

The agent reads GitHub metadata without running PR code. It skips forks, drafts, mismatched signatures, changed main, ambiguous history, comments after the head and timelines over 97 selected events. Check the rules, flags, login, build and signed message if no attempt appears. A directory named for the head reserves the attempt before sending. If delivery is uncertain, inspect the PR and local log. Never clear a reservation or retry that head. Obtain new consent for a fresh signed revision.

### How to verify a receipt

The App reads GitHub directly. It requires the pinned bot and integration, a bot-edited v1 summary with the full head SHA and no findings, and one unedited clean receipt. The security review must either have all four fields set to null (unused) or be complete on that same commit with both finding flags false. Partial or unknown results block the check.

A code or security review command from any commenter, including an edit, must predate the clean receipt. The verifier ignores command examples in the authenticated summary and receipt. The receipt displays ten characters. The App checks its authenticated comment ID against GitHub’s PR timeline. The last full commit ID before the receipt must match both the current head and the connector summary. Any duplicate prefix, rewritten branch, missing commit or incomplete timeline blocks approval. The verifier supports up to 100 combined commit, issue comment and comment deletion events. A deletion must precede the receipt in both timeline order and time. A non-summary comment edited at or after the receipt also blocks approval, even when no review command remains visible. Obtain a fresh authorized review after such an event.

If a matching receipt is rejected, compare the summary’s GraphQL `lastEditedAt` and REST `updated_at`. Even a one-second difference blocks verification. The App separately checks that the PR includes current main and that its CI results are current. It rereads both the PR head and main after connector verification and immediately before publishing success. A retargeted PR, ambiguous result, missing editor or changed format blocks verification.

### Test and recover verification

Verify rejection with no review, a stale head, copied comments, findings, unresolved threads and failed CI. Verify success on a clean eligible head, then push another signed change and confirm the old result cannot clear it. Check the ruleset and issuer IDs. Never merge a test PR to demonstrate rejection.

The connector format is observed behavior. In native mode every PR conversation comment creation, edit or deletion requests a refresh regardless of author or text. The notification job runs a fixed command without reading comment bodies. Wait for the refreshed App result before merging after any comment change. During an incident pause merges, disable native verification, run a fresh policy workflow on protected main and verify affected checks are failing. Changing the variable alone does not revoke previous successes.

## Large reviews

Batched reviews constrain the returned head to the exact commit. GPT-5.5 batches use low reasoning effort to leave room for the verdict within the existing 3,000 output tokens. This limit covers both reasoning and the final reply. An incomplete response still blocks merging.

The App reports the failing request number and a fixed category. Check provider usage for quota or output limits, GitHub evidence for revision failures, and the response contract for invalid verdicts. For a 429, match the request time to the project’s API errors and check the individual key’s enforcement status before assuming a transient rate limit. Keep the approved cap unless a change is separately authorized. Never publish raw errors or retry a recorded attempt on the same head.

Only the direct Responses API uses batching. Small reviews use one request. Large reviews can incur 17 charges in the 35-minute job. Each `input` allows 96,000 UTF-8 bytes including revision details. Schema, instructions and HTTP encoding add overhead.

The planner groups related tests and code, splits near declarations, verifies text, line offsets and modes, and replays patches on temporary files. Paths and modes distinguish empty files, additions, deletions and permission changes. Renames appear as removal and addition. Split PRs that exceed line, batch or diff limits.

Up to 16 sequential detail requests must pass before one complete cross-file diff review. The App verifies head, batch, scope and SHA-256 digests of the plan and input. It checks PR and main revisions before each call and verdict. Stale revisions, blocking findings or invalid responses stop review.

## Codex review

Codex is opt-in. After approval, protect a separate `codex-review` environment for main only with the same restrictions as `openai-policy`. Give it only a dedicated, spend-limited `CODEX_API_KEY`. Enable the repository variable `CODEX_REVIEW_ENABLED=true` only after verifying the key, budget, log access and policy App on a disposable repository. Keep `OPENAI_REVIEW_ENABLED` on. Disable Codex and refresh if these controls drift.

1. Obtain approval for a Codex session on the exact head. One session may make multiple API calls. The old and new files, prompts, tool output and findings may appear in Actions logs. Inspect both versions first.
2. Use exactly one `Review-OpenAI: codex` line in the signed head instead of `Review-OpenAI: allow`. Retain the impact and documentation lines. Neither choice authorizes the other.
3. After all three CI checks pass, the pinned maintainer runs **Verify OpenAI policy** from main with `codex_pr` and the full `codex_head` SHA. Leave both blank for a regular refresh. An automatic refresh can reuse a Codex result but cannot start a Codex session.
4. The App verifies the PR and records the attempt. A separate read-only job receives the file records in an empty repository. A fresh trusted job checks the structured verdict, run, revision, receipt and current evidence. Only a verified pass can satisfy **kubecmdr-policy**. Check **OpenAI review** for findings. Missing or interrupted results block merging. Preserve receipts and check usage before seeking fresh consent.

The workflow pins [Codex Action v1.15](https://github.com/openai/codex-action/tree/7c536bb5d85a1862fb9196883f1e73ac7f857114) and its CLI and proxy at 0.178.0 (Apache-2.0, CI only). It uses GPT-5.4 with medium effort and a ten-minute job timeout. Review upstream changes and costs before updating pins.

## Prepare the service

1. Run npm run test:scripts and node governance/prepare.mjs from trusted main. Verify both private Apps separately. Leave webhooks off. Limit the review installation to this repository and the designated private build repository with checks write and read-only metadata, contents, pull requests and Actions. Issue separate scoped tokens. Only the public token may request checks write.
2. Rehearse with separate test credentials before production provisioning. For a [controlled cutover](publication.md#controlled-source-only-cutover), finish private verification first. Require effective permanent main protection and separate activation approval before creating either production key. Keep the release App uninstalled throughout source-only operation. Approve disclosure, model, costs and output visibility. Use a dedicated project with exactly one key restricted to creating responses. At creation, set the approved monthly [hard spend limit](https://developers.openai.com/api/docs/guides/spend-limits) on that key. Verify its saved limit, permissions and the absence of other active keys before activation. A key cap applies only to that key and enforcement can lag. Set usage alerts below the limit. Stop reviews on drift or a quota failure. Revoke the old key before rotation and account for spend already incurred that month. Do not rotate to bypass a cap.
3. Protect the **openai-policy** GitHub environment with a custom branch rule for main only. Exclude tags and disable administrator bypass. If this restriction is unavailable, stop. Set environment secrets OPENAI_API_KEY and POLICY_PRIVATE_KEY and environment variables OPENAI_MODEL and POLICY_INSTALLATION_ID. Never expose the keys through repository or organization secrets. Use an approved Structured Outputs model. Keep the release credential separate.
4. Rehearse on an authorized disposable repository with separate test credentials, synthetic files and reviewed test identity pins. Test rejection of unsigned, stale, competing, fork, missing-consent, human-only and wrong-issuer evidence. Confirm failed reviews block merging, a fresh signed head gets a fresh review and repeated refreshes reuse the receipt.
5. Keep the retired OPENAI_POLICY_ENABLED variable absent from repository and organization scopes so historical runs cannot activate. Reject inherited activation settings. Review jobs accept first attempts only. Dispatch a fresh run from current protected main instead of rerunning old jobs. Only after approval set the repository variable OPENAI_REVIEW_ENABLED to true during the [controlled cutover](publication.md). Verify environment restrictions, issuer IDs, the positive path and all mandatory checks before allowing merges.

## Trust boundaries and recovery

If one PR stays blocked while others receive results, [troubleshoot the shared refresh](review-refresh.md). A merge conflict on one PR does not require moving it to draft.

The App records an attempt before sending. One receipt binds all ordered requests to the PR and revisions. Batched digests have a `b1:` prefix. A refresh reuses an exact completed result, including a failure on the final diff. Partial passes never count as a completed review. If the receipt is still in progress or its request digest differs, the refresh leaves it intact and blocks a second attempt on that head. Each direct request has a 90-second timeout and 3,000 output token limit. There is no automatic paid retry after a recorded failure or interruption. A new signed head can incur another charge.

On interruption, missing evidence, unexpected output or configuration drift, freeze merges. Disable new requests, inspect the App checks and Actions run privately and rotate exposed keys. Disabling the job does not revoke prior successes. Restore trusted settings and verify on a fresh signed head before resuming. Never bypass a failed check.

## Laptop check migration

The [main ruleset](https://github.com/dadasco/kubecmdr/rules/29527607) requires four App-issued checks on a branch up to date with main. There is no bypass.

| Check | What to verify |
| --- | --- |
| `laptop/docs-release` | Documentation, formatting, script tests and release structure |
| `laptop/unit-tests` | Web build, type checking, Vitest and Rust library tests |
| `laptop/dependencies` | Dependency comparison against protected main, with a full scan when inputs change |
| `kubecmdr-policy` | Eligible signed commits, current CI evidence and authorized review |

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

The Mac launcher verifies every incoming maintainer commit with GitHub
and the pinned local signing key before native execution. External work
runs inside a disposable Linux VM without host shares or credentials.
Guest results cannot qualify for a maintainer merge. During laptop-only
operation, the external Quality workflow is disabled. External web builds run inside the guest. Native Mac
builds for external changes wait until hosted builds resume. Never run
external code as the Mac user. External contributions remain on hold.
To resume external builds, enable Quality without changing the workflow
pins or required checks.

### Verify replacement coverage

The verifier landed in [#79](https://github.com/dadasco/kubecmdr/pull/79).
On [the switch PR](https://github.com/dadasco/kubecmdr/pull/80), the
[initial check](https://github.com/dadasco/kubecmdr/actions/runs/49912489662)
reported all three laptop contexts as failed while the job was incomplete.
The [next check](https://github.com/dadasco/kubecmdr/actions/runs/49912895710)
verified all three on the same signed revision. The draft still failed policy.

On 16 December 2026 the maintainer verified that the [main ruleset](https://github.com/dadasco/kubecmdr/rules/29527607)
required all three App results alongside all four prior requirements,
with no bypass. The four App checks above are now the only required contexts.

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
