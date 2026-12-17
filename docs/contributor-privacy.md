# Contributor privacy notice for kubecmdr

**Draft for review. No effective date.** Dadasco has not started collecting CLA confirmations. Do not post a confirmation or send documents. This notice describes the proposed contributor agreement process. Normal GitHub activity is already subject to [GitHub’s privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

## Who would use your information

Dadasco sp. z o.o. would be the controller for its [contributor agreement](../CLA.md) records. Before activation Dadasco must publish its registered contact details, a tested private contact for questions and rights requests, and data protection officer details if applicable. Until then, ask an existing trusted Dadasco contact for a secure channel. Keep details out of GitHub issues, comments and logs.

## What would be public

Your confirmation on a public pull request would show your GitHub profile, the agreement digest, your comment and its date. Anyone could read or copy it. Copies may remain in notifications, archives and third-party systems even after you remove a comment. A public check would show the outcome and how to get help. Never include a handwritten signature, email address, employer name or proof of authority in the confirmation.

## What Dadasco would use privately

- **From GitHub and you.** Numeric account and comment IDs, the confirmation event and time, agreement version, repository and PR IDs, commit IDs, authorship, co-authorship and check results. We would use these to establish who accepted which terms, verify each submission and detect changes to an earlier confirmation.
- **From you or an authorized representative.** For organization-owned work, the organization, representative, evidence of authority, covered accounts, work scope and dates. We would use these to verify the grant and handle changes in employment or authority. We would give people identified by someone else this notice privately before relying on their records.
- **From support and verification.** Necessary correspondence, decisions, disputes, withdrawals and correction history. We would use these to resolve errors, protect against unauthorized use and establish or defend rights.

A contributor may decline to confirm. Without sufficient evidence Dadasco would not merge the contribution. The automated check could block a merge. It would not decide ownership, settle a dispute or approve a merge on its own. You could ask a maintainer for human review through the private contact.

## Proposed legal bases and recipients

Subject to review, Dadasco proposes to rely on performance of the agreement or steps you request before entering it for necessary individual participation. For authority checks, fraud prevention and protecting licensing rights, Dadasco proposes legitimate interests after assessing necessity and your rights. Accepting the CLA would not serve as blanket consent to processing. See [GDPR Articles 5, 6, 13 and 14](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/).

Dadasco proposes to store confirmation records in a private Cloudflare R2 bucket restricted to the European Union. Each record would contain the GitHub account, sender, repository, PR and comment identifiers, time, agreement digest and initial status. The storage adapter omits comment text and employer documents. Edits and deletions of PR comments could produce a separate blocking marker even if the original comment was unrelated to the CLA. The marker uses a hash of the repository and comment identifiers. It can still be linked to public activity. A marker prevents reuse of a confirmation and does not erase the original record.

Only authorized Dadasco personnel and approved providers supporting verification, hosting or legal review would receive private records as needed. Employer documents would stay outside PRs, public checks, build logs and AI review prompts. Before activation, identify actual providers, their roles and locations, any transfers outside the EEA, the safeguards relied on and how to obtain a copy.

## Retention and rights

The proposed approach is to keep minimal evidence of grants while relying on the licensed contributions and for an approved claims period. Remove supporting documents once verification is complete unless continued storage is justified. Set separate limits for rejected submissions, operational logs, dispute records and backups. Dadasco must specify those periods or objective deletion criteria before collection. Document any necessary legal hold and review it regularly.

You may request access, correction, erasure, restriction or portability where applicable, object to processing based on legitimate interests and ask for human review. Contact Dadasco privately to exercise these rights or dispute coverage. You may also complain to a competent supervisory authority, including [Poland’s Personal Data Protection Office](https://uodo.gov.pl/en). Requests about GitHub’s own processing should go to GitHub. Removing a public comment may interrupt verification and does not by itself settle the effect of an earlier grant.
