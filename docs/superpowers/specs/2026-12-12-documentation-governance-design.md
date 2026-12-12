# kubecmdr documentation and contribution governance

Draft for approval · 12 December 2026 · baseline a93f907

## Intent and scope

Give maintainers, external contributors and coding agents one reliable route from a fresh branch to a verified release. Open the existing repository to public inspection while retaining Dadasco’s Business Source License 1.1 and protecting main. Cover documentation and automation changes under the same rules as product changes.

Leave product behavior, visual redesign, license changes, commercial terms and new releases out of scope. Never publish sensitive historical material, silently waive failing checks, claim a certification, or adopt legal terms without review.

## Approaches

- Keep main, as chosen, to preserve existing PR targets and automation. Renaming to master would add migration work.
- The lightweight option only protects the merge path. Standard adds CI and documentation checks. The selected strict option adds verified signatures, dependency controls and review. Hybrid review keeps a solo maintainer able to merge their own work while requiring human approval of external work. Universal independent human approval would block solo PRs. Automation alone would lose human oversight of external work.
- The current private plan lacks rulesets. Upgrading preserves privacy, and local checks alone can be bypassed. The selected public repository supports protection but exposes history and requires a publication review.
- Use a CLA for explicit commercial licensing rights. A DCO records provenance and relying on existing terms alone avoids onboarding work. Neither provides the separate express grant requested here.

## Documentation map

Link all durable guides from README. Keep dated plans and acceptance evidence separate from current requirements. Use Cmdr’s contributing guide and open source policy as structural references only.

| File | Required coverage |
| --- | --- |
| ARCHITECTURE.md | Diagram and trace a request and watch through React, Tauri or browser/WASM, Rust engine, model, core, cluster, local, Google and server crates. Explain credential boundaries, cancellation, permissions, YAML and optional exec. |
| CONTRIBUTING.md | Human setup for npm and Rust, platform prerequisites, forks, fresh branches, signing, CLA, local checks, review and troubleshooting. |
| AGENTS.md | Start from fetched main in an isolated branch, preserve existing work, update relevant docs, run checks, report gaps, use PRs and never bypass rules. Link from CLAUDE.md. |
| docs/design-system.md | Inventory actual CSS tokens, typography, spacing, icons, controls, tables, panels, focus, keyboard behavior and loading, empty and error states. Distinguish current patterns from proposed improvements. |
| docs/frontend-guide.md | React and TypeScript conventions, host interfaces, stream lifecycle, shared components, CSS, accessibility, fixtures, Vitest and desktop/web parity. |
| docs/open-source-policy.md | Dadasco’s use of third-party components across npm, Cargo, desktop bundles and server images. Document ownership, intake, inventory, attribution, distribution, vulnerability handling, exceptions and annual review. Link LICENSE. |
| SECURITY.md and CLA.md | Private reporting through verified GitHub private vulnerability reporting, disclosure handling, and counsel-reviewed contributor terms. |
| CHANGELOG.md and docs/releasing.md | Unreleased changes, dated versions, checks, tags, desktop artifacts, hosted builds, evidence and recovery. |

Include a PR template with scope, tests, documentation impact, release notes and UI evidence when relevant. Check required files, local links and anchors. Require an impact statement for each PR and a reason when related guides stay unchanged. Review factual accuracy manually.

## Release contract

Use package.json as the proposed product version. Investigate the existing 0.2.0 npm and desktop Cargo versions versus 0.1.0 Tauri configuration and prior installer references. Reconcile product metadata and lockfile entries against confirmed release history before enabling checks. Keep internal crate versions independent. Preserve historical acceptance results. Never invent release dates or tag a release for this work.

Compare PR base and head. Require a new, unique, dated, nonempty changelog section for each product version bump in the same PR. Reject mismatches, placeholders, downgrades and duplicate versions. Require user-visible changes to update Unreleased or the corresponding release entry. Keep earlier records intact except for reviewed corrections. Validate version and changelog again before macOS and Windows packaging. Release tags must match the version and point to a reviewed main commit. Restrict release tag creation and prevent replacement or deletion.

## Enforcement

- Fetch origin/main and create a unique topic branch per task. Provide a helper and local guards. Require main as base, an up-to-date branch before merge, and reject previously merged head names by source repository and branch across paginated PR history. Enable automatic deletion for merged repository branches. GitHub cannot prove where local work first began. Document that limit.
- Apply active main protection with no routine bypass, including administrators. Require PRs, verified signatures, resolved conversations and current required checks. Block deletion and force pushes. Verify every incoming commit, including on squash paths. Prefer GitHub merge commits to preserve provenance. Keep native approval count at zero and require a trusted conditional review check.
- Treat astachowiak as the initial maintainer by verified account ID. Require successful automated review of the current revision for every PR. For all other authors also require current explicit maintainer approval and verified CLA coverage of external contributors. Reject stale or dismissed approvals and outstanding change requests. Re-evaluate on pushes, base updates, review changes and CLA events. Bind decisions to the correct PR and SHA, including competing PRs sharing a SHA. Fail closed on ambiguous identity, unavailable services or incomplete data.
- Prefer a dedicated trusted GitHub App for the final required check, pinned to its issuing integration. Evaluate policy from trusted configuration. Verify workflow provenance and results, including changes to automation itself. Never run PR code in a privileged context. Run fork builds on ephemeral hosted runners with read-only permissions and no secrets. Pin actions by commit. Keep review credentials outside PR jobs.
- Require formatting, TypeScript, Vitest, Rust workspace tests, desktop/web builds, documentation, release metadata and dependency checks. Split platform-specific checks from scripts/verify.mjs across suitable runners. Keep interactive GKE and installation evidence explicit release tasks. Avoid skipped required jobs. Run license inventory and advisory checks on changes and daily. Block unreviewed licenses and high or critical findings without a documented, time-limited maintainer exception. Produce notices and software bills of materials for distributed components.

## CLA and review integrations

Prepare a draft for Dadasco legal review covering retained contributor ownership, commercial relicensing, contributor authority and organizational submissions. Block external merges until approved wording and verification are active. Record explicit assent against authenticated contributor identity and agreement revision using a trusted integration. Minimize retained data, handle corporate authorization separately and require renewed assent for material revisions. Never infer consent from opening a PR.

Select the automated review provider with the maintainer. Require a positive authenticated result for the latest revision, with blocking findings resolved. Comments alone are insufficient. Confirm provider access, cost and code disclosure before enabling it. Keep the repository private if essential integrations cannot be prepared.

## Rollout and acceptance

1. Prepare signed changes on a fresh branch and open a PR against private main. Inventory all published refs and history, PRs, issues, attachments, workflows, logs, artifacts, releases, organization details and private links for exposure. Check licensing and ownership. Report findings privately without reproducing secrets. Stop for unresolved risks, unavailable evidence or remediation needing authorization. Never rewrite history or delete records automatically.
2. Stage trusted checks and test against the PR. Freeze merges during cutover. Present the readiness report and obtain explicit confirmation before public exposure. Change visibility only after clearance. Immediately enable prepared protection, verify it through GitHub and keep merges frozen on any failure. Merge the bootstrap PR through the protected route. Never push directly to main.
3. Exercise positive and negative cases in isolated fixtures and disposable PRs. Cover stale or reused branches, unsigned commits, missing notes, wrong tags, broken links, license failures, reviewer outages, forged results, external CLA gaps and revoked approvals. Confirm a valid maintainer PR and a fully approved external PR can pass. Verify rules through readback and blocked merge states. Record any cases that could only be simulated.
4. Document recovery for failed checks and outages. Public copies cannot be recalled by restoring privacy. Keep an audit of enabled settings and remaining manual controls.

The builder chooses script structure, test fixtures, runner grouping and guide organization. Provider selection, legal adoption and publication clearance remain explicit decisions.

## Proposed operating decisions after review

- GitHub lists v0.1.0 as the only release and tag. Treat 0.2.0 as the next unreleased version. Align Tauri and lockfiles with it and record pending changes under Unreleased. Require the initial dated 0.2.0 entry before tagging, even though its package version already changed.
- Require maintainer review for any external PR or external contribution in the incoming diff, including co-authors. Verify CLA status for each external human contributor. Ignore inherited base commits. Require verified bot identity and an approved automation policy for bot exemptions. Unresolved attribution blocks merging. If a maintainer submits external work, route through the original contributor’s PR or another authorized maintainer for independent approval.
- Accept a recorded maintainer declaration on user visibility and historical corrections, subject to automated review. Never waive the version checks through a declaration.
- Dadasco operates the integration through a designated administrator. Include setup, least-privilege installation, storage, key rotation and recovery in scope. Prefer a managed integration if it meets the trust requirements. No hosting provider, paid service or transfer of private code is authorized by this design.
