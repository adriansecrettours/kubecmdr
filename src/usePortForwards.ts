import { useMemo, useSyncExternalStore } from "react";
import type { Command, Forward, ForwardFailure, Host } from "./host";
import { request } from "./transport";

type Start = Extract<Command, { type: "startForward" }>;
type Snapshot = { items: Forward[]; failures: ForwardFailure[] };
export type ForwardController = Snapshot & {
  start(input: Start): Promise<Forward>;
  stop(id: string): Promise<void>;
  dismiss(id: string): void;
  open(forward: Forward): Promise<void>;
};

export function usePortForwards(
  host: Host,
  connection: string,
  enabled: boolean,
): ForwardController {
  const store = useMemo(
    () => createStore(host, connection, enabled),
    [host, connection, enabled],
  );
  const snapshot = useSyncExternalStore(store.subscribe, store.read);
  return { ...snapshot, ...store.actions };
}

// One store per selection. Action handlers captured by an old dialog can
// never address a new selection, even if the resource names are identical.
function createStore(host: Host, connection: string, enabled: boolean) {
  let snapshot: Snapshot = { items: [], failures: [] };
  const dismissed = new Set<string>();
  const stopping = new Set<string>();
  let notify: (() => void) | undefined;
  let mutation = 0;
  let revision = 0;
  let loading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const signal = host.session?.signal;
  const active = () => !!notify && !signal?.aborted;
  const stale = () => new Error("This forward is no longer available.");

  function publish({ items, failures }: Snapshot) {
    snapshot = {
      items,
      failures: failures.filter((f) => !dismissed.has(f.id)),
    };
    notify?.();
  }

  // A mutation invalidates any in-flight list. Coalesce all invalidations
  // into one fresh read as soon as the old one settles.
  async function refresh() {
    clearTimeout(timer);
    if (loading || !active()) return;
    loading = true;
    const before = revision;
    const version = mutation;
    let retry = false;
    try {
      const reply = await request(
        host,
        { type: "listForwards", connection },
        "forwards",
      );
      if (active() && revision === before && version === mutation)
        publish(reply);
    } catch {
      retry = true;
    } finally {
      loading = false;
      if (active()) {
        if (revision !== before) void refresh();
        else if (retry || snapshot.items.length)
          timer = setTimeout(refresh, 2000);
      }
    }
  }

  function subscribe(listener: () => void) {
    if (
      !enabled ||
      !connection ||
      signal?.aborted ||
      host.session?.mode === "hosted"
    )
      return () => {};
    notify = listener;
    const end = () => {
      mutation++;
      revision++;
      clearTimeout(timer);
      if (signal?.aborted) publish({ items: [], failures: [] });
      notify = undefined;
    };
    signal?.addEventListener("abort", end);
    void refresh();
    return () => {
      signal?.removeEventListener("abort", end);
      end();
    };
  }

  const actions = {
    async start(input: Start) {
      if (!active() || input.object.view.connection !== connection)
        throw stale();
      const version = ++mutation;
      try {
        const { forward } = await request(host, input, "forwardStarted");
        if (
          !active() ||
          version !== mutation ||
          dismissed.has(forward.id) ||
          snapshot.failures.some((f) => f.id === forward.id)
        )
          throw stale();
        const others = snapshot.items.filter((f) => f.id !== forward.id);
        publish({ ...snapshot, items: [...others, forward] });
        return forward;
      } finally {
        // A dropped response can still mean the listener started.
        revision++;
        void refresh();
      }
    },
    async stop(id: string) {
      if (!active() || stopping.has(id)) throw stale();
      stopping.add(id);
      mutation++;
      try {
        await request(
          host,
          { type: "stopForward", connection, id },
          "forwards",
        );
        if (!active()) throw stale();
        // Other stops may have finished while this snapshot was in transit.
        publish({
          ...snapshot,
          items: snapshot.items.filter((f) => f.id !== id),
        });
      } finally {
        stopping.delete(id);
        revision++;
        void refresh();
      }
    },
    dismiss(id: string) {
      if (!active()) return;
      dismissed.add(id);
      publish(snapshot);
    },
    async open(forward: Forward) {
      const issued = snapshot.items.find((f) => f.id === forward.id);
      if (
        !active() ||
        !host.openForward ||
        stopping.has(forward.id) ||
        !issued ||
        issued.status !== "active" ||
        (issued.scheme !== "http" && issued.scheme !== "https")
      )
        throw stale();
      await host.openForward(connection, issued);
    },
  };
  return { subscribe, read: () => snapshot, actions };
}
