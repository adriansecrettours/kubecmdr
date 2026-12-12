# Mac Google Sign-In Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Open Google from Connections on a fresh configured Mac install without importing JSON.

**Architecture:** Inject a build-time desktop client into the native local host. Resolve new logins from the profile override or bundle, and restore accounts from their saved origin. Expose only selection status and reset to React.

**Tech Stack:** Rust, Tauri, React, Vitest, GitHub Actions

**Spec:** [Approved design](../specs/2026-12-12-mac-google-sign-in-design.md)

## Global Constraints

Keep client JSON out of source control, logs and the web UI. The distributed desktop client is public.
Preserve existing OAuth scopes, PKCE, loopback, cancellation, identity verification and Keychain handling.
Leave ADC, kubeconfig, saved clusters and both browser modes unchanged.

## Review Focus

- A deleted custom file must leave the override selected and offer recovery.
- Changing defaults must preserve existing account bindings.
- A replacement bundle with a different client ID must never receive the old grant.
- Cancelling import must preserve the previous choice.
- Missing release configuration must stop DMG creation without disclosing credentials.

---

### Task 1 — Resolve and restore desktop clients

**Files:** `crates/local/src/{google,host}.rs`, `crates/local/tests/{signin,host}.rs`

**Interfaces:** Add `with_desktop_client(self, json: &'static str) -> Self` to LocalHost and GoogleLogin, plus LocalHost methods `reset_oauth_client(&self) -> KResult<()>` and `oauth_status(&self) -> KResult<(bool, bool, bool)>` returning custom selected, selected valid, bundle valid.

- [ ] Extend fake login tests with `assert_eq!(param(&attempt, "client_id"), "bundled")` on a fresh profile and `assert!(login.begin().await.is_err())` for a deleted override. Assert local server ignores the bundle.
- [ ] Test restart after switching defaults in both directions. Assert original client ID on refresh and zero token calls for a mismatched bundle. Retain cancellation tests.
- [ ] Run `cargo test --locked -p kubecmdr-local` and confirm missing methods.
- [ ] Pass the desktop-only bundle from registry to login. Parse with OAuthClient::desktop, validate custom imports before saving and clear only oauth_client on reset. Persist optional path plus client ID, reserving absent path for bundled Google accounts. Resolve restore inside each provider branch and check ID before refresh.
- [ ] Rerun the suite and confirm all pass. Commit only task files as `Resolve desktop Google clients per account`.

### Task 2 — Connect the Mac UI

**Files:** `src-tauri/{build.rs,capabilities/default.json,src/lib.rs,src/shell.rs}`, `src/{host.ts,desktop.ts,Connections.tsx,desktop.test.ts,Connections.test.tsx}`

**Interfaces:** Wrap Task 1 methods as main-window commands oauth_status and reset_oauth_client. Add optional Host methods `oauthStatus(): Promise<[boolean, boolean, boolean]>` and `resetOAuthClient(): Promise<void>`.

- [ ] Test a fresh click with `expect(host.openSignIn).toHaveBeenCalledOnce()` and successful polling into the picker. Assert import is hidden until Advanced opens, cancelled selection keeps status, reset restores bundled status and invalid selection explains recovery beside the button. Test native command names and argument boundaries.
- [ ] Run `npm test -- --run src/Connections.test.tsx src/desktop.test.ts` and confirm missing UI.
- [ ] Register commands and permissions. Inject `option_env!("KUBECMDR_DESKTOP_OAUTH_JSON")` only at desktop construction. Refresh status on load, import and reset. Keep the primary action visible, expose selection and recovery under Advanced, and preserve browser behavior.
- [ ] Repeat tests plus `npm run typecheck` and `cargo test --locked -p kubecmdr-desktop`. Expect passing checks. Commit only task changes as `Expose desktop Google client selection under Advanced`.

### Task 3 — Validate distribution

**Files:** `.github/workflows/macos-dmg.yml`, `scripts/build-dmg.sh`, new `scripts/check-desktop-oauth.mjs` and `scripts/check-desktop-oauth.test.mjs`, `docs/guides/google.md`, `README.md`

**Interfaces:** Validate KUBECMDR_DESKTOP_OAUTH_JSON from the build environment before packaging.

- [ ] Use node:test and spawnSync to assert `result.status !== 0` for missing, malformed, web and blank fields, `!result.stderr.includes("sentinel")` for malformed input and `result.status === 0` for a synthetic installed client.
- [ ] Run `node --test scripts/check-desktop-oauth.test.mjs` and confirm valid case fails.
- [ ] Check nonempty installed.client_id and installed.client_secret without printing input. Pass the matching Actions secret only to the DMG step. Document maintainer registration, developer fallback, advanced import and reset.
- [ ] Repeat Node tests and check desktop compilation with synthetic JSON. Commit task changes only as `Validate Mac OAuth configuration before packaging`.
- [ ] With the registered client, verify a fresh Mac profile opens the default browser, cancellation allows retry, consent reaches the cluster picker and restart restores the account. Record any unavailable live checks separately.
