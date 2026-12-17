import { useEffect, useMemo, useRef, useState } from "react";
import type { FluxNode, Host, GraphNode } from "./host";
import { fluxObject } from "./fluxGraph";
import { graphSession, type GraphState } from "./useKustomizationGraph";
import type { ResourceGroup } from "./graphGroups";

export type ReleaseBox = ResourceGroup & { release: FluxNode };

export function useReleaseGraphs(
  host: Host,
  connection: string,
  parent: GraphState,
) {
  const [states, setStates] = useState(new Map<string, GraphState>());
  const subscriptions = useRef(new Map<string, () => void>());
  useEffect(
    () => () => {
      for (const stop of subscriptions.current.values()) stop();
      subscriptions.current.clear();
    },
    [],
  );
  function close(uid: string) {
    subscriptions.current.get(uid)?.();
    subscriptions.current.delete(uid);
    setStates((prev) => {
      const next = new Map(prev);
      next.delete(uid);
      return next;
    });
  }
  function toggleRelease(node: FluxNode) {
    const uid = node.row.uid;
    if (subscriptions.current.has(uid)) {
      close(uid);
      return;
    }
    const store = graphSession(
      host,
      fluxObject(node, { connection, generation: parent.generation }),
    );
    const stop = store.subscribe(() => {
      const state = store.get();
      setStates((prev) => new Map(prev).set(uid, state));
    });
    subscriptions.current.set(uid, stop);
  }
  const source = parent.snapshot;
  useEffect(() => {
    const live = new Set(source?.nodes.map((n) => n.node.row.uid));
    for (const uid of subscriptions.current.keys())
      if (!live.has(uid)) close(uid);
  }, [source]);
  function refresh() {
    parent.refresh();
    for (const state of states.values()) state.refresh();
  }
  const merged = useMemo(() => {
    const pending = new Set<string>();
    const releases = new Map<string, ReleaseBox>();
    if (!source || !states.size) return { snapshot: source, releases, pending };
    const nodes = new Map(
      source.nodes.map((entry) => [entry.node.row.uid, entry]),
    );
    const snapshot = {
      ...source,
      edges: [...source.edges],
      issues: [...source.issues],
    };
    const managed = new Set(
      source.nodes
        .filter((n) => n.scope !== "external")
        .map((n) => n.node.row.uid),
    );
    for (const { node: release } of source.nodes) {
      const uid = release.row.uid;
      const state = states.get(uid);
      if (!state) continue;
      const data = state.snapshot;
      if (!data && state.loading) {
        pending.add(uid);
        continue;
      }
      const items: GraphNode[] = [];
      const label =
        "HelmRelease " + release.row.namespace + "/" + release.row.name;
      const summary = state.removed
        ? "Removed or replaced"
        : state.stale
          ? "Stale"
          : !data
            ? "Unavailable"
            : data.truncated || data.issues.length
              ? "Partial"
              : !data.nodes.length
                ? "Empty inventory"
                : "";
      releases.set(uid, {
        id: ":release/" + uid,
        label,
        summary,
        release,
        items,
        expanded: true,
      });
      if (state.error || state.removed)
        snapshot.issues.push({
          parent: uid,
          label: "Release",
          reason: state.removed ? "Removed or replaced" : state.error!,
        });
      if (!data) continue;
      snapshot.truncated ||= data.truncated;
      snapshot.issues.push(
        ...data.issues.map((issue) => ({
          ...issue,
          parent: issue.parent ?? uid,
        })),
      );
      for (const entry of data.nodes) {
        const id = entry.node.row.uid;
        if (id === source.root.row.uid || managed.has(id)) continue;
        if (entry.scope !== "external") {
          managed.add(id);
          items.push(entry);
        }
        nodes.set(id, entry);
      }
      for (const edge of data.edges)
        if (nodes.has(edge.from) && nodes.has(edge.to))
          snapshot.edges.push(edge);
    }
    snapshot.nodes = [...nodes.values()];
    return { snapshot, releases, pending };
  }, [source, states]);
  return { ...merged, toggleRelease, refresh };
}
