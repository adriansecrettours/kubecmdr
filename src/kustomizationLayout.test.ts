import { afterEach, expect, test, vi } from "vitest";
import ELK, { type ElkNode } from "elkjs/lib/elk.bundled.js";
import { graphSnapshot } from "./fixtureHost.test-support";
import { card, edgeId, layoutGraph, topologyKey } from "./kustomizationLayout";

afterEach(() => vi.unstubAllGlobals());

test("layout_and_filter keys ignore health and order but distinguish scopes and directed links", () => {
  const snapshot = structuredClone(graphSnapshot);
  snapshot.nodes.reverse();
  snapshot.edges.reverse();
  snapshot.nodes[1].node.row.status = "Ready";
  const key = topologyKey(graphSnapshot);
  expect(topologyKey(snapshot)).toBe(key);
  snapshot.nodes[0].scope = "applied";
  expect(topologyKey(snapshot)).not.toBe(key);
  snapshot.nodes[0].scope = "external";
  const edge = snapshot.edges[0];
  [edge.from, edge.to] = [edge.to, edge.from];
  expect(topologyKey(snapshot)).not.toBe(key);
});

test("layout_and_filter sends only geometry and topology and places isolated and linked UIDs with ELK", async () => {
  let payload!: ElkNode;
  const terminate = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      terminate = terminate;
      onmessage!: (event: { data: ElkNode }) => void;
      postMessage(input: ElkNode) {
        payload = input;
        void new ELK().layout(input).then((data) => this.onmessage({ data }));
      }
    },
  );
  const snapshot = structuredClone(graphSnapshot);
  const isolated = structuredClone(snapshot.nodes[0]);
  isolated.node.row.uid = "isolated";
  isolated.node.row.name = "private-name";
  snapshot.nodes.push(isolated);
  const positions = await layoutGraph(snapshot, new AbortController().signal);
  expect(JSON.stringify(payload)).not.toMatch(
    /CrashLoopBackOff|private-name|default/,
  );
  expect(positions.size).toBe(8);
  expect(
    new Set([...positions.values()].map(({ x, y }) => [x, y].join())).size,
  ).toBe(8);
  expect(positions.get("isolated")).toBeDefined();
  for (const { from, to } of snapshot.edges)
    expect(positions.get(from)!.x).toBeLessThan(positions.get(to)!.x);
  // Both ends are inside the applied group. ELK returns local path coordinates.
  const source = positions.get("checkout-ingress")!;
  const target = positions.get("checkout-service")!;
  const route = positions.routes.get(edgeId(snapshot.edges[0]))!;
  expect(
    route.path.startsWith(
      `M${source.x + card.width},${source.y + card.height / 2} L`,
    ),
  ).toBe(true);
  expect(
    route.path.endsWith(`L${target.x},${target.y + card.height / 2}`),
  ).toBe(true);
  expect(terminate).toHaveBeenCalledOnce();
});

test("layout_and_filter cancels an obsolete worker even without a reply", async () => {
  const terminate = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      terminate = terminate;
      postMessage() {}
    },
  );
  const controller = new AbortController();
  const pending = layoutGraph(graphSnapshot, controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(terminate).toHaveBeenCalledOnce();
});

test("nested Pod cards and routes use the release box's absolute coordinates", async () => {
  vi.stubGlobal(
    "Worker",
    class {
      terminate() {}
      onmessage!: (event: { data: ElkNode }) => void;
      postMessage(input: ElkNode) {
        void new ELK().layout(input).then((data) => this.onmessage({ data }));
      }
    },
  );
  const release = ":release/store",
    pods = ":group/pods";
  const containers = new Map([[pods, release]]);
  for (const { node, scope } of graphSnapshot.nodes) {
    if (scope !== "external")
      containers.set(node.row.uid, node.resource === "Pod" ? pods : release);
  }
  const layout = await layoutGraph(
    graphSnapshot,
    new AbortController().signal,
    containers,
  );
  const outer = layout.boxes.get(release)!;
  const inner = layout.boxes.get(pods)!;
  expect(inner.x).toBeGreaterThan(outer.x);
  expect(inner.y).toBeGreaterThan(outer.y);
  expect(inner.y + inner.height).toBeLessThan(outer.y + outer.height);
  for (const entry of graphSnapshot.nodes.slice(4, 6)) {
    const point = layout.get(entry.node.row.uid)!;
    expect(point.x).toBeGreaterThan(inner.x);
    expect(point.y).toBeGreaterThan(inner.y);
    expect(point.x + card.width).toBeLessThan(inner.x + inner.width);
    expect(point.y + card.height).toBeLessThan(inner.y + inner.height);
  }
  const edge = graphSnapshot.edges[3];
  const dest = layout.get(edge.to)!;
  const path = layout.routes.get(edgeId(edge))!.path;
  expect(path).toContain("L" + dest.x + ",");
});
