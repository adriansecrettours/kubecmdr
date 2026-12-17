# Contributor agreement review

The [draft CLA](../../CLA.md) is inactive. This checklist is for Dadasco and counsel. No one should collect signatures, employer documents or contributor details through issues, comments, commits or CI logs.

## Decisions for counsel

| Topic | Decision to record before adoption |
| --- | --- |
| Parties and assent | Confirm Dadasco’s legal details, governing law, venue, language, capacity, signature form, effective date and proof of acceptance. Decide how to handle prior submissions without assuming retroactive assent. |
| Copyright | Review the listed uses for software, documentation and art, derivative rights, attribution, moral rights, sublicensing and the proposed term and termination rules. Confirm that the grant supports commercial redistribution and the [BUSL change license](../../LICENSE). |
| Additional terms | Decide whether to add a patent grant and termination conditions, warranties, liability limits or support obligations. The draft does not settle these questions. |
| Organizations | Specify proof of signatory authority, employee and contractor scope, joint ownership, effective dates, offboarding and changes of rights holder. Hold ambiguous or multiple-owner cases for individual review. |
| Privacy | Approve the controller and contact, purposes, lawful basis, notice, access controls, processors, transfers, retention and deletion schedule, and a private correction and dispute process. |

Starting points for counsel include the [Polish copyright statute](https://eli.gov.pl/eli/DU/2025/24) and [GDPR](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/) Articles 5, 6, 13 and 32. Record counsel’s decision and the approved text privately before publishing an effective revision.

## What the offline checks prove

The [decision tests](../../governance/decision.test.mjs) use synthetic evidence. Run `node --test governance/decision.test.mjs governance/app.test.mjs` to check the policy. The [production adapter](../../governance/evidence.mjs) keeps the CLA revision disabled and rejects external work. No live receipt store, signing endpoint or employer verification service is connected.

The proposed process separates a durable agreement from a short-lived coverage result. A new commit needs a new check against the same agreement. It does not by itself require a new signature.

1. Pin the SHA-256 digest of the exact approved agreement bytes in trusted configuration. Use the approved copy independently of the PR. A changed digest requires renewed assent.
2. Resolve the submitter, each incoming author and every co-author to authenticated account IDs. Establish rights ownership independently for this work. An explicit null organization ID means individual ownership. An unknown owner must block verification.
3. For each external person, obtain exactly one effective coverage record from a trusted private service. Bind it to the account, owner, agreement digest, target and source repository IDs, PR number, base and head commits. Check the acceptance time and coverage expiry in UTC milliseconds. Reject missing, duplicate, disputed, revoked, unauthorized or expired evidence.
4. For organization-owned work, require a separate verified grant for that person, organization, revision and PR scope. The service must verify the representative’s authority, underlying scope and dates. GitHub membership or an email domain is insufficient.
5. Recheck before publishing success and on changes to the PR, agreement, ownership or authorization. Invalidate affected checks on expiry, dispute or revocation even without a new push. Keep evidence private. Report only the check outcome and a safe next step publicly.

## Before opening external contributions

- Obtain written legal and privacy approval. Publish the approved terms, effective date, privacy notice and private support route. Limit stored evidence to the approved purpose and retention period.
- Implement authenticated acceptance, private record storage, trusted reads, revocation notifications and expiry handling. Never trust a PR-provided approval flag or digest. The offline checks assume the service authenticated each record.
- Rehearse with synthetic accounts and a separate test environment. Test identity changes, attempted replay, co-authors, expired employer authority, stale approvals, outages and withdrawal during review. Verify that no stale success survives.
- Review external runner isolation, independent maintainer approval, automated review and [branch protection](branch-protection.md) together. Require separate authorization and a protected PR before changing the live hold. A CLA alone cannot authorize a merge.
