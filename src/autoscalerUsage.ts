import { useMemo } from "react";
import type { Host, Kind, ModelResult, Resource, View } from "./host";
import { list } from "./podDetails";
import { record, text } from "./resourceValues";
import { podSelectorIndex } from "./podSelector";
import { useInventory } from "./useRows";

export const autoscalers = new Map([
  [
    "HorizontalPodAutoscaler",
    { group: "autoscaling", field: "scaleTargetRef" },
  ],
  [
    "VerticalPodAutoscaler",
    { group: "autoscaling.k8s.io", field: "targetRef" },
  ],
]);

const workloads = new Map([
  ["Deployment", "apps"],
  ["StatefulSet", "apps"],
  ["DaemonSet", "apps"],
  ["ReplicaSet", "apps"],
  ["Job", "batch"],
  ["CronJob", "batch"],
  ["ReplicationController", ""],
]);

function groupOf(ref: Resource) {
  const version = text(ref.apiVersion);
  if (!version) return workloads.get(text(ref.kind));
  return version.includes("/") ? version.split("/")[0] : "";
}

function references(rows: ModelResult, field: string) {
  const targets = [];
  for (const row of rows.rows) {
    const namespace = row.namespace;
    if (!namespace) continue;
    const source = rows.state.objects[namespace + "/" + row.name];
    const ref = record(record(source?.spec)[field]);
    const name = text(ref.name);
    const kind = text(ref.kind);
    const group = groupOf(ref);
    if (!name || !kind || group === undefined) continue;
    targets.push({
      namespace,
      name,
      kind,
      group,
      id: namespace + "/" + row.uid,
    });
  }
  return targets;
}

type Scope = {
  host: Host;
  view?: Omit<View, "resource">;
  namespaces?: string[];
  kinds: Kind[];
  needed: Set<string>;
};

function useWorkloadObjects(
  { host, view, namespaces, kinds, needed }: Scope,
  kind: string,
) {
  const resource =
    needed.has(kind) &&
    kinds.find(
      (k) =>
        k.namespaced &&
        k.kind === kind &&
        k.group === workloads.get(kind) &&
        k.plural === kind.toLowerCase() + "s",
    )?.id;
  const source = useMemo(
    () => (view && resource ? { ...view, resource } : undefined),
    [view, resource],
  );
  return useInventory(host, source, namespaces)?.state.objects;
}

function owner(obj: Resource) {
  return list(record(obj.metadata).ownerReferences).find(
    (ref) => ref.controller === true,
  );
}

function matcher(
  targets: ReturnType<typeof references>,
  inventories: Map<string, Record<string, Resource> | undefined>,
) {
  const selectors = podSelectorIndex();
  const byUid = new Map<string, Set<string>>();
  const direct = new Map<string, Set<string>>();
  function add(index: Map<string, Set<string>>, key: string, id: string) {
    const ids = index.get(key) ?? new Set<string>();
    ids.add(id);
    index.set(key, ids);
  }
  for (const { namespace, kind, group, name, id } of targets) {
    if (workloads.get(kind) !== group) {
      // Custom controllers can own pods directly. Never list arbitrary resources from a targetRef.
      add(direct, [namespace, group, kind, name].join("/"), id);
      continue;
    }
    const target = inventories.get(kind)?.[namespace + "/" + name];
    // A scale selector also covers matching pods without a controller reference.
    const selector = record(target?.spec).selector;
    if (selector != null) {
      selectors.add(
        namespace,
        id,
        kind === "ReplicationController" ? { matchLabels: selector } : selector,
      );
      continue;
    }
    const uid = text(record(target?.metadata).uid);
    if (uid) add(byUid, namespace + "/" + uid, id);
  }
  // Propagate the parent targets to each rollout revision or concurrent Job.
  for (const [kind, parent] of [
    ["ReplicaSet", "Deployment"],
    ["Job", "CronJob"],
  ]) {
    for (const child of Object.values(inventories.get(kind) ?? {})) {
      const ref = owner(child);
      if (!ref || ref.kind !== parent || groupOf(ref) !== workloads.get(parent))
        continue;
      const meta = record(child.metadata);
      const prefix = meta.namespace + "/";
      for (const id of byUid.get(prefix + ref.uid) ?? [])
        add(byUid, prefix + meta.uid, id);
    }
  }
  return (namespace: string, pod: Resource) => {
    const matches = selectors.match(namespace, pod);
    const ref = owner(pod);
    if (!ref) return matches;
    const group = groupOf(ref);
    const ids =
      workloads.get(text(ref.kind)) === group
        ? byUid.get(namespace + "/" + ref.uid)
        : direct.get([namespace, group, ref.kind, ref.name].join("/"));
    if (ids) matches.push(...ids);
    return matches;
  };
}

export function useAutoscalerMatcher(
  host: Host,
  view: Scope["view"],
  namespaces: string[] | undefined,
  kinds: Kind[],
  rows?: ModelResult,
  field?: string,
) {
  const targets = useMemo(
    () => (rows && field ? references(rows, field) : []),
    [rows, field],
  );
  const needed = new Set(
    targets.filter((t) => workloads.get(t.kind) === t.group).map((t) => t.kind),
  );
  if (needed.has("Deployment")) needed.add("ReplicaSet");
  if (needed.has("CronJob")) needed.add("Job");
  const scope = { host, view, namespaces, kinds, needed };
  const deployments = useWorkloadObjects(scope, "Deployment");
  const replicas = useWorkloadObjects(scope, "ReplicaSet");
  const stateful = useWorkloadObjects(scope, "StatefulSet");
  const daemons = useWorkloadObjects(scope, "DaemonSet");
  const jobs = useWorkloadObjects(scope, "Job");
  const cron = useWorkloadObjects(scope, "CronJob");
  const controllers = useWorkloadObjects(scope, "ReplicationController");
  return useMemo(
    () =>
      field
        ? matcher(
            targets,
            new Map([
              ["Deployment", deployments],
              ["ReplicaSet", replicas],
              ["StatefulSet", stateful],
              ["DaemonSet", daemons],
              ["Job", jobs],
              ["CronJob", cron],
              ["ReplicationController", controllers],
            ]),
          )
        : undefined,
    [
      field,
      targets,
      deployments,
      replicas,
      stateful,
      daemons,
      jobs,
      cron,
      controllers,
    ],
  );
}
