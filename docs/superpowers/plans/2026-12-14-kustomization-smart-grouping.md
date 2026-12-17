# Kustomization Smart Grouping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce repeated graph cards while keeping every resource inspectable.

**Architecture:** Rust supplies explicit scale evidence. A frontend projection merges cards and edges before ELK layout while search and Details retain the original snapshot.

**Tech Stack:** Rust, serde, React, TypeScript, React Flow, ELK, Vitest.

**Spec:** docs/superpowers/specs/2026-12-14-kustomization-smart-grouping-design.md

## Global Constraints

Read-only Kustomization graph only. Keep partial warnings and individual identity. Group at least two descendants per direct owner UID and namespace.

## Review Focus

- Missing or nonzero replica counts keep revisions separate.
- A visible Pod prevents grouping its owner.
- Directly applied objects and distinct owners remain separate.
- Subset links retain exact counts.
- Refresh preserves expansion and selected objects.

---

### Task 1: Scale evidence

Modify crates/cluster/src/flux/graph.rs, crates/cluster/src/flux/graph/resolve.rs, crates/core/src/protocol.rs and src/host.ts.

- [x] Test explicit zero desired and current counts in graph.rs. Assert missing, nonzero and wrong kind yield false.
- [x] Run cargo test -p kubecmdr-cluster scaled_down and observe missing field.
- [x] Carry scaled_down: bool from GraphObject to GraphNode with default false, scaledDown?: boolean in TypeScript.
- [x] Rerun the test for passing results.

### Task 2: Projection

Create src/graphGroups.ts and src/graphGroups.test.ts.

- [x] Assert two siblings collapse, applied and separate owners stay, owned Pods veto scale grouping, and a single reference yields 1/2.
- [x] Run npx vitest run src/graphGroups.test.ts and verify missing module.
- [x] Implement groupGraph(snapshot: FluxGraphSnapshot, expanded: Set<string>, selected?: string) returning visible snapshot, groups and member index. Use owner and kind keys, deduplicate directed links by relation.
- [x] Rerun tests and check expansion restores original links.

### Task 3: Interaction

Modify src/GraphCanvas.tsx, src/GraphCanvas.css, src/KustomizationGraph.tsx, src/kustomizationLayout.ts and both graph component tests.

- [x] Assert mixed health, keyboard toggling, search reveal, selection and refresh using the two checkout Pods.
- [x] Run npx vitest run src/GraphCanvas.test.tsx src/KustomizationGraph.test.tsx and confirm missing disclosure.
- [x] Pass selectedUid?: string to GraphCanvas, project before layout, center matches after layout, display subset labels and restore focus.
- [x] Run graph tests, TypeScript checks and full frontend tests. Review diff and preserve unrelated workspace edits.
