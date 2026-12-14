import { useMemo } from "react";
import { autoscalers, useAutoscalerMatcher } from "./autoscalerUsage";
import { AllocationTrack } from "./AllocationTrack";
import type {
  Host,
  Kind,
  ModelResult,
  PodUsageSample,
  Resource,
  Row,
  View,
} from "./host";
import type { RouteRow } from "./routeRows";
import { amount } from "./metrics";
import { podSelectorIndex } from "./podSelector";
import { list } from "./podDetails";
import { podReferences } from "./podReferences";
import { quantity, record, text } from "./resourceValues";
import { usageFor, usePodUsage } from "./usePodUsage";
import { useInventory } from "./useRows";

type Field = "cpu" | "memory";
type Reading = {
  usage: number | null;
  requested: number | null;
  limit: number | null;
};
type Totals = Record<Field, Reading>;
export type WorkloadUsage = Map<string, Totals>;
const groups = new Map([
  ["Deployment", "apps"],
  ["StatefulSet", "apps"],
  ["DaemonSet", "apps"],
  ["ReplicaSet", "apps"],
  ["Job", "batch"],
  ["CronJob", "batch"],
]);

// Related resources needed to resolve a table row to its pods.
const intermediates = new Map([
  ["Deployment", "ReplicaSet"],
  ["CronJob", "Job"],
  ["Ingress", "Service"],
]);

function isGatewayRoute(kind: Kind) {
  return (
    kind.namespaced &&
    kind.group === gatewayGroup &&
    (kind.kind === "HTTPRoute" || kind.kind === "GRPCRoute") &&
    kind.plural === kind.kind.toLowerCase() + "s"
  );
}

const selectorFields = new Map([
  ["NetworkPolicy", "podSelector"],
  ["PodDisruptionBudget", "selector"],
]);

const namespaceResources = new Set(["ResourceQuota", "LimitRange"]);

function isReferencedConfig(kind: string) {
  return kind === "ConfigMap" || kind === "Secret";
}

function supportsUsage(kind: Kind) {
  if (namespaceResources.has(kind.kind) || isReferencedConfig(kind.kind)) {
    return (
      kind.group === "" &&
      kind.version === "v1" &&
      kind.namespaced &&
      kind.plural === kind.kind.toLowerCase() + "s"
    );
  }
  const autoscaler = autoscalers.get(kind.kind);
  if (autoscaler)
    return (
      kind.namespaced &&
      kind.group === autoscaler.group &&
      kind.plural === kind.kind.toLowerCase() + "s"
    );
  if (kind.kind === "Ingress") {
    return (
      kind.namespaced &&
      kind.plural === "ingresses" &&
      (kind.group === "networking.k8s.io" || kind.group === "extensions")
    );
  }
  if (kind.kind === "PodDisruptionBudget") {
    return (
      kind.namespaced &&
      kind.group === "policy" &&
      kind.version === "v1" &&
      kind.plural === "poddisruptionbudgets"
    );
  }
  if (kind.kind === "NetworkPolicy") {
    return (
      kind.namespaced &&
      kind.group === "networking.k8s.io" &&
      kind.version === "v1" &&
      kind.plural === "networkpolicies"
    );
  }
  if (kind.kind === "Service") {
    return (
      kind.group === "" &&
      kind.version === "v1" &&
      kind.plural === "services" &&
      kind.namespaced
    );
  }
  if (kind.kind === "Namespace") {
    return (
      kind.group === "" &&
      kind.version === "v1" &&
      kind.plural === "namespaces" &&
      !kind.namespaced
    );
  }
  return (
    kind.namespaced &&
    groups.get(kind.kind) === kind.group &&
    kind.plural === kind.kind.toLowerCase() + "s"
  );
}

function useUsageSources(
  host: Host,
  view: Omit<View, "resource"> | undefined,
  namespaces: string[] | undefined,
  kinds: Kind[],
  child?: Kind,
) {
  const pod = kinds.find(
    (k) =>
      k.group === "" &&
      k.version === "v1" &&
      k.kind === "Pod" &&
      k.plural === "pods" &&
      k.namespaced,
  );
  const podView = useMemo(
    () => view && pod && { ...view, resource: pod.id },
    [view, pod],
  );
  const childView = useMemo(
    () => view && child && { ...view, resource: child.id },
    [view, child],
  );
  const pods = useInventory(host, podView, namespaces);
  const children = useInventory(host, childView, namespaces);
  const samples = usePodUsage(host, podView, namespaces);
  return { pods, children, samples };
}

type RouteTargets = Map<string, Set<string>>;

function addTarget(
  targets: RouteTargets,
  namespace: string,
  name: string,
  id: string,
) {
  const key = namespace + "/" + name;
  const ids = targets.get(key) ?? new Set<string>();
  ids.add(id);
  targets.set(key, ids);
}

const gatewayGroup = "gateway.networking.k8s.io";

function isGateway(kind: Kind) {
  return (
    kind.namespaced &&
    kind.group === gatewayGroup &&
    kind.kind === "Gateway" &&
    kind.plural === "gateways"
  );
}

function isGatewayClass(kind: Kind) {
  return (
    !kind.namespaced &&
    kind.group === gatewayGroup &&
    kind.kind === "GatewayClass" &&
    kind.plural === "gatewayclasses"
  );
}

function isIngressClass(kind: Kind) {
  return (
    !kind.namespaced &&
    kind.group === "networking.k8s.io" &&
    kind.kind === "IngressClass" &&
    kind.plural === "ingressclasses"
  );
}

export function needsRoutingInventory(kind: Kind) {
  return isGateway(kind) || isGatewayClass(kind) || isIngressClass(kind);
}

function useClusterInventory(host: Host, view: View, resource?: string) {
  // Routes may attach across namespaces, and classes are cluster-wide.
  const source = useMemo(
    () => (resource ? { ...view, resource, namespace: null } : undefined),
    [view, resource],
  );
  const rows = useInventory(host, source);
  return resource ? rows : null;
}

type RoutingInventory = {
  routes: ModelResult[];
  members?: ModelResult;
};

export function useRoutingInventory(
  host: Host,
  view: View,
  kinds: Kind[],
  kind: Kind,
) {
  const ingressClass = isIngressClass(kind);
  const gatewayClass = isGatewayClass(kind);
  const routeId = (name: string) =>
    ingressClass
      ? undefined
      : kinds.find((k) => k.kind === name && isGatewayRoute(k))?.id;
  const memberKind = ingressClass
    ? (kinds.find(
        (k) =>
          k.kind === "Ingress" &&
          k.group === "networking.k8s.io" &&
          supportsUsage(k),
      ) ?? kinds.find((k) => k.kind === "Ingress" && supportsUsage(k)))
    : gatewayClass
      ? kinds.find(isGateway)
      : undefined;
  const members = useClusterInventory(host, view, memberKind?.id);
  const http = useClusterInventory(host, view, routeId("HTTPRoute"));
  const grpc = useClusterInventory(host, view, routeId("GRPCRoute"));
  return useMemo<RoutingInventory>(() => {
    // Don't report a partial total while a discovered API is unavailable.
    if (
      ((gatewayClass || ingressClass) && !members) ||
      http === undefined ||
      grpc === undefined
    )
      return { routes: [] };
    return {
      routes: [http, grpc].filter((r): r is ModelResult => r !== null),
      members: members ?? undefined,
    };
  }, [gatewayClass, ingressClass, members, http, grpc]);
}

function parentKey(parent: Resource, namespace: string) {
  if (
    (parent.group ?? gatewayGroup) !== gatewayGroup ||
    (parent.kind ?? "Gateway") !== "Gateway" ||
    !text(parent.name)
  )
    return;
  return (text(parent.namespace) || namespace) + "/" + parent.name;
}

function gatewayIds(
  route: Resource,
  namespace: string,
  gateways: Map<string, string>,
) {
  const ids = new Set<string>();
  const reports = list(record(route.status).parents);
  const generation = record(route.metadata).generation;
  for (const parent of list(record(route.spec).parentRefs)) {
    const key = parentKey(parent, namespace);
    const id = key && gateways.get(key);
    if (!id) continue;
    const rejected = reports.some((report) => {
      const ref = record(report.parentRef);
      return (
        parentKey(ref, namespace) === key &&
        ref.sectionName === parent.sectionName &&
        ref.port === parent.port &&
        list(report.conditions).some(
          (c) =>
            c.observedGeneration === generation &&
            (c.type === "Accepted" || c.type === "ResolvedRefs") &&
            c.status === "False",
        )
      );
    });
    if (!rejected) ids.add(id);
  }
  return ids;
}

// Resolve each namespaced Gateway to the table row receiving its pod usage.
// Matching to the class before aggregation counts a shared pod only once.
function gatewayRowKeys(result: ModelResult, members?: ModelResult) {
  const keys = new Map<string, string>();
  const classes = members && new Set(result.rows.map((row) => row.name));
  for (const row of (members ?? result).rows) {
    const key = row.namespace + "/" + row.name;
    if (members && classes) {
      const name = text(
        record(members.state.objects[key]?.spec).gatewayClassName,
      );
      if (classes.has(name)) keys.set(key, name);
    } else {
      keys.set(key, workloadKey(row));
    }
  }
  return keys;
}

function gatewayTargets(result?: ModelResult, inventory?: RoutingInventory) {
  const targets: RouteTargets = new Map();
  if (!result) return targets;
  const gateways = inventory && gatewayRowKeys(result, inventory.members);
  for (const source of inventory?.routes ?? [result]) {
    for (const row of source.rows) {
      if (!row.namespace) continue;
      const route = source.state.objects[row.namespace + "/" + row.name];
      if (!route) continue;
      const ids = gateways
        ? gatewayIds(route, row.namespace, gateways)
        : [workloadKey(row)];
      for (const rule of list(record(route.spec).rules)) {
        if (
          list(rule.filters).some((filter) => filter.type === "RequestRedirect")
        )
          continue;
        for (const backend of list(rule.backendRefs)) {
          if (
            (backend.group ?? "") !== "" ||
            (backend.kind ?? "Service") !== "Service" ||
            backend.weight === 0 ||
            !text(backend.name)
          )
            continue;
          for (const id of ids)
            addTarget(
              targets,
              text(backend.namespace) || row.namespace,
              text(backend.name),
              id,
            );
        }
      }
    }
  }
  return targets;
}

export function useRouteUsage(
  host: Host,
  connection: string,
  generation: number,
  kinds: Kind[],
  namespaces: string[],
  rows: RouteRow[],
) {
  const targets = useMemo(() => {
    const index = new Map<string, Set<string>>();
    for (const { host, rule } of rows) {
      if (rule.filters.some((f) => f.startsWith("RequestRedirect"))) continue;
      for (const backend of rule.backends) {
        if (!backend.serviceName || backend.weight === 0) continue;
        addTarget(index, backend.namespace, backend.serviceName, host);
      }
    }
    return index;
  }, [rows]);
  return useAggregateUsage(
    host,
    connection,
    generation,
    kinds,
    "Routes",
    namespaces,
    undefined,
    targets,
  );
}

export function useWorkloadUsage(
  host: Host,
  view: View,
  namespaces: string[] | undefined,
  kind: Kind,
  kinds: Kind[],
  result?: ModelResult,
  routing?: RoutingInventory,
) {
  const routed = isGatewayRoute(kind) || needsRoutingInventory(kind);
  const ingressClass = isIngressClass(kind);
  const targets = useMemo(() => {
    if (!routed) return undefined;
    if (ingressClass) {
      if (!result || !routing?.members) return new Map<string, Set<string>>();
      return ingressTargets(
        routing.members,
        new Set(result.rows.map((row) => row.name)),
      );
    }
    return gatewayTargets(result, routing);
  }, [routed, ingressClass, result, routing]);
  const enabled = routed || supportsUsage(kind);
  const sourceRows =
    kind.kind === "Service" ||
    kind.kind === "Ingress" ||
    isReferencedConfig(kind.kind) ||
    autoscalers.has(kind.kind) ||
    selectorFields.has(kind.kind)
      ? result
      : undefined;
  const usage = useAggregateUsage(
    host,
    view.connection,
    view.generation,
    kinds,
    enabled ? kind.kind : undefined,
    namespaces ?? (view.namespace ? [view.namespace] : []),
    sourceRows,
    targets,
  );
  return enabled ? usage : undefined;
}

function useAggregateUsage(
  host: Host,
  connection: string,
  generation: number,
  kinds: Kind[],
  kind: string | undefined,
  namespaces: string[],
  sourceRows?: ModelResult,
  targets?: RouteTargets,
) {
  const intermediate = targets ? "Service" : kind && intermediates.get(kind);
  const child = intermediate
    ? kinds.find((k) => k.kind === intermediate && supportsUsage(k))
    : undefined;
  // When the source list is scoped, a route can still name Services outside
  // its own namespace. Watch only the namespaces needed by those backends.
  const scope = JSON.stringify(
    targets && namespaces.length
      ? [...new Set([...targets.keys()].map((k) => k.split("/")[0]))].sort()
      : namespaces,
  );
  const scopes = useMemo<string[]>(() => JSON.parse(scope), [scope]);
  const enabled = !!kind && (!targets || (!!child && targets.size > 0));
  const view = useMemo(
    () =>
      enabled
        ? {
            connection,
            generation,
            namespace: scopes.length === 1 ? scopes[0] : null,
          }
        : undefined,
    [enabled, connection, generation, scopes],
  );
  const { pods, children, samples } = useUsageSources(
    host,
    view,
    scopes.length > 1 ? scopes : undefined,
    kinds,
    child,
  );
  const autoscalerMatch = useAutoscalerMatcher(
    host,
    view,
    scopes.length > 1 ? scopes : undefined,
    kinds,
    sourceRows,
    kind ? autoscalers.get(kind)?.field : undefined,
  );
  return useMemo(
    () =>
      kind
        ? aggregate(
            kind,
            pods,
            children,
            samples,
            Date.now(),
            sourceRows,
            targets,
            autoscalerMatch,
          )
        : new Map<string, Totals>(),
    [kind, pods, children, samples, sourceRows, targets, autoscalerMatch],
  );
}

export function workloadKey(row: Row, kind?: string) {
  // All quota and limit rows in a namespace share one aggregate.
  if (kind && namespaceResources.has(kind) && row.namespace) return row.namespace;
  // Namespace rows are cluster-scoped. Pods refer to them by name.
  return row.namespace === null ? row.name : row.namespace + "/" + row.uid;
}

function controller(obj: Resource, kind: string) {
  const ref = list(record(obj.metadata).ownerReferences).find(
    (r) => r.controller === true,
  );
  if (
    ref?.kind !== kind ||
    !text(ref.apiVersion).startsWith(groups.get(kind) + "/")
  )
    return;
  return text(ref.uid);
}

// Kubernetes schedules the greater of the peak init stage and the app
// containers plus persistent init sidecars. A pod-level setting overrides both.
export function allocation(
  spec: Resource,
  field: Field,
  type: "requests" | "limits",
) {
  const read = (item: Resource) => record(record(item.resources)[type])[field];
  const override = read(spec);
  let value = 0;
  if (override !== undefined) {
    const parsed = quantity(override);
    if (parsed === null) return null;
    value = parsed;
  } else {
    let concurrent = 0;
    for (const [key, init] of [
      ["initContainers", true],
      ["containers", false],
    ] as const) {
      for (const item of list(spec[key])) {
        const raw = read(item);
        const parsed =
          raw === undefined && type === "requests" ? 0 : quantity(raw);
        // Never present a partial limit as the workload's full limit.
        if (parsed === null) return null;
        value = Math.max(value, concurrent + parsed);
        if (!init || item.restartPolicy === "Always") concurrent += parsed;
      }
    }
  }
  const extra = record(spec.overhead)[field];
  const overhead =
    extra === undefined || (type === "limits" && !value) ? 0 : quantity(extra);
  return overhead === null
    ? null
    : (value + overhead) * (field === "cpu" ? 1000 : 1 / 1048576);
}

function sum(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}

// A backend name is scoped to the Ingress namespace. Multiple paths, hosts
// and ports referencing the same Service contribute just one membership.
function ingressTargets(ingresses: ModelResult, classes?: Set<string>) {
  const targets = new Map<string, Set<string>>();
  for (const row of ingresses.rows) {
    const namespace = row.namespace;
    if (!namespace) continue;
    const ingress = ingresses.state.objects[namespace + "/" + row.name];
    const spec = record(ingress?.spec);
    let id = workloadKey(row);
    if (classes) {
      const annotations = record(record(ingress?.metadata).annotations);
      id =
        text(spec.ingressClassName) ||
        text(annotations["kubernetes.io/ingress.class"]);
      if (!classes.has(id)) continue;
    }
    const addBackend = (value: unknown) => {
      const backend = record(value);
      const name =
        text(record(backend.service).name) || text(backend.serviceName);
      if (!name) return;
      addTarget(targets, namespace, name, id);
    };
    addBackend(spec.defaultBackend ?? spec.backend);
    for (const rule of list(spec.rules)) {
      for (const path of list(record(rule.http).paths))
        addBackend(path.backend);
    }
  }
  return targets;
}

// Index each selector once by its first label. A pod can match multiple
// Services, but each candidate must match every label in the same namespace.
function serviceMatcher(
  services: ModelResult,
  targets?: Map<string, Set<string>>,
) {
  type Selector = { ids: Iterable<string>; labels: [string, unknown][] };
  const index = new Map<string, Selector[]>();
  const labelKey = (namespace: string, key: string, value: string) =>
    JSON.stringify([namespace, key, value]);
  for (const row of services.rows) {
    if (!row.namespace) continue;
    const serviceKey = row.namespace + "/" + row.name;
    const ids = targets ? targets.get(serviceKey) : [workloadKey(row)];
    if (!ids) continue;
    const service = services.state.objects[serviceKey];
    const spec = record(service?.spec);
    if (spec.type === "ExternalName") continue;
    const labels = Object.entries(record(spec.selector));
    if (!labels.length || typeof labels[0][1] !== "string") continue;
    const key = labelKey(row.namespace, labels[0][0], labels[0][1]);
    const bucket = index.get(key) ?? [];
    bucket.push({ ids, labels });
    index.set(key, bucket);
  }
  return (namespace: string, pod: Resource) => {
    const labels = record(record(pod.metadata).labels);
    const matches = new Set<string>();
    for (const [key, value] of Object.entries(labels)) {
      if (typeof value !== "string") continue;
      for (const selector of index.get(labelKey(namespace, key, value)) ?? []) {
        if (
          selector.labels.every(
            ([k, v]) => typeof v === "string" && labels[k] === v,
          )
        ) {
          // A pod can be selected by several Services on one route.
          for (const id of selector.ids) matches.add(id);
        }
      }
    }
    return [...matches];
  };
}

function podSelectorMatcher(resources: ModelResult, field: string) {
  const selectors = podSelectorIndex();
  for (const row of resources.rows) {
    if (!row.namespace) continue;
    const resource = resources.state.objects[row.namespace + "/" + row.name];
    selectors.add(
      row.namespace,
      workloadKey(row),
      record(resource?.spec)[field],
    );
  }
  return selectors.match;
}

function referenceMatcher(
  resources: ModelResult,
  kind: "ConfigMap" | "Secret",
) {
  const ids = new Map(
    resources.rows.map((row) => [
      row.namespace + "/" + row.name,
      workloadKey(row),
    ]),
  );
  return (namespace: string, pod: Resource) => {
    const matches: string[] = [];
    for (const name of podReferences(record(pod.spec), kind)) {
      const id = ids.get(namespace + "/" + name);
      if (id) matches.push(id);
    }
    return matches;
  };
}

function aggregate(
  kind: string,
  pods: ModelResult | undefined,
  children: ModelResult | undefined,
  samples: ReadonlyMap<string, PodUsageSample>,
  now: number,
  sourceRows?: ModelResult,
  routeTargets?: Map<string, Set<string>>,
  autoscalerMatch?: ReturnType<typeof useAutoscalerMatcher>,
) {
  const totals: WorkloadUsage = new Map();
  if (!pods) return totals;
  const ingress = kind === "Ingress";
  const targetsByService =
    ingress && sourceRows ? ingressTargets(sourceRows) : routeTargets;
  const services =
    kind === "Service" ? sourceRows : targetsByService && children;
  const selectorField = selectorFields.get(kind);
  let match = autoscalerMatch;
  if (isReferencedConfig(kind) && sourceRows) {
    match = referenceMatcher(sourceRows, kind);
  } else if (selectorField && sourceRows) {
    match = podSelectorMatcher(sourceRows, selectorField);
  } else if (services) {
    match = serviceMatcher(services, targetsByService);
  }
  const intermediate = intermediates.get(kind);
  const owners = new Map<string, string>();
  if (!ingress && intermediate && children) {
    for (const obj of Object.values(children.state.objects)) {
      const meta = record(obj.metadata);
      const uid = controller(obj, kind);
      if (uid) owners.set(meta.namespace + "/" + meta.uid, uid);
    }
  }
  for (const row of pods.rows) {
    const key = row.namespace + "/" + row.name;
    const obj = pods.state.objects[key];
    if (!obj || !row.pod?.containers.some((c) => c.running)) continue;
    const phase = record(obj.status).phase;
    if (phase === "Succeeded" || phase === "Failed") continue;
    if (!row.namespace) continue;
    let ids: string[];
    if (
      autoscalerMatch ||
      isReferencedConfig(kind) ||
      selectorField ||
      kind === "Service" ||
      ingress ||
      routeTargets
    ) {
      if (!match || phase !== "Running") continue;
      ids = match(row.namespace, obj);
      if (!ids.length) continue;
    } else if (kind === "Namespace" || namespaceResources.has(kind)) {
      if (phase !== "Running") continue;
      ids = [row.namespace];
    } else {
      const direct = controller(obj, intermediate ?? kind);
      if (!direct) continue;
      const uid = intermediate
        ? owners.get(row.namespace + "/" + direct)
        : direct;
      if (!uid) continue;
      ids = [row.namespace + "/" + uid];
    }
    const usage = usageFor(row, samples.get(key), now);
    const spec = record(obj.spec);
    const targets = ids.map((id) => {
      const total = totals.get(id) ?? {
        cpu: { usage: 0, requested: 0, limit: 0 },
        memory: { usage: 0, requested: 0, limit: 0 },
      };
      totals.set(id, total);
      return total;
    });
    for (const field of ["cpu", "memory"] as const) {
      const requested = allocation(spec, field, "requests");
      const limit = allocation(spec, field, "limits");
      for (const total of targets) {
        const t = total[field];
        t.usage = sum(t.usage, usage[field]);
        t.requested = sum(t.requested, requested);
        t.limit = sum(t.limit, limit);
      }
    }
  }
  return totals;
}

export function WorkloadCell({
  reading,
  field,
  peak,
}: {
  reading?: Reading;
  field: Field;
  peak: number;
}) {
  if (!reading || reading.usage === null) return "—";
  const { usage, requested, limit } = reading;
  const format = (n: number | null) =>
    n === null ? "—" : amount(n) + (field === "cpu" ? "m" : " Mi");
  const scale = limit || Math.max(peak, requested ?? 0);
  const description = `Usage ${format(usage)}, requests ${format(requested)}, limits ${format(limit)}. Full bar = ${format(scale)}${limit ? " (combined limit)" : " (higher of requests and peak visible usage)"}`;
  return (
    <span
      className="compact-usage node-usage"
      role="group"
      title={description}
      aria-label={description}
    >
      <AllocationTrack
        usage={usage}
        scale={scale}
        requested={requested}
        limit={limit}
      />
      {format(usage)}
    </span>
  );
}
