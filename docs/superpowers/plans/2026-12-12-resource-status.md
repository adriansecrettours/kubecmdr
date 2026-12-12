# Resource Status Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the latest condition with semantic coloring and omit empty Status columns.

**Architecture:** Rust projects optional list-only data for generic resources and sorts by the displayed label. Explorer renders that data while existing detail and specialized views keep using row.status.

**Tech Stack:** Rust, chrono, serde, TypeScript, React, Vitest.

**Spec:** [Resource list status](../specs/2026-12-12-resource-status-design.md)

## Global Constraints

Keep deletion handling, custom columns and existing kind-specific summaries. Use the same projection across hosts. Isolate changes from concurrent workspace edits.

## Review Focus

- Offset timestamps compare by instant.
- Equal or invalid dates preserve API order.
- Blank condition types cannot mask a phase.
- A terminating resource cannot show a stale condition.
- Unknown condition values stay neutral even for Failed.

---

### Task 1: Project and sort list status

**Files:** Modify crates/model/src/rows.rs and test in crates/model/tests/rows.rs.

**Interface:** Add optional serialized listStatus with label (string) and optional conditionStatus (string, empty for missing condition value). Absent listStatus uses existing status.

- [x] Add generic_list_status tests using resource_row. Assert `assert_eq!(json!(row)["listStatus"]["label"], "Ready")` for Ready at 10:00Z versus Failed at 11:00+02:00, tied and invalid timestamps with Ready first, and valid Ready after undated Failed. Check blank types fall through to phase, absent phase gives an empty label, explicit Unknown survives, deletion retains Terminating and Sort::Status orders displayed labels.
- [x] Run `cargo test -p kubecmdr-model generic_list_status` and confirm missing projection fails.
- [x] Implement generic_list_status(status: &Resource) -> ListStatus for the generic health branch only. Reverse iteration before max_by_key with parse_timestamp preserves first ties. Clear the override on deletion. Sort by override label when present.
- [x] Run `cargo test -p kubecmdr-model` and confirm all pass.
- [x] Review and commit only isolated model changes if separable from ongoing edits.

### Task 2: Render the table

**Files:** Modify src/host.ts and src/Explorer.tsx. Test in src/Explorer.test.tsx.

**Interface:** Row gains `listStatus?: { label: string, conditionStatus?: string }`. Use the same label for column visibility and rendering.

- [x] Add a resource status test with fixtureHost. Assert `expect(screen.queryByRole("columnheader", { name: /Status/i })).toBeNull()` for empty labels, then verify live mixed rows show an em dash and filtering removes the column. Check Ready and custom True/False use good/bad, Degraded, Failed and Stalled reverse them, and Failed with Unknown, missing or invalid values has neither class. Verify accessible text and title include type and value.
- [x] Run `npx vitest run src/Explorer.test.tsx -t 'resource status'` and confirm the unconditional column fails.
- [x] Update cell and column selection using current results. Preserve existing phase colors and specialized columns. Use neutral styling for unrecognized values and display missing values as Unknown in the tooltip.
- [x] Run `npx vitest run src/Explorer.test.tsx` and `npx tsc --noEmit`. Confirm tests and type checking pass.
- [x] Review and commit only isolated UI changes if separable from ongoing edits.
