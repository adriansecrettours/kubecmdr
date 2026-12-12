import type { Row } from "./host";

export const nodeHeaders = {
  ipAddress: "IP Address",
  kubeVersion: "Kube Version",
  schedulable: "Schedulable",
  conditions: "Conditions",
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

function value(row: Row, key: NodeSort) {
  if (key === "conditions") return conditions(row).join(" ");
  return row.node?.[key] ?? "";
}

export function compareNodes(a: Row, b: Row, key: NodeSort) {
  return collator.compare(String(value(a, key)), String(value(b, key)));
}

export function nodeCell(row: Row, key: NodeSort) {
  const { node } = row;
  if (key === "conditions") {
    const [status, ...warnings] = conditions(row);
    const tone =
      status === "Ready" ? "ok" : status === "NotReady" ? "error" : "unknown";
    return (
      <div className="node-conditions">
        <span className={`node-badge ${tone}`}>{status}</span>
        {warnings.map((warning) => (
          <span key={warning} className="node-badge warning">
            {warning}
          </span>
        ))}
      </div>
    );
  }
  if (!node) return "—";
  if (key === "schedulable")
    return node.schedulable ? (
      <span className="node-badge ok">Yes</span>
    ) : (
      <span className="node-badge warning">No</span>
    );
  return node[key] ?? "—";
}
