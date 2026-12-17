# Windows and macOS native OIDC implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver native OIDC in both local hosts and require parity for future changes.

**Architecture:** Keep the existing provider and session logic shared. Isolate browser, private record and safe file operations behind native adapters. Exercise identical host scenarios on native runners.

**Tech Stack:** Rust, ring, windows-sys, React, Vitest, Node and GitHub Actions.

**Spec:** [Approved design](../specs/2026-12-17-windows-oidc-parity-design.md)

## Global constraints

- Only explicit maintainer agreement permits functionality differences. Preserve macOS data and behavior, existing review gates, dependency policy and distribution holds.
- Use synthetic data only. Keep hosted mode and exec restrictions intact. No publication or external settings changes.
- For each task review the scoped diff and sign with `git commit -S -m "..." -- <task paths>` after staging only those paths.

## Review focus

- Large rotated grants must survive process restart without truncation.
- Interrupted writes and substituted ciphertext must never disclose or silently replace a grant.
- Unicode aliases and junction changes must not bypass file locks or consent.
- Browser callbacks arriving after a context switch must be discarded.
- A filtered suite running zero tests must fail verification.

## Task 1. Private records

Files under `crates/local/`: `Cargo.toml`, `src/lib.rs`, `src/oidc/store.rs`, new `src/oidc/private.rs` and `src/oidc/windows.rs`. Update Cargo.lock if needed.

- [ ] Add adapter tests using the existing fake keychain with a size cap. Assert `assert_eq!(reopened.get(id)?, vec![42; 16384])`, `assert!(swapped.get(id).is_err())` and unchanged earlier bytes after an injected pre-commit failure. Exercise missing keys and concurrent first use.
- [ ] Run `cargo test --locked -p kubecmdr-local private` with the adapter test module included. Expect missing adapter errors before implementation.
- [ ] Implement `PrivateRecords::get(&self, id: AccountId) -> KResult<Vec<u8>>` and `put(&self, id: AccountId, data: &[u8]) -> KResult<()>`. Delegate unchanged on Mac. On Windows bind profile and account as authenticated data, use a persistent 32-byte key in Credential Manager and fresh 12-byte random nonce with ring AES-256-GCM. Version the envelope. Lock before first key creation, reject damaged state, flush and atomically replace in a protected per-user directory. Never modify Google records.
- [ ] Repeat tests on both targets including disposable real credential round trips and cleanup. Check pending rotation retry after failure. Commit private storage.

## Task 2. Safe sharing

Files under `crates/local/src/oidc/`: `file.rs`, new `file/macos.rs`, `file/windows.rs`, `windows.rs` and `store.rs`.

- [ ] Add shared tests for opt-in, revision mismatch, simultaneous opens and preservation of unrelated YAML. On Windows assert `assert!(SharedFile::inspect(home, &junction).is_err())`, equal lock keys for aliases of one Unicode path, distinct keys for distinct files and refusal after parent substitution, ACL change or hard linking.
- [ ] Run `cargo test --locked -p kubecmdr-local oidc` and check new tests fail or are missing on Windows.
- [ ] Keep YAML editing and conflict decisions shared. Move Unix operations intact behind the macOS adapter. Implement the existing `SharedFile::inspect(home: &Path, path: &Path) -> KResult<Self>`, directories, check_layout, preflight and replace contracts on Windows. Pin directory handles against replacement, validate owners, DACLs, file IDs and reparse flags. Use protected same-directory temporary files, flush, recheck snapshots and permissions, replace atomically and remove abandoned temporary files.
- [ ] Implement `Store::open_lock(&self, path: &Path) -> KResult<std::fs::File>` with protected Windows lock directory shared across profiles. Key by stable resolved parent and filename across replacements. Retain Mac lock keys.
- [ ] Repeat the suite on both systems, verify contention and failure cleanup, commit file operations.

## Task 3. Shared provider and local hosts

Modify `crates/local/{Cargo.toml,src/{lib,host,config,oidc/login}.rs,tests/{oidc,support/oidc}.rs}`, `crates/server/{Cargo.toml,src/{main,lib}.rs,tests/local.rs}`, `src-tauri/{Cargo.toml,src/lib.rs}` and affected dependency evidence.

- [ ] Enable the four oidc_hosts tests on both platforms. Add a late callback after context switch and assert no new credential or connection. Exercise saved contexts, profile isolation, offline listing, rotated and missing grants, changed trust and retry without mutation replay.
- [ ] Build desktop and web, then run `cargo test --locked -p kubecmdr-local -p kubecmdr-desktop -p kubecmdr-server oidc_hosts`. Confirm Windows fails before enabling provider.
- [ ] Share provider dependencies, parser selection, capabilities and command dispatch on both targets. Keep OS-specific dependencies scoped. Implement `SystemBrowser::open(&self, url: &Url) -> KResult<()>` with validated HTTPS and ShellExecuteW using no command interpreter. Retain shared loopback PKCE and cancellation.
- [ ] Repeat host command, require all four existing tests and added scenarios. Check runtime dependency changes via `scripts/verify_runtime.py` and the [dependency policy](../../open-source-policy.md). Resolve findings through normal review. Commit provider and tests.

## Task 4. Recovery and guidance

- [ ] Update `src/Connections.test.tsx` and `src/OidcRecovery.test.tsx` to assert `screen.getByText("OIDC storage · Private")` and neutral secure storage recovery guidance. Run `npm test -- --run src/Connections.test.tsx src/OidcRecovery.test.tsx` and expect old copy failures.
- [ ] Update `src/OidcStorage.tsx`, `src/OidcRecovery.tsx` and local provider messages. Retain sharing, retry, cancellation and reload actions. Repeat tests and expect success.
- [ ] Update `ARCHITECTURE.md`, `docs/guides/{oidc,windows,acceptance}.md`, README.md and CHANGELOG.md with storage, limitations and native smoke checks. Verify disposable browser login, restart and sign-out cleanup on each OS. Record gaps. Commit UI and guides.

## Task 5. Permanent parity checks

- [ ] In new `scripts/parity.test.mjs` assert missing, ignored or zero host results fail and passing desktop, two-tab, revocation and profile tests succeed. Run `node --test scripts/parity.test.mjs` and expect missing module.
- [ ] Create `scripts/parity.mjs` exporting `verifyResults(output: string): void` in JavaScript. Check explicit successful test names and propagate child failures. Run shared local, desktop, server and UI suites with built assets on both native runners.
- [ ] Wire into `.github/workflows/{quality,versioned}.yml` for eligible maintainer PRs and releases. Keep untrusted code isolated and preserve existing job requirements. Test workflow structure and both platform invocations in script tests.
- [ ] Update AGENTS.md, CONTRIBUTING.md, `.github/pull_request_template.md` and `docs/guides/branch-protection.md`. Require both results and documented maintainer agreement for each exception. Identify external required-check configuration without changing it.
- [ ] Run `npm run test:scripts`, `npm run format:check`, `cargo fmt --all -- --check`, `node scripts/docs.mjs` with all changed Markdown paths and repository local checks. Require clean results, review diff, commit and report unverified platforms separately.
