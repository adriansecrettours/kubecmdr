import { useEffect, useRef, useState } from "react";
import type { Host, ModelInput, ModelResult, View } from "./host";
import { message, payloads } from "./transport";

type Query = Omit<ModelInput["query"], "now">;
// Mounted for a single view. Reduce feed changes serially. A pending
// search on an older snapshot must never overwrite a later change.
export function useRows(host: Host, view: View, query: Query) {
  const [result, setResult] = useState<ModelResult>();
  const [status, setStatus] = useState("Loading…");
  const [error, setError] = useState("");
  const latest = useRef(query);
  const revision = useRef(0);
  const current = useRef<ModelResult>(undefined);

  useEffect(() => {
    latest.current = query;
    let active = true;
    async function project() {
      const model = current.current;
      const initial = ++revision.current;
      if (!model) return;
      try {
        const next = await host.evaluate({
          state: model.state,
          change: null,
          query: { ...query, now: new Date().toISOString() },
        });
        if (active && initial === revision.current) setResult(next);
      } catch (e) {
        if (active && initial === revision.current) setError(message(e));
      }
    }
    void project();
    const timer = setInterval(project, 60000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [host, query]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      let ended = false;
      for await (const p of payloads(host, { type: "view", view }, signal)) {
        if (signal.aborted) return;
        if (p.type === "status") setStatus(p.message === "Watching" ? "Live" : p.message);
        if (p.type === "end") {
          ended = true;
          setStatus("Manual refresh");
        }
        if (p.type !== "change") continue;
        let applied = latest.current;
        let model = await host.evaluate({
          state: current.current?.state ?? { generation: null, resourceVersion: null, objects: {} },
          change: p.change,
          query: { ...applied, now: new Date().toISOString() },
        });
        // Search may have changed during reduction, including before the first snapshot.
        while (!signal.aborted && applied !== latest.current) {
          applied = latest.current;
          model = await host.evaluate({
            state: model.state,
            change: null,
            query: { ...applied, now: new Date().toISOString() },
          });
        }
        if (signal.aborted) return;
        revision.current++;
        current.current = model;
        setResult(model);
        setError("");
        if (p.change.type === "snapshot") setStatus("Loaded");
      }
      if (!ended && !signal.aborted) setStatus("Disconnected · stale");
    }
    read().catch((e) => {
      if (!signal.aborted) {
        setStatus(current.current ? "Stale" : "Unavailable");
        setError(message(e));
      }
    });
    return () => controller.abort();
  }, [host, view]);
  return { result, status, error };
}
