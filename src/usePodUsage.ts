import { useEffect, useMemo, useState } from "react";
import type { Host, PodUsageSample, Row, View } from "./host";
import { sample as sampleTime } from "./metrics";
import { payloads } from "./transport";

type Samples = ReadonlyMap<string, PodUsageSample>;
const empty: Samples = new Map();

export function usePodUsage(
  host: Host,
  view: View | undefined,
  namespaces?: string[],
): Samples {
  const scopeKey = namespaces?.join(",") ?? "";
  const selection = useMemo(
    () => ({ host, view, scopeKey }),
    [host, view, scopeKey],
  );
  const [result, setResult] = useState<{
    selection: typeof selection;
    samples: Samples;
  }>();
  useEffect(() => {
    const { view, scopeKey, host } = selection;
    if (!view) return;
    const controller = new AbortController();
    const { signal } = controller;
    const scopes = scopeKey
      ? [...new Set(scopeKey.split(","))]
      : [view.namespace];
    const pending = new Set<string | null>();
    const batches = new Map<string | null, PodUsageSample[]>();
    async function read(namespace: string | null) {
      if (!view || pending.has(namespace)) return;
      pending.add(namespace);
      let samples: PodUsageSample[] = [];
      try {
        for await (const data of payloads(
          host,
          { type: "podUsage", view: { ...view, namespace } },
          signal,
        )) {
          if (data.type === "podUsage") samples = data.samples;
          break;
        }
      } catch {
        // Metrics are optional. A failed scope must not affect the pod watch.
        samples = [];
      } finally {
        pending.delete(namespace);
      }
      if (signal.aborted) return;
      batches.set(namespace, samples);
      const next = new Map<string, PodUsageSample>();
      for (const [scope, batch] of batches) {
        for (const item of batch) {
          if (scope === null || item.namespace === scope)
            next.set(item.namespace + "/" + item.name, item);
        }
      }
      setResult({ selection, samples: next });
    }
    const poll = () => scopes.forEach((ns) => void read(ns));
    poll();
    const timer = setInterval(poll, 15000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [selection]);
  return result?.selection === selection ? result.samples : empty;
}

const unknown = { cpu: null, memory: null };
export function usageFor(
  row: Row,
  sample: PodUsageSample | undefined,
  now: number,
) {
  if (
    !sample ||
    !row.pod ||
    sample.namespace !== row.namespace ||
    sample.name !== row.name ||
    (sample.uid != null && sample.uid !== row.uid)
  )
    return unknown;
  const reading = sampleTime(sample.timestamp, now);
  const created = Date.parse(row.createdAt ?? "");
  if (
    !reading ||
    reading.stale ||
    reading.time < created ||
    (!sample.uid && (!Number.isFinite(created) || reading.time === created))
  )
    return unknown;
  const running = row.pod.containers.filter((c) => c.running);
  const entries = new Map(sample.containers.map((c) => [c.name, c]));
  if (!running.length || running.some((c) => !entries.has(c.name)))
    return unknown;
  function total(key: "cpu" | "memory", scale: number) {
    let n = 0;
    for (const c of running) {
      const value = entries.get(c.name)?.[key];
      if (value == null || !Number.isFinite(value) || value < 0) return null;
      n += value;
    }
    return n * scale;
  }
  return { cpu: total("cpu", 1000), memory: total("memory", 1024) };
}
