# Publication clearance

Keep the repository private until all checks pass. The only exception is the [controlled source-only cutover](#controlled-source-only-cutover) below. Merging this policy grants no operational authority. Work in a restricted directory outside every checkout with owner-only access. Keep raw values out of reports, Git, tickets, terminal output and CI. Use local tools with redaction enabled and no uploads.

## Review the candidate

Record a snapshot of remote refs, candidate HEAD and collection time. Follow every page, include closed and draft records, reconcile totals and record inaccessible resources separately. Repeat the inventory after changes, including new comments, runs and ref movement. An expired log or missing attachment remains a blocker until equivalent evidence is recovered and reviewed.

| Evidence keys | Review |
| --- | --- |
| refs, history | Compare advertised branches, tags and PR refs to a complete local object inventory. Inspect all reachable versions, deleted files, binary assets, commit and tag messages, identities, large file storage and submodule references. |
| pulls, comments, issues, attachments | Inspect bodies, edits, reviews, inline discussions, linked uploads and screenshots. Check access before retrieving files and never forward credentials to linked sites. |
| workflows, runs, logs, caches, artifacts, releases | Review workflow versions, permissions, all attempts and job output, cache contents, build archives, draft and published notes, source archives and release files. Metadata alone cannot clear content. |
| organization, privateLinks, secrets, configuration | Check consent for names and contact details, internal URLs, customer identifiers, cluster settings, example data and historical credentials. Escalate possible exposures privately to owners for containment and rotation. |
| rights, distribution | Confirm contributor and asset ownership, third-party notices, dependency review and redistribution rights for each package and shipped format. Obtain legal review of Dadasco’s Business Source License 1.1 terms and any outstanding obligations. |
| reporting | Verify private delivery and response using the [security procedure](../../SECURITY.md). Keep the fallback until confirmed. |
| integration, protection | Require a live [trusted integration](review-operations.md) verified against the candidate and [staged protection](branch-protection.md) with confirmed issuer IDs. Record simulations separately. |
| confirmation | Record explicit approval of the redacted report, revision and scope after all other gates clear. For a controlled cutover, record the earlier visibility decision separately and keep confirmation open until final review. |

## Validate the record

Use one private JSON object with the full Git SHA in `revision`, UTC ISO time in `timestamp` (seconds or milliseconds ending in Z), `reviewer` and one top-level object for **each** key above. For example, an incomplete category might read

```json
{
  "logs": {
    "scope": "All attempts through run 42, one log expired",
    "pagination": "complete",
    "disposition": "unverified",
    "findings": [{ "id": "L1", "disposition": "open" }]
  }
}
```

Record counts, boundaries and private evidence references in scope. Use complete pagination only after exhaustive enumeration. For empty collections document how absence was confirmed. Retain every finding, marking it resolved only with a documented resolution in `resolution`. Use an empty findings array for no findings. Mark a category verified only after review. Keep an access gap register and a separate remediation log with owners and retest evidence. Obtain separate authority before any deletion or history repair.

From the clean candidate checkout run `node scripts/readiness.mjs < "$PRIVATE_DIR/evidence.json"`. Exit 1 lists blockers and exit 2 indicates validation failure. Exit 0 checks the recorded declarations against HEAD. A reviewer must independently verify completeness, authenticity and freshness. For routine publication, freeze merges and require exit 0 again before a separately authorized administrator proceeds. Stop on drift or failure. Public copies cannot be recalled by restoring privacy.

## Controlled source-only cutover

Use this route only when the current plan prevents a required control on the private repository. [Changing visibility](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility) exposes history and Actions logs immediately. GitHub applies protections separately. If Dadasco cannot accept a period without enforced protection, stay private.

Run the [source-only GitHub check](branch-protection.md#check-the-live-settings) from a trusted checkout. Microsoft Entra, signing federation and publisher verification apply only to [production Windows signing](windows.md#configure-release-signing). Source publication requires no Azure account or signing environment. Keep packaging disabled, review preview permissions and investigate any evidence of exposed credentials or unintended deployments.

### Establish the private prerequisites

1. Clear the complete disclosure, rights, security and distribution review. Verify both tagged source archives and corrective supplements, private custody of withdrawn builds, and absence of desktop binaries from every prospective public download path, including CI. Keep [desktop packaging and releases](../releasing.md) disabled. Isolate preview environments and credentials. Confirm the trusted reporting fallback with a private reply.
2. Complete [live integration verification](review-operations.md) against the candidate. Confirm the policy and release App identities and permissions separately. Verify a current OpenAI pass and the independent policy check. Verify the sole maintainer path without a human approval. Confirm that human approval alone cannot satisfy the policy and external PRs stay blocked. Verify review failures block approval. Rehearse the full sequence and recovery on an authorized disposable public repository. Exercise [negative enforcement tests](branch-protection.md#activation-and-verification), including direct pushes and unauthorized tag changes. Simulations alone are insufficient.
3. Stage the reviewed permanent rules and two temporary rulesets. Cover every branch and every tag, including nested names. Block creation, updates and deletion with no bypass. Verify the operator can apply and inspect them. Measure the time to verify both locks in rehearsal.

### Freeze and authorize one switch

Pause merges, pushes, tag creation, version dispatches, bots, deployments and other writers. Disable repository Actions, drain runs and verify the pause. Reconcile all refs, open PRs, logs, assets, permissions and settings against a fresh private inventory. Require no open PRs or active runs. Check the repository ID, full signed main SHA and frozen manifest digest again immediately before switching.

Run the [readiness check](#validate-the-record) and retain the output. For this intermediate step only, require exit 1 with pending final `confirmation` and only the applicable categories below. An independent reviewer must reconcile **every open finding** to the table. Record the private limitation, evidence, owner and required public test for each deferral. Require complete pagination, a current timestamp and the exact revision. Missing evidence, any unrelated open finding or a validation error stops the switch. Never mark a deferred control verified.

| Category | Only permitted deferral |
| --- | --- |
| `protection` | Apply branch and tag rules on this repository and verify their effective enforcement. |
| `configuration` | Set and verify approval for all external contributors’ fork workflows. |
| `reporting` | Enable and independently test GitHub private vulnerability reporting. |

Obtain a separate written Dadasco decision authorizing one source-only visibility change. Bind it to the repository ID, revision, frozen digest, exact deferrals, operator, independent observer, scheduled window, maximum elapsed time to both verified locks and approved containment actions. Record acceptance of irreversible disclosure and the protection gap. The observer must verify the freeze and sign off on the final comparison before the operator acts. Stop if anything changes or approval expires.

### Protect immediately and verify before resuming

1. Start the timer, switch once and confirm repository identity, public visibility and main SHA. Immediately activate both temporary locks. Read each back by ID and verify effective coverage, no bypass and unchanged refs within the approved time. Record elapsed time and results privately. Stop immediately if either lock fails or the deadline passes.
2. Keep the locks while applying and verifying [permanent protection](branch-protection.md#activation-and-verification). Check inherited rules, issuer IDs and environment isolation. Require approval for all external contributors, read-only workflow tokens, disabled workflow PR approval and full action SHA pins. Follow the [private reporting test](../../SECURITY.md#verify-the-channel), including an independent reply.
3. With explicit test authorization, remove only the recorded temporary locks by ID after permanent rules are verified. Recheck effective protection after each removal. Keep the operator freeze. Permit only the approved test PR and isolated validation workflows. Verify rejected stale, failed and wrong-issuer results on the protected repository. Close the test PR without merging and reconcile all test activity.
4. Repeat the inventory and resolve each deferred finding with live evidence. Obtain final confirmation for the unchanged revision, require exit 0 from the full readiness check and record separate approval to resume normal work. Restore only approved workflows. Keep binary distribution, release dispatches and external contribution holds independent.

**On timeout, uncertainty, failure or unexpected activity**, stop, retain any effective protections and keep writers and deployments paused. Alert the operator and observer. Preserve redacted evidence, inspect actual state before any retry and use only preauthorized containment. Never automatically unlock or change visibility back. Require fresh review and authorization before continuing.
