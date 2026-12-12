import { useEffect, useRef, useState } from "react";
import type { Host, WorkloadSnapshot } from "./host";
import { message, payloads } from "./transport";

type Result = { connection: string; data?: WorkloadSnapshot; error?: string };

export function useWorkloads(host: Host, connection: string) {
  const generation = useRef(0);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Result>();
  const refresh = () => setRevision((n) => n + 1);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const view = { connection, generation: ++generation.current };
    const timer = setTimeout(refresh, 30000);
    setResult((previous) =>
      previous?.connection === connection ? previous : undefined,
    );
    async function read() {
      try {
        for await (const data of payloads(
          host,
          { type: "workloads", view },
          signal,
        )) {
          if (signal.aborted) return;
          if (data.type !== "workloads") break;
          setResult({ connection, data });
          return;
        }
        throw new Error("No workload data received.");
      } catch (error) {
        if (!signal.aborted) setResult({ connection, error: message(error) });
      }
    }
    void read();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [host, connection, revision]);

  const current = result?.connection === connection ? result : undefined;
  return { data: current?.data, error: current?.error, refresh };
}
