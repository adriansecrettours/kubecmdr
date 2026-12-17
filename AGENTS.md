# Instructions for coding agents

1. Inspect `git status --short --branch` and the user’s constraints. Fetch `origin/main` and start each new task in a separate worktree on a unique fresh branch from that ref. Use `npm run start:task -- NAME` inside the clean detached worktree. Continue an assigned isolated PR branch for the same task. Preserve every unrelated edit and never reset, stash or overwrite someone else’s work.
2. Follow [Contributing](CONTRIBUTING.md) for tools and review. Read [architecture](ARCHITECTURE.md) and the [frontend guide](docs/frontend-guide.md) when relevant. Treat dated plans as history. Keep credentials and real cluster data out of fixtures and reports.
3. Test the changed behavior. Update affected guides and release notes in the same PR. Check documentation with `node scripts/docs.mjs` plus changed Markdown paths. Run the relevant [local checks](CONTRIBUTING.md#prepare-a-workstation). Review the diff and report commands, results, blockers and untested platforms.
4. Sign path-scoped commits. Integrate fetched main with a signed merge when needed. Use a PR against main when authorized to publish. Never bypass checks, push to main, force-push, publish private material or treat missing review as approval. External contributions remain on hold under the [contributor agreement](CLA.md).
5. Keep every new and changed feature equivalent on Windows and macOS, including defaults, protections and recovery. Obtain explicit maintainer agreement before introducing any difference. Document each exception, its scope and approval in the PR and review evidence. Require both native checks to pass before merging.

## Code Review Rules

Report concrete regressions introduced by the diff. Cite the changed line, the conditions that trigger the problem and the observable impact. Check the relevant callers and tests before claiming behavior or coverage is missing.

### Platform parity

Flag platform gates that omit functionality or tests. Check both native results for the current revision and verify explicit prior maintainer agreement for each difference. Missing coverage grants no exception.

### Cluster access and credentials

Trace the selected context, namespace and user through asynchronous operations. Flag writes to the wrong cluster, stale results after a context switch and credentials exposed in logs, errors or persisted UI state. Use synthetic examples only.

### Review and release automation

Check that a passing decision belongs to the intended repository, PR, base and head and comes from the trusted issuer. Flag paths that let untrusted code access secrets, reuse stale approval or repeat a paid request after an interrupted attempt. Distinguish a failure to revoke checks across the batch from a failure evaluating one PR after revocation.
