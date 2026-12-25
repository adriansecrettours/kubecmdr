# Contributing to kubecmdr

External merges are on hold. Opening a PR gives no assent. Discuss scope with a maintainer before submitting work. Use [private reporting](SECURITY.md) for security issues.

Read the [CLA](CLA.md), [privacy notice](docs/contributor-privacy.md) and [activation record](docs/cla-activation.md). For new ready fork PRs targeting main, sign each commit yourself as its primary author, use GitHub-linked coauthor identities and wait for an invitation in the current `kubecmdr-policy` check. The failed verdict reflects the external merge hold. Only follow the [confirmation procedure](CLA.md#acceptance-on-github) after the published start and when that check says collection is open for your PR. Do not post private information, signatures or employer records. Contact Dadasco privately about company authority.

The [source review policy](docs/guides/cla-review.md#source-review-policy) requires independent human approval for other contributors and mandatory native Codex review for every signed integration. A maintainer contributing alone through the designated linked fork account may rely on the verified Codex review of the unchanged tree. This exception does not waive CLA requirements or any of the six checks.

## Start a change

Use a repository clone with upstream as `origin`. If contributing through an authorized fork, name the fork remote `fork` and push your topic there. Keep private code within authorized boundaries. Configure Git commit signing with a key registered to your GitHub account and a verified email.

```sh
git status --short --branch
npm run start:task -- docs/example-unique-topic
```

Choose a new name for every PR, including documentation. The helper requires a clean checkout, fetches upstream main and creates a topic without an upstream. It checks local branches and the intended push remote (`fork` when configured, otherwise `origin`). Check `git remote -v` first and keep fetch and push URLs pointed at the same repository for each remote. Never reuse a merged name. Deleted branches may be absent locally. The proposed GitHub policy check checks merged PR history by source repository ID and name. Commit ancestry shows which commits a topic contains. It cannot prove when someone created the local branch or began editing.

To isolate a task while preserving another checkout, run `git fetch origin main:refs/remotes/origin/main`, then `git worktree add --detach ../new-task origin/main`. Run the helper inside the new worktree.

### Sign a fork commit without changing other worktrees

Linked worktrees share the repository’s `git config --local` settings. If you use different accounts for the fork and upstream, changing the signing key there can affect commits in both checkouts. Check the author and committer privately with `git var GIT_AUTHOR_IDENT` and `git var GIT_COMMITTER_IDENT`. Switching the GitHub CLI account alone leaves these identities unchanged.

For SSH signing, load the matching private key into your SSH agent and register its public key as a signing key on the fork account. After staging and reviewing the intended paths, replace the example values below with your name, a verified email for that account and the path to your public key. Run this from the topic worktree in a POSIX shell.

```sh
git -c user.name="Your Name" -c user.email="you@example.org" \
  -c gpg.format=ssh -c user.signingkey="$HOME/.ssh/fork.pub" \
  commit -S -m "Describe the change"
git log -1 --format='Author %an <%ae>%nCommitter %cn <%ce>'
```

The overrides last for one command. Repeat them for each commit. If either identity is wrong, check for `GIT_AUTHOR_*` or `GIT_COMMITTER_*` environment overrides before pushing. After pushing to the fork, check the commit’s **Verified** details on GitHub. The signer must match the primary author. A browser commit signed by GitHub can show **Verified** and still fail that requirement.

### Optional local push guard

Inspect [the pre-push hook](.githooks/pre-push) before installing it. It rejects pushes targeting main, including deletions. Run `git config --show-origin --get core.hooksPath` and inspect `git rev-parse --git-path hooks/pre-push`. If a hooks path or hook already exists, preserve it and coordinate integration with its owner. Both pre-push checks must receive the full input. Otherwise, from the repository root in a POSIX shell, install a reviewed copy shared by linked worktrees.

```sh
hook=$(git rev-parse --git-path hooks/pre-push) &&
  mkdir -p "$(dirname "$hook")" &&
  (set -C && cat .githooks/pre-push > "$hook") &&
  chmod +x "$hook"
```

Review updates to the tracked hook before updating your installed copy. Local hooks supplement server controls.

## Prepare a workstation

Use Node 24.2 or newer with npm, stable Rust and Cargo with rustfmt. For native development use macOS 13+ with Apple Command Line Tools or [Windows x64](docs/guides/windows.md) with MSVC build tools, Windows SDK and WebView2. For browser parity install the [matching WASM toolchain](README.md#build-the-browser-ui). The [combined verification](README.md#verify-the-three-builds) also needs Apple Silicon, OpenSSL 3+ and a Linux Docker engine.

```sh
npm ci
node --test scripts/*.test.mjs
node scripts/docs.mjs
npm run format:check
cargo fmt --all -- --check
npm run build:web
npm run typecheck
cargo test --workspace --lib --locked
npm test -- --run
```

The PR checks build web assets once for the Rust server library and the WASM tests. Use `npm run tauri dev` for native iteration. For a documentation change pass additional changed Markdown paths to `node scripts/docs.mjs`. Inspect accuracy, navigation and examples manually.

The [private laptop checks](docs/guides/review-operations.md#laptop-check-migration) run script tests, formatting, docs, release structure, type checking, Vitest and Rust library tests. The workflow also runs the [dependency comparison](docs/open-source-policy.md#run-and-interpret-the-checks). Signed maintainer work runs natively. External PRs run web builds and portable checks in a disposable Linux VM on the laptop. The guest excludes the desktop crate. Hosted macOS builds for external PRs are paused. Only the signed maintainer path can qualify for merging. If the laptop is asleep, the queue resumes after wake. Allow time for the policy App to refresh after the job finishes.

Packaging is disabled during source-only operation. When enabled, the [versioned build](.github/workflows/versioned.yml) runs the full workspace and Windows suites, authenticated hosted stream tests, Docker checks and dependency scan before packaging. Use the [combined local verification](README.md#verify-the-three-builds) to reproduce these checks during release preparation. CI verifies downloaded build tools against the [pinned checksums](scripts/ci-tool.mjs).

If parity tests cannot load the generated module, verify `wasm-bindgen --version` against the README or check the local binary under `target/tools/bin`, then rebuild web. If a signature is unverified, check the signing key and email before sending more commits. Report unavailable platform checks and wait for evidence on the appropriate runner.

## Windows and macOS parity

Every new or changed feature must work equivalently on Windows and macOS, including defaults, protections and recovery. Before introducing any difference, obtain explicit maintainer agreement. Document each exception, its scope and the approval in the PR and review evidence. Missing tests or an unavailable runner grant no exception.

On each native system run `npm run build:desktop`, `npm run build:web`, `npm test -- --run` and `node scripts/parity.mjs` after setup. Use a private user temp directory for Windows fixtures. The script runs local, desktop and server tests and checks for successful desktop, two-tab, revocation and profile isolation scenarios. Require both [native checks](docs/guides/branch-protection.md#native-parity-checks) on the current revision before merging, alongside all existing requirements.

### Native test caches

The hosted macOS and Windows test jobs restore npm downloads, Cargo crate archives and up to 800 MB of local [sccache](https://github.com/mozilla/sccache) compiler output per cache. The key includes the job, operating system, architecture, Rust version, lockfiles and pinned tool installer. [GitHub limits cache access by ref](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#restrictions-for-accessing-a-cache). Expect a cold first run on a new PR or tag. Later runs on that PR or tag can reuse a successful save. Check the cache step and the Rust hit counts in the final compiler statistics before comparing timings.

The jobs still run `npm ci`, locked Cargo commands and every test. They exclude the full Cargo target directory, installed tools, npm logs, credentials and packaged binaries. Treat cache contents as public. Never put private inputs in these jobs. To investigate suspect results, change the `native-v1` key prefix in both workflows on a fresh branch and compare a cold run. Signing and distribution jobs do not restore these caches.

## Submit and review

Update relevant guides and release notes alongside the change. Review [third-party intake](docs/open-source-policy.md) for new dependencies. Stage only intended paths, inspect `git diff --cached` and commit with `git commit -S`. Verify with `git log -1 --show-signature`. Run `git fetch origin main:refs/remotes/origin/main` again and integrate updates with `git merge --no-ff -S origin/main` on the topic. Rerun checks. Push only the topic with `git push -u origin HEAD` (or `git push -u fork HEAD` for a fork) and open a PR against main using the [template](.github/pull_request_template.md).

Open a draft to get the PR number. Inspect the changes for private data and obtain separate authorization for each revision. Explain that review can disclose complete old and new files, consume Codex capacity, incur charges and publish findings on GitHub. While authorization is pending, omit both consent and request lines.

For one [automatic native Codex review](docs/guides/review-operations.md#native-review-verification), include all four lines in the final signed commit message. Replace `123` with the PR number. Use `visible` for user-visible changes and `internal` otherwise. Describe the guides you updated or explain why the existing guidance still applies. For a historical release correction, add one `Review-Correction` line explaining why.

```text
Review-Impact: internal
Review-Docs: Updated review operations and branch protection.
Review-OpenAI: native
Review-Request: 123
```

Mark the PR ready and leave the branch and comments unchanged while the Mac agent sends the request. For ordinary maintainer PRs using [manual delivery](docs/guides/review-operations.md#request-a-review-manually), omit `Review-Request` and follow the pause and reservation procedure. Signed integrations must retain their request line and follow the integration instructions in that same procedure. Never send a parallel request.

If main advances or the head changes, follow [Review after a branch update](docs/guides/review-refresh.md#review-after-a-branch-update). Even a documentation-only merge or empty consent commit changes the SHA. Check the [summary and receipt](docs/guides/review-operations.md#how-to-verify-a-receipt) for that exact commit.

The sole maintainer may request a [protected App merge](docs/guides/cla-review.md#protected-maintainer-merges) for a same-repository PR after the review App verifies a native Codex pass on the current head and all three laptop checks and both native parity checks pass. Approve the exact head in the `cla-merge` deployment. Only the merge App can update main through a PR. Every incoming commit must be signed, authored and committed by the maintainer. Use local signed commits. GitHub web edits use a different committer. Keep the PR in draft until ready. Forks, other authors and co-authored changes remain blocked even with human approval. Resolve conversations and request fresh review after changes. Keep merges blocked on missing evidence or outages. Never bypass checks or push directly to main. See [review operations](docs/guides/review-operations.md) for offline tests and activation prerequisites.
