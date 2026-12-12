import { useEffect, useState, type ReactNode } from "react";
import { Cpu, MemoryStick, RefreshCw, Server } from "lucide-react";
import type { Active } from "./App";
import type { ClusterSnapshot, Host, NodeSummary } from "./host";
import { message, payloads } from "./transport";

function useSnapshot(host: Host, connection: string) {
  const [generation, setGeneration] = useState(1);
  const [result, setResult] = useState<{ data: ClusterSnapshot; checked: number }>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(true);
  function refresh() {
    setPending(true);
    setGeneration((n) => n + 1);
  }
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const request = { type: "clusterInfo", view: { connection, generation } } as const;
        for await (const data of payloads(host, request, signal)) {
          if (data.type !== "clusterInfo") break;
          setResult({ data, checked: Date.now() });
          setError("");
          return;
        }
        throw new Error("No cluster snapshot received.");
      } catch (e) {
        if (!signal.aborted) {
          setResult(undefined);
          setError(message(e));
        }
      } finally {
        if (!signal.aborted) {
          setPending(false);
          timer = setTimeout(refresh, 30000);
        }
      }
    }
    void read();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [host, connection, generation]);
  return { result, error, pending, refresh };
}

const numbers = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
function amount(n: number | null) {
  return n === null ? "—" : n > 0 && n < 0.01 ? "<0.01" : numbers.format(n);
}

function sample(node: NodeSummary, checked: number) {
  const time = Date.parse(node.timestamp ?? "");
  if (!Number.isFinite(time) || time > checked + 60000) return null;
  return { time, stale: checked - time > 120000 };
}

function Metric({
  label,
  icon,
  value,
  detail,
  percent,
  partial,
}: {
  label: string;
  icon: ReactNode;
  value: string;
  detail: string;
  percent?: number;
  partial?: string;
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
    </section>
  );
}

type Row = NodeSummary & { sample: ReturnType<typeof sample> };

function Usage({ rows, resource }: { rows: Row[]; resource: "cpu" | "memory" }) {
  const cpu = resource === "cpu";
  const format = (n: number) => amount(n) + (cpu ? (n === 1 ? " core" : " cores") : " GiB");
  let used = 0,
    total = 0,
    reporting = 0,
    known = 0;
  for (const row of rows) {
    const capacity = cpu ? row.allocatableCpu : row.allocatableMemory;
    const usage = row[resource];
    if (capacity !== null) {
      total += capacity;
      known++;
    }
    if (usage !== null && row.sample && !row.sample.stale) {
      used += usage;
      reporting++;
    }
  }
  const complete = reporting === rows.length && known === rows.length;
  return (
    <Metric
      label={cpu ? "CPU usage" : "Memory working set"}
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
    />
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

function Dashboard({ data, checked }: { data: ClusterSnapshot; checked: number }) {
  const { nodes, nodesError, metricsError } = data;
  const rows = nodes.map((n) => ({ ...n, sample: sample(n, checked) }));
  const ready = rows.filter((n) => n.ready).length;
  const unknown = rows.filter((n) => n.ready === null).length;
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
      <div className="metrics">
        <Metric
          label="Ready nodes"
          icon={<Server />}
          value={nodesError ? "—" : (count > 0 && unknown === count ? "—" : ready) + " / " + count}
          detail={
            nodesError ? "Total unavailable" : unknown ? unknown + " unknown" : "Ready / total"
          }
          percent={!nodesError && count && !unknown ? (ready / count) * 100 : undefined}
        />
        <Usage rows={rows} resource="cpu" />
        <Usage rows={rows} resource="memory" />
      </div>
      {count === 0 ? (
        <p className="empty">{nodesError ? "No node data available." : "No nodes found."}</p>
      ) : (
        <>
          <div className="line node-heading">
            <h2>Nodes</h2>
            <small>Usage / allocatable</small>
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
                      {amount(n.cpu)} / {amount(n.allocatableCpu)}
                    </td>
                    <td>
                      {amount(n.memory)} / {amount(n.allocatableMemory)}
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
  children,
}: {
  host: Host;
  active: Active;
  children: ReactNode;
}) {
  const { selection, connection } = active;
  const { result, error, pending, refresh } = useSnapshot(host, connection);
  return (
    <>
      <div className="line toolbar info-toolbar">
        {children}
        <span role="status">{pending ? "Refreshing…" : "Auto-refresh · 30s"}</span>
        <button
          className="action"
          disabled={pending}
          onClick={refresh}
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
          {result && <small>Checked {new Date(result.checked).toLocaleTimeString()}</small>}
        </div>
        {error && <p role="alert">{error}</p>}
        {result && <Dashboard {...result} />}
      </div>
    </>
  );
}
