import type { FluxNode, FluxSnapshot, FluxView, ObjectRef } from "./host";

export function fluxObject(node: FluxNode, view: FluxView): ObjectRef {
  const { uid, name, namespace } = node.row;
  return {
    uid,
    name,
    namespace,
    view: { ...view, resource: node.resource, namespace },
  };
}

// Paths consist of Kubernetes UIDs separated by "/", starting at the root.
export function fluxCycle(path: string) {
  const ids = path.split("/");
  return new Set(ids).size !== ids.length;
}

export type FluxProjection = {
  roots: FluxNode[];
  unlinked: FluxNode[];
  nodesByUid: Map<string, FluxNode>;
  childrenByUid: Map<string, FluxNode[]>;
  counts: Record<string, number>;
};

export function projectFlux(
  snapshot: FluxSnapshot,
  branches: Iterable<FluxSnapshot> = [],
): FluxProjection {
  const nodesByUid = new Map(snapshot.nodes.map((n) => [n.row.uid, n]));
  const counts: Record<string, number> = {
    Ready: 0,
    Failed: 0,
    Suspended: 0,
    Unknown: 0,
    Reconciling: 0,
  };
  const childrenByUid = new Map<string, FluxNode[]>();
  const targets = new Map<string, Set<string>>();
  const incoming = new Set<string>();
  function connect(data: FluxSnapshot) {
    for (const { from, to } of data.edges) {
      const node = nodesByUid.get(to);
      if (!node || !nodesByUid.has(from)) continue;
      const seen = targets.get(from) ?? new Set<string>();
      if (seen.has(to)) continue;
      seen.add(to);
      targets.set(from, seen);
      incoming.add(to);
      const list = childrenByUid.get(from) ?? [];
      list.push(node);
      childrenByUid.set(from, list);
    }
  }
  connect(snapshot);
  const unresolved = new Set(
    snapshot.issues
      .filter((i) => i.reason === "unresolved")
      .map((i) => i.parent),
  );
  const roots: FluxNode[] = [];
  const unlinked: FluxNode[] = [];
  const visited = new Set<string>();
  function include(node: FluxNode, group: FluxNode[]) {
    group.push(node);
    const stack = [node];
    while (stack.length) {
      const uid = stack.pop()!.row.uid;
      if (visited.has(uid)) continue;
      visited.add(uid);
      for (const child of childrenByUid.get(uid) ?? []) stack.push(child);
    }
  }
  for (const node of nodesByUid.values()) {
    const { uid, status } = node.row;
    counts[status] = (counts[status] ?? 0) + 1;
    if (incoming.has(uid)) continue;
    // Only Kustomizations and HelmReleases are expandable in a summary.
    include(node, node.expandable || unresolved.has(uid) ? unlinked : roots);
  }
  // Disconnected cycles have no node of in-degree zero.
  for (const node of nodesByUid.values())
    if (!visited.has(node.row.uid)) include(node, unlinked);
  // Inventory cannot change summary topology, health or counts.
  const snapshots = [...branches];
  for (const data of snapshots) {
    for (const node of data.nodes)
      if (!nodesByUid.has(node.row.uid)) nodesByUid.set(node.row.uid, node);
  }
  for (const data of snapshots) connect(data);
  return { roots, unlinked, counts, nodesByUid, childrenByUid };
}
