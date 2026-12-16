import { useMemo, useSyncExternalStore } from "react";
import type { FluxGraphSnapshot, Host, ObjectRef } from "./host";
import { Interrupted } from "./stream";
import { message, payloads } from "./transport";

export type GraphState = {
  snapshot?: FluxGraphSnapshot;
  generation: number;
  loading: boolean;
  stale: boolean;
  removed: boolean;
  error?: string;
  refresh(): void;
};

async function read(host: Host, object: ObjectRef, signal: AbortSignal) {
  let snapshot: FluxGraphSnapshot | undefined;
  for await (const data of payloads(
    host,
    { type: "fluxGraph", object },
    signal,
  )) {
    if (data.type === "end" && snapshot) return snapshot;
    if (data.type !== "fluxGraph" || snapshot) throw new Interrupted();
    const { resource, row } = data.snapshot.root;
    if (
      resource !== object.view.resource ||
      row.uid !== object.uid ||
      row.name !== object.name ||
      row.namespace !== object.namespace
    )
      throw new Interrupted();
    snapshot = data.snapshot;
  }
  throw new Interrupted();
}

export function graphSession(host: Host, root: ObjectRef) {
  let current: GraphState = {
    generation: 0,
    loading: true,
    stale: false,
    removed: false,
    refresh,
  };
  let pending: AbortController | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const listeners = new Set<() => void>();

  function update(patch: Partial<GraphState>) {
    current = { ...current, ...patch };
    listeners.forEach((listener) => listener());
  }

  function refresh() {
    if (current.removed || !listeners.size) return;
    pending?.abort();
    const request = new AbortController();
    pending = request;
    const generation = current.generation + 1;
    const object = { ...root, view: { ...root.view, generation } };
    update({ generation, loading: true });
    read(host, object, request.signal).then(
      (snapshot) => {
        if (request.signal.aborted) return;
        pending = undefined;
        update({ snapshot, loading: false, stale: false, error: undefined });
      },
      (error) => {
        if (request.signal.aborted) return;
        pending = undefined;
        const removed = error?.code === "notFound";
        if (removed) clearInterval(timer);
        const transient =
          error instanceof Interrupted || error?.retryable === true;
        const snapshot = !removed && transient ? current.snapshot : undefined;
        update({
          snapshot,
          removed,
          loading: false,
          stale: !!snapshot,
          error: message(error),
        });
      },
    );
  }

  return {
    get: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1 && !current.removed) {
        timer = setInterval(() => {
          if (!pending) refresh();
        }, 30000);
        refresh();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          clearInterval(timer);
          pending?.abort();
        }
      };
    },
  };
}

export function useKustomizationGraph(host: Host, root: ObjectRef): GraphState {
  const store = useMemo(
    () => graphSession(host, root),
    [host, root.view.connection, root.uid],
  );
  return useSyncExternalStore(store.subscribe, store.get);
}
