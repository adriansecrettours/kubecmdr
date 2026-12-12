import { it, expect } from "vitest";
import { fluxNode as node } from "./fixtureHost.test-support";
import { projectFlux, fluxCycle } from "./fluxGraph";

it("flux lifecycle includes unused sources, unresolved charts, and disconnected cycles once", () => {
  const tree = projectFlux({
    nodes: [
      node("unused"),
      node("source"),
      node("app", true, "Failed"),
      node("app", true, "Failed"),
      node("chart"),
      node("a"),
      node("b"),
      node("k", true),
    ],
    edges: [
      ["source", "app"],
      ["source", "app"],
      ["a", "b"],
      ["b", "a"],
    ].map(([from, to]) => ({ from, to, relation: "source" })),
    issues: [{ parent: "chart", label: "ref", reason: "unresolved" }],
  });
  expect(tree.counts.Failed).toBe(1);
  expect(tree.roots.map((n) => n.row.uid)).toEqual(["unused", "source"]);
  expect(tree.unlinked.map((n) => n.row.uid).sort()).toEqual([
    "a",
    "chart",
    "k",
  ]);
  expect(tree.childrenByUid.get("source")).toHaveLength(1);
  expect(fluxCycle("a/b/a")).toBe(true);
  expect(fluxCycle("a/ab")).toBe(false);
});
