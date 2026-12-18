# Contributor privacy notice for kubecmdr

**Effective 17 December 2026 at 20:50:13 UTC. Collection is closed.** Dadasco has not started collecting CLA confirmations. Do not post a confirmation or send documents. This notice describes the contributor agreement process once collection opens. Normal GitHub activity is already subject to [GitHub’s privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

## Who will use your information

Dadasco sp. z o.o., Chopina 11/1, 67-200 Głogów, Poland, is the controller for its [contributor agreement](../CLA.md) records. For privacy questions, rights requests or to reach the data protection officer, email [info@dadasco.com](mailto:info@dadasco.com). Ask for a secure channel before supplying evidence. Do not send signatures, identity papers or employer documents.

## What would be public

Your confirmation on a public pull request would show your GitHub profile, the agreement digest, your comment and its date. Anyone could read or copy it. Copies may remain in notifications, archives and third-party systems even after you remove a comment. A public check would show the outcome and how to get help. Never include a handwritten signature, email address, employer name or proof of authority in the confirmation.

## What Dadasco would use privately

- **From GitHub and you.** Numeric account and comment IDs, the confirmation event and time, agreement version, repository and PR IDs, commit IDs, authorship, co-authorship and check results. We would use these to establish who accepted which terms, verify each submission and detect changes to an earlier confirmation.
- **From you or an authorized representative.** For organization-owned work, the organization, representative, evidence of authority, covered accounts, work scope and dates. We would use these to verify the grant and handle changes in employment or authority. We would give people identified by someone else this notice privately before relying on their records.
- **From support and verification.** Necessary correspondence, decisions, disputes, withdrawals and correction history. We would use these to resolve errors, protect against unauthorized use and establish or defend rights.

A contributor may decline to confirm. Without sufficient evidence Dadasco would not merge the contribution. The automated check could block a merge. It would not decide ownership, settle a dispute or approve a merge on its own. You could ask a maintainer for human review through the private contact.

## Legal bases and recipients

Dadasco will rely on performance of the agreement or steps you request before entering it for necessary individual participation. For authority checks, fraud prevention and protecting licensing rights, Dadasco will rely on legitimate interests after assessing necessity and your rights. Accepting the CLA would not serve as blanket consent to processing. See [GDPR Articles 5, 6, 13 and 14](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/).

Dadasco will store confirmation records in a private Cloudflare R2 bucket restricted to the European Union. Each record would contain the GitHub account, sender, repository, PR and comment identifiers, time, agreement digest and initial status. The storage adapter omits comment text and employer documents. Edits and deletions of PR comments could produce a separate blocking marker even if the original comment was unrelated to the CLA. The marker uses a hash of the repository and comment identifiers. It can still be linked to public activity. A marker prevents reuse of a confirmation and does not erase the original record.

Only authorized Dadasco personnel and approved providers supporting verification, hosting or legal review would receive private records as needed. Employer documents would stay outside PRs, public checks, build logs and AI review prompts.

## Where your information would be processed

**Proposed safeguards for review. Collection remains closed.** Before collection opens, Dadasco will confirm and publish which safeguards apply to each provider. If Dadasco cannot verify a safeguard for a necessary transfer, it will keep collection closed.

- **GitHub** hosts public PRs and would process confirmation events through GitHub Actions. Anyone worldwide can read and copy public comments. [GitHub’s privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) describes processing in the United States and other countries, its participation in the EU–U.S. Data Privacy Framework and its use of European Commission standard contractual clauses.
- **Cloudflare** would store private confirmation records in an [EU-restricted R2 bucket](https://developers.cloudflare.com/r2/reference/data-location/). This restriction covers object storage. Dadasco will separately check where support and other processing could take place. Sections 6.2 and 6.4 of [Cloudflare’s customer data processing addendum](https://www.cloudflare.com/cloudflare-customer-dpa/) describe its use of the framework and contractual safeguards.

For transfers outside the European Economic Area, Dadasco proposes to rely on an applicable [European Commission adequacy decision](https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/adequacy-decisions_en). For the EU–U.S. framework, Dadasco would first check that the receiving entity has active certification covering the data and service. Otherwise, Dadasco would verify that the [standard contractual clauses](https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj/eng) apply, assess the transfer risks and put any necessary additional protections in place before transferring data.

For details of recipients, countries or copies of applicable safeguards, email [info@dadasco.com](mailto:info@dadasco.com). Please keep private evidence out of public issues and PRs.

## Retention and rights

### Retention schedule

These limits apply to Dadasco’s copies. Dadasco must test deletion before collection begins. GitHub controls its own public history, notifications and platform records.

| Record | Handling |
| --- | --- |
| Confirmation and minimum rights evidence for accepted work | Keep while Dadasco relies on the grant. Review annually. After reliance ends, delete within 30 days unless a documented claims period or legal hold applies. |
| Unused confirmation or declined submission | Delete within 30 days of the last covered PR closing without merge, provided no other submission relies on the record. A future submission may need a new confirmation. |
| Employer authority documents | Keep only the decision, scope and minimum supporting evidence needed for the grant. Delete surplus documents within 30 days of the decision. |
| Blocking markers | Keep while the original could be used or restored. Review unrelated markers after 24 hours and remove them when replay is impossible. Check for delayed deliveries and backups first. |
| Operational logs controlled by Dadasco | Exclude comment contents, credentials and employer documents. Delete within 30 days of creation. |
| Corrections, disputes and support correspondence | Delete within 90 days of resolution, except for minimal evidence required to enforce the decision or a documented hold. |
| Backup copies | Expire within 30 days of deletion from active storage. Reapply withdrawals and deletions before a restored copy can be used. |

Dadasco would record the reason, reviewer and end condition of any exception privately, review it every 90 days and delete the affected copies within 30 days after the exception ends. No blanket bucket expiration would remove a blocking marker ahead of a record it protects.

### Your rights

You may request access, correction, erasure, restriction or portability where applicable, object to processing based on legitimate interests and ask for human review. Contact Dadasco privately to exercise these rights or dispute coverage. You may also complain to a competent supervisory authority, including [Poland’s Personal Data Protection Office](https://uodo.gov.pl/en). Requests about GitHub’s own processing should go to GitHub. Removing a public comment may interrupt verification and does not by itself settle the effect of an earlier grant.
