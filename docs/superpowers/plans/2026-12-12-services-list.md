# Compact Services list Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Compare Service types, addresses and ports directly in the Services list.

**Architecture:** Project display strings from the existing watch into an optional Service record in the shared Rust row. Render three display-only cells in the React explorer and reuse Status sorting.

**Tech Stack:** Rust, serde, React, TypeScript, Vitest.

**Spec:** [Compact Services list](../specs/2026-12-12-services-list-design.md)

## Global Constraints

No extra requests or permissions. Preserve search, sorting controls, selection, other resource tables and the details layout.

## Review Focus

- Empty clusterIPs falls back to clusterIP.
- Empty ingress entries leave a load balancer pending.
- Repeated addresses appear once even across sources.
- Missing protocol defaults to TCP alongside UDP.
- A custom resource named Service keeps the generic layout.

---

### Task 1: Project network values

**Files:** Create `crates/model/src/service.rs`. Modify `crates/model/src/{lib,rows}.rs` and `crates/model/tests/rows.rs`.

**Interfaces:** `service_fields(object: &Resource) -> Option<ServiceFields>` populates `Row.service` with camelCase string fields `clusterIp`, `externalIp`, `ports`. Omit absent records.

- [x] Update the existing pending Service expectation to LoadBalancer. Add `service_network_rows` with serialized assertions for the three spec rows, Status sort order, dual stack, empty list fallback to None, ExternalName DNS and missing values. Check `assert_eq!(service["ports"], "80, 443/TCP, 53/UDP")` with omitted TCP protocol.
- [x] Add `service_ingress_updates` with configured IP and empty ingress object then duplicate IP and hostname. Assert `"192.0.2.1, Pending"` becomes `"192.0.2.1, lb.example.org"` with unchanged Status. Retain Ingress health tests.
- [x] Run `cargo test -p kubecmdr-model --test rows` and confirm missing fields and incorrect Status.
- [x] Implement the interface for core Services only, preserving first-seen address and protocol order. Remove only the LoadBalancer Service health override. Keep the Ingress branch.
- [x] Run `cargo test -p kubecmdr-model` and expect all tests to pass.
- [x] Isolate the model and test changes for Services in a clean checkout.

### Task 2: Display the compact columns

**Files:** Modify `src/host.ts`, `src/Explorer.tsx` and `src/Explorer.test.tsx`.

**Interfaces:** Consume Task 1 as `Row.service?: { clusterIp: string; externalIp: string; ports: string }` using the existing explorer row stream.

- [x] Add `Services shows network columns` asserting `expect(headers).toEqual(["Name", "Namespace", "Status", "Cluster IP", "External IP", "Ports", "Age"])`. Check the spec NodePort row, em dash fallback, live Pending replacement and Status sort click. Assert a non-core Service has no Cluster IP header.
- [x] Run `npm test -- --run src/Explorer.test.tsx` and confirm the missing headers.
- [x] Insert display-only headers and cells between Status and Age only for resource key `services`. Reuse existing row selection and ensure long addresses remain readable.
- [x] Run `npm run typecheck` and `npm test -- --run src/Explorer.test.tsx`. Expect zero errors and passing tests.
- [x] Commit the Services model, UI, tests and documentation together. Check the diff against the spec and confirm unrelated edits remain intact.
