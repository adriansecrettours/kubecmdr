# Third-party software policy

Dadasco sp. z o.o. owns this process. The [Business Source License 1.1](../LICENSE) governs kubecmdr. Third-party components keep their own terms. Maintainers review intake and distributions, security responders triage advisories and Dadasco refers uncertain rights to counsel.

## Before adding a component

In the PR record the purpose, upstream source, pinned resolution and integrity evidence, license text, maintenance status, transitive changes and known advisories. Include vendored code, icons, fonts, tools and build scripts. Identify which targets ship the component. Review compatibility and notice, source or redistribution obligations before acceptance. Hold unknown or conflicting terms for review.

## Inventory each distribution

| Input   | Evidence to reconcile                                                                                                                                           |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm     | Compare package-lock.json and `npm ls --all` with shipped desktop and web bundles, separating development tools.                                                |
| Cargo   | Compare Cargo.lock and `cargo metadata --locked` with target features, linked Rust dependencies, native libraries and WASM.                                     |
| Desktop | Inspect macOS app and DMG contents and Windows portable and installer payloads, including bundled runtimes and assets.                                          |
| Server  | Identify the final image by digest. Inventory base OS packages, linked libraries, server executable and embedded browser assets. Track build stages separately. |

For each artifact produce a software bill of materials with versions, provenance, licenses and hashes. Reconcile it against the actual payload. Package required copyright notices, licenses, attributions and any required source or offers with the distribution. Archive the reviewed inventory, notices and sign-off beside release evidence. Block distribution when obligations remain unresolved.

## Run and interpret the checks

Run `npm ci --ignore-scripts --no-audit`, `cargo fetch --locked` and `node scripts/supply.mjs` from the repository root. The private laptop job uses the protected [dependency selector](../.github/workflows/dependencies.yml) for signed maintainer PRs. External PRs get a full scan in a disposable VM. It verifies the trusted checkout against the PR base commit before using its scanner, HTTPS probe and policy. Missing inputs or a failed comparison block the job. Never use a candidate policy to authorize that candidate.

The signed job compares the head with its merge base. A merge requires current main and an identical merge tree. The check covers the entire diff, including deletions and both sides of renames. It scans changes to npm and Cargo manifests, lockfiles, registry settings, Rust toolchains and build scripts, Docker and bundler configuration, workflow dependencies, scanner code, policy files and vendored inputs. Keep the workflow patterns current when adding a dependency source. Ordinary application code, tests and documentation alone skip the hosted build, scan and report upload. A successful comparison alone provides no release evidence.

Maintainers can inspect the signed job’s private `changes.md` report on the Mac. The report lists the compared commits, matching input categories, changed paths, line counts and links to the PR diffs. The check is file-based. Any edit to a listed input triggers a scan, even if it leaves versions unchanged. For example, changing a workflow can change the actions or tools it runs. The report shows up to 500 paths with matches first and previews up to eight recognized lines per file for the first 30 inputs. Follow the links for the full diff. The limits only apply to the display.

The Mac watcher scans protected main daily while awake. Check the dated local report and catch up manually after downtime. Versioned builds always scan the tagged revision. Each full run builds one hosted image, scans it and tests HTTPS on the same image in an isolated Docker network. Inspect the private report or the versioned build’s dependency-review artifact even on scan failures. Desktop distribution scans remain mandatory for each package.

The checker inventories all locked npm and registry Cargo packages, including build tools and platform variants. This conservative list covers bundled JavaScript and WASM inputs. It does not prove which inputs survived bundling. Compare the lockfile changes with build inputs and review assets, native libraries and installer payloads manually. Record excluded components and the reason in release evidence. Inspect any newly copied or modified upstream files and add them to `vendored` with versioned package URL `id`, repository-relative file `path`, SHA-256 hex `digest` and `changes` describing modifications or unchanged status.

### Record a license decision

The first review on 2026-12-13 covered 17 expressions for 64 locked packages at revision `1e9b975`. The second review on 2026-12-13 added 599 packages across 14 more expressions at revision `1b8bace`. The third review at `fd51adf` added 71 packages, including 38 for development only. The fourth review at `afb08d4` added 11 Cargo packages, including five MPL-2.0 crates. Include the verified source archives and instructions with each distribution as described in the [release guide](releasing.md). The fifth review at `586c6db` selected MIT for `cesu8` 1.1.0 and limited `stackback` 0.0.2 to development use. The sixth review at `e9fb220` approved three Rust subcrates and two Debian timezone packages under the additional checks below. The seventh review at `cf5f494` required both MIT and Apache-2.0 obligations for five Cargo versions. The eighth review at `3b9c7e0` added the two embedded-code decisions below. The ninth review at `8b56ed8` added three Debian packages with source requirements. The tenth review at `8221ce8` added eleven restricted Cargo records and excluded media-types. Together these decisions cover 773 components per hosted inventory across 42 expressions. There are 774 records because base-files has two architecture-specific approvals. The eleventh review on 2026-12-14 approved the MIT terms for `@xterm/xterm` 6.0.0 and `@xterm/addon-fit` 0.11.0 at revision `0179514`. These two runtime records bring the policy total to 776. Retain both packages’ copyright and permission notices in the shipped application. Keep the 39 development-only restrictions in place. Other packages remain blocked even if they declare the same terms. Dadasco owns subsequent decisions. Keep the assessment private and include the approved scope in a signed policy PR.

1. Record the reviewer in `reviewedBy`, the UTC decision date in `reviewedOn` and the assessed commit in `reviewedRevision`. Preserve the decision history in Git. Add each approved expression verbatim to `allowed`.
2. Under `approvals` use the exact versioned package URL as key. Record the full declared `license`, the approved `selected` terms and the npm integrity string or Cargo checksum as `integrity`. A changed version, checksum or declaration requires fresh approval. Only the reviewed Debian records below may use an image-bound hash instead of a lockfile integrity value.
3. Choose only an explicitly offered alternative. Preserve all AND obligations and WITH exceptions. For `(MIT OR Apache-2.0) AND Unicode-3.0`, the first review selected `MIT AND Unicode-3.0`. A slash does not establish a choice. For a Cargo declaration of `MIT/Apache-2.0`, `Apache-2.0/MIT` or `Unlicense/MIT`, verify the grant inside the checksum-matched archive before proposing MIT. Record its location in `choiceSource` as `README.md` or `src/lib.rs`. The checker validates the recorded path value. The reviewer must read the terms and confirm the choice. Other slash forms remain blocked. Approval of an alternative does not approve any other package under that license.
4. For npm approvals limited to build and test use, set `scope` to `npm-dev`. Every matching lockfile entry must have `dev: true`. The checker rejects other npm scope values and rejects a development-only package identified in a scanned artifact. Vite rejects imports from these package names in web and desktop builds, including nested installs. Review the actual build graph and delivered assets independently, since the lockfile alone cannot show what reached a bundle.
5. Verify the notices actually delivered with each artifact. The checker includes nested license and notice files below installed package roots with their relative paths. Nested terms cannot replace root evidence. Inspect embedded source headers, omitted platform packages, SDKs and generated assets separately. License decisions do not waive attribution, distribution or advisory checks.

### FluxCD graph intake

The twelfth review on 2026-12-14 brought the policy total to 797 records. The [approved proposal](../policy/flux-graph-intake/proposal.json) and [application lock](../package-lock.json) identify the 21 additional packages in PR #23 at revision cb14f60. The approved terms cover 11 MIT, eight ISC and one BSD-3-Clause package, plus EPL-2.0 for elkjs 0.12.2. The approval covers only the exact registry archives recorded in the dependency policy.

The supply tests check registry URLs, versions, license expressions and SHA-512 values against the application lock. Verify the notices for the installed archives, including the supplemental credits in the [attribution catalog](../policy/attributions.json). Keep the original copyright notices and license texts with the desktop and hosted web distributions.

Before distributing the layout worker, verify the [elkjs source revision](https://github.com/kieler/elkjs/tree/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d) and the corresponding Eclipse Layout Kernel sources, including build inputs and any modifications. Include the EPL-2.0 notice and source availability instructions with the artifact. Keep distribution on hold if source or notice coverage is incomplete.

### Cargo inventory restrictions

The [scope rules](../scripts/restrictions.mjs) apply to the following exact records. An inventory exception grants no permission to compile, link, vendor or redistribute the dependency code or sources.

| Scope | Locked crates | Allowed evidence |
| --- | --- | --- |
| `lockfile-only` | `dbus` 0.9.12 and `libdbus-sys` 0.2.7 | Resolution and inventory. Retain both binding texts, credits and upstream vendor provenance. No native D-Bus library or vendored feature. |
| `lockfile-only` | objc2-cloud-kit, objc2-core-data, objc2-core-image, objc2-core-location, objc2-core-text, objc2-ui-kit and objc2-user-notifications 0.3.2 | Resolution and inventory only. Preserve the Apple SDK caveat and all applicable supplemental notices. |
| `identifier-only` | objc2-core-graphics and objc2-io-surface 0.3.2 | Also permit the two identifiers in cargo-auditable metadata at the main executable of the arm64 macOS app. |

Verify each archive and upstream revision, full notices and credits. For libdbus-sys verify the submodule revision, 304 relative paths and file hashes, and the original COPYING text. Check offline normal and build graphs for the two desktop targets, both Linux musl server targets and browser WASM. Check [compiler artifacts](../scripts/compiler.mjs) including build scripts against the lockfile, release features and payload digest. Compare runtime units including dependency features with the [reviewed graph hashes](../policy/runtime-graphs.json) and the actual compiler records. Compute them with `graphHash(runtimeUnits(directory, target))` from the scope rules, using a fresh temporary directory outside the checkout. The normal runtime graph omits host proc macros. Check those separately in the full build graph and compiler trace. Review any graph change before updating the pins. Keep Syft’s first-party Windows PE records in the artifact inventory. Only recognize an application named kubecmdr at the locked desktop version and exact portable or setup location with the PE cataloger metadata and no package URL. Require separate Cargo evidence for the portable executable. Verify the browser module embedded in the server. Reject missing evidence, unexpected targets or files, and new native dependencies pending review. Keep Linux and BSD desktop builds outside this approval. Repeat the checks in a clean trusted release environment. Build logs supplied by a PR alone cannot attest to the release binaries.

The [ten Apple holds](../policy/apple-hold.json) block macOS distribution. These entries grant no package approval. Keep them in the shared inventory, advisories, SBOM and notices. Verify their exact versions, archive checksums, upstream revisions, declared terms, SDK caveats and inherited credits. Supplemental project notices preserve their own dates.

A lockfile-only scan may pass and reports an empty `verifiedTargets` list. It supplies no distribution evidence. Windows and hosted scans require complete target and payload evidence. Reject these ten crate names in non-Apple runtime graphs, compiler records (including build units) or scanned files. Check the embedded browser module together with its Linux server. Any scan including macOS stays blocked. Inspect `verifiedTargets` and `macosDistributionHolds` in `report.json`. Review the actual agreements, distribution channel, binding inputs and notices together before changing the hold in a reviewed PR. Enrollment alone does not lift it.

### Embedded code and supplemental notices

Only two reviewed crates use `retain-all`. Preserve the exact declaration and archive checksum. Pin each root text in `noticeSHA256`, every supplemental document in catalog order in `supplementalSHA256` and the complete catalog credit in `attributionSHA256`. Keep the original text and all approved obligations in the delivered notices. A single license selection cannot replace these records.

- `brotli-decompressor` 6.4.2 requires the BSD-3-Clause root license, the Google credit, supplemental MIT terms and the Brotli Authors license, including the original non-endorsement conditions.
- `minimal-lexical` 0.2.1 requires both Apache-2.0 and MIT texts, the Go BSD notice in `LICENSE.md`, the four Sun permission headers and the upstream conversion credits. Recheck features and provenance when the build changes.

### Retaining both license texts

For `downcast-rs` 1.2.1, `equivalent` 1.0.3, `fnv` 1.0.7, `pollster` 0.4.0 and `serde_plain` 1.0.2, preserve the original declaration, including spacing. Set `treatment` to `retain-both` with both `obligations` and the individually reviewed SHA-256 values for `LICENSE-APACHE` and `LICENSE-MIT`. Omit `selected` and `choiceSource`. The checker requires both original files and their complete texts in the generated notices. This decision applies only to the exact approved packages. It does not interpret other slash declarations.

Preserve author credits, attribution and applicable NOTICE content. At release, inspect any local changes for required modification notices, confirm both sets of terms are delivered and review new upstream notices before updating any hash.

### Additional evidence for the sixth review

- Only `asn1-rs-impl` 0.2.0, `foreign-types-macros` 0.2.4 and `foreign-types-shared` 0.3.1 may use `repository-root/README.md`. This exception to step 3 requires explicit review of the parent grant for each subcrate. Compare every published Rust file and original manifest to the clean upstream commit. Preserve both license texts. The checker verifies the archive checksum, Cargo revision, subdirectory, original manifest hash and separately pinned [parent README](../policy/repository-grants.json). A slash alone still grants no choice.
- Only `tzdata` and `tzdata-legacy` 2026f-0+deb13u1 may use the reviewed public-domain determination. At intake, verify package and source hashes against Debian’s signed indexes. Compare package contents with both base images. Record the Debian archive hashes and ordered uncompressed base layer hashes in the [runtime pins](../policy/runtime.json). Recheck these against the pinned OCI index, platform manifests and configurations on every change.
- At scan time the checker matches the package hashes against those trusted records. It verifies all layers of one saved Linux amd64 or arm64 image and permits only the server executable above the reviewed base. Syft reads that same archive. Both exact package IDs must appear. Unknown platforms, extra files, changed layers and missing evidence block release. Replacing a pin requires fresh approval.

### Hosted Debian source and notice requirements

The ninth review covers only the independent files of `netbase` 6.5, `base-files` 13.8+deb13u8 and `ca-certificates` 20250419+deb13u1 in the pinned Linux base. Keep the two architecture records for base-files separate. Preserve every declared term and copyright, the GPLv2 text, later-version options, verbatim license copies and the Mozilla terms. Apply the upstream terms to those files. Review any linking, modification, new build or other distribution separately. These approvals grant no general exception for GPL components in application code.

At intake authenticate source and binary hashes against Debian’s signed indexes. Review [the file mapping](../policy/debian-files.json), packaging transformations and [ordered Mozilla fingerprints](../policy/certs.json). The runtime policy pins the SHA-256 of each exact approval serialized by `JSON.stringify`. Retain the approved field order. Verify the served files against the matching [platform](../policy/runtime.json). Require all five approved Debian packages once per image, the 50 reviewed regular files, the certificate bundle and the verified filtered root. Reject changed packages, credits, notices or source archives. Never refresh hashes automatically after a mismatch.

The [staging check](../scripts/debian.mjs) fetches three Debian descriptors and three matching source archives, retains build rules and reconstructs the CA bundle from 148 ordered certificates. If a pinned file disappears, stop and review an authenticated mirror. Supply the entire source and notice set through the same download directory as the image. See [GPLv2 sections 2 and 3](https://spdx.org/licenses/GPL-2.0-only.html), [MPL 2.0 section 3](https://www.mozilla.org/en-US/MPL/2.0/) and the [hosted release procedure](releasing.md#verify-hosted-downloads).

### Exclude media-types

Keep `media-types` 13.0.0 blocked. The [image build](../Dockerfile) removes its four files and two bookkeeping entries in an intermediate stage. Only the filtered root and the server layer may carry files. BuildKit may insert one empty WORKDIR tar between them. The checker accepts exactly two 512-byte zero blocks for that layer and verifies its hash. The removed blob must never appear in the distribution. Do not export build caches or intermediate images.

For each architecture authenticate the pinned parent and save its single-platform OCI archive. Run `python3 -I -B scripts/verify_runtime.py --parent PARENT.tar`. This verifies the parent manifest, configuration and all 13 ordered layer hashes, omits the exact fifth layer and compares the remaining paths, file hashes, types, ownership, permissions and link targets against `filteredRoot`. Review the two output pins before promotion. The Debian approvals refer to the upstream index and platform provenance. The final image and archive receive their own hashes. A changed parent, exclusion or resulting root needs a new review. Test all four embedded content types and the authenticated proxy on both platforms.

### Collect supporting material

Never infer approval from usage. Verify extracted texts and attribution against upstream, including separate NOTICE files. The trusted [attribution catalog](../policy/attributions.json) supplies missing credits and texts. It grants no permissions. The checker reads it beside the trusted script. Manual entries in the trusted policy’s `evidence` take precedence and must include the complete replacement record with full `notice` text. Resolve conflicts at the source. Keep private assessment details outside Git.

### Maintain the attribution catalog

1. Inspect the exact package archive and compare its checksum with the lockfile. Key each record by versioned package URL, including encoded versions and architecture qualifiers. Copy the declared `license` and lockfile `integrity` (Cargo checksum or npm integrity string). For Debian use the pinned final Dockerfile `runtime` and verify the actual image’s copyright files on each architecture. The OS descriptor stays in CycloneDX alongside the separately checked Debian packages.
2. Copy the attribution with its `source`. Preserve undated copyright statements. Where no named holder is supplied, distinguish package authors and upstream project links from copyright claims. Verify those credits manually before approval. Never fill in a missing holder or year by guessing.
3. For omitted texts inspect the upstream revision in `.cargo_vcs_info.json`, the matching release or the corresponding parent npm package. Verify each optional npm tarball against its SHA-512 lock value, including platforms absent locally. Save supplemental files in `policy/notices/` with LF endings. Index each filename by its full SHA-256 in `documents`. Reference that digest and the source path or URL from each package. Keep original NOTICE and copyright material alongside the texts.
4. Rerun the scan and inspect `THIRD-PARTY-NOTICES.txt`. Review the catalog independently before relying on it in the trusted checkout. Recheck every changed version, digest and expression. A successful inventory only means evidence is present.

Review the same-version Rolldown and Tauri parent licenses for native binaries whose archives omit them. Check the Apple SDK caveats in objc2, standard terms supplied separately from project credits, and the V8 terms embedded in stackback. Review Debian’s custom labels and any source distribution obligations individually. Keep these questions open until Dadasco records its decisions.

Syft 1.38.0 inspects built payloads. Grype 0.104.1 scans CycloneDX reports locally using a downloaded advisory database. The script checks scanner downloads against pinned SHA-256 digests on Linux x64, macOS arm64 and Windows x64. Investigate unavailable or incomplete scans before proceeding. Recheck tool versions and hashes during routine policy review.

The artifact scan must identify both the application crate and locked dependencies at the expected executable path. A helper binary cannot satisfy this check. Duplicates with different integrity or license values block release. Keep all distinct notices for matching identities. Supply reviewed attribution if the files lack a clear dated copyright holder. A NOTICE file alone cannot replace missing license text.

## Findings and review

Review advisories on dependency changes and daily under the planned checks. Triage scope and reachability, assign an owner, update or mitigate, retest and document closure. Use [private reporting](../SECURITY.md) for sensitive findings. Block unreviewed licenses and high or critical findings. A maintainer exception must record the specific component and versions, rationale, mitigation, approver, owner, expiry and follow-up. Reassess on changes or expiry. Exceptions cannot waive legal obligations.

For a security exception, record the versioned package URL in `id`, advisory identifier in `finding`, `owner`, `reason` including mitigation and follow-up, maintainer `approvedBy` and exclusive UTC date `expires` (YYYY-MM-DD) in `exceptions`. Verify approval in the trusted review record. Coordinate disclosure and patch timing privately with upstream and affected operators.

Dadasco maintainers review this policy at least annually and after material distribution changes. Record the date, owner, inventory gaps, exceptions and corrective work in the review PR.
