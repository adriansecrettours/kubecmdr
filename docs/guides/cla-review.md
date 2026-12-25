# Contributor agreement review

Dadasco approved the [CLA](../../CLA.md) and revised [privacy notice](../contributor-privacy.md). The [activation record](../cla-activation.md) lists their exact digests. The scheduled effective and collection instants are both 19 December 2026 at 23:00 UTC. Require a current App invitation as well as the published start time. This checklist is for Dadasco and counsel. No one should collect signatures, employer documents or contributor details through issues, comments, commits or CI logs.

## Scope

The [Cmdr individual CLA](https://github.com/getcmdr/cmdr/blob/main/CLA.md) informed the topics in this agreement. The terms cover kubecmdr alone. They preserve the original Dadasco commercial grant, require separate company authority and exclude automatic coverage of past work. Do not assume a choice of law or equate a GitHub comment with a handwritten signature. [GitHub’s contribution terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#6-contributions-under-repository-license) recognize separate agreements but do not establish that a contributor accepted this agreement.

## Decisions for counsel

| Topic | Decision to record before adoption |
| --- | --- |
| Parties and assent | Confirm Dadasco’s legal details, governing law, venue, language, capacity, signature form, effective date and proof of acceptance. Decide how to handle prior submissions without assuming retroactive assent. |
| Copyright | Review the listed uses for software, documentation and art, derivative rights, attribution, moral rights, sublicensing and the proposed term and termination rules. Confirm that the grant supports commercial redistribution and the [BUSL change license](../../LICENSE). |
| Patents | Confirm who receives the grant, which combinations it covers and whether litigation should end it. Test defensive counterclaims and downstream distribution. |
| Support and warranties | Review the proposed exclusions, mandatory protections, separate contracts and whether any liability limit is appropriate. |
| Organizations | Specify proof of signatory authority, employee and contractor scope, joint ownership, effective dates, offboarding and changes of rights holder. Hold ambiguous or multiple-owner cases for individual review. |
| Privacy | Approve the controller and contact, purposes, lawful basis, notice, access controls, processors, transfers, retention and deletion schedule, and a private correction and dispute process. |

Starting points for counsel include the [Polish copyright statute](https://eli.gov.pl/eli/DU/2025/24) and [GDPR](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/) Articles 5, 6, 13 and 32. Record counsel’s decision and the approved text privately before publishing an effective revision.

## Review the GitHub process

Review the [agreement](../../CLA.md) and [privacy notice](../contributor-privacy.md) together. The public action is one new PR conversation comment per person and agreement digest. Merely submitting a PR is insufficient. Neither the template nor a checkbox supplies proof. No App should invite a comment while collection is closed.

1. Approve an effective UTC instant and the exact published bytes. Record immutable links to both documents. Hash the agreement independently of the PR. The trusted App shows the links, public visibility warning and exact sentence. Never accept a digest selected by the contributor.
2. Authenticate the GitHub comment creation delivery and check the repository ID, PR, original body, time, actor and author account IDs. Reject replays and comments from issues, bots or Apps. Store the minimum original evidence privately. A current comment alone cannot prove its original contents.
3. On each check, read the [original comment from GitHub](https://docs.github.com/en/rest/issues/comments) and verify its edit history. Require positive evidence that it is unedited. Never map an unavailable history to an unedited comment. Block deleted, edited, transferred or unreadable records. Never treat a matching display name or email as an account ID.
4. For later submissions, use the same confirmation only within its approved scope. The private issuer must confirm that the original PR was pending at acceptance or the submission came later. Never revive coverage for an earlier closed or merged submission. Collect separate authority evidence privately for organization-owned work. Check that the representative’s grant and each individual confirmation were made on or after the approved effective instant.
5. Refresh coverage for every author and co-author against the exact PR revision. Keep automated review, independent approval and the required CI checks separate. Revoke affected results across open PRs when a confirmation changes. A public status must never identify the person whose evidence failed.

## Implementation boundary

The [GitHub adapter](../../governance/cla-github.mjs) is exercised with synthetic events. The protected [intake job](../../.github/workflows/cla.yml) uses the original event, reads the authenticated App check and requires manual approval. It never checks out contributor code. The production policy still blocks external work. A contributor comment alone cannot clear an employer grant, establish authorship or authorize a merge.

### Verify a new contributor confirmation

1. Use a genuine new fork PR. The App checks the signer of each commit against its primary author, resolves coauthors and excludes the independent reviewer before inviting anyone. A GitHub verification badge alone cannot establish that match. Never simulate assent or ask someone to confirm again after an error.
2. Approve the original [intake workflow](../../.github/workflows/cla.yml) in `cla-intake` promptly. The 15-minute limit includes processing. Check that the run uses the current protected main and the original creation event.
3. After successful intake approve the separate `verify` job in `cla-reader` on that same run. It uses only read access, checks the invitation and participants, compares the original event with live GitHub and reads the private confirmation and withdrawal status again. It reports no account or record details. This second check does not restart the intake clock.
4. If the PR, invitation or main changes, a comment is edited or deleted, or either job fails, stop and reconcile privately. A failed readback may follow a successful write. Never rerun intake or treat the comment as verified from the first job alone.

Before approval, independently check each contributor and any company representative. Keep the window suspended until every required confirmation has passed independent readback and the custodian has verified ownership and withdrawals. Only the original fork can receive coverage. The protected reader requires the pinned signing key, approved documents and activation record. The integration checks the live confirmations again after reading all six results and before consuming the authorization. No workflow in this change issues coverage or merges an external PR.

### Production staging

[Production initialization](https://github.com/dadasco/kubecmdr/actions/runs/50536591710) passed on [protected main](https://github.com/dadasco/kubecmdr/commit/8b633133125a6c055ef03317716a34cca71c5039). Separate writer and reader credentials verified a suspended order with no decision. The four recovery checks revoked their tokens. The initialization workflow was disabled after readback. Leave the approval window suspended and external work blocked. No external coverage check can pass at this stage.

- Before the start time, verify the merged revision and policy refresh, production environment protections, exact document and activation record hashes, suspended order evidence and the disabled initialization workflow. Only then set the repository variable `CLA_COLLECTION_ENABLED` to `true`. If verification misses the deadline leave it unset and seek a new time through a protected change. Never backdate a confirmation.
- The policy App refreshes its existing failing check with instructions for new ready fork PRs targeting main. Wait for the current invitation. Require signed commits for all participants and private authority review for company contributions. The GitHub adapter checks the current PR, original participant, comment history and exact invitation from App 6214250. An invitation does not issue coverage or authorize a merge.
- Review each `cla-intake` deployment on trusted main. Prioritize edits and deletions. Pause new confirmations by setting the variable to `false` and refresh the policy workflow to clear invitations. Continue approving withdrawal jobs. A pause cannot cancel queued writes. Reconcile all pending events, failures, lost notifications and disputed evidence privately before resuming. Never publish contributor-specific results. Follow the retention schedule and review unrelated blocking markers after 24 hours.
- Restrict `cla-intake` and `cla-reader` to the branch `main` only. Require maintainer approval and disallow administrator bypass. Configure `CLA_R2_ACCOUNT_ID`, `CLA_R2_ACCESS_KEY_ID` and `CLA_R2_SECRET_ACCESS_KEY` separately in each environment. Use dedicated bucket-only Object Read & Write for intake and Object Read only for the reader. Review Cloudflare permissions at the issuer. Secret names alone cannot prove scope or key separation.
- The [storage transport](../../governance/cla-storage.mjs) exposes separate read-only lookups for confirmations and scoped decisions in reader mode. The production reader is separately protected. No job publishes a CLA pass. Only the manual rehearsal may delete its own synthetic objects. Never use either production credential for a rehearsal.
- The [activation policy](../../governance/cla-activation.mjs) pins the final documents, activation record and UTC instants. Review changes and regression tests together. A private reviewer must assess employer authority separately.
- Approval delays count toward the 15-minute creation window. Reject stale intake and re-evaluate outstanding withdrawals on interruption or when main moves. Keep external merges blocked throughout. Switching off intake is insufficient to revoke existing approvals.

### Verify the merge handoff

Run [CLA handoff comparison](../../.github/workflows/cla-handoff-check.yml) once from current protected main after staging or rotating either protected value. Approve the intake and merge environments separately on the same first attempt. Review the current workflow SHA and both job results.

The jobs compare a run-specific authentication tag over the account ID using the shared handoff key. Neither job receives an R2 access key or App key. The comparison never contacts storage or creates a session. A match proves that the two environments agree. Verify the intake account separately against the intended bucket. A mismatch, stale revision, missing output or interrupted approval keeps merge authorization suspended.

### Verify credential separation

Run [CLA credential separation](../../.github/workflows/cla-credentials.yml) manually from the current protected main after inspecting both environments and Cloudflare permissions. Approve intake first and reader second for the same SHA. Each job calls only [HeadBucket](https://developers.cloudflare.com/r2/api/s3/api/) on the EU endpoint. No object listing, payload reads, writes or deletes are needed. The first job passes run-specific digests of the account and access key ID. The second requires a matching account and a distinct key. Never print these values or enable runner debug logs.

A pass demonstrates two authenticated keys on the same bucket. It cannot detect swapped credentials or prove read-only permissions. Match the private provisioning records to Cloudflare’s [bucket-scoped grants](https://developers.cloudflare.com/r2/api/tokens/) independently before activation. Stop if that mapping is unknown.

### Collection start and interrupted writes

Pin two UTC millisecond timestamps alongside both hashes in protected code. `effectiveAt` dates the agreement. `collectionAt` is the earliest permitted confirmation and must be at or after the effective instant. Set the latter for a future whole second after publication and operational readiness. If opening is delayed, revise it before enabling intake. Never backdate the opening to admit a queued comment. Check the original GitHub creation timestamp against this threshold on intake and on each subsequent read. Continue processing withdrawals even when the original creation is too old for intake.

The production entry point checks the protected main revision, workflow revision and 15-minute delivery window immediately before and after a new insert. If the second check fails, it attempts to block only that newly inserted record. A duplicate cannot authorize replacing or invalidating the original. These checks do not make GitHub and R2 atomic.

The R2 adapter reads the blocking marker back after each withdrawal, including retries. A missing, malformed or unreadable marker prevents acknowledgment. Any existing marker blocks use of a restored confirmation. Each concurrent operation uses its own temporary file. Run `node --test governance/cla-r2.test.mjs governance/cla-intake.test.mjs` with synthetic records. Do not remove markers while a replay or backup restoration remains possible.

After an interrupted write, missing withdrawal or failed invalidation, pause reliance and reconcile the exact record and marker privately. Check GitHub history and all affected decisions before resuming. Never infer absence from a timeout. Test these paths with `node --test governance/cla-intake.test.mjs`.

### GitHub integration

1. Load approved CLA bytes, SHA-256 digest and effective instant from protected configuration. The adapter derives the public sentence. Only show it after adoption, with immutable links to the agreement and privacy notice.
2. Run only trusted code from protected main. Pass the original [issue_comment event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#issue_comment) from GitHub Actions to `handle`. Its environment checks are safeguards within that job. They cannot authenticate a file supplied by a PR. Never execute a PR checkout, interpolate comments into commands, or log event bodies. Use a separate authenticated delivery check if accepting webhooks outside Actions.
3. For a creation event, verify an open PR targeting main, with the commenter linked by numeric GitHub ID to its submitter, a commit author or a co-author. The adapter checks the complete commit and author lists, primary signatures and co-author counts. It blocks incomplete results, including more than 100 commits or more than 100 authors on one commit. A linked account still requires separate ownership checks. The proposed 15-minute delivery limit applies to new confirmations only. A later edit or deletion must still invalidate coverage. Recheck the PR and all identities at merge time.
4. Supply a repository-scoped GitHub API client as `call`. Pass `readComment` to [readCoverage](../../governance/cla-coverage.mjs). Each read checks the original PR, account, repository, comment ID, text, timestamps, visibility and edit history. A missing record, ambiguous response or failed lookup blocks coverage. No public failure message should expose an account ID.
5. The private store must support conditional `insert`, current `lookup` and idempotent `invalidate` by repository and comment ID. Never overwrite an earlier invalidation. Handle out-of-order delivery without keeping a permanent record of unrelated edits. Keep invalidation markers through the approved replay window and reject stale deliveries after it. Edits, deletions and private disputes must also invalidate affected open checks and trigger a fresh evaluation. A second lookup during verification cannot replace that notification path.

### Private storage rehearsal

The [R2 adapter](../../governance/cla-r2.mjs) supplies the three storage callbacks to the GitHub adapter. Unit tests use an in-memory S3 substitute. Run `node --test governance/cla-r2.test.mjs` without credentials. Live access remains disconnected.

- Keep public access off. Use the [EU jurisdiction endpoint](https://developers.cloudflare.com/r2/reference/data-location/) and Standard storage. Review account-wide credentials, members and Worker bindings before storing personal data. EU bucket placement alone does not settle transfers or processing outside the bucket.
- The protected job uses the runner’s AWS CLI with the EU endpoint and conditional writes. Restrict its credential to this dedicated bucket. Keep the reader separate and read-only. Exclude credentials from PR code, runners executing untrusted code, artifacts and logs. Verify [conditional writes](https://developers.cloudflare.com/r2/api/s3/api/) with synthetic data before collection.
- Keys use a digest of repository and comment IDs. The acceptance and blocking prefixes are separate. A blocking marker takes precedence over an acceptance. Never expire a marker while the corresponding record can still be read or recreated. Implement approved cleanup for unrelated edits, withdrawn records and replay windows before activation. Do not apply a blanket lifecycle expiry.
- These checks prevent ordinary duplicate creation. They cannot protect against a privileged storage writer. Test recovery, private dispute handling, access auditing and invalidation of already published checks before enabling the workflow.

### Private retention rehearsal

Run `node --test governance/cla-retention.test.mjs` with synthetic objects. The [maintenance routine](../../governance/cla-retention.mjs) has no production transport. Neither intake nor lookup may delete records.

1. Pause writes, restores and pending deliveries. Revoke affected checks first. A custodian must bind the decision to the exact hashed key and reviewed object versions, rule out holds and other reliance, and verify a blocking marker. Never use a PR or issue as a decision source.
2. Schedule the 30-day deadline from the last covered unmerged PR closing or the end of reliance, as applicable. Review exceptions privately. Delete as soon as the review permits. The routine reports overdue removal and conditionally deletes only the reviewed acceptance version. Confirm absence and preservation of the original marker. Investigate missed deadlines immediately.
3. Review a marker separately after at least 24 hours from creation. Confirm the original is absent, delayed creation is impossible and no backup can restore it. Only then remove that marker by version and verify absence. Stop on any uncertainty. Never retry a partial operation without reconciling storage.

If a removal response is lost, keep the freeze and use `reconcileRemoval` offline with the original reviewed decision and a read-only metadata adapter. Check for new holds and reliance first. The helper reads both object versions twice. `removed` means the target is absent and the companion still meets the decision. It cannot establish who deleted the target. `unchanged` means the reviewed versions remain and requires fresh review before any retry. Neither result authorizes another deletion or releasing the freeze. Escalate inconsistent results privately. The checks cannot detect a restore between reads of identical versions.
4. Before connecting a real transport, verify exclusive maintenance access, conditional deletion, backup expiry and recovery with synthetic evidence. Keep separate schedules for correspondence, logs, legal holds and employer documents.

## Manual synthetic storage test

The [rehearsal workflow](../../.github/workflows/cla-rehearsal.yml) has no PR or comment trigger. It uses the hosted runner’s AWS CLI to exercise the adapter without installing application dependencies. It feeds synthetic GitHub events and API responses through the document checks and intake adapter, checks a signed test receipt with an ephemeral key, then confirms deletion blocks further coverage. By default only the storage calls are live. The [optional lab handoff](#optional-lab-handoff) also exercises one fixed GitHub PR. Production credentials, real GitHub event delivery, the private issuer, ownership decisions and branch enforcement require separate verification.

1. Before staging secrets, restrict the dedicated `cla-rehearsal` environment to the branch `main` only. Require maintainer approval, permit the maintainer to review their own dispatch and disable administrator bypass. Verify the rules by reading them back. Do not reuse the environment for production.
2. Use a short-lived [R2 credential](https://developers.cloudflare.com/r2/api/tokens/) with Object Read & Write for the empty, private, EU-restricted `kubecmdr-cla-rehearsal` bucket alone. That permission can delete objects. Use `CLA_TEST_ACCOUNT_ID` for the same Cloudflare account. Store the rehearsal-only pair in `CLA_TEST_ACCESS_KEY_ID` and `CLA_TEST_SECRET_ACCESS_KEY`. The workflow must declare the exact rehearsal bucket. The transport selects that bucket independently. Revoke the old test token’s access to `kubecmdr-cla` in Cloudflare before collecting any confirmations. Keep the existing environment secrets in place. Do not use repository secrets, issue comments or PR artifacts.
3. Pause other writers and restores on the rehearsal bucket. Dispatch once from current protected main, compare the SHA before approving and review the result. The script creates a random prefix under `rehearsal/` for six synthetic objects. It tests a confirmation and its block, then reads a synthetic decision. Between a second download and its final guard, the same withdrawal function used by the production adapter derives the marker key from a synthetic revision and policy, suspends the synthetic slot and verifies the exact marker bytes. A repeated withdrawal must verify those bytes without another write. The reader must reject both that result and the next lookup. An outage cannot count as a successful withdrawal. Two additional objects test both orders of competing writes. A five-minute R2 session for the second object must read it, receive an explicit access denial for the first object and conditionally update the second. An outage, missing object or unexpected success fails the test. Cleanup always uses the original rehearsal credential. The test checks scope during the session and does not wait for provider expiry. Each uses a fresh ETag followed by a stale one. Require an explicit precondition failure on stale writes and verify the winning bytes before cleanup.
4. After success, failure or cancellation, keep the environment secrets in place and inspect the prefix privately. Interrupted or ambiguous writes can leave objects behind. Never recursively delete a prefix or retry before reconciling the previous attempt.
5. For each separately approved run, recheck environment protections, token scope and expiry, the empty bucket and the writer freeze. Reuse the dedicated credential only while valid and only for synthetic tests. Never borrow intake or reader credentials. Rotate expired or exposed credentials. Revoke the test token before any real records enter the bucket or when testing ends. Leave GitHub secret removal to an explicit owner decision.

The transport requests [structured AWS CLI errors](https://docs.aws.amazon.com/cli/latest/userguide/cli-usage-error-format.html) for object reads. The legacy message can include a retry count even when retries are disabled. Only an uninterrupted service error with exit 254 and an unambiguous JSON `NoSuchKey` response proves absence. Unknown formats, duplicate fields and unexpected diagnostics stop verification. A `Read denied` result calls for checking the test credential and bucket permissions privately. A report of `No write attempted` means the script stopped before its first upload request. Check the bucket independently in every case. Never paste provider diagnostics into a public issue.

Cleanup tracks the ETag returned for each successful creation, checks it again before deletion, sends the tag with the delete request and verifies absence. Keep the matching block whenever removal of the protected record is uncertain. If the provider rejects the condition, the run fails. [Cloudflare’s S3 compatibility table](https://developers.cloudflare.com/r2/api/s3/api/) does not establish atomic conditional deletion. Keep the writer freeze throughout. This check does not authorize production erasure, prove backup expiry or prove production merge ordering.

On failure, the synthetic test reports a fixed stage and cleanup status when available. “Created objects verified absent” covers only acknowledged creations. A denied or interrupted write, missing report or failed cleanup requires private inspection. Confirm the temporary token has Object Read & Write on the dedicated EU bucket. Never copy provider errors, key names or credentials to public logs.

The [17 December 2026 storage rehearsal](https://github.com/dadasco/kubecmdr/actions/runs/50143665147) passed on protected main. The job verified removal of both synthetic objects. The bucket listing was empty and all three temporary GitHub secrets were removed. This run covered storage operations only.

### Private approval record

Keep the written decision outside the repository. Record the following together for the final revision. Do not use a PR approval as evidence of clearance.

- Record the approving legal and privacy reviewers, their authority, decision date and any conditions. Include immutable commit links and exact SHA-256 digests of the final CLA and privacy notice, plus an effective UTC instant.
- Confirm the controller details, tested private contact, recipients, safeguards, retention limits, claims periods and deletion tests. Review the [schedule](../contributor-privacy.md#retention-schedule) against actual GitHub, email, R2 and backup settings.
- Route organization authority and disputed ownership to the designated Dadasco maintainer privately. Record the verified representative, scope, accounts, dates and decision. Keep unresolved cases blocked.
- Record approval to begin collection separately from permission to merge external contributions. Neither approval can be inferred from a successful storage test.

### Activation handoff

| Owner | Required before collection |
| --- | --- |
| Dadasco and counsel | Approve the exact final CLA and privacy notice in writing, record their immutable revisions, set a UTC start time and confirm the private support route. |
| Privacy lead | Supply controller details, contact and applicable DPO details. Approve recipients, transfers, lawful bases, retention and deletion criteria, backups and rights handling. |
| Maintainer | Name authorized record custodians and company grant reviewers. Approve private storage and minimum App permissions. Keep employer evidence out of public PRs and workflow logs. |
| Engineering | Connect the protected event job, private store, eligibility resolver and coverage issuer. Rehearse deletion, withdrawal, lost notifications, recovery and a blocked external merge. Obtain separate approval for live collection and any later change to the external hold. |

## What the offline checks prove

The [decision tests](../../governance/decision.test.mjs) use synthetic evidence. Run `node --test governance/decision.test.mjs governance/app.test.mjs` to check the policy. The [production adapter](../../governance/evidence.mjs) keeps the CLA revision disabled and rejects external work. Intake can store confirmations. No production coverage issuer or external merge coordinator is enabled.

The proposed process separates a durable agreement from a short-lived coverage result. A new commit needs a new check against the same agreement. It does not by itself require a new signature.

1. Pin the SHA-256 digest of the exact approved agreement bytes in trusted configuration. Use the approved copy independently of the PR. A changed digest requires renewed assent.
2. Resolve the submitter, each incoming author and every co-author to authenticated account IDs. Establish rights ownership independently for this work. An explicit null organization ID means individual ownership. An unknown owner must block verification.
3. For each external person, obtain exactly one effective coverage record from a trusted private service. Bind it to the account, owner, agreement digest, target and source repository IDs, PR number, base and head commits. Check the acceptance time and coverage expiry in UTC milliseconds. Reject missing, duplicate, disputed, revoked, unauthorized or expired evidence.
4. For organization-owned work, require a separate verified grant for that person, organization, revision and PR scope. The service must verify the representative’s authority, underlying scope and dates. GitHub membership or an email domain is insufficient.
5. Recheck before publishing success and on changes to the PR, agreement, ownership or authorization. Invalidate affected checks on expiry, dispute or revocation even without a new push. Keep evidence private. Report only the check outcome and a safe next step publicly.

The [extended rehearsal](https://github.com/dadasco/kubecmdr/actions/runs/50153302949) also passed. Synthetic GitHub events exercised confirmation, signed coverage and withdrawal with live R2 storage. The bucket was empty after cleanup.

The current synthetic round trip also exercises the participant resolver. It adds an uncovered submitter, disputes the company grant, restores the synthetic evidence and then withdraws confirmation. Each gap must block a fresh receipt. Run `node --test governance/cla-r2.test.mjs governance/cla-rehearsal.test.mjs` locally with in-memory storage. The [18 December 2026 rehearsal](https://github.com/dadasco/kubecmdr/actions/runs/50345296834) passed these checks on [protected main](https://github.com/dadasco/kubecmdr/commit/ac5e965bdaccd323944563f198573cd8f8e4c053). The test used live R2 for confirmation and withdrawal, synthetic GitHub events, an ephemeral signer and in-memory custodian decisions. It did not exercise the live approval window or a merge. The workflow verified that both objects were gone. Cloudflare showed an empty bucket and GitHub showed no remaining rehearsal secrets.

### Verify the original submission

The [GitHub adapter](../../governance/cla-github.mjs) checks the source PR at intake and on each subsequent read. It replays close, reopen and merge events around the confirmation time and compares the resulting state and timestamps with the current PR. A later merge or closure does not invalidate a confirmation made while the PR was open. Reopening cannot validate a comment posted while closed.

Reject a transition in the same second as confirmation, missing or contradictory history, or a timeline with another page of lifecycle events. Stop and investigate privately if evidence is ambiguous. Never override this check with a PR label or a statement in a comment. Run `node --test governance/cla-github.test.mjs` with synthetic events before any proposed activation.

## Verify the protected signing key

Keep issuance suspended. Use a dedicated Ed25519 key for coverage only. Stage its canonical base64 PKCS#8 DER as `CLA_COVERAGE_SIGNING_KEY` in the protected `cla-reader` environment. Pin its base64 SPKI public key in [the signing check](../../governance/cla-signing.mjs) through a separately reviewed change. A missing pin disables the deployed probe. Never use an App key, contributor key, PR input or repository-wide secret.

1. Verify the environment still allows only the branch `main`, requires the designated maintainer and disables administrator bypass. Compare its deployment SHA with current main and inspect the exact workflow and script before approval.
2. Run [CLA signing key verification](../../.github/workflows/cla-signing.yml) manually as the maintainer. Approve only a fresh dispatch for that SHA. The hosted job checks the branch before and after signing a random, domain-separated challenge. It receives no R2 credentials, publishes no signature or artifact and cannot certify contributor coverage.
3. On failure keep issuance disconnected. Investigate privately and use a new dispatch after remediation. On suspected compromise stop approvals, remove the affected credential, invalidate outstanding coverage, rotate the key and review the new public pin before repeating verification.

The [private reader](../../governance/cla-reader.mjs) has no production entry point. Its trusted caller must pin the PR revision, document bytes and approved dates, and supply the two read-only capabilities from reader-mode storage. The custodian supplies current decisions through a private authenticated channel. The reader limits all challenges to one 60-second window and honors earlier expiry. Never pass an untrusted key pin, source code, decisions or policy from the PR. Keep signed responses private. Test offline with `node --test governance/cla-signing.test.mjs governance/cla-reader.test.mjs`.

### Private custodian decisions

The [decision adapter](../../governance/cla-custodian.mjs) is staged for offline testing. It cannot grant access, upload decisions or start collection. Run `node --test governance/cla-custodian.test.mjs governance/cla-reader.test.mjs governance/cla-r2.test.mjs` with synthetic data. The [synthetic example](../../governance/cla-synthetic.mjs) simulates both the custodian and the decision object in memory.

1. Independently verify the submission, every contributor and any company grant. Record only the scoped decision fields in the example. Exclude names, correspondence, employer documents and free text. For an individual use a null organization and omit the grant.
2. The lookup key is the SHA-256 of compact UTF-8 JSON with fields in this order: `domain`, `repoId`, `sourceRepoId`, `prNumber`, `headSha`, `baseSha`, `revision`, `privacy`. Use domain `kubecmdr/cla-decisions/v1` and both approved document hashes. Store the private envelope at `v1/decisions/<key>` only after authorization. The envelope contains the domain, agreement and notice hashes, and the snapshot. Use compact JSON matching JavaScript serialization with a maximum of 256 KiB.
3. Independently authenticate the current SHA-256 of those exact bytes. Never derive approval from the downloaded object, a public workflow parameter, the PR or an earlier receipt. Withdraw the digest before replacing a decision, on dispute or on withdrawal. Prevent restoration of superseded approvals. A missing approval must block the read.
4. In reader mode the storage callback receives the confirmation store and `readObject` separately. Pass both to the private reader along with a trusted `currentDigest` lookup. The reader checks the digest before and after each download, rejects unexpected fields and rechecks expiry. The issuer independently checks participation, comment history and authority.

The production digest lookup and custodian publication path remain disconnected. Before connecting them, verify independent access controls, retention and deletion for decision objects, fail-closed recovery from a stale or restored copy and rejection during a concurrent withdrawal. Keep all identifiers, object keys, digests and approval evidence out of public logs.

### Independent GitHub approval lookup

The [GitHub adapter](../../governance/cla-approvals.mjs) can supply `currentDigest` in a trusted process. Its tests use synthetic responses. No workflow connects it to live decisions.

- Keep a single file named `custodian.pub` at the root of private `dadasco/kubecmdr-cla-approvals`. Use a regular file containing the canonical 60-character base64 Ed25519 SPKI and one LF. Only rotate the key for operational reasons. Never commit a contributor identifier, decision, signature over a decision, lookup hash or PR-specific path, even temporarily. Keep Actions off. Review inherited access and every historical tree before use. A deletion commit leaves its parent readable.
- Independently pin the repository ID, maintainer GPG key ID and public verification key. Keep the corresponding private key with the custodian, separate from the coverage signer, Apps, R2 and workflow runners. Require the exact signed default branch tip, a verified maintainer author and signer, and a single root entry. Use a scoped reader with Contents and Metadata read, no redirects and redacted errors.
- With issuance suspended, review the entire private tree. Verify the tip independently. For a fresh [window](#proposed-github-approval-window), the custodian independently verifies the decision and signs the bytes from `approvalMessage`. The inputs are the scoped lookup hash, the exact decision object's SHA-256 and the SHA-256 of the compact UTF-8 JSON array `["kubecmdr/cla-binding/v2", windowValue, updatedMillis, cutoffMillis]`. Use the exact window string and integer UTC milliseconds for its GitHub update time and independent recovery cutoff. Discard all earlier proofs. A new reader must reject the old proof after either timestamp changes. Same-timestamp replay still requires a new nonce and a separately protected cutoff. Provide the digest and 64-byte signature privately through `readProof` for that evaluation only. Never log or persist the proof. Recheck the window around each lookup. Renewing a window requires a new signature even if the private tip is unchanged.
- Withdraw by stopping issuance and merges, suspending the window and blocking the decision. Discard transient proofs. Do not rotate Git history to signal a withdrawal. The old digest-file format is rejected. Test lost, altered and replayed proofs and recovery from backup with synthetic decisions before deployment.

### Local signing and recovery

The [local signer](../../governance/cla-local-signer.mjs) is an offline adapter. Use only a separately verified copy on a trusted custodian device. Never run the signer with a real key in a checkout containing untrusted changes. Keep the encrypted Ed25519 PKCS#8 key and its encrypted backup outside repositories, workflow runners and R2. Keep the passphrase separate. Verify the public fingerprint independently and pin only the canonical public key. Never reuse the coverage key.

Test the key backup separately on a trusted device. Restore the encrypted file to an isolated owner-only directory. Compare it to the saved encrypted original and sign a random, domain-separated backup challenge with the restored copy. Verify with the independently pinned public key. Record only the outcome. Never replace the live key for this test. Run `node --test governance/cla-custodian.test.mjs` with disposable fixtures to rehearse proof rejection and fresh signing.

1. Suspend issuance and merges before any restore. During recovery the independent cutoff source must refuse reads. Restore into isolation and reapply known withdrawals and deletions before allowing reads. Keep unresolved records blocked. A missing marker in a restored copy cannot prove permission.
2. Maintain a UTC millisecond cutoff outside the backup. Set it at initial provisioning and advance it after each recovery. Never roll it back. A missing, changed or unavailable cutoff invalidates the current evaluation. Both signer and reader must consult the same independently protected source around each window read. A new window must be issued strictly after the cutoff.
3. Independently reconstruct each decision from current evidence. Reconfirm every person and separately verify each company grant. For disputes or missing evidence, stop. Do not use the restored object as the reference digest or copy a restored decision into the confirmation callback. Require a new contributor confirmation when earlier assent cannot be verified.
4. Unlock once in a short-lived trusted process. Supply a private passphrase buffer and independently pinned public key. The adapter clears the buffer, consumes the signing capability on the first attempt and checks the scope, digest, expiry, fresh window and exact confirmations. Discard the process and transient proofs after evaluation. A local signature cannot replace the protected reader or its live GitHub checks.
5. Before reopening, verify refusal of the previous proofs even with a restored branch and unchanged decision bytes. Exercise lost notifications, rollback and restore while a read is underway. Verify backup expiry independently and revoke test access before storing real records.

The signer expects authenticated private callbacks for the reference digest, independent reconfirmations and current window. No production transport, cutoff source or automatic restore procedure is enabled by these tests.

### Verify recovery while suspended

The manual [CLA recovery verification](../../.github/workflows/cla-recovery.yml) compares live GitHub data against two independently prepared SHA-256 commitments on protected main. No R2, coverage signer or local private key is supplied. Run once after independently verifying both App installations and the offline record. Approve only the exact main revision in the protected reader environment.

- The window App checks a suspended value and the recovery cutoff twice before and twice after the private read. Its pin covers the window update time, the exact UTC cutoff with milliseconds and the cutoff update time, in that order.
- The private App reads the sole public key twice from the same signed default tip. Its pin covers the numeric repository ID, full tip SHA, signing key ID and canonical base64 public key without its newline.
- To reproduce the pins privately, hash the UTF-8 bytes of compact JSON arrays. Prepend the string `kubecmdr/cla-recovery/v1` or `kubecmdr/cla-custodian/v1` respectively. Never publish the inputs. Verify each input against the independent record before changing either commitment.
- Each step requests a separate read-only token and checks its revocation. An unexpected result or interrupted run requires investigation. Confirm token expiry or revocation before retrying. Keep issuance suspended.

Any rotation or recovery requires reviewing new commitments in a protected PR. The probe checks snapshots only. It cannot guarantee that no change occurred between reads, prove that the local private key is recoverable or authorize a contribution.

### Ordering withdrawals and final authorization

The owner selected durable final authorization as the decision point for the proposed merge process. A withdrawal that commits first must stop the attempt. A later withdrawal blocks future attempts and preserves only the exact attempt already authorized. This is a proposed operational rule. It does not change the agreement, enable collection or grant access to main.

- Use one private record for the repository. Open it for one independently verified window only after reconciling earlier attempts, pending withdrawals, disputes and restores. Never recreate an old window. Absence, rollback, expiration or an unknown outcome means stop. Keep the independent cutoff outside this store.
- The [offline rehearsal](../../governance/cla-recheck.mjs) verifies policy and challenges coverage twice in each of two passes. The worker must atomically change the same open record to consumed, bound to the exact repository, source, PR, base, head, agreement, custodian tip and window. Only the original winner may submit once, after checking the result and expiry. Never retry a lost response. Reconcile against GitHub and the private decision before any new window.
- Route all withdrawals, disputes and suspensions through the [same conditional write](../../governance/cla-order.mjs) before recording the private block. Preserve any winning decision. Verify both operations before acknowledgment. A delivery delay is not proof of ordering. Stop merges on missed events, failed writes or unavailable evidence. Prevent any new window until pending events and markers are reconciled.
- The [R2 test](#manual-synthetic-storage-test) rehearses [conditional writes](https://developers.cloudflare.com/r2/api/s3/api/) on disposable objects. SQLite is only a local test fixture for restart behavior. Neither is connected to a production merge authority. A separate rollout must restrict every main update to a verified authority while preserving the existing checks. Test stale green results, outages, delayed delivery and recovery before opening external merges.

### Decision retention and merge withdrawal

The read-only transport checks the decision block before and after each download. A block, malformed response or access failure stops the read. Only an unambiguous missing object permits it to continue. Test the exact CLI response with synthetic records before activation.

Under the retention procedure, freeze writers and restores. Require the exact version of a private block at `v1/withdrawn/<key>` before removing a matching decision at `v1/decisions/<key>`. Use `decision-unused` or `decision-reliance-ended` with the reviewed dates, versions and hold status. Reconcile uncertain deletion before retry. Use `decision-marker` only after a day, proof of record absence, backup clearance and replay closure. The offline helper has no live deletion rights. An old backup must never restore a withdrawn decision to service.

The [merge rehearsal](../../governance/cla-recheck.mjs) consumes a single attempt. It runs two fresh coverage challenges during preflight and repeats both at commit, comparing the signed tip, window, policy evidence and receipts across both phases. A missed notification during the wait cannot preserve the old preflight if the new reads reveal a change. It tests a withdrawal during verification, after the last remote read and at the simulated update. A previous green check remains insufficient. The model requires a single authority to order every withdrawal, dispute and change of revision against the update. A failed or consumed attempt cannot be reused.

The [GitHub merge endpoint](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) can match the head SHA. It cannot atomically compare the approval window or the decision block in R2. Never insert an asynchronous GitHub request in place of the simulated state change and claim the same guarantee. Keep external merges blocked until the [ordering protocol](#ordering-withdrawals-and-final-authorization) and sole merge authority are verified. No GitHub request can retroactively cancel an already committed authorization.

Run `node --test governance/cla-*.test.mjs`. No workflow connects these offline adapters to contributor data or permits a merge.

## Private coverage issuer

The [issuer](../../governance/cla-issuer.mjs) accepts a challenge from the verifier. Its trusted resolver must independently enumerate every required contributor and supply private custodian decisions for that exact repository, source repository, PR, base, head and agreement. Do not copy decisions from a PR or use a contributor’s claimed affiliation. An explicit individual decision has a null organization and no grant. For company work, the Dadasco reviewer must privately verify the representative, rights holder, covered person, work, dates and authority before recording the separate grant. Reassess after an ownership change. Refuse ambiguous or multiple owners.

The resolver must verify the original PR was pending at acceptance and pin a single expiry for the evaluation, no more than 60 seconds ahead. Return the same expiry for every challenge in that evaluation and fetch current evidence each time. The issuer checks each original confirmation, reads the private snapshot again, and signs only the required fields. Expiry is limited by the individual decision, grant and 60-second response window. A withdrawal, dispute or unavailable snapshot prevents issuance. No employer documents belong in a receipt. Run `node --test governance/cla-issuer.test.mjs governance/cla-r2.test.mjs` with synthetic identities and ephemeral keys. The [participant resolver](../../governance/cla-issuer.mjs) reuses the intake query to identify the submitter, each signed commit author and each GitHub-linked co-author. It checks the source repository and both commit IDs on each read. A closed or draft PR, a partial contributor list, a contribution by the sole reviewer or a missing or extra private decision blocks issuance.

For each evaluation, supply a read-only GitHub client, a trusted clock and a private custodian reader to `coverageResolver`. Use the returned function as the issuer’s `resolve` callback. The custodian must bind the ownership list, decisions, original PR creation time and fixed expiry to the requested revision. Fetch fresh records on every call, including after comment checks. Never fill gaps from PR descriptions, branch contents or cached receipts. The adapter has synthetic coverage only. The production custodian reader, protected signing key, notification and merge enforcement paths remain disconnected.

## Offline verification rehearsal

Run `node --test governance/cla-github.test.mjs governance/cla-coverage.test.mjs governance/decision.test.mjs governance/app.test.mjs`. The [offline adapter](../../governance/cla-coverage.mjs) authenticates a private service’s response using an independently configured Ed25519 public key. The tests generate temporary keys and use synthetic accounts. The service signature authenticates the report. It cannot establish a person’s assent or a representative’s authority by itself.

Each read sends a fresh challenge, agreement digest and PR revision. The test service signs compact JSON containing the protocol name, challenge, issue time and coverage records. The verifier rejects replay, unexpected record fields, duplicate accounts, wrong revisions and missing organization grants. The adapter then checks original and current GitHub evidence for each account and rechecks expiry. The proposed 60-second limit applies to a coverage response only. The test clocks are synchronized. During a single evaluation the service must return stable coverage records, including expiry times, even as the challenge changes. A mismatch blocks the check.

The App checks the full decision again after writing success. If coverage changes or expires during publication it attempts to invalidate that success. This cannot guarantee atomic enforcement between GitHub and an external service. Before activation, demonstrate how a merge is prevented during a failed invalidation, after a check expires or when notice of withdrawal is delayed.

### Recheck after a successful check

If a head changes while GitHub is recording success, the policy App attempts to revoke both the original and observed replacement checks. A lost response also requires revocation and fails the refresh. Keep merges paused on any failed refresh. Independently confirm both check results and the current head before resuming. This does not close the race between a successful check and GitHub updating a ref.

Run `node --test governance/cla-coverage.test.mjs` to rehearse a withdrawal after a successful policy check. The [offline recheck](../../governance/cla-recheck.mjs) starts with an independently pinned PR revision, App ID and maintainer ID. A trusted reader must supply current policy evidence and explicit confirmation that no invalidation is pending. The rehearsal discards cached receipts, requests two fresh signed responses, then reads policy evidence again. It rejects a changed revision, missing approval, expired company grant, stale App result or unavailable service.

The rehearsal has no GitHub write access and issues no merge token. Before external merge activation, identify and restrict every route that could merge a PR using an earlier green result. Require fresh evidence at the merge boundary. Rehearse a missed withdrawal notification and a failed check update while the old result remains green. Verify that neither the UI nor the API can merge, then restore healthy delivery and verify a new decision. Keep external merges closed if the interval between verification and merge cannot be controlled.

### Live withdrawal rehearsal

On 18 December 2026, [synthetic PR #7](https://github.com/dadasco/kubecmdr-policy-rehearsal/pull/7)
used a disposable base and one required synthetic commit status. GitHub reported
the PR blocked without that status and clean after a successful evaluation.
The operator then restricted updates to the test base with no bypass. During
the second signed challenge, the operator suspended the live approval variable.
The recheck rejected the decision while the status still showed success.
GitHub reported the PR blocked and denied the merge API request with HTTP 405.

A fresh evaluation recovered after a new authorization. A separate live test
confirmed both existing and new readers refused an unchanged value after
the 60-second deadline. The operator invalidated the synthetic status, closed
the PR without merging, removed the temporary rule, branches and variable,
and verified the original lab main commit.

The test used GitHub CLI access to a lab environment, synthetic evidence and
an ephemeral signing key. It exercised the verifier on a live variable and
the GitHub API on a locked branch. The branch restriction was in place
before withdrawal. GitHub did not monitor the variable or revoke the status.
This leaves the following production checks open.

- Verify a separately scoped read-only installation with no variable writes.
- Test the UI and API under production-equivalent rules, including a failed
  status update, delayed notification and withdrawal after the final read.
- Demonstrate that only a trusted merger can write and that its own merge
  cannot race a withdrawal. Keep external merges closed in the meantime.

### Isolated merge authority rehearsal

[Synthetic PR #9](https://github.com/dadasco/kubecmdr-policy-rehearsal/pull/9) used two temporary rulesets on a disposable base. One required signatures, a pull request, a passing synthetic status and no force pushes. It had no bypass actors. The other restricted updates and allowed only the test App through a PR. With a green status, GitHub rejected both an administrator's direct update and the administrator's merge request. It also rejected the App's direct update. A failing status blocked the App's merge. A fresh success let the App merge once. Independent readback matched the bot, signature, both parents and resulting file tree.

The rehearsal used the API and a local synthetic decision journal. The updated status came from a maintainer. The test did not exercise the web UI, a live contributor, an automatic R2-to-GitHub handoff or all six production checks. A withdrawal recorded before authorization prevented local submission. A later suspension preserved the winning decision for review and prevented reuse. The test App was uninstalled and the temporary branches and rules removed.

The overall GitHub rule suite reported `bypass`. Only the separate update restriction reported `fail`. All four other rule evaluations reported `pass`. After rule deletion GitHub reported deleted sources without their IDs. Preserve authenticated rule details and the suite **before** cleanup in any future rehearsal.

For a proposed production layout, run `node --test governance/cla-merge-audit.test.mjs`. The [offline diagnostic](../../governance/cla-merge-audit.mjs) compares the six-check preview and a separate PR-only update restriction. Supply independently verified policy, release and merge App IDs, the merge bot's numeric account ID, both ruleset IDs and the expected before and after commit IDs. Compare the full active ruleset responses and the [rule suite](https://docs.github.com/en/rest/repos/rule-suites) for that exact update. Missing evidence, a different actor, an unexpected failure or a broader exception requires investigation.

The comparison cannot prove that the supplied records are authentic, that the merge was authorized or that each job ran. Verify the signed parents, PR, actual checks and independent decision separately. The diagnostic has no GitHub credentials or merge capability. Keep production rules unchanged until a separately approved rollout verifies the maintainer path and external contributions remain blocked on any missing evidence.

### Optional lab handoff

The [lab adapter](../../governance/cla-lab.mjs) can only target [synthetic PR #10](https://github.com/dadasco/kubecmdr-policy-rehearsal/pull/10) and the two pinned revisions. It never uses the production merge endpoint. Leave the optional secret absent for storage-only tests.

1. Complete the storage preflight. Freeze all other lab writers. Verify the signed synthetic file, green status and two active rulesets on the disposable base. Only the lab App may use the PR exception to the update restriction. Keep signatures, PRs and status checks mandatory without exceptions.
2. Dispatch once. While the protected job waits for approval, stage a temporary environment secret named `CLA_LAB_HANDOFF` containing a JSON object with string fields `run` (the dispatch ID), `main` (the reviewed workflow commit) and `token` (short-lived installation token restricted to that lab alone). Verify the App and repository scope independently. Never upload the App key. Approve only that deployment.
3. The first withdrawal must defeat the stale grant. The next slot represents a separate synthetic approval. Its decision digest binds the target, run, workflow commit and random slot. The runner must reject a stale competing write, recheck the PR and read back the winning decision before sending a single merge request with the exact head. It starts suspension after initiating that request. This does not establish when GitHub received it.
4. Require the explicit lab success message and verified R2 cleanup. Independently verify the bot, signature, parents, resulting tree, rule suite and unchanged lab main. Preserve evidence before removing the rules. On any failure or lost response, reconcile independently and never retry the merge. The synthetic slots are cleaned up even after a lost response. They cannot serve as a production journal.
5. Remove the temporary handoff secret, retire the lab installation and clean up its disposable branches and rules. Retain the three R2 rehearsal secrets. This exercise uses a synthetic decision and a frozen base. GitHub only compares the head in its merge request. Live intake, production authorization and external merges remain closed.

### Verified lab result and lost responses

The [protected rehearsal](https://github.com/dadasco/kubecmdr/actions/runs/50418643954) on 19 December 2026 exercised the R2 handoff on [PR #10](https://github.com/dadasco/kubecmdr-policy-rehearsal/pull/10). The first withdrawal blocked the grant despite a green synthetic status. A separate grant authorized one merge. The runner verified suspension and removal of all six synthetic objects. Independent readback matched the bot, signature, parents and tree. The active rule suite showed an exception only for the update restriction. All mandatory lab rules passed. The lab branches and rules returned to their original state.

The lab used a frozen base and one synthetic status. It did not establish the order of GitHub receipt and suspension or exercise real contributors, a persistent production journal, the web UI or all six production checks.

If a merge response is lost, stop submissions and preserve the original authorization and active rules. Never retry. The [offline reconciliation check](../../governance/cla-merge-audit.mjs) models the proposed production rules. Supply the independently pinned App and rule IDs, original revision, agreement digest, approval tip and window binding. For a signed integration, supply both original revisions in the attempt. Set `source` to the fork PR revision and `scope` to the maintainer integration PR revision. Reconstruct the joint digest in that order. Never substitute a later fork tip or retry a missing response. Read the authoritative decision, integration PR, source commit, merge commit, current main and rule suite independently. Never accept these inputs from a PR.

- `hold` means the evidence is missing or inconsistent. A moved branch, deleted fork or unavailable rule source needs investigation.
- `merged-review-required` means the evidence matches and the decision was suspended. Investigate the withdrawal privately and keep subsequent attempts blocked.
- `merged` means the supplied evidence matches a consumed decision. It does not authenticate the evidence, verify job execution or reopen the window.

Every result is read-only. Complete the independent check of actual job results, outstanding disputes, withdrawal markers and recovery state before considering a new authorization.

## Verify backup and log retention

Inventory exports and backups that Dadasco controls, including copies hosted by providers. Check their deletion deadlines and keep withdrawal markers until replay is impossible. Test a restore in isolation. If evidence is incomplete, block reuse and require fresh confirmation and independent verification.

[R2 deletion visibility](https://developers.cloudflare.com/r2/reference/consistency/) cannot establish when all [redundant copies](https://developers.cloudflare.com/r2/reference/durability/) expire. Record provider responses and the applicable terms privately. Escalate unresolved deletion requests. Check [Actions log and artifact retention](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) before enabling intake. Verify the 90-day repository setting and review older runs and artifact overrides separately. Verify that operational logs Dadasco keeps outside Actions meet the 30-day deadline. Keep private content out of logs and artifacts. Reassess the notice if provider terms or retention settings change.

## Short-lived merge access

Keep the durable R2 writer in protected intake. Only after independent approval, use the [order session issuer](../../governance/cla-order-session.mjs) there to sign a five-minute [Cloudflare temporary credential](https://developers.cloudflare.com/r2/api/s3/temporary-credentials/) for the EU endpoint. Permit only GetObject and PutObject on `kubecmdr-cla/v1/order/current`. Never give the merge job the parent secret. The job must pin the account independently. R2 validates its signature. The client enforces conditional writes. The credential itself permits unconditional replacement of this one object until expiry, so treat every envelope as a secret.

Before dispatch, provision an independent random 32-byte `CLA_HANDOFF_KEY` as lowercase hex in both protected environments. In the first attempt of the same protected run, call `sealSession` in intake and pass only its ciphertext as `CLA_SEALED_SESSION` to the merge job. Independently derive `CLA_EXPECTED_DECISION` from trusted evidence on each side. The encrypted session binds the run, both revisions, agreement, key revision and window. The adapter recomputes that decision before consumption. Keep the handoff key separate from every App, signing and R2 key. Never send the envelope through PRs, logs, artifacts or plain job outputs. Wait for old credentials to expire before reopening a suspended slot. Test scope denial, expiry, withdrawal and lost responses in isolation. If a token might have escaped, suspend the independent window and reconcile the slot before resuming. Never retry a consumed authorization or infer failure from a missing response.

Keep the CLI probe read-only. Do not apply a repository-wide update restriction until ordinary maintainer PRs have a verified path through it. The separate authority rule would otherwise lock out normal merges.

## Maintainer merge rehearsal

Keep the update restriction off until the maintainer path succeeds. The [read-only preflight](../../governance/cla-maintainer.mjs) checks the current protected base, signed maintainer commits, the existing ruleset and all six results. It rejects forks, integration branches, co-authors and incomplete comparisons. Never route external work through this path.

Require the maintainer to review the full head and PR number in the run title before approving the first deployment to `cla-merge`. Verify the approval for that same run and environment independently. A probe approval cannot authorize a merge. Recheck the candidate and deployment immediately before submitting a head-pinned request. Confirm the resulting parents, tree, actor, rules and token revocation privately. Freeze on uncertainty and never retry a possibly completed request.

Run **Read-only CLA maintainer deployment** immediately after a protected merge. Use the [local verification procedure](#signed-ruleset-rehearsal) to bind the PR and reviewed head to current main. Check the title and main commit before approval. The probe checks the approval and second parent on the current signed merge. It has no App credentials and cannot validate a future merge or replace the open PR preflight.

This diagnostic grants no authority. A separate rollout must verify the protected dispatcher, rejection cases and recovery before changing the main rule.

## Protected maintainer merges

Use the [protected maintainer workflow](../../.github/workflows/cla-pilot.yml) only for signed maintainer changes. The workflow rejects forks and integration branches. Freeze retargeting, branch updates, other merges and rule edits from inspection through readback. GitHub pins the head in its merge request but does not accept a base SHA precondition. Only the merge App may update main through a PR.

From a clean checkout of protected main, verify the approved PR number, base and full head, resolved conversations, six checks and successful policy refresh. Run `node governance/cla-rule-local.mjs NUMBER --dispatch-merge FULL_HEAD_SHA` once. The administrator signs a separate merge statement valid for 15 minutes. Confirm the trusted main revision and exact PR and head in **Protected maintainer merge** before approving the first deployment to `cla-merge`. Never approve a duplicate. The workflow loads only main, rechecks provenance and checks, and requests a single repository-scoped App merge. No CLA records are read.

Require successful revocation, matching bot, parents, tree, verified merge signature and unchanged rules. Independently check the active rules and rule suite with administrator access. On error or cancellation, hold further writes, reconcile GitHub history and audit the installation token until revocation or expiry. Do not retry an uncertain submission. External merges remain closed.

### Enforce App-only updates

On 20 December 2026 the [protected deployment](https://github.com/dadasco/kubecmdr/actions/runs/50608586192) merged [PR #176](https://github.com/dadasco/kubecmdr/pull/176) while the update rule was disabled. The resulting commit `55f5d7624f5f23947e640c9a4d574787422513cd` is the baseline for the first merge under active enforcement.

Dadasco then activated [rule 30037113](https://github.com/dadasco/kubecmdr/rules/30037113) for updates to main. It permits only App 6296080 through a PR. [Rule 29527607](https://github.com/dadasco/kubecmdr/rules/29527607) still requires all six checks with no exceptions. The maintainer signature binds the branch, both commits, PR, main protection and rollout phase. A staging signature expires at cutover even if its 15 minutes have not elapsed.

For the first merge after activation and after any recovery, verify the following before resuming other writes.

1. Read the PR and merge commit independently. Confirm bot account 371003947, the approved head and a verified signature. The first parent must be the recorded main baseline and the second the reviewed head. The merge tree must equal the reviewed tree.
2. Read the matching GitHub rule suite for `refs/heads/main` by its before and after SHAs. Use the [merge audit](../../governance/cla-merge-audit.mjs) with current administrator reads of both rules. Expect an overall `bypass` only for the PR-only update exception. The single `update` evaluation must show `fail` under 30037113 and every evaluation under 29527607 must show `pass`.
3. Check token revocation, the post-merge policy refresh and unchanged tag rules. Stop on missing, unexpected or contradictory evidence. Keep external merges blocked pending separate CLA authorization.

If the App cannot merge, freeze submissions. Check the PR, main, suite and revocation before recovery. With separate administrator approval, return only the authority rule to disabled and verify main protection and tag rules against the saved baseline. Rehearse again before reactivation.

## Signed ruleset rehearsal

GitHub [restricts visibility of bypass actors](https://docs.github.com/en/rest/repos/rules#get-a-repository-ruleset). Use the administrator's trusted Mac and a clean checkout of protected main. Never run this command from a contributor branch. With the maintainer signed in to GitHub CLI and GnuPG available, replace NUMBER with the PR just merged.

```sh
node governance/cla-rule-local.mjs NUMBER --verify
node governance/cla-rule-local.mjs NUMBER --dispatch
```

The first command signs and verifies locally. The second repeats verification and requests one read-only run. The signer requires the explicit empty bypass list, six expected checks and matching administrator and public evidence. Only the PR number, reviewed head, timestamp and detached signature are workflow inputs. The job compares the same policy and update time twice and checks the signature against the pinned public key. Update the pin only through protected review after independently confirming a key change.

Approve within 15 minutes of signing and keep main and rules unchanged until completion. If the run expires, stop and check for pending deployments before requesting a fresh test. The snapshot can be reused during that interval for the same read-only comparison. It cannot authorize a merge, prove continuous enforcement or substitute for live checks at submission. Keep production merge dispatch off.

## Verify the merge App

Run **CLA merge App verification** manually on protected main. Approve only the reviewed first attempt in `cla-merge`. Keep administrator bypass off and require the maintainer. Expose only `CLA_MERGE_APP_KEY` to the probe. The [probe](../../governance/cla-merge-access.mjs) checks the registered App, its only installation and repository, requests read-only access and revokes that token. Stop on any failure, including unconfirmed revocation. Never use a rehearsal credential or a contributor checkout.

The [merge adapter](../../governance/cla-integration.mjs) has no dispatch workflow. The protected coordinator must call `mergeWithApp` with independent authenticated readers and a separately pinned authority ruleset. It requests a repository-specific installation token with Contents write, verifies its scope and attempts revocation on every exit. Treat failed revocation as an incident even if the merge succeeded. Never accept these inputs from a PR. Verify both rulesets throughout the attempt. The update restriction must permit only the merge App through a PR. The six required checks remain mandatory for the App.

The adapter can only consume the current open R2 slot using its observed ETag. It cannot create or reopen it. A withdrawal that wins the conditional write prevents submission. After consumption, stop on changed evidence or suspension observed at readback. Submit at most once against the exact integration head. A later withdrawal blocks future attempts. Treat a missing response as unresolved and follow the [reconciliation procedure](#verified-lab-result-and-lost-responses). Verify the merge parents, actor and rule suite independently even after a successful response.

## Initial suspended order

The [isolated withdrawal rehearsal](https://github.com/dadasco/kubecmdr/actions/runs/50533956181) passed on [protected main](https://github.com/dadasco/kubecmdr/commit/b06b6e3e17e56b603ad2483fc22d5c0ba14eaa60). It exercised the withdrawal adapter during a read, verified the marker twice, rejected stale conditional writes and verified the absence of all six synthetic objects after cleanup. The rehearsal credentials remain in their isolated environment.

Use [Initialize suspended CLA order](../../.github/workflows/cla-initialize.yml) only for first commissioning. Confirm there is no previous grant or recovery incident. Hold writes, restores, window changes and main updates through final readback. Keep collection closed. Dispatch once at the protected main tip and check the same revision before each deployment approval.

1. Approve **preflight** in `cla-reader`. The reader verifies the pinned suspended window and recovery cutoff before and after checking for an absent or initial record. Only the initial presence flag and account and key comparisons bound to this run and commit pass to later jobs. A change in presence before the writer checks the slot stops the run.
2. Approve **initialize** in `cla-intake` only while the freeze holds. A distinct credential on the same account can create only the fixed initial bytes at `kubecmdr-cla/v1/order/current` through this workflow. The write requires an absent object. A suspended record with a zero binding and no decision cannot authorize a merge. Existing initial bytes are checked without rewriting them.
3. Approve **verify** in `cla-reader`. Require the original reader, exact suspended bytes, pinned window, successful token revocation and unchanged main. Record the result privately. Disable the initialization workflow after success and before any activation.

On any failure or lost response, keep intake and issuance closed. Inspect the record privately with the reader and reconcile prior attempts. Never use initialization for recovery or to replace missing history. A successful initialization grants no authority to open a slot or merge.

## Production withdrawal boundary

External merges remain closed. The initialization workflow verified a single suspended `v1/order/current` object independently in the production bucket. The reader and intake adapters cannot create or reopen it. Start each approved attempt with a new binding after reconciling prior decisions, pending notifications and recovery state. Never restore an open slot or reuse a binding.

Pass the same live approval window to the private reader and custodian verifier. The third callback from reader storage checks the R2 slot against the current binding before signing and again before returning the result. A missing, malformed, consumed, suspended or mismatched slot blocks coverage. Do not use a cached environment secret or let a PR select the object path.

On a PR comment edit or deletion, intake conservatively suspends the repository slot before marking the comment invalid, even for an unrelated comment. A second check after marking catches a concurrent reopening. A conditional conflict requires a fresh read and preservation of any winning decision. On outage, unknown outcome or missing marker, freeze submissions and reconcile the event and both objects privately. Never acknowledge a failed withdrawal. Serialize window changes with this procedure. The isolated rehearsal tests suspension during a decision download and a stale grant without writing production records.

## Signed integration rehearsal

The [offline provenance check](../../governance/cla-integration.mjs) compares two independently authenticated revisions. It cannot issue a check, confirm a CLA, grant consent for review or merge anything. External merges remain blocked.

1. Read the original fork PR against current protected main. Require an open, ready PR, a complete signed commit graph, verified authors and co-authors and the original submitter. Block unknown participants and any source contribution by the approving maintainer. Apply the [source review policy](#source-review-policy) for the exact fork and signed integration revisions.
2. Keep the source PR open. Preserve its commits as the second parent of a maintainer-signed merge whose first parent is current main. Require the exact source tree, including file modes and paths. The original source must already include main. Use the single provenance line required by the verifier. After opening the draft, add only a signed, empty native review declaration for that integration PR after obtaining disclosure consent. Any edit or conflict resolution belongs on the source PR and needs a new review. Do not copy contributor code into an ordinary maintainer PR.
3. Before allowing an integration branch, isolate untrusted builds from the laptop account, credentials, protected caches and release jobs. Verify the signed merge separately from every incoming source commit. Never treat a maintainer signature as evidence that the source code is trusted. The existing automatic request agent and platform jobs do not implement this route.
4. The offline rehearsal issues two independent challenges for the source revision. It matches every participant against private ownership decisions, compares the full receipt sets and rechecks both revisions and approval after each challenge. Bind fresh coverage for every source participant and the final authorization to both revisions. Require all six checks on the integration revision, authorized native review and fresh verification of both PRs, withdrawals and authority at submission. Reject stale or incomplete evidence. A self-approval never counts as independent review.
5. Roll out only after an isolated rehearsal, a separately approved merge restriction and a protected policy change. Verify the result against the rule suite before closing the original PR.

Reserve `cla-integration/<source PR number>` for the integration branch. Require the private controller to route that entire prefix to a disposable guest. Supply the integration revision to `laptopEvidence` with `external=true`. All three results must come from the same verified guest job on the pinned controller. A host ticket or a guest run for the original fork cannot substitute. Keep these branches off the repository until the controller pin, privileged workflow isolation and protected policy rollout are verified together.

The in-memory simulation compares the exact six verified checks on the target, their expected issuers, the independent window and the approval key revision. A single conditional write binds both PR revisions to the same decision. A withdrawal that closes the slot first blocks consumption. A later suspension preserves the decision and prevents another attempt. If a response is lost or either PR moves during the write, stop and reconcile. Never retry a consumed attempt.

The inputs in this exercise are synthetic. It assumes a trusted adapter authenticates signatures, histories, ownership, reviews, job evidence and deadlines. It does not resolve races between independent providers. No production authorization or access to GitHub or R2 is provided by this simulation.

## Before opening external contributions

- Obtain written legal and privacy approval. Publish the approved terms, effective date, privacy notice and private support route. Limit stored evidence to the approved purpose and retention period.
- Implement authenticated acceptance, private record storage, trusted reads, revocation notifications and expiry handling. Never trust a PR-provided approval flag or digest. The offline checks assume the service authenticated each record.
- Rehearse with synthetic accounts and a separate test environment. Test identity changes, attempted replay, co-authors, expired employer authority, stale approvals, outages and withdrawal during review. Verify that no stale success survives.
- Review external runner isolation, independent maintainer approval, automated review and [branch protection](branch-protection.md) together. Require separate authorization and a protected PR before changing the live hold. A CLA alone cannot authorize a merge.

## Verify private approval access

Before dispatching CLA approval access verification, check that the private reader
App has no webhooks and is installed only on the private approvals repository.
Record the App, installation and repository IDs independently. Store those decimal
IDs in that order separated by colons in `CLA_APPROVAL_IDS` and the dedicated PEM
in `CLA_APPROVAL_APP_KEY` in the protected `cla-reader` environment.

Approve only a first attempt from current main. The probe checks the App and
installation, requests a token scoped to one repository with read-only Contents
and Metadata, verifies its repository listing and revokes it. It reads no approval
files or R2 objects. A scoped token cannot prove the installation has no other
selected repositories. Check that selection in GitHub before each approval.
On failure, keep coverage closed and investigate any token that may still be
valid. Success does not enable collection or authorize any contribution.

## Proposed GitHub approval window

The design has been rehearsed in a [synthetic repository](#live-withdrawal-rehearsal).
Production approval reads and merge enforcement remain disconnected. The [window reader](../../governance/cla-window.mjs)
would use GitHub for independent approval tracking. Confirmation records stay
in the EU-restricted R2 bucket under the [retention schedule](../contributor-privacy.md#retention-schedule).
Keep employer documents out of Git. Treat even linkable hashes as subject to
retention review before storing any real data.

1. With issuance suspended, the custodian verifies the entire signed private
   tree and independently records the expected tip. The private branch alone
   cannot establish that an earlier approval is still valid.
2. Once a trusted job is ready, a single authorized operator would generate
   a fresh value with `approvalValue` and publish it as `CLA_APPROVAL_WINDOW`
   in the public project's protected `cla-reader` environment. It contains
   a time, random nonce and hash binding both to the approved tip. Treat
   variable values as visible. Never include a raw tip, account or record.
   Never reuse a value. The hash does not authenticate its writer.
3. For each evaluation create one `approvalWindow` using the independently
   verified tip, a trusted clock and a separate, authenticated REST client.
   Use its same `currentCommit` callback for both `githubApprovals` and
   `recheckExternal`. Fetch the [environment variable](https://docs.github.com/en/rest/actions/variables#get-an-environment-variable)
   directly every time. Reject redirects, errors and cached responses.
   A job-start copy cannot detect a withdrawal. The proposed client needs
   Environments read on kubecmdr. Keep the existing private App restricted
   to the approvals repository. Verify all writers, inherited administration
   and credential separation before granting access.
4. To withdraw, stop merges and issuance, replace the value with `suspended`
   and confirm readback before invalidating prior successes. Keep the hold
   through failed updates, outages and delayed notifications. Block the
   decision privately, discard pending proofs and confirm invalidation for
   every affected PR before authorizing a fresh evaluation.

Run `node --test governance/cla-window.test.mjs governance/cla-coverage.test.mjs`.
A changed value or update time, missing approval, clock rollback or expiry
closes the evaluation. The proposed 60 seconds start when the value is issued.
A writer could restore the same value within the timestamp resolution.
Polling cannot detect every such replay or close the interval after the last
read. Test propagation, concurrent writes and revocation with a synthetic
repository before any rollout. Keep external merges blocked until the sole
merge path can enforce a withdrawal even when a green check persists.

## Verify the suspended approval window

Keep the private approval reader separate. The proposed `kubecmdr-cla-window`
App belongs to Dadasco and has only Environments read and mandatory Metadata
read on kubecmdr. Check the selected repository, disabled webhook and absence
of other grants before staging credentials. Environments read can expose
settings for other environments in this repository. Never put personal data
or credentials in a variable.

1. With collection and external merges closed, set `CLA_APPROVAL_WINDOW`
   to the literal value `suspended` in the protected `cla-reader` environment.
   Do not replace an active decision to run this test.
2. Stage the dedicated PEM as `CLA_WINDOW_APP_KEY` and the decimal App,
   installation and repository IDs separated by colons as `CLA_WINDOW_IDS`
   in that environment. Require main only, maintainer review and no admin bypass.
3. Dispatch [CLA window verification](../../.github/workflows/cla-window.yml)
   from current protected main. Verify the SHA before approving the first
   attempt. The job checks the issuer, permissions and token scope, reads the
   suspended value twice without caching and revokes its token. It reads no R2
   data and cannot grant approval. A failed revocation requires investigation.
4. Keep the window suspended. This probe does not test a live contributor
   decision, issue a coverage receipt or remove the external hold.

## Maintainer pilot result

The [first deployment](https://github.com/dadasco/kubecmdr/actions/runs/50525329353) started after the signed statement expired. That check precedes App token issuance. A fresh signature and [new deployment approval](https://github.com/dadasco/kubecmdr/actions/runs/50531978012) were required. The App merged [the withdrawal safeguards](https://github.com/dadasco/kubecmdr/pull/166) with all six checks passing. The signed merge matched the reviewed tree and both expected parents. GitHub recorded a pass for every main rule. The workflow confirmed token revocation.

That pilot covered one branch. The [general maintainer workflow](#protected-maintainer-merges) followed in [PR #175](https://github.com/dadasco/kubecmdr/pull/175). No contributor decision was consumed.

## Decision withdrawal

Use the [manual withdrawal workflow](../../.github/workflows/cla-withdraw.yml) for a privately verified custodian instruction. The [storage adapter](../../governance/cla-storage.mjs) handles one decision per run. Pause intake for a disputed decision. Verify the request privately and suspend the independent window first. Determine every affected revision and the applicable agreement and privacy hashes from trusted evidence. Never take an object path or digest from a PR.

For each revision, the adapter derives the same key as the reader, suspends the current authorization without erasing any consumed decision and conditionally creates a permanent withdrawal marker. It verifies the exact marker bytes and checks the slot again even after an uncertain write. A prior durable authorization retains its place in the ordering. The marker blocks subsequent use of that decision.

On missing evidence, unexpected reopening or uncertain storage results, keep issuance and merges suspended. Reconcile the slot, markers and GitHub outcome privately before acknowledging the request. Require a fresh independent decision for further work. Never remove a withdrawal marker to restore coverage.

1. Freeze merges, order changes and restores. Confirm the independent window is suspended. Use the first attempt on protected main. Check the actor, run ID and frozen workflow SHA before approving the reader. It checks suspension and the current custodian key with separate read-only Apps.
2. On the trusted device use [prepareWithdrawal](../../governance/cla-local-signer.mjs) with the encrypted key, private passphrase buffer and verified record. Supply the decimal run ID as a string, protected main SHA as `base`, exact original fork revision as `target` and the private repository ID, tip, signer and key text used by the pinned custodian check. Only the currently approved document pair is supported. Stop for separate review of historical terms.
3. Stage the resulting private packet only as `CLA_WITHDRAWAL` in protected intake before approving that job. Never supply it through dispatch, command arguments, PRs or logs. The [writer](../../governance/cla-withdrawal.mjs) verifies the pinned key, run, base, document pair, source and 15-minute validity before invoking the withdrawal operation. No contributor checkout or merge key is used.
4. Require the final reader checks and independent reconciliation before acknowledgment. A failed stage may have already suspended the order or written the marker. Never infer that a failed run rolled back a write. Remove only the matching one-use packet after reconciliation. Keep the window suspended.

## Verify one private approval

The [protected comparison](https://github.com/dadasco/kubecmdr/actions/runs/50590868374) confirmed that intake and merge agreed on the account and handoff key for that run. It did not issue an approval. Keep the independent window suspended until a genuine eligible fork has verified confirmations and the production coordinator is reviewed.

The [reader adapter](../../governance/cla-access.mjs) runs only through [protected approval verification](#protected-approval-verification). Supply authenticated source and integration revisions and an independent detached proof only inside the protected reader. Never put a proof, decision or contributor data in workflow inputs, outputs, artifacts or logs.

- Verify the signed private key tree and the live recovery cutoff before using the custodian proof. A change to either the cutoff value or its update time requires a reviewed pin update after independent recovery verification.
- Use one live window for both coverage challenges and check the R2 order before and after signing. The reader returns no transferable approval. An expired window, withdrawal or token revocation failure stops verification.
- For an authorized external merge, the coordinator must supply fresh GitHub evidence for the PR, reviewed head, signed merge, current main and matching rule suite. The [merge adapter](../../governance/cla-integration.mjs) rereads both rules and the consumed order. Confirm that the merge App used only its PR update exception and every main rule passed.
- A missing suite, late suspension or unexpected tree after submission leaves the outcome unconfirmed. Stop and reconcile privately before any further attempt. Never repeat the merge request to resolve read lag.

The active update restriction also covers integration branches targeting main. Keep external merges on hold until the protected coordinator can verify a genuine contribution and consume its authorization.

## Protected approval verification

Use [Private CLA verification](../../.github/workflows/cla-approval.yml) only on current protected main, on the first attempt, with a separate maintainer deployment approval for `cla-reader`. The workflow runs trusted verification code with read-only repository access. It never checks out contributor code, uploads an artifact, opens an R2 order or calls the merge App. A successful job cannot authorize a merge.

- Select **suspended** before first use. Check the trusted SHA and run title before approving. Leave the private proof unset. The test checks the coverage key, both reader Apps, the recovery pins and the initial suspended order with no decision. It cannot verify a bucket that has already processed an authorization. Do not reset a used order to run the test.
- Reserve **verify** for a genuine contribution with verified confirmations, a signed integration and the required [source review evidence](#source-review-policy). Keep the production window suspended until the separate ordering and withdrawal procedure is ready. Refuse retargeting, force pushes, incomplete review history and unverified ownership. The operator must independently verify each company grant.
- When authorized, dispatch once and record the pending run ID privately. Use the [local signer](../../governance/cla-local-signer.mjs) on a trusted device. Pass the original revision, fresh decision evidence and the exact run ID string and integration revision to `preparePrivateInput`. The custodian signature binds the private decision, current window, integration revision and run. The decision key binds the source and both documents.
- The proposed handoff requires separate approval before use. Stage only the short-lived result as `CLA_PRIVATE_PROOF` in the protected reader environment for that run. Never send the passphrase, signing key, proof or ownership data in a workflow input, artifact, log or PR. Approve only that deployment and discard the temporary proof after the attempt, including failures and cancellations. Keep permanent and rehearsal credentials intact.
- A missed 60-second window, withdrawal, change to either revision or failure to revoke a token stops verification. Suspend issuance, reconcile privately and obtain fresh evidence. Never extend the window or retry a stale signature. No genuine proof was used during setup.

A separate protected coordinator must still check live coverage and all six checks at merge time, order the decision against withdrawals and audit the result. Keep external merges blocked until this succeeds.

## External merge coordinator

External merging stays suspended. The [coordinator](../../governance/cla-coordinator.mjs) and [order relay](../../governance/cla-relay.mjs) are staged for verification. The existing maintainer workflow still rejects integration branches. The [protected coordinator workflow](../../.github/workflows/cla-coordinate.yml) is gated off. It cannot create or reopen an order. Keep both integration flags unset until separate activation review.

### Protected three-job handoff

The [production diagnostic](https://github.com/dadasco/kubecmdr/actions/runs/50772407919) verified two identities and replay rejection. The [suspended readback](https://github.com/dadasco/kubecmdr/actions/runs/50772944683) and [isolated withdrawal test](https://github.com/dadasco/kubecmdr/actions/runs/50773301551) passed on the same main revision. None of these runs exercised a live three-job merge.

- Keep the deployed Worker closed. Before activation, rehearse the reviewed three-job bundle separately with synthetic identities, disposable credentials and no production grants. Confirm the role restrictions, replay refusal after restart, time budget, suspension, audit access and cleanup. The 60-second window includes startup and both signed exchanges. If staging or verification cannot meet it, stop. Do not extend or reuse the deadline.
- The [job adapter](../../governance/cla-coordinate-job.mjs) requires all three flags, including `CLA_EXTERNAL_ENABLED`, and all three deployment approvals. Only the public source and integration PR numbers and exact head SHAs are dispatch inputs. Never supply a decision, proof or token there. Require a frozen protected base and the displayed head pair. Check the workflow path, actor, first attempt and job IDs before any approval.
- The production Worker pin adds the intake job ID as a sixth field after the existing expiry. Require three distinct IDs. The audience is `urn:kubecmdr:cla:coordinate:v1:RUN:ROLE` and the workflow is `cla-coordinate.yml`. Reserve each role once. Keep the lab and diagnostic pins separate. Close the pin after every attempt. Confirm reader, intake and merge reject upgrades.
- Use [prepareExternalProof](../../governance/cla-external-local.mjs) against both signed revisions and live private builds while the run waits. Encode the result as base64url JSON in `CLA_EXTERNAL_PROOF` only in merge. The signed statement binds the external guest job and controller. Recheck public tests, review, rules and threads from merge. No policy App credential crosses environments.
- Use the existing run-bound `CLA_PRIVATE_PROOF` only in reader. Once an independently verified window and matching open order exist, use `prepareOrderContext` with that same window and both revisions. Stage the identical `CLA_ORDER_CONTEXT` privately in intake and merge only. Each side derives the decision. Intake checks the open slot and sends one encrypted session through the authenticated relay. Merge pins the account and opens the session. Reader sees only challenges and rechecks the private evidence before signing. Keep packets out of job outputs, artifacts and logs.
- Remove only the matching one-use packets after reconciliation. Never retry a lost authorization or merge response. This workflow does not provision decisions or open the independent window. Keep source collection separate from permission to merge.

### Verify the production coordinator while suspended

The [isolated three-job rehearsal](https://github.com/dadasco/kubecmdr/actions/runs/50794618854) verified the encrypted order handoff, two independent signatures, withdrawal before consumption and synthetic cleanup. The production relay was deployed closed on 24 December 2026.

1. Freeze writes through cleanup. Confirm protected main, both integration flags absent, the approval window suspended and a successful private suspended readback. Confirm the production Worker is closed and matches the reviewed bundle.
2. Dispatch **Protected external integration** on main with `diagnostic` checked and the literal `probe` in all four revision fields. Confirm attempt one, the maintainer actor, the current SHA, three skipped live jobs and three waiting diagnostic jobs. The diagnostic has no App, storage or signing credentials. It uses public test messages derived from the run and revision.
3. Pin only the production Worker to this run using the six fields above. Use the job IDs for `probe_reader`, `probe_merge` and `probe_intake` in the corresponding positions. Approve all three environments together. Verify the three successful stages, duplicate refusal and unchanged main. Restore the closed pin even on failure and confirm all three endpoints reject upgrades. Never reuse a run or pin.
4. This verifies transport and GitHub identities only. Keep the integration flags absent. Real authorization requires a genuine source, independent review, private custodian evidence, a separately authorized open order and a reviewed activation change. The diagnostic cannot issue a grant or merge.

### Source review policy

Every integration requires a clean native Codex receipt on its exact signed integration head and current main base. The signed wrapper must preserve the complete fork history and the exact source tree. The empty review declaration must name the integration PR. Direct fork merges remain blocked.

- **Other contributors** require an independent human approval from the maintainer on the exact fork head as well. A Codex receipt alone cannot qualify their changes.
- **Maintainer-owned contributions** may use the integration Codex receipt in place of a separate human source approval. Only the linked contributor account pinned by [numeric GitHub ID](../../governance/cla-integration.mjs) qualifies. It must own the fork, submit the PR, and be the sole author, verified signer and committer of every incoming source commit. The verifier rejects mixed authorship, unknown committers and outstanding requests for changes. A mixed submission involving the linked account stays blocked because the sole maintainer cannot independently approve their own work.
- Do not approve your own fork through a second account. Use the existing manual native review procedure for the integration. A missing, stale or disputed receipt blocks authorization. Both the administrator statement and each private reader response bind the verified receipt digest for maintainer-owned work. The coordinator compares it with fresh build evidence.

Neither route waives personal CLA confirmation, employer authority, withdrawal checks, isolated builds, any of the six required checks, deployment approval or the protected App merge. A policy change alone does not activate external merging.

### Review a signed integration

Keep `CLA_INTEGRATION_REVIEW` unset until the protected rollout. This flag controls the code review check only. Collection must also be active. A fork cannot qualify directly. For a signed integration, verify the current source review evidence and compare the complete set of signed fork commits with the integration history. The only additions permitted are the exact wrapper and the empty review declaration. Check the original contributors separately from the maintainer, even if all the check results are green.

Verify the disposable guest job for the integration, both native jobs and the exact native receipt. The automatic request agent currently accepts maintainer commits only. Obtain separate consent, pause the requester before marking the integration ready and use the [manual reservation procedure](review-operations.md#request-a-review-manually). Retain exactly one signed `Review-Request` line naming the integration PR. Never publish a duplicate request.

### Order and audit

1. Freeze concurrent writes and reconcile all earlier attempts. Require a genuine eligible fork, current [source review evidence](#source-review-policy), verified personal and company authority, fresh custodian proof and a new authorization binding. Never open the production order for synthetic evidence.
2. Use protected main on the first attempt only. Verify explicit approval of intake, reader and merge for the same run and both displayed heads. Keep the private controller, reader and App credentials separate. The merge job requires authenticated access to the full rule configuration and policy evidence. The administrator must see both bypass lists. A restricted reader may reconstruct an omitted list only under the [signed evidence procedure](#verify-administrator-and-guest-evidence).
3. Use a five-minute session limited to the single order object. The reader retains read-only access to contributor records. Its reply must pass through a separate conditional writer. Never store session credentials, contributor records, private proofs or build logs in the order. The relay carries the run number, expiry, round, random challenge, build commitment and detached signature.
4. In each round, verify the source, complete private coverage twice, the independent window and the recovery cutoff. Release a response only after revoking both reader tokens. The App verifies the signature against the pinned key and its own observations. Require two different challenges within the same original 60-second window. Never extend that window to accommodate a slow deployment.
5. Consume the exact second answered version with a conditional write. A prior suspension defeats the write. A later suspension retains the durable decision and requires reconciliation. Never retry a lost write or merge. Check the merged tree, both parents, App identity, protected main rules and the single PR-only update exception before ending the freeze.

### Rollout gates

Run the [protected synthetic rehearsal](../../.github/workflows/cla-rehearsal.yml) on current main in the isolated EU bucket. Verify both signed relay exchanges, refusal of stale writes, withdrawal and cleanup. The disposable rehearsal signer cannot authorize production. Keep the three rehearsal secrets in place.

Before production dispatch, verify a protected transport for the scoped reply writer and independently authenticated rule and guest evidence. Require a live contributor acceptance and a separately reviewed activation change. Keep grant issuance suspended on missed deadlines, incomplete access or failed evidence. Do not copy private credentials into the merge environment to work around missing access.

### Verify the reply writer

The [first relay rehearsal](https://github.com/dadasco/kubecmdr/actions/runs/50623275739) on `85be279` passed both conditional write orders, two signed rounds, session isolation and cleanup. It supplied each pending challenge directly to the responder. The revised rehearsal uses a separate R2 read and independent version tracking for each peer. It still runs in one job with a disposable signer. The [independent read rehearsal](https://github.com/dadasco/kubecmdr/actions/runs/50659339932) on `4312053` passed both signed rounds, withdrawal during download, both conditional write orders, temporary session isolation and verified cleanup of all six synthetic objects.

- Supply the reply worker with only the account ID and a five-minute session for the order object. Independently pin the run, binding, build commitment and deadline. R2 restricts access to the object. The trusted adapter restricts the allowed transitions within that object.
- Start the worker once for both rounds. It waits for the first unanswered challenge and then for a different second challenge following its own exact first answer. A concurrent call, lost write, expired deadline or withdrawal stops progress. Reconcile privately before starting any new attempt.
- The private reader receives a digest through an authenticated private channel and retrieves the pending row independently. It verifies the complete row against its own read-only R2 view before and after signing and releases only the detached signature after revocation checks. The reply writer can fill an empty answer using the observed version. It cannot issue challenges or consume a grant through this adapter.
- Keep production suspended. The worker interface still needs a protected channel between jobs and authenticated administrator and guest build evidence. Never put signatures, proofs or sessions in Actions outputs, logs or artifacts. A successful synthetic test does not authorize an external merge.

### Authenticate the reader and merge jobs

The [peer verifier](../../governance/cla-peer.mjs) separates production and synthetic identities. The deployed lab relay accepts only a pinned rehearsal. The separately deployed production relay remains closed between approved runs. It has no R2, App or contributor credentials. Keep the production grant window suspended.

1. Before opening the 60-second window, independently verify protected main, both heads, all deployment approvals, the first workflow attempt and both distinct GitHub job check IDs. Pin the run ID, main revision, check IDs and deadline in the trusted host. Never accept this configuration from a connecting client.
2. Use separate confidential connections. Follow the [GitHub OIDC reference](https://docs.github.com/en/actions/reference/security/oidc) and [issuer metadata](https://token.actions.githubusercontent.com/.well-known/openid-configuration). Each job requests a fresh token with audience `urn:kubecmdr:cla:private-link:v1:RUN:ROLE`. Replace RUN with the decimal run ID and ROLE with `reader` or `merge`. Keep tokens out of URLs, logs, artifacts and workflow outputs.
3. Supply a reviewed JOSE implementation to verify signatures against GitHub’s fixed key endpoint. Verify the immutable repository subject, protected environment, workflow path and SHA, job identity, actor and runner. A missing or differently typed claim stops the attempt. Verify live claim formats privately before rollout.
4. Reserve each run and role atomically in durable storage before pairing. Reserve through the full authorization window across restarts. Stop on unknown outcomes, disconnects or clock rollback. Never log the message bodies, reuse a reservation or extend the deadline.
5. Give only the authenticated merge connection the exchange callback. Forward two distinct digests to the authenticated reader and return its matching replies. The merge verifier still checks each detached signature. Terminate both connections at expiry or failure. Never deliver a reader token to the merge job.
6. Rehearse with synthetic jobs and an isolated order. Verify restart protection, connection teardown, token rejection, expiry and withdrawal before production use. Offline tests do not establish confidentiality, GitHub claim availability or durable replay protection on the deployed host.

The [stream adapter](../../governance/cla-peer-stream.mjs) accepts two dedicated binary streams after the host establishes TLS. Each job must verify the server certificate and hostname before sending anything. The host must enforce a connection deadline even while waiting for the second job. Never supply plaintext sockets or enable automatic reconnects.

Prefix each message with a two-byte unsigned big-endian byte count. Send printable ASCII without whitespace. Each job sends its own token first (up to 16,384 bytes). For each round the merge job sends a 64-character lowercase hex digest and waits for the reader’s 151-character reply before sending another. Both streams close after two replies or on failure. A successful write proves no authorization. Require the signed reply and the final conditional order update.

### Verify administrator and guest evidence

External merges remain suspended. The [local issuer](../../governance/cla-external-local.mjs) and [coordinator verifier](../../governance/cla-external-proof.mjs) have no production dispatch workflow. This evidence supplements the six live checks and both private coverage challenges. It grants no permission by itself.

1. Freeze concurrent writes. Use a clean checkout of protected main and the maintainer’s authenticated GitHub client. Verify the genuine source review and the integration history. Require a first-attempt external run waiting on protected main with both PR numbers and exact heads in the title.
2. The local issuer checks the administrator account, both complete rulesets, effective protection and the latest isolated guest run before and after signing. The signature covers the workflow run, both revisions, source tree, participants, review ID, document revisions, guest controller and job identity, rule versions and issue time. A missing bypass list on the issuer blocks signing.
3. Keep the issue time and detached signature private. Never pass the administrator credential, private runner logs or signing key to the merge App. The existing pinned maintainer key verifies this separate statement. It expires after 15 minutes. The independent 60-second coverage deadline still applies.
4. The restricted reader reconstructs only absent bypass lists from the pinned policy. It must verify the signature against the reconstructed statement and read the rules again. An explicit conflicting list, changed rule version, different job or changed review stops the attempt. The coordinator still requires fresh policy evidence and deployment approvals. Never accept a cached guest result on the strength of the signature.
5. Before activation, rehearse the authenticated private transport for the signature, guest evidence and reply writer. Verify rejection of stale evidence and complete a genuine contributor readback. Keep the production order suspended until these checks and a separately approved rollout succeed.

### Rehearse authenticated withdrawal

The [identity diagnostic on 21 December 2026](https://github.com/dadasco/kubecmdr/actions/runs/50751968693) verified both protected GitHub jobs. The [synthetic workflow](../../.github/workflows/cla-relay-test.yml) instead uses three separate job IDs in `cla-rehearsal`. Only intake and reader receive the isolated bucket credential in their steps. All jobs share one protected environment. Intake and merge use a fresh 32-byte random hex secret named `CLA_LAB_HANDOFF_KEY` to transfer a five-minute session for one synthetic order. The reader code uses only a scoped order read. This exercise cannot prove production credential separation. No contributor data, approval signing key, App credentials or live merge requests enter this path.

1. Confirm the empty rehearsal bucket, current test credentials and paused restores and writers. Freeze main. Check the [Worker](../../governance/relay-lab/worker.mjs) is closed. Review its source against main, its sole SQLite binding and the [configuration](../../governance/relay-lab/wrangler.toml). Use only Dadasco’s dedicated lab Worker. Disable preview URLs, observability and request tracing. Never log the WebSocket frames.
2. Stage the Worker and its relative imports privately outside the application. Bundle only `jose@6.2.19` (MIT, Filip Skokan, retain its LICENSE.md) with Wrangler 4.171.0. Verify the npm archive against `sha512-NnThKzdK4dJTUQOBoMB0bF3Xmw4EtbFTo4xzeLaoBwcuOdBVDQcKB3/86DUTWjVMXkZOdaqZVo2OU6DllhS+9Q==`. Install without lifecycle scripts. No packages are installed by the protected jobs.
3. Dispatch **Isolated CLA relay test** once on protected main. Before approval verify the workflow path, actor, first attempt, exact SHA, pending environment and all three check IDs through GitHub. Set the Worker variable `PIN` to the comma-separated run ID, main SHA, reader job ID, merge job ID, UTC expiry in milliseconds and intake job ID, at most 15 minutes ahead. Keep the environment closed until deployment is confirmed. Never take the pin from a connecting client.
4. Approve all three jobs together. Each uses WSS and its own GitHub token with audience `urn:kubecmdr:cla:trio-lab:v1:RUN:ROLE`. The [ledger](../../governance/cla-reservation.mjs) keeps only run and role. A unique insert reserves the role before pairing. Never reset a namespace or retry a claim. A lost connection requires a newly authorized run. Verify duplicate rejection for all three jobs. The 60-second window starts at first authentication and bounds both signed rounds.
5. The [client](../../governance/cla-relay-test.mjs) uses a disposable Ed25519 key. The reader independently checks the pending R2 row before and after signing. Merge verifies both replies and sends the final ETag and SHA-256 digest privately. Intake compares both to its independent read, suspends the slot during decision readback and requires an explicit conditional-write conflict on the previously answered row. Verify absence of the three run-specific objects after cleanup. Keep the three existing rehearsal secrets. Remove only the temporary handoff key after verification. On failure check cleanup privately before any retry.
6. Restore `PIN=closed` even on failure. Confirm all three endpoints reject upgrades and main remains unchanged. This test never opens a production grant. Keep production suspended pending separate deployment and review.

### Test the production relay

The [isolated rehearsal](https://github.com/dadasco/kubecmdr/actions/runs/50765595467) passed on 21 December 2026 with two signed rounds, withdrawal and cleanup. Production uses a [separate Worker](../../governance/relay/worker.mjs), its own [SQLite namespace](../../governance/relay/wrangler.toml) and the shared [socket handler](../../governance/cla-worker.mjs). Only the lab accepts a public key over the wire.

1. Keep grants and external merging suspended. Freeze main. Stage the reviewed production sources and relative imports with the same verified JOSE package and logging restrictions as the lab. Deploy closed. Check both WebSocket upgrade paths return 404. Never bind a bucket, App key or signing key to this Worker.
2. Use a fresh diagnostic Ed25519 pair. Pin the public value in the [probe](../../governance/cla-transport-probe.mjs) through review. Stage only the base64 PKCS8 private value in the protected reader as `CLA_RELAY_DIAGNOSTIC_KEY`. Never use the coverage signer. Record the secret update time privately.
3. Dispatch the identity diagnostic with `transport` enabled. Verify the frozen main SHA, workflow, actor, first attempt, two expected job IDs and pending environments. Pin that run for at most 15 minutes using the lab field order on the production Worker only. Approve both environments together. Each job obtains its own short-lived identity for `urn:kubecmdr:cla:private-link:v1:RUN:ROLE`. Require both duplicate rejections and two signed synthetic rounds within 60 seconds. The signature covers the diagnostic domain, run, SHA, expiry and round.
4. Even after failure, close the pin, verify both 404s and remove only the matching temporary reader secret. Stop if its timestamp changed. Verify main and the suspended window before releasing the freeze. Preserve all rehearsal secrets. This test never reads an order, issues approval or calls the merge App.

### Check the first genuine source PR

Use a clean checkout of trusted main. Confirm independently that a new fork PR is genuine. Never submit agreement on someone else's behalf. Run `node governance/cla-source-preflight.mjs NUMBER` privately with GitHub CLI access to repository variables and read access to the source metadata. The [preflight](../../governance/cla-source-preflight.mjs) checks the active documents and collection flag, complete signed authorship, current main and the policy App invitation twice. It excludes the primary maintainer account. The linked contributor follows the same invitation and personal confirmation process as any other contributor. Stop on any discrepancy. It never checks out contributor code or records assent.

Only invited contributors can personally confirm using the exact standalone comment in their current check. Verify the original comment and protected intake and readback for each contributor. Resolve company authority privately. Repeat after any source change. An invitation alone proves neither consent nor ownership. Keep external merges blocked pending [source review](#source-review-policy), verified coverage, isolated builds, six checks on the signed integration, fresh withdrawal checks and separately authorized live coordination.

### Verify live GitHub job identities

In its default mode the [identity diagnostic](../../.github/workflows/cla-external.yml) checks the identity claims available to two protected jobs. It cannot grant access, send a challenge, read records or merge a PR. Keep the grant window suspended.

1. Dispatch **CLA identity diagnostic** manually on protected main as the maintainer. Check the SHA and first attempt before approving both `cla-reader` and `cla-merge` on that run. Hold other updates to main until both jobs finish.
2. Each [probe](../../governance/cla-identity-probe.mjs) checks the current main SHA and reads both job IDs from the Actions API. Each asks GitHub for its own short-lived identity using the diagnostic audience `urn:kubecmdr:cla:diagnostic:v1:RUN:ROLE`. The transport rejects this audience. In this mode neither probe receives environment secrets.
3. Require both jobs to confirm a matching GitHub signature, immutable subject, workflow, job, revision and validity period. A failure identifies only a verification stage or claim name. Never dump a token, claims, request URL or runner environment for debugging. Keep the live gate closed on failure. A successful diagnostic still requires an independent host, replay storage and an authenticated two-job rehearsal before use.

The [isolated rehearsal on 21 December 2026](https://github.com/dadasco/kubecmdr/actions/runs/50746808111) verified the private challenge exchange on the revision from PR #181, including both signed rounds, withdrawal during download, conditional write ordering and cleanup. It used synthetic identities.

### Verify private challenge delivery

The [private exchange](../../governance/cla-private-link.mjs) stages the message format. It does not establish a network connection or supply peer authentication. Keep the production grant window suspended.

- Create one reader and one writer per approved attempt. Independently pin the run ID, binding, build commitment and expiry. The writer sends a 64-character digest covering those values, the round and the challenge. The reader verifies the deployment and reads the fixed order directly before signing. It rechecks the order after signing.
- The response contains only the matching digest, a dot and a canonical base64url signature. Correlation detects a mix-up. The merge verifier still checks the signature with the pinned reader key. The writer must use the observed object version for its conditional update.
- Reject parallel calls, unexpected rounds, reused challenges, clock rollback and expired replies. Stop on uncertain delivery. Never recreate the endpoints to retry an attempt. A restarted job must reconcile the previous order and obtain fresh authorization.
- The offline test uses separate local processes with a disposable signing key. The revised isolated R2 rehearsal uses independent order reads within one job. Neither test establishes authentication between hosted jobs. Before deployment, verify endpoint identity, timeout, replay handling across restarts and absence of message bodies from logs. Keep session handoff and private guest evidence separate.
