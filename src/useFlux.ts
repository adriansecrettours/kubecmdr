import { useEffect, useMemo, useSyncExternalStore } from "react";
import type {
  FluxIssue,
  FluxNode,
  FluxSnapshot,
  FluxView,
  Host,
  ObjectRef,
} from "./host";
import {
  fluxCycle,
  fluxObject,
  projectFlux,
  type FluxProjection,
} from "./fluxGraph";
import { message, payloads } from "./transport";
import { Interrupted } from "./stream";

export type FluxBranch = {
  loading: boolean;
  stale: boolean;
  error?: string;
  issues: FluxIssue[];
};
export type FluxController = FluxBranch & {
  generation: number;
  tree: FluxProjection;
  branches: Map<string, FluxBranch>;
  expanded: Set<string>;
  toggle(path: string): void;
  refresh(): void;
};

async function read(
  host: Host,
  view: FluxView,
  parent: ObjectRef | null,
  signal: AbortSignal,
) {
  let snapshot: FluxSnapshot | undefined;
  for await (const data of payloads(
    host,
    { type: "flux", view, parent },
    signal,
  )) {
    if (data.type === "end" && snapshot) return snapshot;
    if (data.type !== "flux" || snapshot) throw new Interrupted();
    snapshot = data.snapshot;
  }
  throw new Interrupted();
}

const empty: FluxSnapshot = { nodes: [], edges: [], issues: [] };

type Entry = {
  snapshot?: FluxSnapshot;
  request?: AbortController;
  error?: string;
  generation: number;
};
function status(entry: Entry, generation: number): FluxBranch {
  return {
    loading: !!entry.request,
    stale: !!entry.snapshot && entry.generation !== generation,
    error: entry.error,
    issues: entry.snapshot?.issues ?? [],
  };
}

// Each session owns its requests and cache. Switching connection replaces the
// external store synchronously, including during the render before cleanup.
function session(host: Host, connection: string) {
  let generation = 0;
  let summary: Entry = { generation: 0 };
  const expanded = new Set<string>();
  const branches = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval>;
  let current: FluxController = {
    tree: projectFlux(empty),
    generation,
    loading: true,
    stale: false,
    issues: [],
    branches: new Map(),
    expanded: new Set(),
    toggle,
    refresh,
  };

  function cancel() {
    clearInterval(timer);
    summary.request?.abort();
    for (const entry of branches.values()) entry.request?.abort();
  }

  function refresh() {
    cancel();
    timer = setInterval(() => {
      if (summary.request) return;
      for (const entry of branches.values()) if (entry.request) return;
      refresh();
    }, 30000);
    generation++;
    for (const [uid, entry] of branches) {
      if (entry.snapshot)
        branches.set(uid, {
          snapshot: entry.snapshot,
          generation: entry.generation,
        });
      else branches.delete(uid);
    }
    summary = { generation: summary.generation, snapshot: summary.snapshot };
    start(summary, null);
    update();
  }

  function start(entry: Entry, node: FluxNode | null) {
    const view = { connection, generation };
    const request = new AbortController();
    entry.request = request;
    read(host, view, node ? fluxObject(node, view) : null, request.signal).then(
      (snapshot) => {
        if (request.signal.aborted) return;
        if (!node) {
          const previous = new Set(current.tree.roots.map((n) => n.row.uid));
          for (const root of projectFlux(snapshot).roots)
            if (!previous.has(root.row.uid)) expanded.add(root.row.uid);
          const surviving = new Set(snapshot.nodes.map((n) => n.row.uid));
          for (const old of entry.snapshot?.nodes ?? [])
            if (!surviving.has(old.row.uid)) branches.delete(old.row.uid);
        }
        entry.snapshot = snapshot;
        entry.generation = generation;
        entry.request = undefined;
        update();
      },
      (error) => {
        if (request.signal.aborted) return;
        entry.error = message(error);
        entry.request = undefined;
        update();
      },
    );
  }

  function toggle(path: string) {
    if (fluxCycle(path)) return;
    if (!expanded.delete(path)) expanded.add(path);
    update();
  }

  function update() {
    const data = summary.snapshot ?? empty;
    const project = () =>
      projectFlux(
        data,
        // The first branch reporting a UID wins after the summary.
        [...branches.values()]
          .sort((a, b) => b.generation - a.generation)
          .flatMap((b) => (b.snapshot ? [b.snapshot] : [])),
      );
    let tree = project();
    let removed = false;
    const roots = new Set(
      [...tree.roots, ...tree.unlinked].map((n) => n.row.uid),
    );
    const visible = new Set<string>();
    const fresh = new Set<string>();
    const active = new Set<string>();
    // Resolve parents before children. A retained branch can be displayed
    // stale, but only fresh edges may trigger a descendant request.
    for (const path of [...expanded].sort()) {
      const split = path.lastIndexOf("/");
      const parentPath = split < 0 ? "" : path.slice(0, split);
      const uid = path.slice(split + 1);
      const node = tree.nodesByUid.get(uid);
      const ids = path.split("/");
      const connected = ids.every((id, index) =>
        index === 0
          ? roots.has(id)
          : tree.childrenByUid
              .get(ids[index - 1])
              ?.some((child) => child.row.uid === id),
      );
      if (!node || !connected) {
        expanded.delete(path);
        continue;
      }
      if (split >= 0 && !visible.has(parentPath)) continue;
      visible.add(path);
      const valid =
        split < 0 ? summary.generation === generation : fresh.has(parentPath);
      if (!node.expandable) {
        if (valid) fresh.add(path);
        continue;
      }
      active.add(uid);
      if (!valid) continue;
      const entry = branches.get(uid) ?? { generation: 0 };
      branches.set(uid, entry);
      if (entry.generation === generation) fresh.add(path);
      else if (!entry.request && !entry.error) start(entry, node);
    }
    for (const [uid, entry] of branches) {
      if (active.has(uid)) continue;
      entry.request?.abort();
      if (entry.generation !== generation) {
        branches.delete(uid);
        if (entry.snapshot) removed = true;
      }
    }
    if (removed) tree = project();
    const state = status(summary, generation);
    current = {
      ...state,
      tree,
      generation,
      expanded: new Set(expanded),
      toggle,
      refresh,
      issues: summary.error
        ? [
            ...state.issues,
            { parent: null, label: "FluxCD", reason: summary.error },
          ]
        : state.issues,
      branches: new Map(
        [...branches].map(([uid, b]) => [uid, status(b, generation)]),
      ),
    };
    listeners.forEach((listener) => listener());
  }

  return {
    refresh,
    cancel,
    get: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useFlux(
  host: Host,
  connection: string,
  paused = false,
): FluxController {
  const store = useMemo(() => session(host, connection), [host, connection]);
  useEffect(() => {
    if (paused) return;
    store.refresh();
    return store.cancel;
  }, [store, paused]);
  return useSyncExternalStore(store.subscribe, store.get);
}
