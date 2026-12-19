# Contributor privacy notice for kubecmdr

**This notice applies from the UTC start time in the [activation record](cla-activation.md).** Do not post a confirmation until that record identifies this notice and the agreement and confirms that collection is open. Ordinary GitHub activity is subject to [GitHub’s privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

## Who will use your information

Dadasco sp. z o.o., Chopina 11/1, 67-200 Głogów, Poland, is the controller for its [contributor agreement](../CLA.md) records. For privacy questions, rights requests or to reach the data protection officer, email [info@dadasco.com](mailto:info@dadasco.com). Ask for a secure channel before supplying evidence. Do not send signatures, identity papers or employer documents.

## What is public

Your confirmation on a public pull request will show your GitHub profile, the agreement digest, your comment and its date. Anyone can read or copy it. Copies may remain in notifications, archives and third-party systems even after you remove a comment. A public check will show the outcome and how to get help. Never include a handwritten signature, email address, employer name or proof of authority in the confirmation.

## What Dadasco uses privately

- **From GitHub and you.** Numeric account and comment IDs, the confirmation event and time, agreement version, repository and PR IDs, commit IDs, authorship, co-authorship and check results. We will use these to establish who accepted which terms, verify each submission and detect changes to an earlier confirmation.
- **From you or an authorized representative.** For organization-owned work, the organization, representative, evidence of authority, covered accounts, work scope and dates. We will use these to verify the grant and handle changes in employment or authority. We will give people identified by someone else this notice privately before relying on their records.
- **From support and verification.** Necessary correspondence, decisions, disputes, withdrawals and correction history. We will use these to resolve errors, protect against unauthorized use and establish or defend rights.

A contributor may decline to confirm. Without sufficient evidence Dadasco will not merge the contribution. The automated check could block a merge. It will not decide ownership, settle a dispute or approve a merge on its own. You can ask a maintainer for human review through the private contact.

## Legal bases and recipients

Dadasco will rely on performance of the agreement or steps you request before entering it for necessary individual participation. For authority checks, fraud prevention and protecting licensing rights, Dadasco will rely on legitimate interests after assessing necessity and your rights. Accepting the CLA will not serve as blanket consent to processing. See [GDPR Articles 5, 6, 13 and 14](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/).

Dadasco will store confirmation records in a private Cloudflare R2 bucket restricted to the European Union. Each record will contain the GitHub account, sender, repository, PR and comment identifiers, time, agreement digest and initial status. The stored record excludes comment text and employer documents. Edits and deletions of PR comments could produce a separate blocking marker even if the original comment was unrelated to the CLA. The marker uses a hash of the repository and comment identifiers. It can still be linked to public activity. A marker prevents reuse of a confirmation and does not erase the original record. When coverage requires a private approval decision, Dadasco will keep the minimum scope, account identifiers, authority decision and expiry in the same EU-restricted bucket.

The private GitHub approvals repository stores a public verification key and ordinary key maintenance history. Dadasco keeps contributor decisions, lookup hashes and per-submission signatures out of that repository. A short-lived signature allows verification of one decision for one revision. Dadasco discards it at the end of the check. Neither the verification key nor a successful check authorizes a merge by itself.

To establish which event came first, Dadasco will keep the verification window, its status and a digest identifying any authorized merge attempt in the same private EU-restricted R2 bucket. The digest can be linked to the submission. Dadasco will use these records to prevent repeated attempts and investigate uncertain outcomes. They follow the retention period for the associated coverage decision, including applicable holds and backup expiry.

If you dispute or withdraw a confirmation, Dadasco blocks reuse of the decision, suspends pending verification and reviews any affected submission. A matching withdrawal marker in the private bucket prevents a restored decision from being accepted. Markers can be linked to public activity and follow the limits below.

Only authorized Dadasco personnel and approved providers supporting verification, hosting or legal review will receive private records as needed. Employer documents will stay outside PRs, public checks, build logs and AI review prompts.

## Where your information will be processed

Dadasco has reviewed and approved the transfer arrangements described below. Dadasco will suspend collection if it cannot verify the safeguards for a necessary transfer, including support access from outside the European Economic Area.

- **GitHub** hosts public PRs and will process confirmation events through GitHub Actions. Anyone worldwide can read and copy public comments. [GitHub’s privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) describes processing in the United States and other countries, its participation in the EU–U.S. Data Privacy Framework and its use of European Commission standard contractual clauses.
- **Cloudflare** will store private confirmation records in an [EU-restricted R2 bucket](https://developers.cloudflare.com/r2/reference/data-location/). This restriction applies to object storage. Support and other processing may involve access from outside the European Economic Area. Sections 6.2 and 6.4 of [Cloudflare’s customer data processing addendum](https://www.cloudflare.com/cloudflare-customer-dpa/) describe its use of the framework and contractual safeguards.

For transfers outside the European Economic Area, Dadasco relies, where applicable, on a [European Commission adequacy decision](https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/adequacy-decisions_en). For the EU–U.S. framework, Dadasco first checks that the receiving entity has active certification covering the data and service. Where no adequacy decision covers the transfer, Dadasco verifies that the [standard contractual clauses](https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj/eng) apply, assesses the transfer risks and puts any necessary additional protections in place before transferring data.

For details of recipients, countries or copies of applicable safeguards, email [info@dadasco.com](mailto:info@dadasco.com). Please keep private evidence out of public issues and PRs.

## Retention and rights

### Retention schedule

The schedule below covers the records Dadasco manages, including active CLA records in Cloudflare R2. Dadasco must test deletion before collection begins. GitHub Actions and provider-managed copies are covered separately below.

| Record | Handling |
| --- | --- |
| Confirmation, coverage decision and minimum rights evidence for accepted work | Keep while Dadasco relies on the grant. Review annually. After reliance ends, delete within 30 days unless a documented claims period or legal hold applies. |
| Unused confirmation, coverage decision or declined submission | Delete within 30 days of the last covered PR closing without merge, provided no other submission relies on the record. A future submission may need a new confirmation. |
| Employer authority documents | Keep only the decision, scope and minimum supporting evidence needed for the grant. Delete surplus documents within 30 days of the decision. |
| Blocking markers | Keep while the original could be used or restored. Review unrelated markers after 24 hours and remove them when replay is impossible. Check for delayed deliveries and backups first. |
| Operational logs that Dadasco keeps outside GitHub Actions | Exclude comment contents, credentials and employer documents. Delete within 30 days of creation. |
| Corrections, disputes and support correspondence | Delete within 90 days of resolution, except for minimal evidence required to enforce the decision or a documented hold. |
| Backups controlled by Dadasco | Delete each backup copy of a record within 30 days after deleting that record from active storage. This includes exports and backup copies that Dadasco manages through a provider. |

Dadasco will record the reason, reviewer and end condition of any exception to this schedule privately, review it every 90 days and delete the affected copies within 30 days after the exception ends. No blanket bucket expiration will remove a blocking marker ahead of a record it protects.

### GitHub and Cloudflare retention

**GitHub Actions.** This repository uses a [90-day retention setting](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) for new workflow logs, artifacts, runs, checks and commit statuses. An artifact may expire sooner. Changes to the setting do not shorten the lifetime of existing items. Dadasco will keep confirmation text, credentials and employer documents out of logs and artifacts. The setting does not remove PR comments, Git history, notifications or copies made by others. For GitHub’s own processing, [retention depends on the purpose and applicable obligations](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement#security-and-retention).

**Cloudflare R2.** Dadasco deletes active records under the schedule above. After a successful deletion, [R2 reads immediately report the object as absent](https://developers.cloudflare.com/r2/reference/consistency/). R2 uses [redundant storage](https://developers.cloudflare.com/r2/reference/durability/). A failed lookup alone cannot show when every underlying copy was erased.

**Internal recovery copies.** Dadasco cannot directly access or erase providers’ internal recovery copies. The 30-day deadline for backups Dadasco controls does not apply to those copies. Their retention depends on the applicable terms and legal obligations. [GitHub’s terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service) allow some information to remain in encrypted backups after account closure. [Cloudflare’s data processing addendum](https://www.cloudflare.com/cloudflare-customer-dpa/) addresses return or deletion when services end. Neither sets a deadline for erasing every internal copy after an individual record is deleted. Dadasco will use available deletion controls and follow up on unresolved requests with the provider.

After any restore, Dadasco will reapply withdrawals and deletions before using recovered data. If the history is incomplete, the recovered record will stay blocked. A new submission will require fresh confirmation and independent verification.

### Your rights

You may request access, correction, erasure, restriction or portability where applicable, object to processing based on legitimate interests and ask for human review. Contact Dadasco privately to exercise these rights or dispute coverage. You may also complain to a competent supervisory authority, including [Poland’s Personal Data Protection Office](https://uodo.gov.pl/en). Requests about GitHub’s own processing should go to GitHub. Removing a public comment may interrupt verification and does not by itself settle the effect of an earlier grant.
