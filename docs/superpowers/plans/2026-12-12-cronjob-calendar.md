# CronJob Calendar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Find quieter maintenance windows with a weekly heatmap and a complete list for every selected hour.

**Architecture:** Join filtered ModelResult rows to existing state objects by metadata UID. Project planned starts in a pure TypeScript module and render the result in the CronJobs explorer. No new cluster calls or commands.

**Tech Stack:** React, TypeScript, Intl, Vitest, Testing Library.

**Spec:** [Approved calendar design](../specs/2026-12-12-cronjob-calendar-design.md)

## Global Constraints

- Read-only planned starts from current schedules. Make no claims about runtime, load or safety.
- Monday through Sunday in local time. Keep cluster, namespaces and filters visible.
- Automatic 15-minute cutoff. Count every start in details. Exclude suspended jobs.
- Keep existing workspace changes intact. Stage only owned hunks. Check staged changes before any commit and preserve signing settings.

## Review Focus

- Same name in two namespaces must yield distinct jobs.
- A weekday-only fast job disappears from weekend details.
- A Sunday start at the last minute belongs to exactly one week.
- A missing object or stale feed cannot produce a reassuring empty window.
- Repeated hours need independent selections, including offset labels.

---

### Task 1: Project a week

**Files:** Create src/cronWeek.ts and src/cronWeek.test.ts.

**Interfaces:** Consume ModelResult from src/host.ts. Export `projectWeek(model: ModelResult, monday: string, zone: string): Week` with ISO date input. Export the following types.

```ts
type Job = { uid: string; name: string; namespace: string }
type Frequent = Job & { cadence: number; count: number }
type Hour = { start: number; label: string; starts: (Job & { at: number })[]; frequent: Frequent[] }
type Week = { days: { date: string; hours: Hour[] }[]; frequent: Frequent[]; warnings: string[]; incomplete: boolean }
```

- [ ] Write table tests using a fixture helper `week(expressions: string[], monday = "2026-12-14", zone = "UTC")` that builds matching rows and objects, with explicit UTC job zones. Assert the following.

```ts
test("groups every minute and every five minutes", () => {
  const hour = week(["* * * * *", "*/5 * * * *"]).days[0].hours[0]
  expect(hour.starts).toHaveLength(0)
  expect(hour.frequent.map(j => j.count).sort((a,b) => a-b)).toEqual([12,60])
})
test("restricted quarter hours", () => {
  const w = week(["*/15 9 * * MON-FRI"])
  expect(w.days[0].hours[9].frequent[0].count).toBe(4)
  expect(w.days[6].hours[9].frequent).toEqual([])
})
test("end of week and irregular starts", () => {
  const h = week(["59 23 * * SUN","1,4,43 23 * * SUN","*/20 23 * * SUN"]).days[6].hours[23]
  expect(h.starts.map(s => new Date(s.at).getUTCMinutes())).toEqual([0,1,4,20,40,43,59])
})
test("Amsterdam clock changes", () => {
  expect(week(["@hourly"],"2026-03-23","Europe/Amsterdam").days[6].hours).toHaveLength(23)
  const fall = week(["@hourly"],"2026-10-19","Europe/Amsterdam").days[6].hours
  expect(fall).toHaveLength(25)
  expect(fall[2].label).not.toEqual(fall[3].label)
})
```

- [ ] Add fixture variants asserting two same-name UIDs survive, suspended contributes zero, missing spec/object and invalid zone set incomplete, and absent zone warns about UTC. Assert Tokyo 09:00 Monday lands at UTC Monday 00:00.
- [ ] Run `npm test -- --run src/cronWeek.test.ts` and confirm missing module failure.
- [ ] Implement projectWeek in src/cronWeek.ts. Index raw objects by UID. Compile five fields into sets (lists, ranges, steps, names, wildcards including ?, standard calendar aliases). Apply cron day-of-month/day-of-week wildcard and OR rules. Reject unsupported or invalid schedules explicitly. Classify equally spaced minute sets repeating across the hour with period ≤15 as frequent. Keep ambiguous sets individual.
- [ ] Iterate actual epoch minutes for the local week, grouping by local date, hour and offset. Cache Intl formatters and minute mappings per zone, reuse identical schedule projections. Store epoch milliseconds, aggregate frequent counts by UID and keep chronological order. Name affected jobs in warnings.
- [ ] Repeat the targeted command and expect all cases to pass.
- [ ] Commit only the projection module and tests with message `Project CronJob schedules into local weeks`.

### Task 2: Interactive calendar

**Files:** Create src/CronCalendar.tsx, src/CronCalendar.css and src/CronCalendar.test.tsx.

**Interfaces:** Consume Task 1 exports. Export `CronCalendar({model, stale}: {model: ModelResult; stale: boolean}): ReactElement`.

- [ ] Render the frequent-only fixture with a fixed clock. Select Monday midnight by button and assert the panel contents.

```tsx
expect(screen.getByText("No additional starts")).toBeVisible()
await user.click(screen.getByRole("button", {name: /Mon.*00:00/}))
const panel = within(screen.getByRole("complementary", {name: /Scheduled jobs/}))
expect(panel.getByText("72 starts across 2 CronJobs")).toBeVisible()
expect(panel.getByText("60×")).toBeVisible()
expect(panel.getByText("12×")).toBeVisible()
```

- [ ] Assert mixed hours show sorted times, names, namespaces and cadence. Assert Enter selects another hour, Escape restores focus, and navigation clears selection. Check previous, next and current week dates. Verify both repeated hours open distinct labels and skipped hours are disabled. Assert stale or incomplete grids lack green styling and show a warning. Empty scope shows an empty state.
- [ ] Run `npm test -- --run src/CronCalendar.test.tsx` and expect missing component failure.
- [ ] Implement CronCalendar using local Monday date arithmetic, Intl display zone and memoized projection. Keep selection by epoch start and derive contents from latest data. Render seven day columns with accessible hour buttons, green zero and progressively darker blues for 1, 2 and 3+ individual starts. Summarize frequent names and cadence above. Show warnings and planned-start limitation.
- [ ] Implement the adjacent labeled aside with Close, selected date, time range, zone, distinct UIDs and combined totals. List individual starts and grouped frequent counts separately. Stack below on narrow windows with visible focus.
- [ ] Repeat targeted test command and expect all tests to pass.
- [ ] Commit only these three files with message `Show weekly heatmap and complete hourly job lists`.

### Task 3: Explorer integration

**Files:** Modify src/Explorer.tsx and src/Explorer.test.tsx. Extend src/fixtureHost.test-support.ts with opt-in CronJob discovery and matching model snapshots.

**Interfaces:** Use existing Table kind, view, query and useRows result/status/error with Task 2 props.

- [ ] Test the default list and toggle after selecting batch CronJobs. Assert `expect(screen.queryByRole("button", {name:"Calendar"})).toBeNull()` on Pods. Verify search, status and namespace changes remove excluded names from details and summary. Replace a snapshot and assert the selected hour reflects updated counts. Simulate disconnect and assert the stale warning.
- [ ] Run `npm test -- --run src/Explorer.test.tsx` and confirm the missing Calendar control fails.
- [ ] Gate List / Calendar on `key(kind) === "cronjobs.batch"`. Keep toolbar, scope and status outside the switch. Clear list selection on entering Calendar, reset on resource change, and remount calendar on view generation changes. Wait for a result. Mark errors, stale or disconnected data visibly and preserve manual-refresh notices.
- [ ] Repeat the Explorer tests and expect success.
- [ ] Run `npm run typecheck && npm test -- --run` and expect exit zero. Check desktop and narrow layouts with fixture data, including keyboard access to a green cell and both frequent jobs.
- [ ] Commit only the integration hunks with message `Offer calendar in the filtered CronJobs explorer`.
