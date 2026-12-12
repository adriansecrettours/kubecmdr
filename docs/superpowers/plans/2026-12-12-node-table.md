# Cluster Nodes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Expand Cluster → Nodes with four sortable columns.

**Architecture:** Extend the shared Rust row projection for core Nodes. Render the optional fields in Explorer and sort the additional columns locally without changing the model query protocol.

**Tech Stack:** Rust, serde, React, TypeScript, Vitest.

**Spec:** docs/superpowers/specs/2026-12-12-node-table-design.md

## Global Constraints

Keep live updates, Name, Age and details. No extra API calls. Keep Cluster → Info and unrelated changes intact.

## Review Focus

- External IP first must not mask InternalIP.
- Omitted unschedulable means Yes.
- Unknown readiness must remain visible alongside active pressure.
- A cleared warning should disappear on update.
- Numeric IP and version segments should sort naturally.

### Task 1 — Node fields

**Files** Modify crates/model/src/lib.rs, crates/model/src/rows.rs and crates/model/tests/rows.rs.

**Interface** Add Row.node as Option<NodeFields> with camelCase nullable ipAddress and kubeVersion strings, schedulable boolean and warnings string array. Keep readiness separate from Row.status so Terminating does not hide it.

- [x] Add node_fields tests with external then internal addresses, absent flag and unknown readiness. Assert `assert_eq!(row.status, "Unknown")`, `assert!(node.schedulable)`, `assert_eq!(node.ip_address.as_deref(), Some("10.0.0.2"))` and `assert_eq!(node.warnings, ["DiskPressure"])`. Check cordoned, missing fields, cleared pressure and non-node omission.
- [x] Run `cargo test -p kubecmdr-model node_fields` and confirm missing fields fail.
- [x] Implement `fn node_fields(object: &Resource) -> Option<NodeFields>` for v1 Nodes using first InternalIP, nodeInfo.kubeletVersion, inverse spec.unschedulable and true non-Ready conditions. Skip serialization for other kinds.
- [x] Run `cargo test -p kubecmdr-model` and expect all tests to pass.
- [x] Isolate the projection from concurrent changes on a branch based on main.

### Task 2 — Nodes table

**Files** Modify src/host.ts, src/Explorer.tsx, src/app.css and src/Explorer.test.tsx. Create src/NodeCells.tsx.

**Interface** Mirror Row.node in TypeScript. Export NodeSort keys ipAddress, kubeVersion, schedulable and conditions, plus nodeCell(row: Row, key: NodeSort) and compareNodes(a: Row, b: Row, key: NodeSort).

- [x] Add Nodes integration test asserting `expect(headers).toEqual(["Name", "IP Address", "Kube Version", "Schedulable", "Conditions", "Age"])`. Check Yes/No, —, Ready/NotReady/Unknown, pressure clearing on refresh, details and both sort directions including .2 before .10 and v1.9 before v1.10.
- [x] Run `npm test -- --run src/Explorer.test.tsx` and confirm missing columns fail.
- [x] Select the new columns only for core nodes. Use numeric locale comparison and stable name ties. Apply green Yes/Ready, amber No/warnings, red NotReady and grey Unknown badges.
- [x] Rebuild with `node scripts/build-wasm.mjs`, run `npm run typecheck` and `npm test -- --run`. Expect zero errors and passing suites.
- [x] Commit the isolated model, table, tests and documentation together.
