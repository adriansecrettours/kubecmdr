# Contributing to kubecmdr

External merges are on hold pending legal approval of the [draft agreement](CLA.md) and verified contributor coverage. Opening a PR gives no assent. Discuss scope with a maintainer before submitting external work. Use [private reporting](SECURITY.md) for security issues.

## Start a change

Use a repository clone with upstream as `origin`. If contributing through an authorized fork, name the fork remote `fork` and push your topic there. Keep private code within authorized boundaries. Configure Git commit signing with a key registered to your GitHub account and a verified email.

```sh
git status --short --branch
npm run start:task -- docs/example-unique-topic
```

Choose a new name for every PR, including documentation. The helper requires a clean checkout, fetches upstream main and creates a topic without an upstream. It checks local branches and the intended push remote (`fork` when configured, otherwise `origin`). Check `git remote -v` first and keep fetch and push URLs pointed at the same repository for each remote. Never reuse a merged name. Deleted branches may be absent locally. The planned review service checks merged PR history by source repository ID and name. Commit ancestry shows which commits a topic contains. It cannot prove when someone created the local branch or began editing.

To isolate a task while preserving another checkout, run `git fetch origin main:refs/remotes/origin/main`, then `git worktree add --detach ../new-task origin/main`. Run the helper inside the new worktree. Configure your signing key with `git config --local user.signingkey KEY` and enable signing with `git config --local commit.gpgsign true`. For SSH signing also set `git config --local gpg.format ssh` and use the public key path as KEY.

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
npm run typecheck
cargo fmt --all -- --check
npm run build:desktop
npm run build:web
cargo test --locked --workspace
npm test -- --run
```

Both builds precede workspace tests because the hosts embed the generated assets. Use `npm run tauri dev` for native iteration. For a documentation change pass additional changed Markdown paths to `node scripts/docs.mjs`. Inspect accuracy, navigation and examples manually. Keep dated evidence separate from current guidance.

Quality and Dependencies cancel superseded runs on each PR. Windows native tests and unsigned installer verification run in parallel. Each uses its own PR cache for Rust compilation, keyed by platform, toolchain, lockfile and manifests. Release jobs build from the selected ref without pulling PR binaries or caches. CI verifies downloaded build tools against the [pinned checksums](scripts/ci-tool.mjs) before extraction.

The hosted dependency job checks HTTPS on the image it scanned. The Quality job runs the synthetic cluster and authenticated stream test separately. For local coverage of both, run `node scripts/check-image.mjs kubecmdr:test` after building the web assets and image.

If parity tests cannot load the generated module, verify `wasm-bindgen --version` against the README or check the local binary under `target/tools/bin`, then rebuild web. If a signature is unverified, check the signing key and email before sending more commits. Report unavailable platform checks and wait for evidence on the appropriate runner.

## Submit and review

Update relevant guides and release notes alongside the change. Review [third-party intake](docs/open-source-policy.md) for new dependencies. Stage only intended paths, inspect `git diff --cached` and commit with `git commit -S`. Verify with `git log -1 --show-signature`. Run `git fetch origin main:refs/remotes/origin/main` again and integrate updates with `git merge --no-ff -S origin/main` on the topic. Rerun checks. Push only the topic with `git push -u origin HEAD` (or `git push -u fork HEAD` for a fork) and open a PR against main using the [template](.github/pull_request_template.md).

The planned merge policy requires verified signatures, current checks and automated review for every revision. External work also needs explicit independent maintainer approval and verified CLA coverage, including co-authors. Resolve conversations and request fresh review after changes. Keep merges blocked on missing evidence or outages. Never bypass checks or push directly to main. See [review operations](docs/guides/review-operations.md) for offline tests and activation prerequisites.
