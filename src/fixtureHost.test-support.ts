import { vi } from "vitest";
import protocol from "../fixtures/protocol.json";
import type {
  Account,
  Change,
  Cleanup,
  Command,
  FileEntry,
  FileResult,
  FluxGraphSnapshot,
  Frame,
  Forward,
  GraphNode,
  GraphScope,
  Host,
  Kind,
  Mode,
  ModelInput,
  ModelResult,
  Reply,
  Resource,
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

export function fixtureHost(mode: Mode = "desktop", saved = true, yamlEdits = mode !== "hosted", calendar = false) {
  const jobs = ["heartbeat", "queue", "paused"].map((name, i) => ({
    kind: "CronJob",
    status: { phase: i === 2 ? "Suspended" : "Scheduled" },
    metadata: { name, uid: name, namespace: i ? "workers" : "infra" },
    spec: { schedule: i ? "*/5 * * * *" : "* * * * *", timeZone: "UTC", suspend: i === 2 },
  }));
  let filesConnection: string | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const signals: AbortSignal[] = [];
  const extraKinds: Kind[] = [];
  const accounts: Account[] = ["old", "new"].map((id) => ({
    id,
    label: id + "@example.org",
    provider: "google",
  }));
  let pod: Resource = {
    metadata: { uid: "uid", name: "api", namespace: "default" },
    spec: { containers: [{ name: "first" }, { name: "second" }] },
  };
  const podStatus = { phase: "Running", ready: "1/1", restarts: 0 };
  const makePod = (name: string, uid: string, phase: string, ready: string) => ({
    metadata: { name, uid, namespace: "default" },
    status: { ...podStatus, phase, ready },
  });
  const related = [makePod("backend", "other", "Running", "1/1"), makePod("worker", "worker", "Pending", "0/1")];
  type Delta =
    | Omit<Extract<Change, { type: "delete" }>, "generation">
    | Omit<Extract<Change, { type: "upsert" }>, "generation">;
  const updates: Delta[] = [];
  const listeners = new Set<() => void>();
  const change = (delta: Delta) => {
    updates.push(delta);
    listeners.forEach((notify) => notify());
  };
  let watch = true;
  const kind = { section: "generic", group: "", version: "v1", namespaced: true, watchable: true };
  const baseline = "apiVersion: v1\nkind: Pod\nmetadata:\n  name: api\n  namespace: default\n";
  const draft = { type: "yamlDraft", edit: "edit", baseline, yaml: baseline } as const;
  let forwards: Forward[] = [];
  let nextId = 0;
  const call = vi.fn(async (cmd: Command): Promise<Reply> => {
    switch (cmd.type) {
      case "capabilities":
        return { type: "capabilities", mode, yamlEdits, portForwarding: mode !== "hosted", providers: ["google", "adc", "kubeconfig"] };
      case "listForwards":
      case "stopForward":
        if (cmd.type === "stopForward") forwards = forwards.filter((f) => f.id !== cmd.id);
        return { type: "forwards", items: forwards, failures: [] };
      case "startForward": {
        const { object, remote, scheme, local } = cmd;
        const forward: Forward = {
          id: String(++nextId), kind: object.view.resource === "p" ? "Pod" : "Service",
          namespace: object.namespace!, name: object.name, uid: object.uid,
          remote, scheme, local: local ?? 51000 + nextId, status: "active",
        };
        forwards = [...forwards, forward];
        return { type: "forwardStarted", forward };
      }
      case "sources":
        return {
          type: "sources",
          accounts,
          sources: [{ id: "file", label: "trusted", contexts: [{ name: "context", namespace: "dev" }] }],
        };
      case "oidcInfo":
        return {
          type: "oidcInfo", snapshot: null, revoked: false, eligible: false, share: false, revision: 0,
          reason: null, issuer: null, state: "none",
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
        forwards = [];
        return { ...protocol.reply, type: "connected" };
      case "disconnect":
        filesConnection = undefined;
        forwards = [];
        return { type: "disconnected" };
      case "kinds":
        return {
          type: "kinds",
          kinds: [
            ...extraKinds,
            { ...kind, section: "Workloads", id: "p", kind: "Pod", plural: "pods" },
            ...(calendar ? [{ ...kind, section: "Workloads", group: "batch", id: "cj", kind: "CronJob", plural: "cronjobs" }] : []),
            { ...kind, id: "s", kind: "Secret", plural: "secrets" },
            { ...kind, section: "Cluster", id: "n", namespaced: false, kind: "Node", plural: "nodes" },
            { ...kind, id: "cr", group: "example.org", kind: "Thing", plural: "things" },
          ],
        };
      case "details":
        return { type: "details", object: pod, yaml: "<img src=x>" };
      case "beginYaml":
      case "acceptYamlCurrent":
        if (!yamlEdits) throw new Error("YAML editing is unavailable in this session.");
        return draft;
      case "reviewYaml":
        if (!yamlEdits) throw new Error("YAML editing is unavailable in this session.");
        return { type: "yamlReview", review: "review", rows: [] };
      case "applyYaml":
        if (!yamlEdits) throw new Error("YAML editing is unavailable in this session.");
        return { type: "yamlResult", object: pod, yaml: baseline, written: false, adjusted: false };
      case "cancelYaml":
      case "backToYaml":
        if (!yamlEdits) throw new Error("YAML editing is unavailable in this session.");
        return { type: "yamlCleared" };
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
    function key(object: Resource) {
      const { name, namespace } = object.metadata as { name: string; namespace?: string };
      return namespace ? namespace + "/" + name : name;
    }
    const objects = { ...state.objects };
    if (change?.type === "snapshot") {
      state = {
        generation: change.generation,
        resourceVersion: change.resourceVersion,
        objects: Object.fromEntries(change.objects.map((object) => [key(object), object])),
      };
    } else if (change?.type === "upsert") {
      objects[key(change.object)] = change.object;
      state = { ...state, resourceVersion: change.resourceVersion, objects };
    } else if (change?.type === "delete") {
      const scoped = change.namespace ? change.namespace + "/" + change.name : change.name;
      if ((objects[scoped]?.metadata as { uid?: string } | undefined)?.uid === change.uid)
        delete objects[scoped];
      state = { ...state, resourceVersion: change.resourceVersion, objects };
    }
    const rows = Object.values(state.objects).map((object): Row => {
      const metadata = object.metadata as Pick<Row, "name" | "namespace" | "uid">;
      const status = (object.status ?? {}) as { phase?: string; ready?: string; restarts?: number };
      return {
        ...metadata,
        configuration: object.configuration as Row["configuration"],
        status: status.phase ?? podStatus.phase,
        ready: status.ready ?? podStatus.ready,
        createdAt: null,
        ageSeconds: 30,
        restarts: status.restarts ?? podStatus.restarts,
      };
    }).filter((r) => r.name.includes(query.search) && (!query.workloadStatus || r.status.toLowerCase() === query.workloadStatus));
    rows.sort((a, b) => {
      const field = query.sort === "status" ? "status" : "name";
      const primary = a[field].localeCompare(b[field]);
      return (query.descending ? -primary : primary) || a.name.localeCompare(b.name);
    });
    return { state, rows };
  });
  const subscribe = vi.fn(async function* (
    req: Subscription,
    signal: AbortSignal,
  ): AsyncGenerator<Frame> {
    signals.push(signal);
    if ("handle" in req) throw new Error("Volume session unavailable.");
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
    if (req.type === "podUsage") {
      yield { ...base, sequence: 1, payload: { type: "podUsage", samples: [] } };
      return;
    }
    if (req.type === "podMetrics") {
      yield { ...base, payload: { type: "podMetrics", partial:false, timestamp: null, containers: [] } };
      return;
    }
    if (req.type === "routes") {
      yield { ...routesFrame, generation };
      yield { ...base, sequence: 2, payload: { type: "end" } };
      return;
    }
    if (req.type === "fluxGraph") {
      yield { ...graphFrame, generation };
      yield { ...graphFrame, generation, sequence: 2, payload: { type: "end" } };
      return;
    }
    if (req.type === "flux") {
      yield { ...base, sequence: 1, payload: { type: "flux", snapshot: {nodes:[],edges:[],issues:[]} } };
      yield { ...base, sequence: 2, payload: { type: "end" } };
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
            ...unavailable.map((kind) => calendar && kind === "CronJob"
              ? { kind, resource: "cj", counts: { scheduled: 2, suspended: 1 }, error: null }
              : { kind, resource: null, counts: {}, error: "notFound" }),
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
    if (req.type === "podShell") throw new Error("Shell fixture unavailable");
    if (req.type === "podLogs") {
      yield {
        ...base,
        payload: { type: "log", chunk: req.previous ? "previous log" : req.container === "first" ? "old log" : "second log" },
      };
      if (req.previous) return;
      await gate;
      yield { ...base, sequence: 2, payload: { type: "log", chunk: "late" } };
    } else {
      if (req.view.resource === "n") throw new Error("Forbidden");
      if (req.view.resource === "pdb" || req.view.resource === "priority") {
        const budget = req.view.resource === "pdb";
        const fixture = (allowed: number) => ({
          metadata: { name: "budget", uid: "u", namespace: budget ? "default" : null },
          configuration: { cells: (budget ? ["2", "2", String(allowed)] : ["500", "false"]).map(value => ({ value })) },
        });
        const object = fixture(1);
        yield { ...base, payload: { type: "change", change: {
          type: "snapshot", generation, resourceVersion: "1", objects: [object],
        } } };
        if (budget) {
          await gate;
          yield { ...base, sequence: 2, payload: { type: "change", change: {
            type: "upsert", generation, resourceVersion: "2", object: fixture(0),
          } } };
        }
        return;
      }
      if (calendar && req.view.resource === "cj") {
        const snapshot = (sequence: number, objects: typeof jobs): Frame => ({
          ...base, sequence, payload: { type: "change", change: {
            type: "snapshot", generation, resourceVersion: String(sequence), objects,
          } },
        });
        const scoped = jobs.filter(j => !req.view.namespace || j.metadata.namespace === req.view.namespace);
        yield snapshot(1, scoped);
        await gate;
        yield snapshot(2, scoped.slice(0, 1));
        return;
      }
      let cursor = updates.length;
      yield {
        ...base,
        payload: {
          type: "change",
          change: {
            type: "snapshot",
            resourceVersion: "rv",
            generation,
            objects: ["cr", "policy"].includes(req.view.resource) ? [] : [pod, ...related],
          },
        },
      };
      if (!watch) {
        yield { ...base, sequence: 2, payload: { type: "end" } };
        return;
      }
      yield { ...base, sequence: 2, payload: { type: "status", message: "Data stale. Reconnecting…" } };
      let sequence = 2;
      while (!signal.aborted) {
        if (cursor < updates.length) {
          const delta = updates[cursor++];
          yield { ...base, sequence: ++sequence, payload: { type: "change", change: { ...delta, generation } } };
          continue;
        }
        let notify!: () => void;
        const update = new Promise<false>((resolve) => { notify = () => resolve(false); });
        listeners.add(notify);
        signal.addEventListener("abort", notify, { once: true });
        const released = await Promise.race([update, gate.then(() => true)]);
        signal.removeEventListener("abort", notify);
        listeners.delete(notify);
        if (released) {
          yield { ...base, sequence: ++sequence, payload: { type: "status", message: "late" } };
          return;
        }
      }
    }
  });
  return {
    call,
    evaluate,
    subscribe,
    signals,
    extraKinds,
    release,
    change,
    endWatch: () => { watch = false; },
    setPod: (object: Resource) => { pod = object; },
    pickFile: vi.fn<NonNullable<Host["pickFile"]>>(),
    openForward: vi.fn<NonNullable<Host["openForward"]>>(),
    openSignIn: vi.fn<NonNullable<Host["openSignIn"]>>(),
  };
}

export function volumeFixture(namespaceNames: string[] | null = ["trusted-recovery", "default", "alpha"]) {
  const host = fixtureHost("localWeb");
  const original = host.call.getMockImplementation()!;
  const closed = new AbortController();
  let finish!: (value: Cleanup | undefined) => void;
  const launcher = {
    closed: closed.signal,
    close: () => closed.abort(),
    focus: vi.fn(),
    cleanup: new Promise<Cleanup | undefined>((resolve) => {
      finish = resolve;
    }),
    deliver: vi.fn(async () => {}),
  };
  const offer = {
    offer: "single-use",
    claim: "orders",
    claimUid: "pvc1",
    pvUid: "pv1",
    pv: "disk",
    namespace: "default",
    cluster: "prod",
    mode: "ReadWriteOnce",
    consumers: ["writer"],
    image: "busybox@sha256:" + "a".repeat(64),
    hosted: false,
    canExtend: true,
    temporaryClaim: false,
  };
  host.call.mockImplementation(async (cmd) => {
    if (cmd.type === "kinds") {
      const result = await original(cmd);
      if (result.type !== "kinds") throw new Error();
      const core = { ...result.kinds[0], section: "Storage" };
      result.kinds.push(
        { ...core, kind: "Namespace", id: "ns", namespaced: false, plural: "namespaces" },
        {
          ...core,
          kind: "PersistentVolume",
          id: "pv",
          namespaced: false,
          plural: "persistentvolumes",
        },
        { ...core, kind: "PersistentVolumeClaim", id: "pvc", plural: "persistentvolumeclaims" },
      );
      return result;
    }
    if (cmd.type === "inspectVolume") return { type: "volumeOffer", offer: { ...offer } };
    if (cmd.type === "startVolume") return { type: "volumeStarted", ticket: "ticket" };
    return original(cmd);
  });
  const subscribe = host.subscribe.getMockImplementation()!;
  host.subscribe.mockImplementation(async function* (req, signal) {
    for await (const frame of subscribe(req, signal)) {
      if (req.type === "view" && req.view.resource === "ns" &&
          frame.payload.type === "change" && frame.payload.change.type === "snapshot") {
        if (!namespaceNames) throw new Error("Forbidden");
        frame.payload.change.objects = [...namespaceNames, "retiring"].map((name) => ({
          metadata: { name, uid: name },
          status: { phase: name === "retiring" ? "Terminating" : "Active" },
        }));
      }
      if (
        "view" in req &&
        "resource" in req.view &&
        ["pv", "pvc"].includes(req.view.resource) &&
        frame.payload.type === "change" &&
        frame.payload.change.type === "snapshot"
      ) {
        frame.payload.change.objects = [
          {
            apiVersion: "v1",
            kind: req.view.resource === "pv" ? "PersistentVolume" : "PersistentVolumeClaim",
            spec: { claimRef: { namespace: "old-app", name: "old-orders" } },
            status: { phase: "Released" },
            metadata:
              req.view.resource === "pv"
                ? { name: "disk", uid: offer.pvUid }
                : { name: "orders", namespace: "default", uid: offer.claimUid },
          },
        ];
      }
      yield frame;
    }
  });
  return { ...host, openVolumeWindow: vi.fn(async () => launcher), launcher, finish, offer };
}

export function fluxNode(
  uid: string,
  expandable = false,
  status = "Ready",
): import("./host").FluxNode {
  return {
    resource: expandable ? "k" : "git",
    row: {
      uid,
      name: uid,
      namespace: "default",
      status,
      createdAt: null,
      ageSeconds: null,
      ready: null,
      restarts: null,
    },
    revision: null,
    reason: null,
    expandable,
  };
}
export const fluxRequest = {
  type: "flux",
  view: { generation: 7, connection: "a" },
  parent: {
    uid: "app",
    name: "app",
    namespace: "default",
    view: {
      generation: 7,
      connection: "a",
      namespace: "default",
      resource: "k",
    },
  },
} as const;
export const fluxFrame = {
  generation: 7,
  sequence: 1,
  subscription: "s",
  payload: {
    type: "flux",
    snapshot: {
      nodes: [{ ...fluxNode("demo"), resource: "deploy" }],
      edges: [{ from: "app", to: "demo", relation: "inventory" }],
      issues: [],
    },
  },
} satisfies Frame;
export const routesRequest = {type:"routes" as const,view:{connection:"demo",generation:7},namespaces:["shop"]};
export const routesFrame = {generation:7,sequence:1,subscription:"s",payload:{type:"routes",snapshot:{sources:[],issues:[],truncated:false,matchLimit:64000}}} satisfies Frame;

function graphNode(resource: string, uid: string, scope: GraphScope, status = "Ready"): GraphNode {
  return { scope, node: { ...fluxNode(uid, false, status), resource } };
}

export const graphSnapshot: FluxGraphSnapshot = {
  root: { ...fluxNode("checkout", true), resource: "Kustomization" },
  nodes: [
    graphNode("Ingress", "checkout-ingress", "applied"),
    graphNode("Service", "checkout-service", "applied"),
    graphNode("Deployment", "checkout-api", "applied"),
    graphNode("ReplicaSet", "checkout-api-76bf", "descendant"),
    graphNode("Pod", "checkout-api-76bf-ready", "descendant"),
    graphNode("Pod", "checkout-api-76bf-crash", "descendant", "CrashLoopBackOff"),
    graphNode("ConfigMap", "checkout-config", "external", "Unknown"),
  ],
  edges: [
    { from: "checkout-ingress", to: "checkout-service", relation: "routesTo" },
    { from: "checkout-api", to: "checkout-api-76bf", relation: "owner" },
    { from: "checkout-api-76bf", to: "checkout-api-76bf-ready", relation: "owner" },
    { from: "checkout-api-76bf", to: "checkout-api-76bf-crash", relation: "owner" },
    { from: "checkout-service", to: "checkout-api-76bf-ready", relation: "selects" },
    { from: "checkout-service", to: "checkout-api-76bf-crash", relation: "selects" },
    { from: "checkout-api-76bf-crash", to: "checkout-config", relation: "reads" },
  ],
  issues: [],
  truncated: false,
};

export const graphRequest = {
  type: "fluxGraph",
  object: {
    uid: "checkout",
    name: "checkout",
    namespace: "default",
    view: { connection: "a", generation: 7, namespace: "default", resource: "Kustomization" },
  },
} satisfies Subscription;

export const graphFrame = {
  generation: 7,
  sequence: 1,
  subscription: "s",
  payload: { type: "fluxGraph", snapshot: graphSnapshot },
} satisfies Frame;

export function oidcFixture() {
  const host = fixtureHost("localWeb");
  const fallback = host.call.getMockImplementation()!;
  const selection = { type: "local", source: "file", context: "context" } as const;
  const info: Extract<Reply, { type: "oidcInfo" }> = {
    type: "oidcInfo", snapshot: "displayed", revoked: false, state: "login", issuer: "https://issuer.example",
    eligible: false, share: false, revision: 0, reason: null,
  };
  const flow = {
    info,
    selection,
    host,
    failure: "oidcLogin",
    oidc: undefined as boolean | undefined,
    progress: vi.fn(async (): Promise<Reply> => ({ type: "oidcProgress", complete: false })),
    read: vi.fn(async (): Promise<Reply> => info),
    commands: (type: Command["type"]) => host.call.mock.calls.filter(([cmd]) => cmd.type === type),
  };
  host.call.mockImplementation(async (cmd) => {
    switch (cmd.type) {
      case "localChoices": {
        const choices = await fallback(cmd);
        if (choices.type === "localChoices") choices.saved.push({ selection, label: "Production" });
        return choices;
      }
      case "connect":
        if (cmd.selection.type === "local") {
          if (flow.failure) throw { code: flow.failure };
          return { ...protocol.reply, type: "connected", oidc: flow.oidc };
        }
        break;
      case "oidcInfo":
        return flow.read();
      case "oidcBegin":
        return { type: "oidcStarted", attempt: "attempt" };
      case "oidcStatus":
        return flow.progress();
      case "oidcCancel":
      case "oidcRetrySave":
        return { type: "oidcDone" };
    }
    return fallback(cmd);
  });
  return flow;
}
