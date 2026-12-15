# Review operations

When enabled, the [GitHub-hosted job](../../.github/workflows/openai-policy.yml) calls the [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create) directly. No webhook endpoint or separate worker is needed. The private review App authenticates GitHub reads and signs checks with a distinct issuer.

## How approval works

1. Keep the PR in draft while preparing it. After activation and disclosure approval, include the [signed declaration](../../CONTRIBUTING.md#submit-and-review) on every new head. Only ready, same-repository maintainer PRs qualify. External work stays blocked.
2. Completion of quality, dependency or [review notifications](../../.github/workflows/openai-signal.yml) triggers a refresh. Pushes to main, manual runs on main and a 15-minute schedule also refresh open PRs. Use a manual run after marking a draft ready if CI already finished.
3. The job checks out its trusted main revision. It ignores PR artifacts and never runs PR code. It posts a failing policy check before inspecting current GitHub evidence, including signatures, author, branch freshness, competing heads, objections, threads, pinned workflows and all three CI jobs.
4. The job sends paths, modes, complete old and new text of changed files and revision identifiers. It rejects incomplete trees, binary or unsupported content, over 100 files or over 96,000 serialized bytes. Inspect both versions for private data before consenting. Requests disable response storage and tools. Provider retention policies still apply. Treat model findings as untrusted and potentially visible to everyone with repository access.
5. Inspect **OpenAI review** under Checks for blocking findings. Only a complete structured pass for this head can satisfy the review step. The App rechecks PR evidence before and after publishing **kubecmdr-policy**. The [branch rules](branch-protection.md) require the App-issued result and three Actions checks. No human approval is required for the sole maintainer. Existing change requests and unresolved threads still block merging. The App checks the pinned maintainer ID against the PR author and every incoming commit’s author and committer before disclosure. Any co-author trailer or fork blocks review.

## Prepare the service

1. Run npm run test:scripts and node governance/prepare.mjs from trusted main. Verify both private Apps separately. Leave webhooks off. Limit the review installation to this repository with checks write and read-only metadata, contents, pull requests and Actions.
2. Rehearse with separate test credentials before production provisioning. For a [controlled cutover](publication.md#controlled-source-only-cutover), finish private verification first. Require effective permanent main protection and separate activation approval before creating either production key. Keep the release App uninstalled throughout source-only operation. Approve disclosure, model, costs and output visibility. Use a dedicated project with exactly one key restricted to creating responses. At creation, set the approved monthly [hard spend limit](https://developers.openai.com/api/docs/guides/spend-limits) on that key. Verify its saved limit, permissions and the absence of other active keys before activation. A key cap applies only to that key and enforcement can lag. Set usage alerts below the limit. Stop reviews on drift or a quota failure. Revoke the old key before rotation and account for spend already incurred that month. Do not rotate to bypass a cap.
3. Protect the **openai-policy** GitHub environment with a custom branch rule for main only. Exclude tags and disable administrator bypass. If this restriction is unavailable, stop. Set environment secrets OPENAI_API_KEY and POLICY_PRIVATE_KEY and environment variables OPENAI_MODEL and POLICY_INSTALLATION_ID. Never expose the keys through repository or organization secrets. Use an approved Structured Outputs model. Keep the release credential separate.
4. Rehearse on an authorized disposable repository with separate test credentials, synthetic files and reviewed test identity pins. Test rejection of unsigned, stale, competing, fork, missing-consent, human-only and wrong-issuer evidence. Confirm failed reviews block merging, a fresh signed head gets a fresh review and repeated refreshes reuse the receipt.
5. Keep the retired OPENAI_POLICY_ENABLED variable absent from repository and organization scopes so historical runs cannot activate. Reject inherited activation settings. Review jobs accept first attempts only. Dispatch a fresh run from current protected main instead of rerunning old jobs. Only after approval set the repository variable OPENAI_REVIEW_ENABLED to true during the [controlled cutover](publication.md). Verify environment restrictions, issuer IDs, the positive path and all mandatory checks before allowing merges.

## Review limits

Set these optional GitHub Actions variables in the protected `openai-policy` environment. Missing or empty values use the defaults. Use decimal integers without signs, spaces or leading zeros. Invalid settings block review before the App claims a paid attempt. The job log names the invalid variable.

| Variable | Default | Accepted values |
| --- | --- | --- |
| `OPENAI_REASONING_EFFORT` | `low` | `none`, `low`, `medium`, `high`, `xhigh` |
| `OPENAI_MAX_OUTPUT_TOKENS` | 12000 | 1–25000 tokens per request |
| `OPENAI_TIMEOUT_SECONDS` | 180 | 1–300 seconds per request |

Choose an effort and budget supported by the approved model. The output cap includes reasoning and the visible verdict. A model can exhaust the cap before returning a verdict and still incur charges. Approve cost changes before increasing limits. The job timeout remains ten minutes. The App accounts for time spent waiting on the provider separately from its three-minute evidence verification window.

## Trust boundaries and recovery

The App records an attempt before sending. Its receipt binds the repository, PR, base, head, model, prompt, file contents and effective review settings. Only an exact completed result can be reused. A changed setting, prior receipt format or interrupted attempt cannot authorize a second call on that head. A new signed head can incur another charge.

For **Review unavailable**, inspect the OpenAI review check and job log. A token limit means the model ran out of output space. Check usage and the approved reasoning budget. For HTTP 429 inspect quota and rate limits. For a timeout or network failure check service health. For an invalid response verify the model supports the requested schema. Diagnostics use fixed categories, numeric HTTP status and available input, output and reasoning token counts. They omit raw errors and response bodies. Every unavailable review still blocks merging.

On interruption, missing evidence, unexpected output or configuration drift, freeze merges. Disable new requests, inspect the App checks and Actions run privately and rotate exposed keys. Disabling the job does not revoke prior successes. Restore trusted settings and verify on a fresh signed head before resuming. Never bypass a failed check.
