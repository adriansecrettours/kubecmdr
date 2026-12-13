import { StatusBadge } from "./StatusBadge";
import { NodeAllocation, allocationFor } from "./NodeAllocation";
import type { NodeSummary, Row, WorkloadSnapshot } from "./host";

export const nodeHeaders = {
  ipAddress: "IP Address",
  kubeVersion: "Kube Version",
  schedulable: "Schedulable",
  conditions: "Conditions",
  nodeCpu: "CPU (cores)",
  nodeMemory: "Memory (GiB)",
};
export type NodeSort = keyof typeof nodeHeaders;
export function isNodeSort(key: string): key is NodeSort {
  return key in nodeHeaders;
}

const collator = new Intl.Collator("en", { numeric: true });

function conditions({ status, node }: Row) {
  const readiness = node?.readiness ?? status;
  const warnings = node?.warnings ?? [];
  return [
    readiness,
    ...(status === "Terminating" ? [status] : []),
    ...warnings,
  ];
}

export type NodeMetrics = {
  nodes: Map<string, NodeSummary>;
  allocations?: WorkloadSnapshot["allocations"];
};

type NodeField = Exclude<NodeSort, "nodeCpu" | "nodeMemory">;

function value(row: Row, key: NodeField) {
  if (key === "conditions") return conditions(row).join(" ");
  return row.node?.[key] ?? "";
}

export function compareNodes(
  a: Row,
  b: Row,
  key: NodeSort,
  descending: boolean,
  metrics?: NodeMetrics,
) {
  const direction = descending ? -1 : 1;
  if (key === "nodeCpu" || key === "nodeMemory") {
    const field = key === "nodeCpu" ? "cpu" : "memory";
    const left = metrics?.nodes.get(a.name)?.[field] ?? null;
    const right = metrics?.nodes.get(b.name)?.[field] ?? null;
    if (left === null || right === null)
      return Number(left === null) - Number(right === null);
    return (left - right) * direction;
  }
  return (
    direction * collator.compare(String(value(a, key)), String(value(b, key)))
  );
}

export function nodeCell(row: Row, key: NodeSort, metrics?: NodeMetrics) {
  if (key === "nodeCpu" || key === "nodeMemory") {
    const reading = metrics?.nodes.get(row.name);
    if (!reading) return "—";
    const field = key === "nodeCpu" ? "cpu" : "memory";
    return (
      <NodeAllocation
        compact
        usage={reading[field]}
        capacity={
          field === "cpu" ? reading.allocatableCpu : reading.allocatableMemory
        }
        allocation={allocationFor(metrics?.allocations, row.name, field)}
      />
    );
  }
  const { node } = row;
  if (key === "conditions") {
    const [status, ...warnings] = conditions(row);
    return (
      <div className="node-conditions">
        <StatusBadge label={status} />
        {warnings.map((warning) => (
          <StatusBadge key={warning} label={warning} tone="warning" />
        ))}
      </div>
    );
  }
  if (!node) return "—";
  if (key === "schedulable")
    return node.schedulable ? (
      <StatusBadge label="Yes" tone="good" />
    ) : (
      <StatusBadge label="No" tone="warning" />
    );
  return node[key] ?? "—";
}
