import { formatTimestamp } from "./timestamp";
import { useEffect, useState } from "react";
import { Cpu, MemoryStick, Server } from "lucide-react";
import type { Host, MetricHistory, ObjectRef } from "./host";
import { amount } from "./metrics";
import { payloads } from "./transport";
import { Trend } from "./Trend";

function reason(e: unknown, pod: boolean) {
  if (e && typeof e === "object" && "code" in e) {
    switch (e.code) {
      case "forbidden":
        return pod
          ? "Check monitoring.timeSeries.list access and Pod read permissions."
          : "Check monitoring.timeSeries.list access.";
      case "insufficient_scope":
      case "reauthenticate":
      case "unauthorized":
        return "Sign in again with monitoring.read access.";
      case "api_disabled":
        return "Enable the Cloud Monitoring API in the consuming project.";
    }
  }
  return "Refresh to try again.";
}

export function useCloudHistory(host: Host, target: string | ObjectRef, gke: boolean) {
  const [live, setLive] = useState(false);
  const [generation, setGeneration] = useState(1);
  const [data, setData] = useState<MetricHistory>();
  const [notice, setNotice] = useState("");
  const refresh = () => setGeneration((n) => n + 1);
  useEffect(() => {
    if (!gke || live) {
      setData(undefined);
      setNotice("");
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      const request =
        typeof target === "string"
          ? ({ type: "clusterHistory", view: { connection: target, generation } } as const)
          : ({ type: "podHistory", object: target } as const);
      try {
        for await (const payload of payloads(host, request, signal)) {
          if (signal.aborted) return;
          if (payload.type !== "metricHistory") break;
          setData(payload.points.length ? payload : undefined);
          setNotice(
            !payload.points.length
              ? "No history yet. Showing live readings."
              : payload.partial
                ? "Partial history"
                : "",
          );
          return true;
        }
        throw new Error();
      } catch (e) {
        if (signal.aborted) return;
        setData(undefined);
        setNotice("Showing live readings. " + reason(e, typeof target !== "string"));
        if (e && typeof e === "object" && "retryable" in e && !e.retryable) return;
        return true;
      }
    }
    void read().then((poll) => {
      if (poll && !signal.aborted) timer = setTimeout(refresh, 60000);
    });
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [host, target, gke, live, generation]);
  return {
    data: live ? undefined : data,
    notice,
    live,
    setLive,
    refresh,
    pod: typeof target !== "string",
  };
}

export function CloudGraphs({ cloud }: { cloud: ReturnType<typeof useCloudHistory> }) {
  const { data, notice, pod, live, setLive } = cloud;
  const history = data?.points.map(({ timestamp, ...values }) => ({
    checked: timestamp,
    ...values,
  }));
  const fields = pod ? (["cpu", "memory"] as const) : (["ready", "cpu", "memory"] as const);
  return (
    <>
      <div className="line graph-source" role="group" aria-label="Graph source">
        <button aria-pressed={!live} onClick={() => setLive(false)}>
          Cloud Monitoring · 1h
        </button>
        <button aria-pressed={live} onClick={() => setLive(true)}>
          Live
        </button>
        {!live && <small>{notice || (data ? "1 min intervals" : "Loading history…")}</small>}
      </div>
      {data && history && (
        <div className={pod ? "metrics pod-charts" : "metrics"}>
          {fields.map((field) => {
            const ready = field === "ready";
            const cpu = field === "cpu";
            const label = ready ? "Ready nodes" : cpu ? "CPU usage" : "Memory used";
            const unit = ready ? "nodes" : cpu ? (pod ? "mCPU" : "cores") : pod ? "MiB" : "GiB";
            const factor = !pod ? 1 : cpu ? 1000 : 1024;
            const latest = [...history].reverse().find((p) => p[field] !== null);
            const value = latest?.[field];
            return (
              <section key={field} className="metric">
                <h2>
                  {ready ? <Server /> : cpu ? <Cpu /> : <MemoryStick />}
                  {label}
                </h2>
                <strong>
                  {value == null
                    ? "—"
                    : amount(value * factor) +
                      (ready ? "" : value === 1 && unit === "cores" ? " core" : " " + unit)}
                </strong>
                <small>
                  {latest
                    ? "Last sample · " + formatTimestamp(latest.checked)
                    : "No samples"}
                </small>
                <Trend
                  field={field}
                  label={label}
                  history={history}
                  unit={unit}
                  factor={factor}
                  windowEnd={data.end}
                />
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
