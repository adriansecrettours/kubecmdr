# Publication clearance

Keep the repository private while any evidence is missing or unresolved. Work in a restricted directory outside every checkout with owner-only access. Keep raw values out of reports, Git, tickets, terminal output and CI. Use local tools with redaction enabled and no uploads.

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
| confirmation | Present a redacted report with all other gates clear and record explicit publication approval for this revision and scope. |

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

From the clean candidate checkout run `node scripts/readiness.mjs < "$PRIVATE_DIR/evidence.json"`. Exit 1 lists blockers and exit 2 indicates validation failure. Exit 0 checks the recorded declarations against HEAD. A reviewer must independently verify completeness, authenticity and freshness. Freeze merges, recheck all gates and stop on any change or failure before an authorized administrator proceeds. Public copies cannot be recalled by restoring privacy.
