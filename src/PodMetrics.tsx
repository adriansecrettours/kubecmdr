import { formatTimestamp } from "./timestamp";
import { CloudGraphs, useCloudHistory } from "./CloudGraphs";
import { Cpu, MemoryStick, RefreshCw } from "lucide-react";
import type { Host, ObjectRef } from "./host";
import { amount, useMetrics } from "./metrics";
import { Trend } from "./Trend";

export function PodMetrics({ host, object, gke, highlight }: { highlight?: string; host: Host; object: ObjectRef; gke: boolean }) {
  const cloud = useCloudHistory(host, object, gke);
  const { result, history, pending, error, refresh } = useMetrics(host, object);
  const pod = result?.type === "podMetrics" ? result : undefined;
  const warning =
    error ??
    (pod &&
      (!pod.reading
        ? "No valid sample time available."
        : pod.reading.stale
          ? "This sample is older than 2 minutes."
          : pod.partial
            ? "Some running containers are missing. Pod totals are unavailable."
            : !pod.containers.length
              ? "No container samples returned."
              : pod.point.cpu === null || pod.point.memory === null
                ? "Some usage values are missing."
                : undefined));
  return (
    <section className="pod-metrics" aria-label="Pod metrics" aria-busy={pending}>
      <div className="line">
        <small>
          {pod?.reading && "Sampled " + formatTimestamp(pod.reading.time) + " · "}
          {pending ? "Refreshing…" : cloud.data ? "Containers · 30s" : "Auto-refresh · 30s"}
        </small>
        <button
          disabled={pending}
          onClick={() => {
            refresh();
            cloud.refresh();
          }}
          aria-label="Refresh pod metrics"
        >
          <RefreshCw />
          Refresh
        </button>
      </div>
      {gke && <CloudGraphs cloud={cloud} />}
      {warning && <p role="alert">{warning}</p>}
      {!cloud.data && history.length > 0 && (
        <div className="metrics pod-charts">
          {(["cpu", "memory"] as const).map((field) => {
            const cpu = field === "cpu";
            const label = cpu ? "CPU usage" : "Memory working set";
            const unit = cpu ? "mCPU" : "MiB";
            const factor = cpu ? 1000 : 1024;
            const value = pod?.point[field];
            return (
              <section key={field} className="metric">
                <h2>
                  {cpu ? <Cpu /> : <MemoryStick />}
                  {label}
                </h2>
                <strong>{value == null ? "—" : amount(value * factor) + " " + unit}</strong>
                <Trend field={field} label={label} history={history} factor={factor} unit={unit} />
              </section>
            );
          })}
        </div>
      )}
      {pod && pod.containers.length > 0 && (
        <div className="node-list">
          <table aria-label="Container metrics">
            <thead>
              <tr>
                <th>Container</th>
                <th>CPU (mCPU)</th>
                <th>Working set (MiB)</th>
              </tr>
            </thead>
            <tbody>
              {pod.containers.map((c) => (
                <tr key={c.name} aria-current={highlight === c.name ? true : undefined}>
                  <td>{c.name}</td>
                  <td>{amount(c.cpu === null ? null : c.cpu * 1000)}</td>
                  <td>{amount(c.memory === null ? null : c.memory * 1024)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
