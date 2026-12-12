import { test, expect } from "vitest";
import { projectWeek } from "./cronWeek";
import type { ModelResult } from "./host";
function model(expressions: string[]): ModelResult {
  const rows = expressions.map((_, i) => ({
    uid: String(i),
    name: "backup",
    namespace: "ns" + i,
    createdAt: null,
    ageSeconds: null,
    ready: null,
    restarts: null,
    status: "Scheduled",
  }));
  return {
    rows,
    state: {
      generation: 1,
      resourceVersion: "1",
      objects: Object.fromEntries(
        rows.map((metadata, i) => [
          "key" + i,
          { metadata, spec: { schedule: expressions[i], timeZone: "UTC" } },
        ]),
      ),
    },
  };
}
function week(expressions: string[], monday = "2026-12-14", zone = "UTC") {
  return projectWeek(model(expressions), monday, zone);
}
test("groups every minute and every five minutes", () => {
  const hour = week(["* * * * *", "*/5 * * * *"]).days[0].hours[0];
  expect(hour.starts).toHaveLength(0);
  expect(hour.frequent.map((j) => j.count).sort((a, b) => a - b)).toEqual([
    12, 60,
  ]);
});
test("restricted quarter hours", () => {
  const w = week(["*/15 9 * * MON-FRI"]);
  expect(w.days[0].hours[9].frequent[0].count).toBe(4);
  expect(w.days[6].hours[9].frequent).toEqual([]);
});
test("end of week and irregular starts", () => {
  const h = week(["59 23 * * SUN", "1,4,43 23 * * SUN", "*/20 23 * * SUN"])
    .days[6].hours[23];
  expect(h.starts.map((s) => new Date(s.at).getUTCMinutes())).toEqual([
    0, 1, 4, 20, 40, 43, 59,
  ]);
});
test("Amsterdam clock changes", () => {
  expect(
    week(["@hourly"], "2026-03-23", "Europe/Amsterdam").days[6].hours,
  ).toHaveLength(23);
  const fall = week(["@hourly"], "2026-10-19", "Europe/Amsterdam").days[6]
    .hours;
  expect(fall).toHaveLength(25);
  expect(fall[2].label).not.toEqual(fall[3].label);
});

test("matches by UID, respects zones and suspension, flags missing data", () => {
  const m = model([
    "@hourly",
    "0 9 * * *",
    "* * * * *",
    "@daily",
    "@daily",
    "@daily",
  ]);
  const o = m.state.objects;
  o.key0.spec = { schedule: "@hourly" };
  o.key1.spec = { schedule: "0 9 * * *", timeZone: "Asia/Tokyo" };
  o.key2.spec = { schedule: "* * * * *", suspend: true };
  o.key3.spec = { schedule: "@daily", timeZone: "bad/zone" };
  delete o.key4.spec;
  delete o.key5;
  const w = projectWeek(m, "2026-12-14", "UTC");
  expect(w.incomplete).toBe(true);
  expect(w.warnings.join(" ")).toMatch(/UTC/);
  expect(w.warnings).toHaveLength(4);
  expect(w.days[0].hours[0].starts.map((j) => j.namespace)).toEqual([
    "ns0",
    "ns1",
  ]);
  expect(w.frequent).toEqual([]);
});
test("invalid input cannot yield quiet hours", () =>
  expect(week(["*/0 * * * *", "bad", "0 24 * * *"]).warnings).toHaveLength(3));
test("restricted day fields use OR", () =>
  expect(
    week(["0 0 15 DEC MON"]).days.map((d) => d.hours[0].starts.length),
  ).toEqual([1, 1, 0, 0, 0, 0, 0]));
