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

Set optional variables in the protected `openai-policy` environment. Empty or missing values use defaults. Use unsigned decimal integers without spaces or leading zeros. The job names invalid variables and stops before claiming a review.

| Variable | Default | Accepted values |
| --- | --- | --- |
| `OPENAI_REASONING_EFFORT` | `low` | `none`, `low`, `medium`, `high`, `xhigh` |
| `OPENAI_MAX_OUTPUT_TOKENS` | 12000 | 1–25000 tokens per request |
| `OPENAI_TIMEOUT_SECONDS` | 180 | 1–300 seconds per request |

Choose model-supported settings and approve cost increases first. Reasoning can exhaust the output cap and incur charges before a verdict. The ten-minute job excludes provider wait time from its three-minute evidence window.

## Trust boundaries and recovery

Before sending, the App records the repository, PR, base, head, model, prompt, files and settings in a receipt digest. Only an exact completed result can be reused. Changed settings and interrupted attempts block another call on that head. A new signed head can incur another charge.

After creating a check, the App reads it back immediately. A failed GitHub read or missing check allows two more reads after 250 ms and 750 ms. Conflicting evidence blocks immediately. The App never retries writes or OpenAI requests.

The job log identifies configuration, App authentication or policy refresh failures. For review errors, check the PR number and stage. A lookup, creation or claim readback failure stops this run before sending. An interrupted receipt from another run or a failure during the provider call, update or completion readback leaves billing uncertain. Check project usage and spend. Keep the receipt intact.

Diagnostics omit raw errors and response bodies. Check token usage against the output cap, HTTP 429 against quota and rate limits, timeouts against provider health and invalid responses against schema support.

On interruption, missing evidence, unexpected output or configuration drift, freeze merges. Disable new requests, inspect the App checks and Actions run privately and rotate exposed keys. Disabling the job does not revoke prior successes. Restore trusted settings and verify on a fresh signed head before resuming. Never bypass a failed check.
