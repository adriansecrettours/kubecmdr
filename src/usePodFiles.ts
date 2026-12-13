import { useEffect, useRef, useState } from "react";
import type { Subscription, FileAction, FileEntry, FileResult, Host, ObjectRef } from "./host";
import { payloads } from "./transport";

type Listing = Extract<FileResult, { type: "listing" }>;
type Action = FileAction | "metadata";
type Operation = { action: Action; loading: boolean; error?: unknown };
export function lineage(path: string) {
  const paths = ["/"];
  for (let i = 1; i < path.length; i++) if (path[i] === "/") paths.push(path.slice(0, i));
  if (path !== "/") paths.push(path);
  return paths;
}
export function child(parent: string, name: string) {
  return parent === "/" ? "/" + name : parent + "/" + name;
}

export type FileSource =
  | { kind: "pod"; host: Host; object: ObjectRef; container: string }
  | { kind: "volume"; host: Host; handle: string };

export function useFileBrowser(source: FileSource) {
  const { host } = source;
  const object = source.kind === "pod" ? source.object : undefined;
  const targetId = source.kind === "pod" ? source.container : source.handle;
  const [path, setPath] = useState("/");
  const [entry, setEntry] = useState<FileEntry>();
  const [expanded, setExpanded] = useState(new Set(["/"]));
  const [listings, setListings] = useState(new Map<string, Listing>());
  const [operations, setOperations] = useState(new Map<string, Operation>());
  const [result, setResult] = useState<FileResult>();
  const active = useRef(new Map<string, AbortController>());

  function cancel(target = path) {
    active.current.get(target)?.abort();
    active.current.delete(target);
    setOperations((old) => {
      const next = new Map(old);
      next.delete(target);
      return next;
    });
  }
  async function run(target: string, action: Action) {
    // Metadata comes from the parent listing, but cancellation and errors belong to the selected entry.
    const requestPath = action === "metadata" ? lineage(target).at(-2)! : target;
    const requestAction = action === "metadata" ? "list" : action;
    active.current.get(target)?.abort();
    const controller = new AbortController();
    active.current.set(target, controller);
    const { signal } = controller;
    setOperations((old) => new Map(old).set(target, { action, loading: true }));
    if (action !== "list") setResult(undefined);
    try {
      let subscription: Subscription;
      if (source.kind === "pod") {
        subscription = {
          type: "podFiles",
          object: source.object,
          container: source.container,
          path: requestPath,
          action: requestAction,
        };
      } else {
        if (requestAction === "usage") throw new Error("Unsupported file operation.");
        subscription = {
          type: "volumeRead",
          handle: source.handle,
          path: requestPath,
          action: requestAction,
        };
      }
      for await (const p of payloads(host, subscription, signal)) {
        if (signal.aborted) return;
        if (p.type !== subscription.type) continue;
        const value = p.result;
        if (
          requestAction === "list"
            ? value.type !== "listing"
            : action === "usage"
              ? value.type !== "usage"
              : value.type !== "text" && value.type !== "binary"
        )
          throw new Error("Unexpected file result");
        if (value.type === "listing") {
          setListings((old) => new Map(old).set(requestPath, value));
          if (action === "metadata") {
            const updated = value.entries.find((item) => child(requestPath, item.name) === target);
            if (!updated) throw { code: value.partial ? "filesPartial" : "filesNotFound" };
            setEntry(updated);
            if (updated.kind === "regular" && entry?.kind === "regular") {
              void run(target, "preview");
              return;
            }
            if (updated.kind === "directory") {
              setExpanded((old) => new Set(old).add(target));
              void run(target, "list");
              return;
            }
          }
        } else setResult(value);
        setOperations((old) => {
          const next = new Map(old);
          next.delete(target);
          return next;
        });
        return;
      }
      if (!signal.aborted) throw new Error("Missing file result");
    } catch (error) {
      if (!signal.aborted)
        setOperations((old) =>
          new Map(old).set(target, {
            action,
            loading: false,
            error: error ?? true,
          }),
        );
    } finally {
      if (active.current.get(target) === controller) active.current.delete(target);
    }
  }
  useEffect(() => {
    void run("/", "list");
    const requests = active.current;
    return () => {
      for (const c of requests.values()) c.abort();
      requests.clear();
    };
  }, [host, object, targetId]);

  function select(target: string, item?: FileEntry) {
    if (target !== path) {
      cancel();
      if (!listings.has(path))
        setExpanded((old) => {
          const next = new Set(old);
          next.delete(path);
          return next;
        });
    }
    setPath(target);
    setEntry(item);
    setResult(undefined);
    const parents = lineage(target);
    if (item && item.kind !== "directory") parents.pop();
    setExpanded((old) => new Set([...old, ...parents]));
    if (item?.kind === "regular") void run(target, "preview");
    else if (
      (!item || item.kind === "directory") &&
      !listings.has(target) &&
      !active.current.has(target)
    )
      void run(target, "list");
  }
  function toggle(target: string) {
    const next = new Set(expanded);
    if (next.has(target)) {
      for (const branch of expanded) {
        if (branch === target || branch.startsWith(child(target, ""))) {
          next.delete(branch);
          if (branch !== path) cancel(branch);
        }
      }
    } else {
      next.add(target);
      if (!listings.has(target) && !active.current.has(target)) void run(target, "list");
    }
    setExpanded(next);
  }
  function refresh() {
    for (const c of active.current.values()) c.abort();
    active.current.clear();
    setOperations(new Map());
    setListings(new Map());
    setResult(undefined);
    const parents = lineage(path);
    const metadata = entry && entry.kind !== "directory";
    if (metadata) parents.pop();
    setExpanded(new Set(parents));
    void run(path, metadata ? "metadata" : "list");
  }
  const operation = operations.get(path);
  return {
    path,
    entry,
    listings,
    expanded,
    operations,
    result,
    loading: operation?.loading,
    error: operation?.error,
    select,
    toggle,
    refresh,
    calculate: source.kind === "pod" ? () => void run(path, "usage") : undefined,
    cancel,
    retry: (target = path) => void run(target, operations.get(target)?.action ?? "list"),
  };
}
