# Deployment Actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Scale and delete a single Deployment safely from its actions menu.

**Architecture:** Extend the existing typed command channel. Share target validation and access reviews with Restart and keep dialog state in the row.

**Tech Stack:** Rust, Kubernetes HTTP, React, TypeScript, Vitest

**Spec:** docs/superpowers/specs/2026-12-13-deployment-actions-design.md

## Global Constraints
Desktop, local and hosted web. No additional privileges. Preserve Restart. Only apps/v1 Deployments.

## Review Focus
- Same-name replacement must fail UID checks.
- Stale scale version must fail without retry.
- Denial of one action leaves others usable.
- Whitespace must prevent deletion.
- Removal during editing must dismiss the dialog.

### Task 1. Kubernetes operations
- [x] Add deployment_actions to crates/engine/tests/explorer.rs asserting scale GET/PUT, UID mismatch, conflict, access checks and background DeleteOptions with UID.
- [x] Run cargo test -p kubecmdr-engine --test explorer deployment_actions and expect missing commands.
- [x] Extend crates/core/src/protocol.rs and crates/engine/src/commands.rs with CheckDeploymentScale/Delete(ObjectRef) returning allowed, ReadDeploymentScale returning replicas (i32) and resourceVersion (String), ScaleDeployment with both fields, and DeleteDeployment. Return DeploymentScaled or DeploymentDeleted on acceptance.
- [x] Implement in crates/cluster/src/client/restart.rs with scoped reviews and guarded writes. Repeat the test including restart_access_and_request and expect success.

### Task 2. Menu and dialogs
- [x] Extend src/Explorer.test.tsx using openDeployments. Assert independent permissions, exact name, cancel, removal, double click, zero, invalid inputs, 2147483647 and unchanged counts.
- [x] Run npm test -- --run Explorer.test.tsx -t Deployment and expect missing actions.
- [x] Mirror task 1 in src/host.ts. Update src/DeploymentActions.tsx and src/app.css for independent checks, focused inputs, disabled actions and notices. Document permissions in README.md.
- [x] Run npm run typecheck, npm test -- --run and cargo test for the affected crates. Verify no unrelated changes are staged for commit.
