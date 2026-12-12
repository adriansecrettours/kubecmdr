# Windows EXE Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver portable and installer downloads for kubecmdr on Windows x64.

**Architecture:** Add Windows implementations to the native host. Build once on GitHub Actions and verify both forms before upload.

**Tech Stack:** Rust, windows-sys 0.61, Tauri 2, NSIS, PowerShell, Node 24.

**Spec:** [Approved Windows design](../specs/2026-12-12-windows-exe-design.md)

## Global Constraints

- Manual builds and matching v* tags only. Use private Actions artifacts with SHA-256 files.
- Keep macOS behavior intact. No signing or public publication of binaries.
- Both apps share credentials and settings. Portable use requires WebView2.

## Review Focus

- Repeated sign-out succeeds even if the credential is missing.
- Identical account IDs in different profiles cannot read each other's tokens.
- A mismatched release tag stops the job before packaging.
- The portable executable must open from a clean directory.
- Silent installation must deliver the same binary and uninstall cleanly.

---

### Task 1. Windows desktop support

**Files:** crates/local/{Cargo.toml,src/{host,keychain,profiles}.rs,tests/windows.rs}, src-tauri/{Cargo.toml,src/{main,shell}.rs,icons/icon.ico,tauri.windows.conf.json}, Cargo.lock

**Interfaces:** Implement Keychain for WindowsKeychain(pub Profile) and enable LocalHost::new(profile: Profile, home: &Path) -> KResult<Self> on Windows.

- [ ] Add a Windows-only credential_roundtrip test with a fresh AccountId::new(). After desktop.put(id, b"test"), assert_eq!(desktop.get(id).unwrap(), b"test") and assert!(server.get(id).is_err()). Delete twice and assert!(desktop.get(id).is_err()).
- [ ] Run cargo test -p kubecmdr-local --test windows on Windows. Expect missing WindowsKeychain before implementation.
- [ ] Use Credential Manager generic credentials keyed by service and account. Use AppData/Local/kubecmdr under the Windows home for profile storage. Preserve Mac paths and isolate Apple dependencies.
- [ ] Open only the existing validated login URL with ShellExecuteW. Set the Windows release GUI subsystem and use an ICO from the app icon in Windows configuration.
- [ ] Run cargo test --locked -p kubecmdr-local -p kubecmdr-desktop on both platforms. Expect passing host tests and a Windows credential round trip on Windows.
- [ ] Commit only the native changes if signing is available.

### Task 2. Build and verify both downloads

**Files:** .github/workflows/windows-exe.yml, scripts/verify-windows.ps1, docs/guides/windows.md

**Interfaces:** The verification script accepts -Version from package.json and stages portable/kubecmdr.exe and installer/kubecmdr-setup.exe with adjacent .sha256 files under target/windows.

- [ ] Write the PowerShell checks first. Require one NSIS setup file, AMD64 PE machine 0x8664 for the app, a visible portable window in a temporary directory, silent install into an isolated folder, matching installed executable hash and successful silent removal. Run without binaries and expect failure.
- [ ] Mirror macOS action pins and permissions on windows-2022. Compare tag to v plus package version using environment variables. Exercise the guard with v0.0.0 against 0.1.0 and expect failure.
- [ ] Run npm ci, npm run typecheck, desktop UI tests and locked Rust tests including Task 1, engine, cluster, core and google. Run npm run tauri build -- --bundles nsis and verify before uploading separate versioned artifacts.
- [ ] Document manual runs, WebView2, unsigned builds, checksum verification and interactive Google login checks. Validate YAML locally and check the Windows job on a hosted runner when available.
- [ ] Commit only workflow, verification script and guide if signing is available.
