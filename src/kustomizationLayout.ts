import type { ElkNode, ElkPoint } from "elkjs/lib/elk-api";
import type { FluxGraphSnapshot, GraphEdge } from "./host";

export const card = { width: 246, height: 118 };
export const relationLabel = {
  owner: "owns",
  reads: "reads",
  selects: "selects",
  routesTo: "routes to",
};

export function edgeLabel(edge: GraphEdge) {
  return [relationLabel[edge.relation], edge.subset].filter(Boolean).join(" ");
}

export function edgeId({ from, to, relation }: GraphEdge) {
  return JSON.stringify([from, to, relation]);
}

export function topologyKey(
  snapshot: FluxGraphSnapshot,
  containers?: ReadonlyMap<string, string>,
) {
  return JSON.stringify([
    snapshot.root.row.uid,
    [...(containers ?? [])].sort(),
    snapshot.nodes
      .map(({ node, scope }) =>
        JSON.stringify([node.row.uid, scope, containers?.get(node.row.uid)]),
      )
      .sort(),
    snapshot.edges.map((edge) => edgeId(edge) + edgeLabel(edge)).sort(),
  ]);
}

export type Route = { path: string; label: ElkPoint };
export class GraphLayout extends Map<string, ElkPoint> {
  group?: ElkPoint & { width: number; height: number };
  boxes = new Map<string, ElkPoint & { width: number; height: number }>();
  routes = new Map<string, Route>();
}

function graphInput(
  snapshot: FluxGraphSnapshot,
  containers?: ReadonlyMap<string, string>,
): ElkNode {
  const applied: ElkNode[] = [];
  const children: ElkNode[] = [];
  const boxes = new Map<string, ElkNode[]>();
  function box(id: string): ElkNode[] {
    const existing = boxes.get(id);
    if (existing) return existing;
    const list: ElkNode[] = [];
    boxes.set(id, list);
    const parent = containers?.get(id);
    const siblings = parent ? box(parent) : children;
    siblings.push({
      id,
      children: list,
      layoutOptions: { "elk.padding": "[top=64,left=18,bottom=18,right=18]" },
    });
    return list;
  }
  for (const { node, scope } of snapshot.nodes) {
    const id = containers?.get(node.row.uid);
    const list = id ? box(id) : scope === "applied" ? applied : children;
    list.push({
      id: node.row.uid,
      ...card,
    });
  }
  if (applied.length)
    children.unshift({
      id: ":applied",
      children: applied,
      layoutOptions: { "elk.padding": "[top=46,left=18,bottom=18,right=18]" },
    });
  return {
    id: ":root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.spacing.nodeNode": "26",
      "elk.layered.spacing.nodeNodeBetweenLayers": "28",
      "elk.layered.spacing.edgeEdgeBetweenLayers": "16",
    },
    children,
    edges: snapshot.edges.map((edge) => ({
      id: edgeId(edge),
      sources: [edge.from],
      targets: [edge.to],
      labels: [
        {
          text: edgeLabel(edge),
          width: Math.max(68, edgeLabel(edge).length * 8),
          height: 21,
        },
      ],
    })),
  };
}

// ELK returns positions relative to each object's containing graph.
// React Flow uses one coordinate system for all paths and cards.
function flatten(graph: ElkNode) {
  const result = new GraphLayout();
  function visit(parent: ElkNode, offsetX: number, offsetY: number) {
    for (const child of parent.children ?? []) {
      const { id, width = 0, height = 0 } = child;
      const x = offsetX + (child.x ?? 0),
        y = offsetY + (child.y ?? 0);
      if (child.children?.length) {
        const bounds = { x, y, width, height };
        if (id === ":applied") result.group = bounds;
        else result.boxes.set(id, bounds);
        visit(child, x, y);
      } else result.set(id, { x, y });
    }
  }
  visit(graph, 0, 0);
  for (const edge of graph.edges ?? []) {
    const { x, y } =
      edge.container === ":applied"
        ? result.group!
        : (result.boxes.get(edge.container ?? "") ?? { x: 0, y: 0 });
    const { startPoint, endPoint, bendPoints = [] } = edge.sections![0];
    const label = edge.labels![0];
    const path =
      "M" +
      [startPoint, ...bendPoints, endPoint]
        .map((p) => [x + p.x, y + p.y].join(","))
        .join(" L");
    result.routes.set(edge.id, {
      path,
      label: {
        x: x + label.x! + label.width! / 2,
        y: y + label.y! + label.height! / 2,
      },
    });
  }
  return result;
}

export async function layoutGraph(
  snapshot: FluxGraphSnapshot,
  signal: AbortSignal,
  containers?: ReadonlyMap<string, string>,
): Promise<GraphLayout> {
  signal.throwIfAborted();
  const worker = new Worker(
    new URL("./kustomizationLayout.worker.ts", import.meta.url),
    { type: "module" },
  );
  let abort: () => void;
  try {
    const graph = await new Promise<ElkNode>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      const fail = () => reject(new Error("Could not lay out the graph"));
      worker.onerror = worker.onmessageerror = fail;
      worker.onmessage = ({ data }: MessageEvent<ElkNode | null>) =>
        data ? resolve(data) : fail();
      worker.postMessage(graphInput(snapshot, containers));
    });
    return flatten(graph);
  } finally {
    signal.removeEventListener("abort", abort!);
    worker.terminate();
  }
}
