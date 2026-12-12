# Contributing to kubecmdr

External merges are on hold pending legal approval of the [draft agreement](CLA.md) and verified contributor coverage. Opening a PR gives no assent. Discuss scope with a maintainer before submitting external work. Use [private reporting](SECURITY.md) for security issues.

## Start a change

Use a repository clone with upstream as `origin`. If contributing through an authorized fork, name the fork remote `fork` and push your topic there. Keep private code within authorized boundaries. Configure Git commit signing with a key registered to your GitHub account and a verified email.

```sh
git status --short --branch
git fetch origin main
git switch -c docs/example-unique-topic origin/main
```

Replace the example with a new name for every PR, including documentation. If the checkout has edits, leave it alone and create a separate worktree from fetched main. Never reuse a merged branch. GitHub cannot establish where local edits began.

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

If parity tests cannot load the generated module, verify `wasm-bindgen --version` against the README or check the local binary under `target/tools/bin`, then rebuild web. If a signature is unverified, check the signing key and email before sending more commits. Report unavailable platform checks and wait for evidence on the appropriate runner.

## Submit and review

Update relevant guides and release notes alongside the change. Review [third-party intake](docs/open-source-policy.md) for new dependencies. Stage only intended paths, inspect `git diff --cached` and commit with `git commit -S`. Verify with `git log -1 --show-signature`. Fetch main again and integrate updates with `git merge -S origin/main` on the topic. Rerun checks. Push only the topic to the authorized remote and open a PR against main using the [template](.github/pull_request_template.md).

The planned merge policy requires verified signatures, current checks and automated review for every revision. External work also needs explicit independent maintainer approval and verified CLA coverage, including co-authors. Resolve conversations and request fresh review after changes. Keep merges blocked on missing evidence or outages. Never bypass checks or push directly to main.
