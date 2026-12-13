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
