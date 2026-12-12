import { vi } from "vitest";
import protocol from "../fixtures/protocol.json";
import type {
  Account,
  Command,
  FileEntry,
  FileResult,
  Frame,
  Host,
  Mode,
  ModelInput,
  ModelResult,
  Reply,
  Row,
  Subscription,
} from "./host";

function fileResult({ path, action, container }: Extract<Subscription, { type: "podFiles" }>): FileResult {
  const entry = (name: string, kind: FileEntry["kind"] = "directory", bytes = 0): FileEntry =>
    ({ name, kind, bytes, modified: 1797033600 });
  if (path === "/denied") throw { code: "filesPathDenied", message: "Permission denied." };
  if (action === "usage") return { type: "usage", kib: 999 };
  if (action === "preview") {
    if (path === "/data.bin") return { type: "binary" };
    return { type: "text", text: "# " + container + "\n<script>alert(1)</script>", truncated: false };
  }
  const folders: Record<string, FileEntry[]> = {
    "/": [entry("data.bin", "regular", 8), entry("etc"), entry(".hidden", "regular", 10), entry("denied")],
    "/etc": [entry("nginx"), entry("current", "link"), entry("socket", "special")],
    "/etc/nginx": [entry("nginx.conf", "regular", 2048), entry("conf.d")],
    "/etc/nginx/conf.d": [],
  };
  if (!folders[path]) throw { code: "filesNotFound", message: "File unavailable." };
  return { type: "listing", entries: folders[path], partial: false };
}

export function fixtureHost(mode: Mode = "desktop", saved = true) {
  let filesConnection: string | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const signals: AbortSignal[] = [];
  const accounts: Account[] = ["old", "new"].map((id) => ({
    id,
    label: id + "@example.org",
    provider: "google",
  }));
  const pod = {
    metadata: { uid: "uid", name: "api", namespace: "default" },
    spec: { containers: [{ name: "first" }, { name: "second" }] },
  };
  const kind = { section: "generic", group: "", version: "v1", namespaced: true, watchable: true };
  const call = vi.fn(async (cmd: Command): Promise<Reply> => {
    switch (cmd.type) {
      case "capabilities":
        return { type: "capabilities", mode, providers: ["google", "adc", "kubeconfig"] };
      case "sources":
        return {
          type: "sources",
          accounts,
          sources: [{ id: "file", label: "trusted", contexts: [{ name: "context", namespace: "dev" }] }],
        };
      case "localChoices":
        return {
          type: "localChoices",
          adc: { id: "adc", label: "/sample/adc.json" },
          saved: saved
            ? accounts.map((a) => ({
                label: a.id + "-cluster",
                selection: {
                  type: "google",
                  account: a.id,
                  project: "prod",
                  cluster: a.id,
                  location: "us",
                  endpoint: "dns",
                },
              }))
            : [],
        };
      case "activateAdc":
        return { type: "adcActivated", account: accounts[0] };
      case "forget":
        accounts.splice(
          accounts.findIndex((a) => a.id === cmd.account),
          1,
        );
        return { type: "forgotten" };
      case "projects":
        throw new Error("Project access denied");
      case "clusters":
        return {
          type: "clusters",
          page: {
            unreachable: ["eu"],
            clusters: [
              {
                project: cmd.project,
                name: "found",
                location: "us",
                status: "RUNNING",
                endpoints: ["ip", "dns"],
              },
            ],
          },
        };
      case "fileAccess": {
        const allowed = mode !== "hosted";
        if (cmd.enable && allowed) filesConnection = cmd.connection;
        return { type: "fileAccess", enabled: filesConnection === cmd.connection, allowed };
      }
      case "connect":
        filesConnection = undefined;
        return { ...protocol.reply, type: "connected" };
      case "disconnect":
        filesConnection = undefined;
        return { type: "disconnected" };
      case "kinds":
        return {
          type: "kinds",
          kinds: [
            { ...kind, section: "Workloads", id: "p", kind: "Pod", plural: "pods" },
            { ...kind, id: "s", kind: "Secret", plural: "secrets" },
            { ...kind, section: "Cluster", id: "n", namespaced: false, kind: "Node", plural: "nodes" },
            { ...kind, id: "cr", group: "example.org", kind: "Thing", plural: "things" },
          ],
        };
      case "details":
        return { type: "details", object: pod, yaml: "<img src=x>" };
      case "events":
        return {
          type: "events",
          events: [
            { involvedObject: { uid: "uid" }, message: "<script>alert(1)</script>" },
            { involvedObject: { uid: "outdated" }, message: "stale event" },
          ],
        };
      case "signInStart":
        return { type: "signInStart", attempt: { id: "login", url: "https://example.org" } };
      case "signInStatus":
        return { type: "signInStatus", account: null };
      case "signInCancel":
        return { type: "signInCancelled" };
      default:
        throw new Error(cmd.type);
    }
  });
  const evaluate = vi.fn(async ({ state, change, query }: ModelInput): Promise<ModelResult> => {
    const row: Row = {
      name: "api",
      uid: "uid",
      namespace: "default",
      status: "Running",
      ready: "1/1",
      createdAt: null,
      ageSeconds: 30,
      restarts: 0,
    };
    const rows = [
      { ...row, uid: "other", name: "backend" },
      row,
      { ...row, uid: "worker", name: "worker", status: "Pending", ready: "0/1" },
    ].filter((r) =>
      r.name.includes(query.search) &&
      (!query.workloadStatus || r.status.toLowerCase() === query.workloadStatus)
    );
    rows.sort((a, b) => {
      const field = query.sort === "status" ? "status" : "name";
      const primary = a[field].localeCompare(b[field]);
      return (query.descending ? -primary : primary) || a.name.localeCompare(b.name);
    });
    return {
      state,
      rows: change?.type === "snapshot" && !change.objects.length ? [] : rows,
    };
  });
  const subscribe = vi.fn(async function* (
    req: Subscription,
    signal: AbortSignal,
  ): AsyncGenerator<Frame> {
    signals.push(signal);
    const generation = ("object" in req ? req.object.view : req.view).generation;
    const base = { ...protocol.frame, generation };
    if (req.type === "clusterHistory" || req.type === "podHistory") {
      yield { ...base, payload: { type: "metricHistory", end: Date.now(), partial: false, points: [] } };
      return;
    }
    if (req.type === "podFiles") {
      if (signal.aborted) return;
      if (filesConnection !== req.object.view.connection)
        throw { code: "filesDisabled", message: "Files are disabled." };
      yield { ...base, payload: { type: "podFiles", result: fileResult(req) } };
      if (!signal.aborted) yield { ...base, sequence: 2, payload: { type: "end" } };
      return;
    }
    if (req.type === "podMetrics") {
      yield { ...base, payload: { type: "podMetrics", partial:false, timestamp: null, containers: [] } };
      return;
    }
    if (req.type === "workloads") {
      const unavailable = ["Deployment", "DaemonSet", "StatefulSet", "ReplicaSet", "Job", "CronJob"];
      yield {
        ...base,
        payload: {
          type: "workloads",
          charts: [
            { kind: "Pod", resource: "p", counts: { running: 2, pending: 1 }, error: null },
            ...unavailable.map((kind) => ({ kind, resource: null, counts: {}, error: "notFound" })),
          ],
          allocations: {},
        },
      };
      return;
    }
    if (req.type === "clusterInfo") {
      yield {
        ...base,
        payload: { type: "clusterInfo", nodes: [], nodesError: null, metricsError: null },
      };
      return;
    }
    if (req.type === "podLogs") {
      yield {
        ...base,
        payload: { type: "log", chunk: req.container === "first" ? "old log" : "second log" },
      };
      await gate;
      yield { ...base, sequence: 2, payload: { type: "log", chunk: "late" } };
    } else {
      if (req.view.resource === "n") throw new Error("Forbidden");
      yield {
        ...base,
        payload: {
          type: "change",
          change: {
            type: "snapshot",
            resourceVersion: "rv",
            generation,
            objects: req.view.resource === "cr" ? [] : [pod],
          },
        },
      };
      yield { ...base, sequence: 2, payload: { type: "status", message: "Data stale. Reconnecting…" } };
      await gate;
      yield { ...base, sequence: 3, payload: { type: "status", message: "late" } };
    }
  });
  return {
    call,
    evaluate,
    subscribe,
    signals,
    release,
    pickFile: vi.fn<NonNullable<Host["pickFile"]>>(),
    openSignIn: vi.fn<NonNullable<Host["openSignIn"]>>(),
  };
}
