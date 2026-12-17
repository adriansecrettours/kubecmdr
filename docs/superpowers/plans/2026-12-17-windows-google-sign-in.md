# Windows Google Sign-In Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Use the same Google Desktop OAuth JSON as macOS for both signed Windows packages.

**Architecture:** The protected Windows environment stores a separately provisioned copy of the approved JSON. Only the signed build receives it. The shared Tauri compilation embeds it in both outputs.

**Tech Stack:** GitHub Actions, PowerShell, Node.js, Tauri.

**Spec:** [Windows Google Sign-In](../specs/2026-12-17-windows-google-sign-in-design.md)

### Task 1: Release configuration and packaging

- [x] In governance/release-setup.test.mjs require exactly one windows-signing secret named WINDOWS_RELEASE_DESKTOP_OAUTH_JSON. Reject missing, extra and unrelated secrets without printing their names. In scripts/quality.test.mjs assert that only the tagged signing step maps the secret to KUBECMDR_DESKTOP_OAUTH_JSON and validates it before building.
- [x] Run `node --test governance/release-setup.test.mjs scripts/quality.test.mjs scripts/check-desktop-oauth.test.mjs` and confirm failures for the old empty environment policy and missing mapping.
- [x] In governance/release-setup.mjs check the exact name and count. Preserve all Azure OIDC, approval and tag restrictions. In .github/workflows/windows-exe.yml scope the mapping to the signed build step. In scripts/build-signed-windows.ps1 run `node scripts/check-desktop-oauth.mjs` for release tags and throw on nonzero exit before Tauri. Generalize the validator error for both platforms. Keep branch previews unchanged.
- [x] Update docs/guides/windows.md, docs/guides/google.md, docs/releasing.md and CHANGELOG.md with provisioning from the approved macOS source, import fallback and both package checks.
- [x] Repeat targeted tests, run `node --test scripts/*.test.mjs governance/*.test.mjs`, `node scripts/docs.mjs` with changed Markdown paths, formatting and diff checks. Expect passing checks. Review and sign a path-scoped commit.
- [ ] At release time verify each package on Windows with a fresh profile, browser consent, cancellation, restart and custom import. Keep real credentials out of fixtures and reports.
