# Review operations

**Staged and disabled.** The [GitHub-hosted job](../../.github/workflows/openai-policy.yml) calls the [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create) directly. No webhook endpoint or separate worker is needed. The private review App authenticates GitHub reads and signs checks with a distinct issuer.

## How approval works

1. Keep the PR in draft while preparing it. After activation and disclosure approval, include the [signed declaration](../../CONTRIBUTING.md#submit-and-review) on every new head. Only ready, same-repository maintainer PRs qualify. External work stays blocked.
2. Completion of quality, dependency or [review notifications](../../.github/workflows/openai-signal.yml) triggers a refresh. Pushes to main, manual runs on main and a 15-minute schedule also refresh open PRs. Use a manual run after marking a draft ready if CI already finished.
3. The job checks out its trusted main revision. It ignores PR artifacts and never runs PR code. It posts a failing policy check before inspecting current GitHub evidence, including signatures, author, branch freshness, competing heads, objections, threads, pinned workflows and all three CI jobs.
4. The job sends paths, modes, complete old and new text of changed files and revision identifiers. It rejects incomplete trees, binary or unsupported content, over 100 files or over 96,000 serialized bytes. Inspect both versions for private data before consenting. Requests disable response storage and tools. Provider retention policies still apply. Treat model findings as untrusted and potentially visible to everyone with repository access.
5. Inspect **OpenAI review** under Checks for blocking findings. Only a complete structured pass for this head can satisfy the review step. The App rechecks PR evidence before and after publishing **kubecmdr-policy**. The [branch rules](branch-protection.md) also require an independent GitHub approval. A sole author cannot approve their own PR.

## Prepare the service

1. Run npm run test:scripts and node governance/prepare.mjs from trusted main. Verify both private Apps separately. Leave webhooks off. Limit the review installation to this repository with checks write and read-only metadata, contents, pull requests and Actions.
2. Approve disclosure, model, costs and output visibility. Use a dedicated OpenAI project key restricted to creating responses. Configure usage monitoring and rate limits. Project budget alerts alone cannot enforce a hard spending ceiling. Keep disabled if a required hard limit is unavailable.
3. Protect the **openai-policy** GitHub environment with a custom branch rule for main only. Exclude tags and disable bypass where available. If this restriction is unavailable, stop. Set environment secrets OPENAI_API_KEY and POLICY_PRIVATE_KEY and environment variables OPENAI_MODEL and POLICY_INSTALLATION_ID. Never expose the keys through repository or organization secrets. Use an approved Structured Outputs model. Keep the release credential separate.
4. Rehearse on an authorized disposable repository with separate test credentials, synthetic files and reviewed test identity pins. Test rejection of unsigned, stale, competing, fork, missing-consent, human-only and wrong-issuer evidence. Confirm failed reviews block merging, a fresh signed head gets a fresh review and repeated refreshes reuse the receipt.
5. Only after approval set the repository variable OPENAI_POLICY_ENABLED to true during the [controlled cutover](publication.md). Verify environment restrictions, issuer IDs, the positive path and all mandatory checks before allowing merges.

## Trust boundaries and recovery

The App records an attempt before sending. The receipt binds repository, PR, base, head, model, prompt and file contents. A refresh reuses an exact completed result. Each request has a 90-second timeout and 3,000 output token limit. There is no automatic paid retry after a recorded failure. A new signed head can incur another charge.

On interruption, missing evidence, unexpected output or configuration drift, freeze merges. Disable new requests, inspect the App checks and Actions run privately and rotate exposed keys. Disabling the job does not revoke prior successes. Restore trusted settings and verify on a fresh signed head before resuming. Never bypass a failed check.
