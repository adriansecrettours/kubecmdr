# Deployment restart implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restart one Deployment from its Actions menu after permission checking and confirmation.

**Architecture:** The shared Rust engine resolves the session-owned connection and sends only predefined Kubernetes requests. React uses the existing host command transport and live list.

**Tech Stack:** React, TypeScript, Vitest, Rust, kube-client.

**Spec:** [Approved design](../specs/2026-12-12-deployment-restart-design.md)

## Global Constraints

Use the connected identity across desktop, local web and hosted web. No additional privileges, generic writes, bulk actions or changes to other resources. Preserve unrelated working tree changes and commit only isolated feature changes.

## Review Focus

- A replacement with the same name must survive a stale confirmation untouched.
- A lookalike custom kind must never receive this action.
- Missing or malformed authorization results disable Restart.
- A connection switch discards late permission results.
- A lost response must never trigger automatic resubmission.

### Task 1 — Constrained restart command

**Files:** crates/core/src/protocol.rs, crates/engine/src/commands.rs, crates/cluster/src/{client,client/restart}.rs, crates/engine/tests/{explorer,support/cluster}.rs.

**Interfaces:** CheckDeploymentRestart { object: ObjectRef } returns DeploymentRestartAccess { allowed: bool }. RestartDeployment { object: ObjectRef } returns DeploymentRestarted on acceptance. Use existing KResult errors and camelCase wire names.

- [x] Add mock API tests in explorer.rs. In restart_access assert the review names the Deployment and namespace, verb patch, group apps and version v1. Reject missing allowed, explicit denial, invalid namespace, wrong owner and nonstandard kinds. In restart_request assert exactly one PATCH with the original UID, no unrelated changes and no retry on timeout. Simulate replacement conflict and revoked access (403) and assert no success.
- [x] Run cargo test -p kubecmdr-engine --test explorer restart and confirm missing command failures.
- [x] Add protocol variants using the shared debug implementation. Dispatch via self.cluster using the command owner. In client/restart.rs resolve the catalog entry and accept only namespaced apps/v1 deployments of kind Deployment with validated name, namespace, scope and UID. Use client.rs authentication and bounded responses for a fixed SelfSubjectAccessReview POST and a named Deployment merge PATCH. Recheck access on submission. Set metadata.uid as a precondition and spec.template.metadata.annotations["kubectl.kubernetes.io/restartedAt"] to the host UTC RFC3339 timestamp. Kubernetes authorizes the actual patch. Discard response contents after verifying identity and annotation. Never retry a write.
- [x] Rerun the focused command and require passing mock tests. Review the backend feature diff separately against the checkout snapshot.

### Task 2 — Row menu and confirmation

**Files:** src/{host.ts,Explorer.tsx,DeploymentActions.tsx,app.css,App.tsx,Explorer.test.tsx,Connections.test.tsx,desktop.test.ts,hosted.test.ts}, README.md, docs/guides/hosted.md.

**Interfaces:** Mirror Task 1 in the host unions. DeploymentActions receives the host, ObjectRef and cluster display name. Scope active menu and dialog to the current view and UID.

- [x] Add Explorer tests asserting zero checks before opening, one check per open, unchanged row selection, disabled reasons for denial and failed checks, no action for custom resources, and no stale dialog after connection switch or row removal. Assert Cancel and Escape send no write, confirmation identifies all three target fields, double click sends one command and success, forbidden and uncertain outcomes are distinguished. Cover command serialization in desktop and hosted tests.
- [x] Run npm test -- --run Explorer desktop hosted and confirm missing Actions failures.
- [x] Add a trailing unsortable Actions column only for built-in Deployments. Use a labeled ellipsis button, keyboard-accessible popup, outside dismissal and focus restoration. Disable on stale data or pending checks. Confirm with Cancel focused and describe the configured rollout strategy without promising zero downtime. Lock while submitting and announce acceptance or error without claiming completion. Leave live watches intact.
- [x] Replace the blanket Read-only claim with YAML editing disabled and update header tests and guides. Explain hosted users with patch permission can now restart Deployments. Leave cluster roles unchanged.
- [x] Run npm run typecheck, npm test -- --run and cargo test -p kubecmdr-engine -p kubecmdr-cluster -p kubecmdr-server. Require passing results or document unrelated baseline failures. Integrate the reviewed changes in an isolated branch from main, preserving unrelated local edits. Use mocks only for writes.
