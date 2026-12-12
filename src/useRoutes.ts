import { useEffect, useRef, useState } from "react";
import type { Host, RouteSnapshot } from "./host";
import { message, payloads } from "./transport";
import { Interrupted } from "./stream";

type Result = {
  host: Host;
  key: string;
  generation: number;
  snapshot?: RouteSnapshot;
  error?: string;
};
export function useRoutes(
  host: Host,
  connection: string,
  namespaces: string[],
) {
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const [result, setResult] = useState<Result>();
  const scope = JSON.stringify(namespaces);
  const key = JSON.stringify([connection, scope, revision]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const view = { connection, generation: ++generation.current };
    const base = { key, host, generation: view.generation };
    async function read() {
      let snapshot: RouteSnapshot | undefined;
      for await (const data of payloads(
        host,
        { type: "routes", view, namespaces: JSON.parse(scope) },
        signal,
      )) {
        if (data.type === "end" && snapshot) {
          if (!signal.aborted) setResult({ ...base, snapshot });
          return;
        }
        if (data.type !== "routes" || snapshot) throw new Interrupted();
        snapshot = data.snapshot;
      }
      throw new Interrupted();
    }
    read().catch((e) => {
      if (!signal.aborted) setResult({ ...base, error: message(e) });
    });
    return () => controller.abort();
  }, [host, connection, key, scope]);
  const current =
    result?.host === host && result.key === key ? result : undefined;
  return {
    generation: current?.generation ?? 0,
    snapshot: current?.snapshot,
    error: current?.error,
    loading: !current,
    refresh: () => setRevision((r) => r + 1),
  };
}
