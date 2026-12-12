import { useEffect, useState } from "react";
import type { ClusterSnapshot, Host, ObjectRef, PodSnapshot } from "./host";
import { message, payloads } from "./transport";

const numbers = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
export function amount(n: number | null) {
  return n === null ? "—" : n > 0 && n < 0.01 ? "<0.01" : numbers.format(n);
}

export type Point = {
  checked: number;
  ready: number | null;
  cpu: number | null;
  memory: number | null;
};

export function sample(timestamp: string | null, checked: number) {
  const time = Date.parse(timestamp ?? "");
  if (!Number.isFinite(time) || time > checked + 60000) return null;
  return { time, stale: checked - time > 120000 };
}

function summarize(data: ClusterSnapshot | PodSnapshot, checked: number) {
  const point: Point = { checked, ready: null, cpu: null, memory: null };
  if (data.type === "podMetrics") {
    const reading = sample(data.timestamp, checked);
    const { containers } = data;
    if (!data.partial && reading && !reading.stale && containers.length) {
      for (const key of ["cpu", "memory"] as const) {
        if (containers.every((c) => c[key] !== null)) {
          point[key] = containers.reduce((sum, c) => sum + c[key]!, 0);
        }
      }
    }
    return { type: data.type, containers, partial: data.partial, reading, point };
  }

  const rows = data.nodes.map((n) => ({ ...n, sample: sample(n.timestamp, checked) }));
  const ready = rows.filter((n) => n.ready).length;
  const unknown = rows.filter((n) => n.ready === null).length;
  if (!data.nodesError && !unknown && rows.length) point.ready = ready;
  const usage = (resource: "cpu" | "memory") => {
    let used = 0,
      total = 0,
      reporting = 0,
      known = 0;
    for (const row of rows) {
      const capacity = resource === "cpu" ? row.allocatableCpu : row.allocatableMemory;
      if (capacity !== null) {
        total += capacity;
        known++;
      }
      const value = row[resource];
      if (value !== null && row.sample && !row.sample.stale) {
        used += value;
        reporting++;
      }
    }
    // Never draw a drop in cluster usage when a node stops reporting.
    if (!data.nodesError && !data.metricsError && reporting && reporting === rows.length)
      point[resource] = used;
    return { used, total, known, reporting };
  };
  return {
    type: data.type,
    rows,
    ready,
    unknown,
    nodesError: data.nodesError,
    metricsError: data.metricsError,
    cpu: usage("cpu"),
    memory: usage("memory"),
    point,
  };
}

export type Summary = ReturnType<typeof summarize>;
type Snapshot = { result?: Summary; history: Point[]; error?: string };

// Retain only aggregates for the active view. A break in polling starts a new line.
export function appendReading(history: Point[], point: Point) {
  return [
    ...history
      .filter((p) => p.checked >= point.checked - 3600000 && p.checked < point.checked)
      .slice(-239),
    point,
  ];
}

function metricError(e: unknown, pod: boolean) {
  if (pod && e && typeof e === "object" && "code" in e) {
    if (e.code === "forbidden")
      return "Access denied. Reading this Pod requires get on pods in metrics.k8s.io and the core API.";
    if (e.code === "notFound")
      return "Pod metrics unavailable. Check the Metrics API and whether this Pod is still running.";
    if (e.code === "unauthorized") return "Authentication failed. Reconnect to the cluster.";
  }
  return message(e);
}

export function useMetrics(host: Host, target: string | ObjectRef) {
  const [generation, setGeneration] = useState(1);
  const [snapshot, setSnapshot] = useState<Snapshot>({ history: [] });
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
      const request =
        typeof target === "string"
          ? ({ type: "clusterInfo", view: { connection: target, generation } } as const)
          : ({ type: "podMetrics", object: target } as const);
      try {
        for await (const data of payloads(host, request, signal)) {
          if (signal.aborted) return;
          if (data.type !== request.type) break;
          const result = summarize(data, Date.now());
          setSnapshot((prev) => ({ result, history: appendReading(prev.history, result.point) }));
          return;
        }
        throw new Error("No metrics received.");
      } catch (e) {
        if (!signal.aborted) {
          const gap = { checked: Date.now(), ready: null, cpu: null, memory: null };
          const error = metricError(e, request.type === "podMetrics");
          setSnapshot((prev) => ({ error, history: appendReading(prev.history, gap) }));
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
  }, [host, target, generation]);
  return { ...snapshot, pending, refresh };
}
