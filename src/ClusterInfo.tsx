import { CloudGraphs, useCloudHistory } from "./CloudGraphs";
import type { ReactNode } from "react";
import { Cpu, MemoryStick, RefreshCw, Server } from "lucide-react";
import type { Active } from "./App";
import type { Allocation, Host, WorkloadSnapshot } from "./host";
import { Workloads, type SelectWorkload } from "./Workloads";
import { useWorkloads } from "./useWorkloads";
import { NodeAllocation } from "./NodeAllocation";
import { useMetrics, amount, type Summary, type Point } from "./metrics";
import { Trend } from "./Trend";

type ClusterSummary = Extract<Summary, { type: "clusterInfo" }>;

function Metric({
  label,
  icon,
  value,
  detail,
  percent,
  partial,
  children,
}: {
  label: string;
  icon: ReactNode;
  value: string;
  detail: string;
  percent?: number;
  partial?: string;
  children: ReactNode;
}) {
  return (
    <section className="metric">
      <h2>
        {icon}
        {label}
      </h2>
      <div>
        <strong>{value}</strong>
        {percent !== undefined && <span>{amount(percent)}%</span>}
      </div>
      {percent !== undefined && (
        <meter aria-label={label} min={0} max={100} value={Math.min(100, percent)} />
      )}
      <small>{detail}</small>
      {partial && <small>{partial}</small>}
      {children}
    </section>
  );
}

function Usage({
  summary,
  resource,
  history,
}: {
  summary: ClusterSummary;
  resource: "cpu" | "memory";
  history: Point[];
}) {
  const cpu = resource === "cpu";
  const label = cpu ? "CPU usage" : "Memory working set";
  const format = (n: number) => amount(n) + (cpu ? (n === 1 ? " core" : " cores") : " GiB");
  const { rows } = summary;
  const { used, total, reporting, known } = summary[resource];
  const complete = reporting === rows.length && known === rows.length;
  return (
    <Metric
      label={label}
      icon={cpu ? <Cpu /> : <MemoryStick />}
      value={reporting ? format(used) : "—"}
      percent={complete && total > 0 ? (used / total) * 100 : undefined}
      detail={
        known === rows.length && known > 0
          ? format(total) + " allocatable"
          : "Allocatable unavailable"
      }
      partial={
        reporting > 0 && reporting < rows.length
          ? reporting + " of " + rows.length + " reporting"
          : undefined
      }
    >
      <Trend field={resource} history={history} unit={cpu ? "cores" : "GiB"} label={label} />
    </Metric>
  );
}

function issue(code: string, metrics: boolean) {
  if (code === "forbidden")
    return metrics
      ? "Access denied to nodes in metrics.k8s.io."
      : "Access denied to nodes in the core API.";
  if (code === "unauthorized") return "Authentication failed. Reconnect to the cluster.";
  return metrics ? "Metrics API unavailable." : "Node inventory unavailable.";
}

const emptyAllocation: Allocation = {
  requested: 0,
  limit: null,
  missingLimits: 0,
  invalidLimit: false,
};

function Dashboard({
  summary,
  history,
  allocations,
  children,
}: {
  children: ReactNode;
  summary: ClusterSummary;
  history?: Point[];
  allocations?: WorkloadSnapshot["allocations"];
}) {
  function allocation(name: string, field: "cpu" | "memory") {
    return allocations ? allocations[name]?.[field] ?? emptyAllocation : undefined;
  }
  const { rows, ready, unknown, nodesError, metricsError } = summary;
  const count = rows.length;
  const warnings = [
    nodesError && issue(nodesError, false),
    metricsError && issue(metricsError, true),
    !metricsError &&
      count > 0 &&
      !rows.some((n) => n.cpu !== null || n.memory !== null) &&
      "No usage samples returned.",
    rows.some((n) => n.sample?.stale) && "Samples older than 2 minutes are excluded from totals.",
    rows.some((n) => !n.sample && (n.cpu !== null || n.memory !== null)) &&
      "Samples without a valid timestamp are excluded from totals.",
  ].filter(Boolean);
  return (
    <>
      {warnings.length > 0 && <p role="alert">{warnings.join(" ")}</p>}
      {history && (
        <div className="metrics">
          <Metric
            label="Ready nodes"
            icon={<Server />}
            value={
              nodesError ? "—" : (count > 0 && unknown === count ? "—" : ready) + " / " + count
            }
            detail={
              nodesError ? "Total unavailable" : unknown ? unknown + " unknown" : "Ready / total"
            }
            percent={!nodesError && count && !unknown ? (ready / count) * 100 : undefined}
          >
            <Trend field="ready" history={history} unit="nodes" label="Ready nodes" />
          </Metric>
          <Usage summary={summary} history={history} resource="cpu" />
          <Usage summary={summary} history={history} resource="memory" />
        </div>
      )}
      {children}
      {count === 0 ? (
        <p className="empty">{nodesError ? "No node data available." : "No nodes found."}</p>
      ) : (
        <>
          <div className="line node-heading">
            <h2>Nodes</h2>
            <small className="line allocation-key">
              <span>Usage</span>
              <span className="allocation-request">Requests</span>
              <span className="allocation-limit">Limits</span>
              Full bar = allocatable
            </small>
          </div>
          <div className="node-list">
            <table aria-label="Node metrics">
              <thead>
                <tr>
                  <th>Node</th>
                  <th>Status</th>
                  <th>CPU (cores)</th>
                  <th>Memory (GiB)</th>
                  <th>Sample time</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((n) => (
                  <tr key={n.name}>
                    <td>{n.name}</td>
                    <td>
                      <span
                        className={"health " + (n.ready === null ? "" : n.ready ? "good" : "bad")}
                      >
                        {n.ready === null ? "Unknown" : n.ready ? "Ready" : "Not ready"}
                      </span>
                    </td>
                    <td>
                      <NodeAllocation
                        usage={n.cpu}
                        capacity={n.allocatableCpu}
                        allocation={allocation(n.name, "cpu")}
                      />
                    </td>
                    <td>
                      <NodeAllocation
                        usage={n.memory}
                        capacity={n.allocatableMemory}
                        allocation={allocation(n.name, "memory")}
                      />
                    </td>
                    <td>
                      {n.sample ? (
                        <time
                          dateTime={n.timestamp!}
                          title={n.timestamp!}
                          className={n.sample.stale ? "bad" : ""}
                        >
                          {n.sample.stale
                            ? "Stale · " + new Date(n.sample.time).toLocaleString()
                            : new Date(n.sample.time).toLocaleTimeString()}
                        </time>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

export function ClusterInfo({
  host,
  active,
  onSelect,
  children,
}: {
  host: Host;
  active: Active;
  onSelect: SelectWorkload;
  children: ReactNode;
}) {
  const { selection, connection } = active;
  const gke = selection.type === "google";
  const workloads = useWorkloads(host, connection);
  const cloud = useCloudHistory(host, connection, gke);
  const { result, history, error, pending, refresh } = useMetrics(host, connection);
  const charts = <Workloads {...workloads} onSelect={onSelect} />;
  return (
    <>
      <div className="line toolbar info-toolbar">
        {children}
        <span role="status">
          {pending ? "Refreshing…" : cloud.data ? "Nodes · 30s" : "Auto-refresh · 30s"}
        </span>
        <button
          className="action"
          disabled={pending}
          onClick={() => {
            refresh();
            cloud.refresh();
            workloads.refresh();
          }}
          title="Refresh"
          aria-label="Refresh"
        >
          <RefreshCw />
          <span>Refresh</span>
        </button>
      </div>
      <div className="cluster-info" aria-busy={pending}>
        <div className="line cluster-identity">
          <div>
            <strong>{selection.type === "google" ? selection.cluster : selection.context}</strong>
            <p>
              {selection.type === "google"
                ? selection.project + " · " + selection.location
                : "Kubeconfig context"}
            </p>
          </div>
          {result && <small>Checked {new Date(result.point.checked).toLocaleTimeString()}</small>}
        </div>
        {gke && <CloudGraphs cloud={cloud} />}
        {error && <p role="alert">{error}</p>}
        {result?.type === "clusterInfo" ? (
          <Dashboard
            summary={result}
            history={cloud.data ? undefined : history}
            allocations={workloads.data?.allocations}
          >
            {charts}
          </Dashboard>
        ) : (
          charts
        )}
      </div>
    </>
  );
}
