# kubecmdr documentation and governance implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every change to kubecmdr a documented, tested path through a fresh branch and a protected PR to main.

**Architecture:** Keep guidance and deterministic checks alongside the product. Run builds without secrets and evaluate merge policy through a separately deployed, trusted GitHub App. Prepare publication privately and activate protection during a controlled cutover.

**Tech Stack:** Node 24.2+, node:test, npm, Rust, Tauri, React, GitHub Actions, GitHub App and rulesets.

**Spec:** [Approved design](../specs/2026-12-12-documentation-governance-design.md)

## Global Constraints

- Keep Dadasco’s Business Source License 1.1 and product behavior intact. No release, history rewrite, deletion or automatic publication.
- Use the existing isolated codex/documentation-governance branch for this single bootstrap PR. Fetch main and merge updates with a signed merge before execution and again before merge. Never touch the original checkout.
- Sign each path-scoped commit. Never bypass checks. Use test fixtures and read-only inspections before changing remote settings.
- No paid or hosted service, transfer of private code, CLA adoption or visibility change without the corresponding approval. Keep evidence containing sensitive information outside Git.
- Run all local tasks even if provider selection or legal review is pending. Label planned controls accurately until verified.

## Review Focus

1. A local Markdown link escapes the checkout through a symlink.
2. A lockfile-only version mismatch passes a release build.
3. Two PRs share one head SHA but different review requirements.
4. A dismissed approval arrives after a newer webhook.
5. An expired Actions log leaves an unverified publication risk.

## File map and execution order

Tasks 1–3 deliver the contributor handbook, release contract and branch helper. Tasks 4–5 deliver supply-chain checks and unprivileged builds. Tasks 6–7 implement and connect the independent decision service. Tasks 8–10 cover publication readiness and activation. Each task below lists its owned paths. Use Node’s strict assert and node:test in all .test.mjs files. Run each named test file with node --test before implementation (expect a missing module or failing assertion) and after (expect zero failures). For each commit use git add -- followed by the listed paths and git commit -S -m with the given title and the same path list after --.

---

### Task 1 — Contributor handbook and documentation checks

**Files:** Create ARCHITECTURE.md, CONTRIBUTING.md, AGENTS.md, CLAUDE.md, SECURITY.md, CLA.md, docs/design-system.md, docs/frontend-guide.md, docs/open-source-policy.md, .github/pull_request_template.md, scripts/docs.mjs and scripts/docs.test.mjs. Modify README.md.

**Interfaces:** `checkDocs(root: string, changed: string[]): string[]` returns diagnostics. CLI exits 1 on any diagnostic.

- [ ] Write and run failing fixtures for missing required pages, broken relative links, invalid headings, duplicate heading suffixes and symlinks. Use temporary directories with real Markdown files. Ignore fenced examples and external URLs.
```js
test('symlink outside root', () => assert.match(checkDocs(root, ['README.md']).join('\n'), /outside root/))
```
- [ ] Trace actual host and watch paths from src/host.ts and src/stream.ts through the Rust crates. Include the Configuration and Secret inspection changes merged in PR #12. Document all rows of the design map, including a Mermaid diagram, actual CSS values, component examples and keyboard expectations. Separate instructions for agents and humans.
- [ ] Draft CLA terms for legal review with assent disabled. Describe the external contribution hold, reporting channel verification, annual policy review and distribution inventory. Include PR fields for documentation impact, visibility, changelog, tests and UI evidence. Avoid promises of live services.
- [ ] Implement checkDocs in scripts/docs.mjs using Markdown parsing, resolved real paths and GitHub-style heading slugs. Validate README navigation, durable pages and changed Markdown. Add the release pages to required paths in task 2.
- [ ] Run the suite and `node scripts/docs.mjs` against the checkout. Follow both onboarding paths manually. Commit “Document kubecmdr architecture, contribution and frontend practices”.

### Task 2 — Version and changelog consistency

**Files:** Create CHANGELOG.md, docs/releasing.md, scripts/release.mjs and scripts/release.test.mjs. Modify README.md, scripts/docs.mjs, package-lock.json, src-tauri/tauri.conf.json, Cargo.lock if needed, .github/workflows/macos-dmg.yml and .github/workflows/windows-exe.yml.

**Interfaces:** `checkRelease(base, head, {tag, onMain, visible, correction}): string[]` consumes snapshots with npm, both npm lock versions, desktop Cargo and lock versions, Tauri version and changelog text. CLI accepts --base REF or --tag TAG. Resolve manifests from Git objects without executing them.

- [ ] Write and run failing tests using baseline 0.2.0 and candidate 0.2.1. Assert rejection of each inconsistent field, downgrade, missing, duplicate, empty, placeholder or invalid dated entries, silent historical edits and missing user-facing notes.
```js
test('lock drift', () => assert.match(checkRelease(base, {...head, lockRoot:'0.1.0'}, {}).join('\n'), /lock/))
test('untagged baseline', () => assert.deepEqual(checkRelease(base, base, {}), []))
test('premature tag', () => assert.ok(checkRelease(base, base, {tag:'v0.2.0', onMain:true}).length))
```
- [ ] Recheck GitHub tags and manifests. If unchanged, align metadata to 0.2.0 without upgrading dependencies. Record verified v0.1.0 history and Unreleased changes from the tag diff. Preserve dated acceptance evidence.
- [ ] Implement comparison using semantic versions, a TOML parser and headings like `## [0.2.1] - YYYY-MM-DD`. Allow a documented correction only for prior prose. Require a matching dated entry and reviewed main ancestry on tags, including v0.2.0. Keep manual development builds distinct from release builds.
- [ ] Call the same check before both packaging jobs with full Git history. Document release evidence, hosted image checks, recovery and tag controls. Add navigation and required files.
- [ ] Run release and docs tests plus `node scripts/release.mjs --base origin/main`. Confirm no tag was created. Commit “Validate product versions and release notes together”.

### Task 3 — Fresh branch workflow

**Files:** Create scripts/branch.mjs, scripts/branch.test.mjs and .githooks/pre-push. Modify CONTRIBUTING.md, AGENTS.md and package.json.

**Interfaces:** `branchErrors({base, name, repoId, merged, current}): string[]` uses merged pairs of repository ID and branch name. `npm run start:task -- NAME` creates a unique branch from fetched origin/main.

- [ ] Run failing temporary Git repository tests for stale base, direct main push, dirty checkout, reused local or remote name and fork collisions.
```js
test('same fork reused', () => assert.ok(branchErrors({...valid, merged:[[valid.repoId, valid.name]]}).length))
test('distinct fork', () => assert.deepEqual(branchErrors({...valid, merged:[[99, valid.name]]}), []))
```
- [ ] Implement safe ref validation, fetch, clean-state check, branch creation without upstream and opt-in local push guard. Document fork remotes, signing, sync and hook installation without overwriting existing hooks. Explain why branch history alone cannot prove local creation time.
- [ ] Verify helper and hook in a temporary clone with a bare remote. Confirm a fresh signed branch succeeds and main stays unchanged. Commit “Guide new work onto fresh branches”.

### Task 4 — Dependency and distribution policy

**Files:** Create scripts/supply.mjs, scripts/supply.test.mjs, policy/dependencies.json and .github/workflows/dependencies.yml. Modify docs/open-source-policy.md and docs/releasing.md.

**Interfaces:** `findings(inventory, advisories, policy, today): string[]` consumes package identities, license expressions, severities and dated exceptions. CLI writes notices and CycloneDX inventories to the runner artifact directory.

- [ ] Run failing fixtures for unknown or disallowed licenses, incomplete coverage, unavailable scanner, high and critical vulnerabilities, expired or unapproved exceptions and missing notice texts.
```js
test('expiry is exclusive', () => assert.ok(findings(packages, high, expiresToday, '2026-12-12').length))
```
- [ ] Inventory npm and Cargo dependency graphs and built desktop and hosted artifacts with pinned tooling. Reconcile package identities, licenses, attribution, vendored changes and license texts. Require explicit review of the initial allowlist. Key exceptions by package, version and finding with owner, reason and expiry.
- [ ] Implement findings and daily plus PR scans. Use trusted policy for exceptions. Fail closed on missing coverage. Include reports in release artifacts and document vulnerability triage, disclosure and annual review.
- [ ] Run tests and scan the real inventory. Record unresolved results as blockers. Commit “Check third-party licenses and advisories and generate notices”.

### Task 5 — Unprivileged build checks

**Files:** Create .github/workflows/quality.yml, scripts/quality.test.mjs. Modify scripts/verify.mjs, scripts/verify.test.mjs, package.json and both packaging workflows.

**Interfaces:** Stable job names docs-release, frontend, rust-desktop, hosted-image and dependencies feed task 7. Preserve existing verify result fields.

- [ ] Run failing workflow tests parsing YAML for read-only access, pinned action SHAs, no privileged fork execution, no path skips and all mandatory jobs.
```js
test('all checks run', () => assert.deepEqual([...required].filter(name => !jobs.has(name)), []))
```
- [ ] Split existing checks by runner. Run Node tests, formatting, docs and release validation, npm ci, typecheck, desktop and web builds, Vitest after WASM, locked Rust tests, macOS app and signature checks, Windows desktop checks and Linux Docker proxy tests. Keep live GKE evidence separate. Use ephemeral runners, no stored checkout credentials and no secrets.
- [ ] Attach inventory and notices from task 4 to both packaging outputs. Require successful checks before upload.
- [ ] Run `node --test scripts/*.test.mjs` and `npm run verify`. Record blocked platform checks separately and require remote results before merge. Commit “Run cross-platform quality checks for every PR”.

### Task 6 — Conditional merge policy

**Files:** Create governance/decision.mjs, governance/decision.test.mjs and governance/fixtures.mjs.

**Interfaces:** `decide(snapshot): string[]` returns blocking reasons. Snapshot includes PR number, repository IDs, base and head SHAs, competing PRs, branch history, verified identities, signatures, reviews, CLA revision and receipts, required job attestations, impact declarations and automated review result. Reuse branchErrors from task 3 and release diagnostics from task 2 in the trusted deployment.

- [ ] Run failing fixtures for maintainer success, external success, unverified commits, missing or revoked CLA, mixed co-authors, unknown bots, expired review, missing impact statement, conflicting PRs and failed or skipped checks.
```js
test('solo pass', () => assert.deepEqual(decide(solo), []))
test('external pass', () => assert.deepEqual(decide(externalApproved), []))
test('ambiguous SHA', () => assert.ok(decide({...solo, competing:[externalApproved]}).length))
test('coauthor', () => assert.ok(decide({...solo, externalCoauthors:[42]}).length))
```
- [ ] Implement default denial for incomplete data. Resolve astachowiak to a verified numeric ID outside PR input. Check all incoming commits excluding inherited base commits. Require current automated approval, no unresolved objections and matching checks. Require independent maintainer approval for external work, including mixed authorship, and current CLA coverage per external human. Require explicit bot policy. Deny self-approval.
- [ ] Run `node --test governance/decision.test.mjs`. Verify disabling legal acceptance blocks external contributions while solo checks still work. Commit “Evaluate author, CLA and review requirements per revision”.

### Task 7 — Trusted integration and bootstrap

**Files:** Create governance/app.mjs, governance/github.mjs, governance/app.test.mjs and docs/guides/review-operations.md. Update CLA.md and CONTRIBUTING.md only for confirmed procedures.

**Interfaces:** `reconcile(repoId, prNumber, client): Promise<void>` fetches current state for decide and publishes the integration-bound kubecmdr-policy check. Client supplies paginated GitHub state, authenticated provider results and versioned CLA receipts.

- [ ] Run failing fake-client tests for invalid webhook authentication, replay, pagination, out-of-order events, missing provider, wrong issuer, replaced workflow and head movement during evaluation.
```js
test('delayed approval after dismissal', async () => {
  await reconcile(1, 12, dismissedClient)
  assert.equal(dismissedClient.lastConclusion, 'failure')
})
```
- [ ] Confirm approved provider, deployment, cost, code access and Dadasco administrator. Require explicit pass/fail for the current SHA. If unavailable, keep adapters in simulation and report the gap. Obtain legal approval before enabling versioned authenticated assent, including corporate authority checks and minimal record retention.
- [ ] Implement webhook authentication and serialized reconciliation using live state. Recheck on PR edits, pushes, base changes, review dismissals, check completion, CLA changes and scheduled retries. Invalidate stale results first and verify head again before publishing. Reject ambiguous SHA reuse. Never execute submitted code in this service.
- [ ] Pin trusted workflow definitions and verify issuer, run identity, job conclusions and revision. For bootstrap use independently reviewed workflow definitions on isolated runners. Document least privilege, key rotation, audit storage, outages and deployment updates outside PR control.
- [ ] Run `node --test governance/*.test.mjs`. Commit “Connect trusted review decisions to GitHub checks”. Verify signed commits and clean scope, push only the topic branch and open a private draft PR to main. Attach the PR to this chat. Verify the trusted integration on the draft before activation.

### Task 8 — Protection configuration

**Files:** Create governance/rules.mjs, governance/rules.test.mjs and docs/guides/branch-protection.md. Prepare and commit these files before the final task 9 audit.

**Interfaces:** `desiredRules(appId, releaseActorId)` returns branch and tag configurations. `drift(expected, actual): string[]` reports missing protections. Default mode is read-only.

- [ ] Run failing tests for an admin bypass, incorrect check issuer, unrestricted release tags, nonzero native approval count, disabled signature checks and missing strict status checks.
```js
test('issuer mismatch', () => assert.ok(drift(desiredRules(10, 20), wrongIssuer).length))
```
- [ ] Prepare main rules requiring PRs, current base, signatures, resolved discussions and trusted kubecmdr-policy with zero native approvals. Block force pushes and deletion with no bypass. Separate v* creation restrictions from immutable update/deletion restrictions. Enable merge commits and automatic branch deletion. Document fork cleanup and incident recovery.
- [ ] Run `node --test scripts/*.test.mjs governance/*.test.mjs` and inspect generated settings. Commit “Prepare protected main and release tag rules”. Push the signed commit to the draft PR.

### Task 9 — Private readiness audit

**Files:** Create docs/guides/publication.md, scripts/readiness.mjs and scripts/readiness.test.mjs. Store actual findings in a restricted location outside the repository.

**Interfaces:** `blockers(evidence): string[]` returns unresolved categories. Evidence records scope, reviewed revision, timestamp, reviewer and disposition without secret values.

- [ ] Run failing tests for absent categories, incomplete pagination, unresolved sensitive findings, stale revision, unavailable attachments and expired logs.
```js
test('unavailable log', () => assert.ok(blockers({...clean, logs:'unverified'}).length))
```
- [ ] Implement the checklist and validator. Inventory all reachable refs and history, PRs and comments, issues, attachments, Actions history, caches, artifacts, release files, organization information, private links, third-party rights and distribution terms. Review historical secrets and configuration with redacted output. Check private vulnerability reporting availability and prepare an accurate reporting route.
- [ ] Run tests, commit “Define publication readiness evidence” and update the draft PR. Complete the private audit against the final revision. Record inaccessible evidence and remediation separately. Never silently discard a finding.
- [ ] Present a redacted report. Require zero unresolved blockers, a verified integration, a staged protection configuration and explicit publication confirmation before task 10 changes visibility.

### Task 10 — Protected cutover and acceptance

**Files:** Read docs/guides/publication.md and docs/guides/branch-protection.md. No repository edits.

**Interfaces:** Require empty blockers and drift reports from tasks 8 and 9. Record live results separately from simulations.

- [ ] After clearance, freeze merges, verify unchanged refs and enable public visibility. Apply prepared rules immediately, verify private vulnerability reporting and read back settings. Stop on any drift. Keep merges frozen and report failures. Restoring privacy cannot recall public copies.
- [ ] Exercise disposable PRs for blocked unsigned or stale work, missing CLA, rejected review, wrong issuer and successful signed PRs. Use fixtures for unavailable actors, record simulations and avoid direct pushes to main. Confirm the bootstrap PR passes through the protected route and merge only after checks succeed. Verify resulting main commit, branch cleanup and active rules. Retain a sanitized acceptance report outside the merged branch. Use a new branch and PR for any follow-up edits.
