import { test, expect } from "vitest";
import { graphSnapshot as graph } from "./fixtureHost.test-support";
import { groupGraph } from "./graphGroups";

test("groups sibling Pods, preserves subset counts and restores links", () => {
  const view = groupGraph(graph, new Set());
  expect(view.snapshot.nodes).toHaveLength(6);
  expect(view.snapshot.edges).toHaveLength(5);
  expect(view.snapshot.edges.find((e) => e.relation === "reads")?.subset).toBe(
    "1/2",
  );
  const uid = graph.nodes[4].node.row.uid;
  const key = view.members.get(uid)!.id;
  expect(groupGraph(graph, new Set([key])).snapshot).toEqual(graph);
  expect(groupGraph(graph, new Set(), uid).snapshot).toEqual(graph);
});
test("keeps applied, separate owners and namespaces visible", () => {
  for (const mode of ["applied", "owner", "namespace"]) {
    const data = structuredClone(graph);
    if (mode === "applied") data.nodes[4].scope = "applied";
    if (mode === "owner") data.edges[2].from = data.nodes[2].node.row.uid;
    if (mode === "namespace") data.nodes[4].node.row.namespace = "other";
    expect(groupGraph(data, new Set()).snapshot).toEqual(data);
  }
});
test("groups confirmed scaled-down revisions only when no Pods are attached", () => {
  const data = structuredClone(graph);
  data.nodes[3].scaledDown = true;
  for (const uid of ["old1", "old2", "unknown"]) {
    const copy = structuredClone(data.nodes[3]);
    copy.node.row.uid = uid;
    copy.scaledDown = uid !== "unknown";
    data.nodes.push(copy);
    data.edges.push({ ...data.edges[1], to: uid });
  }
  const view = groupGraph(data, new Set());
  expect(view.members.get("old1")!.items.map((i) => i.node.row.uid)).toEqual([
    "old1",
    "old2",
  ]);
  expect(view.members.has(data.nodes[3].node.row.uid)).toBe(false);
  expect(view.members.has("unknown")).toBe(false);
  data.nodes[7].scaledDown = false;
  expect(groupGraph(data, new Set()).members.has("old2")).toBe(false);
});
