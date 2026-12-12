import { it, expect } from "vitest";
import { routeRows, filterRoutes, groupRoutes } from "./routeRows";
import { routeFixture } from "./routeFixture.test-support";
it("routes expansion", () => {
  const fixture = routeFixture();
  const rows = routeRows(fixture);
  expect(rows).toHaveLength(8);
  expect(new Set(rows.map((r) => r.id)).size).toBe(8);
  const groups = groupRoutes(rows);
  expect(groups).toHaveLength(2);
  expect(
    groups
      .flatMap((g) => g.hosts.flatMap((h) => h.rows.map((r) => r.id)))
      .sort(),
  ).toEqual(rows.map((r) => r.id).sort());
  const rule = fixture.sources[0].rules[0];
  rule.matches = Array(16001).fill(rule.matches[0]);
  expect(routeRows(fixture)).toHaveLength(64000);
});
it("routes literal search", () => {
  const rows = routeRows(routeFixture());
  for (const q of [
    "CANARY",
    "orders",
    "shop",
    "HTTPRoute",
    "public",
    "example.com",
  ])
    expect(filterRoutes(rows, q)).toHaveLength(8);
  expect(filterRoutes(rows, "[.*")).toHaveLength(4);
  expect(filterRoutes(rows, "edge-1")).toHaveLength(4);
  expect(filterRoutes(rows, ".*$")).toHaveLength(0);
});
