# Releasing kubecmdr

The [changelog](../CHANGELOG.md) records dated release notes and pending changes. Preserve the [Windows rebuild history](guides/windows.md) separately from the original tag. Packaging produces Actions artifacts. Publication requires a separate authorized decision.

During a [source-only cutover](guides/publication.md#controlled-source-only-cutover), suspend version preparation, tag pushes and release dispatches. Keep the macOS, Windows and versioned workflows disabled even after ordinary PR checks resume. Re-enabling distribution requires separate clearance for each platform. Use the [read-only Windows signing check](guides/windows.md#check-signing-while-releases-are-locked) to inspect configuration without enabling packaging or opening tag creation. Treat artifact uploads from this public repository as distribution.

## Prepare a version PR

In **Actions → Prepare next release → Run workflow**, select `main`. Leave **Next version** blank to list tags without creating a branch. The form shows a snapshot. When adding or removing a `v` tag, update the version input description in the [workflow](../.github/workflows/prepare-release.yml). The [repository tags](https://github.com/dadasco/kubecmdr/tags) and each run summary show the live list.

1. Check that Unreleased contains the intended notes. Enter a higher version such as `0.4.0` or `v0.4.0`. If the current build version still lacks a dated entry, enter that version to propose just the notes.
2. The workflow validates the six version fields and moves the Unreleased notes under the requested version with today's UTC date. It keeps an empty Unreleased heading. It creates `release/version-<run ID>-<attempt>` at the dispatched main commit and writes one GitHub-signed commit there. If main has advanced before branch creation, dispatch again from current main.
3. Open the draft PR from the run summary. Without the optional credential below, follow the comparison link and select **Create draft pull request** against `main`. If the PR request fails, check for an existing PR before using the same link.
4. Review the date and notes, return deferred items to Unreleased, and follow the review steps below. Only merging the PR changes `main`. The workflow never merges, tags or publishes a release.

For automatic draft creation, configure the Actions secret `RELEASE_PR_TOKEN` with a fine-grained token limited to this repository and [Pull requests write access](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request). Only the final step receives this credential. Branch creation and the commit use the built-in token. Leave the repository-wide setting for Actions to create and approve pull requests disabled.

## Prepare a reviewed PR

1. Follow [Contributing](../CONTRIBUTING.md). Explain visibility in the PR and update Unreleased for user-facing changes. Add or revise a note with at least one new word or number in the rendered Unreleased text, or supply a new dated entry for this version. Reviewers check that the note explains the actual change. Record the maintainer’s decision and any correction reason for automated review. Only correct prior prose with documented review. Preserve the order of historical releases, every version and date, and the [acceptance record](guides/acceptance.md).
2. For a version bump, increase the SemVer in package.json, both package-lock.json versions (top level and root package), src-tauri/Cargo.toml, the kubecmdr-desktop entry in Cargo.lock and src-tauri/tauri.conf.json together. Leave internal crate versions independent. Review lock diffs for unintended dependency changes.
3. In that PR, move the relevant notes to a new unique heading like `## [0.2.1] - YYYY-MM-DD` with the actual release date and concrete changes. Keep `## Unreleased` for later work.
4. Fetch main, install with `npm ci` and compare committed Git objects with `node scripts/release.mjs --base origin/main`. Add `--visible` for user-facing changes and `--correction "reason for reviewed correction"` for historical prose. These inputs model declarations locally and grant no approval. PR CI uses `--structure-only` to validate dates, entries and versions. The planned review App requires a verified maintainer declaration for historical corrections. Until it is active, block merge without documented review. Run the [PR checks](../CONTRIBUTING.md#prepare-a-workstation). Resolve failures before merge.

## Validate the tagged revision

The [Versioned build workflow](../.github/workflows/versioned.yml) starts on a `v*` tag push. It checks the version and changelog, then verifies that GitHub reports a signed annotated tag pointing directly at the checked-out commit. A new tag push must match current main. A manual rebuild retains the original main ancestry check. A version bump in a PR still uses the normal unit checks. After tag validation, three jobs run in parallel.

- The macOS runner checks the frontend, full Rust workspace and authenticated hosted stream. Run `node scripts/parity.mjs --workspace` to check the four required native scenarios in the full workspace output. The stream check uses `node scripts/check-image.mjs --stream-only --workspace` to retain the same Cargo package selection.
- The Windows runner runs `node scripts/parity.mjs --windows` for the combined desktop, local, server, engine, cluster, Google and core suites, including integration tests.
- The hosted job builds and scans the image and exercises its HTTPS endpoints, regardless of which files changed.

Both native jobs repeat their package selection with `--private-store` on a disposable runner. This separately exercises the ignored credential-store test and requires an explicit pass. The [native test caches](../CONTRIBUTING.md#native-test-caches) never supply signing inputs. All three jobs must pass before packaging or signing. The Windows and macOS workflows then verify the actual deliverables independently. A macOS distribution hold is recorded in the run summary and prevents the DMG job from starting. Windows remains eligible. For a manual Windows tag rebuild, select **Versioned build** and the existing tag. Branch previews retain their own smoke checks and artifact scans.

## Collect release evidence

**macOS distribution is on hold.** The DMG workflow checks the [ten Apple holds](open-source-policy.md#cargo-inventory-restrictions) before installing build tools or using the packaging credentials. Native unit tests continue during the hold. Once reviewed and cleared, dispatch the workflow on `main`. This workflow checks the exact ref before checkout. Only manual runs on `main` and matching release tag pushes can use the [Desktop OAuth client](guides/google.md#configure-a-desktop-client) during packaging.

**Protect the Mac client before distribution.** The eligibility job checks the exact ref and Apple holds without requesting a deployment environment. The DMG job repeats the hold check and requests `macos-release`. The caller passes no secrets. An environment name in a workflow does not establish protection.

1. Before publication, confirm that an administrator can recover the Desktop client from its approved source. With separate authorization remove the old repository secret `KUBECMDR_DESKTOP_OAUTH_JSON`. Confirm that neither this name nor `MACOS_RELEASE_DESKTOP_OAUTH_JSON` is available through repository or organization secrets. Older workflows may still reference the old name.
2. Keep packaging disabled while the holds remain. Configure `macos-release` with required reviewers, prevent self-review and restrict deployments to the exact `main` branch and protected `v*` tags. Verify rejection of other refs and unapproved deployments before adding credentials. If protection is unavailable, leave the environment empty.
3. After clearance, store `MACOS_RELEASE_DESKTOP_OAUTH_JSON` only in that environment. Approve only the reviewed revision. The installer step maps the value to the local build variable `KUBECMDR_DESKTOP_OAUTH_JSON`. Verify the publisher, client type and release evidence before distribution.

**Configure Google Sign-In for Windows.** After verifying the [Windows signing protections](guides/windows.md), provision `WINDOWS_RELEASE_DESKTOP_OAUTH_JSON` only in `windows-signing` from the same approved Desktop client JSON used for macOS. Keep both copies in sync during rotation. The versioned caller must [pass the secret by name](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows#using-inputs-and-secrets-in-a-reusable-workflow) and the reusable Windows workflow must declare it. Keep the environment on the signed job and map the secret to `KUBECMDR_DESKTOP_OAUTH_JSON` only in its packaging step. Never inherit all secrets. The signed build validates the client before packaging both executables. Neither the repository nor the organization should supply this secret. Do not copy web credentials or user tokens into the app.

Windows development builds can run on a branch. A branch run checks the current snapshot and does not qualify as a release. Before tagging, confirm review, signatures, passing checks and the exact merged commit on protected main. Verify rules restrict creation of v* tags to the release actor and block updates and deletion. Stop if protections or evidence are missing. After maintainer authorization, only the [release App](guides/branch-protection.md) may create the signed annotated tag named v followed by the exact product version.

Before creating a tag, run `node scripts/release-proof.mjs --candidate "$APPROVED_SHA"` from the exact clean main checkout using a trusted GitHub CLI identity with read access to contents, checks and PRs. The [read-only proof](../scripts/release-proof.mjs) checks the merged PR, protected main tip, verified signatures, matching trees, release metadata and successful issuer-bound checks completed by merge time. Retain the output and recheck immediately before the release App pushes. Stop on any drift. Require separate proof of the approved signer, the release App installation and effective release rules. This command neither grants authority nor pushes tags. A source-only deployment cannot issue a tag.

The signed PR head selects the review evidence. All candidates require the policy App’s four [mandatory checks](guides/review-operations.md#laptop-check-migration). Historical direct API and Codex Action reviews also require the App’s **OpenAI review** check. For `Review-OpenAI: native`, the verifier reads the [connector summary and receipt](guides/review-operations.md#how-to-verify-a-receipt) through GitHub REST and GraphQL. The CLI identity also needs read access to PR comments and timeline events. The command does not request another review.

For native reviews, the clean receipt and final summary must predate the merge. REST and GraphQL must agree on the merge time. The release verifier permits one head branch deletion strictly after merge. It rejects ambiguous timestamps, earlier deletion, branch restoration, force pushes, base changes and incomplete history. Live PR verification still rejects any head branch deletion. Preserve the review comments and stop if their evidence is unavailable.

Both desktop workflows fetch full history and run `node scripts/release.mjs --tag "$GITHUB_REF_NAME"` for tags. The check verifies the tag resolves to HEAD, main ancestry, matching versions and dated notes. Ancestry alone cannot prove review. Retain the PR, decision, SHA, tag verification, run links, tool versions, dependency reports, notices, SBOMs and hashes privately with the release record.

- For Apple Silicon, verify the checksum and mounted app identity, version, architecture and signature. Test installation and first launch on a clean Mac and disclose signing and notarization limits.
- For [Windows](guides/windows.md), verify both checksums, portable launch, installer version, installed launch and removal on x64.
- Build the [hosted image](guides/hosted.md) from the same commit using `docker build -t kubecmdr:test .`. Record the image ID, scan results and deployment digest before promotion. Verify proxy HTTPS, allowlists, session isolation and sign-out. Repeat local browser and authorized live GKE checks, recording blocked results separately. Never include credentials in evidence.

## Attach dependency evidence

Follow the [third-party policy](open-source-policy.md). Use `cargo install cargo-auditable --locked --version '=0.7.8'` on local desktop builders and in the server build stage. Windows CI uses the [checksum-pinned upstream executable](../scripts/ci-tool.mjs) at that version. The self-signed branch preview records the SHA-256 of its generated public certificate and verifies both copies during the payload scan. Tag builds reject these extra files. Use `cargo auditable build` for the server and pass a wrapper path to Tauri with `--runner` to embed Rust package metadata. The [Mac wrapper](../.github/workflows/macos-dmg.yml) and [Windows wrapper](../.github/workflows/windows-exe.yml) invoke `node scripts/compiler.mjs runner` with Tauri’s Cargo arguments. This runs the auditable build, checks Cargo JSON messages and records the executable code hash. After packaging, run `node scripts/compiler.mjs finish BINARY` with the actual staged executable to bind the final file and write `target/compiler/desktop.json`. Fetch locked dependencies for the scanner on each runner. Windows preview and tag builds use the same audit wrapper. The Windows job has OIDC token permission for Microsoft Artifact Signing. Keep Azure federation restricted to the protected `windows-signing` environment and release tags. Never authorize `windows-preview` for trusted signing.

For hosted verification and script tests install Python 3.11 or later as `python3`. Allow temporary space for a Docker image archive. Check `runtime.json` against the immutable image ID, platform manifest and server checksum. Retain the report with the release evidence.

Build the hosted image and export its compiler records from the same checkout and Docker build cache. Repeat separately for arm64 and amd64. Use fresh directories and keep each immutable image paired with its evidence. For example, run the following in a shell that stops on errors.

```sh
docker build -t kubecmdr:test .
docker build --target evidence -t kubecmdr:evidence .
mkdir target/hosted-compiler
id=$(docker create kubecmdr:evidence /bin/false)
docker cp "$id:/server.json" target/hosted-compiler/server.json
docker cp "$id:/wasm.json" target/hosted-compiler/wasm.json
docker rm "$id"
node scripts/check-image.mjs kubecmdr:test
```

Check the [filtered root](open-source-policy.md#exclude-media-types), graph checksums and compiler inventories. Verify the mounted DMG contains the same app as the staged directory and inspect the installed Windows payload as well as both downloads. Never attach build caches, raw compiler logs, SDK contents or dependency source exports outside the reviewed source kits.

Use a fresh output directory for each scan. Ship the complete `MPL-SOURCES` folder alongside the notices. Verify its SHA256SUMS against the archives after downloading each release bundle. If any covered source differs from the original crate, stop and prepare the actual corresponding source before distribution.

Run `node scripts/supply.mjs --evidence target/compiler --desktop target/release/bundle/macos/kubecmdr.app` on macOS, `node scripts/supply.mjs --evidence target/compiler --desktop target/windows` on Windows and `node scripts/supply.mjs --evidence target/hosted-compiler --hosted kubecmdr:test` against the final local image. Keep the results separate using `--out DIRECTORY` if sharing a workspace. Include the successful output directory (default `target/supply`) with each matching distribution, including both Windows downloads. Check the dependency and artifact CycloneDX files, THIRD-PARTY-NOTICES.txt and report.json. Bind them to the verified payload checksums or image digest. Retain failures privately and stop the release on any missing evidence or unresolved blocker.

## Verify hosted downloads

1. From a clean, trusted release checkout, run `node scripts/supply.mjs --evidence target/hosted-compiler --hosted kubecmdr:test --prepare --out target/hosted-release` using a new directory per platform. This command requires the default reviewed policy. A scan with blockers cannot produce a release manifest. An ordinary scan or CI artifact alone cannot authorize release.
2. Record the printed manifest SHA-256 and the immutable image ID from `runtime.json` in the signed release evidence before staging. Inspect the complete source, build and installation instructions. Confirm that the independent Debian components remain separate from the application. Check the [distribution terms](open-source-policy.md#hosted-debian-source-and-notice-requirements). Verify that `DEBIAN-SOURCES`, `MPL-SOURCES`, notices, inventories, checksums and `image.tar` are all present.
3. With authorization, stage the entire directory unchanged at one HTTPS location. Provide recipients direct access to the manifest, notices and source instructions alongside the image. Run `node scripts/hosted-delivery.mjs --url "$DOWNLOAD_DIRECTORY/" --sha256 "$RECORDED_SHA256" --image "$IMAGE_ID"` against the recipient path before promotion. Use the independently recorded values. The checker rejects redirects, inaccessible files, changed bytes and mismatched platforms. Keep the download path immutable and retain the verification result.
4. Stop on any failure. A registry-only or other delivery method needs its own approved verification before use. This process performs no upload. Publication still needs separate authorization.

## Recover

Stop distribution on any mismatch. Preserve failing runs and checksums, notify maintainers and use [private reporting](../SECURITY.md) for suspected compromise. Restore the last verified image by digest or reinstall a verified prior desktop build. Recheck startup and access. Fix through a fresh reviewed PR and issue a higher version for a tagged defect. Never move or delete an existing tag.
