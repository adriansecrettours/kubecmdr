# Routes by hostname Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Show one row per hostname with expandable matchers.
**Architecture:** Project each match once per host. Group after filtering and paginate whole groups.
**Tech Stack:** React, TypeScript, Vitest
**Spec:** docs/superpowers/specs/2026-12-13-route-hostnames-design.md

## Global Constraints
Preserve the snapshot contract and literal search.

## Review Focus
Check multiple parents, same-path rules, host-specific listeners, keyboard inspection and pagination.

### Task 1 — Hostname table
- [x] In src/routeRows.test.ts and src/Routes.test.tsx assert two host rows, two matchers per host, both parent statuses on Enter, independent same-path rules, scoped listeners and 250 complete hosts per batch.
- [x] Run npm test -- --run routeRows Routes and confirm old layout fails.
- [x] Update src/routeRows.ts to remove parent expansion and implement groupRoutes(rows: RouteRow[]) returning hostname groups with rows.
- [x] Update src/Routes.tsx and src/Routes.css to render matcher buttons and inline parent details. Update README.md.
- [x] Run npm test -- --run routeRows Routes and npm run typecheck and verify success.
