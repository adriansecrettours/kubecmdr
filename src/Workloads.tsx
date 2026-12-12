import type { ReactElement } from "react";
import type { WorkloadChart, WorkloadStatus } from "./host";
import type { useWorkloads } from "./useWorkloads";

export type SelectWorkload = (resource: string, status: WorkloadStatus) => void;

const colors: Record<WorkloadStatus, string> = {
  running: "#169879",
  ready: "#169879",
  scheduled: "#169879",
  succeeded: "#12604c",
  pending: "#ee9b19",
  suspended: "#b55b09",
  terminating: "#ffcd65",
  failed: "#9b2039",
  error: "#d94b51",
  notReady: "#fc8b7e",
  unknown: "#77869b",
};

export function statusLabel(status: WorkloadStatus) {
  return status === "notReady" ? "Not ready" : status[0].toUpperCase() + status.slice(1);
}

function reason(code: string | null) {
  if (code === "forbidden") return "Access denied";
  if (code === "unauthorized") return "Authentication failed";
  if (!code || code === "notFound") return "Resource not found";
  if (code === "invalidResponse") return "Invalid or incomplete list";
  return "List failed (" + code + ")";
}

function Donut({ chart, onSelect }: { chart: WorkloadChart; onSelect: SelectWorkload }) {
  const { kind, resource, counts, error } = chart;
  if (!resource || error) return <small>Unavailable · {reason(error)}</small>;

  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const fontSize = Math.min(24, 100 / String(total).length);
  let start = 0;
  const segments = (Object.keys(colors) as WorkloadStatus[]).flatMap((status) => {
    const count = counts[status];
    if (!count) return [];
    const offset = -(start * 100) / total;
    start += count;
    return [
      {
        status,
        count,
        offset,
        color: colors[status],
        label: statusLabel(status),
        select: () => onSelect(resource, status),
      },
    ];
  });

  return (
    <>
      <svg viewBox="0 0 100 100" role="img" aria-label={kind + "s, " + total + " total"}>
        <g transform="rotate(-90 50 50)" fill="none" strokeWidth="9">
          {!total && <circle cx="50" cy="50" r="44" stroke="var(--line)" />}
          {segments.map(({ status, count, offset, color, label, select }) => (
            <circle
              key={status}
              cx="50"
              cy="50"
              r="44"
              pathLength="100"
              stroke={color}
              strokeDasharray={(count * 100) / total + " 100"}
              strokeDashoffset={offset}
              onClick={select}
            >
              <title>{label + " " + count}</title>
            </circle>
          ))}
        </g>
        <text
          x="50"
          y={50 + fontSize / 3}
          textAnchor="middle"
          fill="currentColor"
          fontSize={fontSize}
          fontWeight="600"
        >
          {total}
        </text>
      </svg>
      {segments.map(({ status, count, color, label, select }) => (
        <button key={status} aria-label={kind + "s, " + label + ", " + count} onClick={select}>
          <i style={{ background: color }} />
          {label}
          <b>{count}</b>
        </button>
      ))}
    </>
  );
}

export function Workloads({
  data,
  error,
  onSelect,
}: ReturnType<typeof useWorkloads> & {
  onSelect: SelectWorkload;
}): ReactElement {
  return (
    <section className="workloads" aria-label="Workloads">
      <div className="line node-heading">
        <h2>Workloads</h2>
        <small>All namespaces · Select a status to see matching resources</small>
      </div>
      {error ? (
        <p role="alert">Workloads unavailable · {error}</p>
      ) : !data ? (
        <p>Loading workloads…</p>
      ) : (
        <div className="workload-grid">
          {data.charts.map((chart) => (
            <article key={chart.kind} aria-label={chart.kind + "s"}>
              <h3>{chart.kind}s</h3>
              <Donut chart={chart} onSelect={onSelect} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
