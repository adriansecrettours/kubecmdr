import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import type { Host, Kind, ObjectRef, Resource, ResultOf, Row, View } from "./host";
import { message, payloads, request } from "./transport";
import { Metadata } from "./Metadata";
import { Yaml } from "./Yaml";
import { PodMetrics } from "./PodMetrics";
import { ResizeHandle } from "./ResizeHandle";

function record(value: unknown): Resource {
  return value && typeof value === "object" ? (value as Resource) : {};
}
function text(value: unknown) {
  return typeof value === "string" ? value : "";
}
function containers(resource: Resource) {
  const spec = record(resource.spec);
  return ["containers", "initContainers", "ephemeralContainers"].flatMap((key) => {
    const list = spec[key];
    return Array.isArray(list) ? list.map((c) => text(record(c).name)).filter(Boolean) : [];
  });
}

export function Details({
  gke,
  host,
  kind,
  row,
  view,
  close,
}: {
  gke: boolean;
  host: Host;
  kind: Kind;
  row: Row;
  view: View;
  close: () => void;
}) {
  const { uid, name, namespace } = row;
  const object = useMemo(() => ({ view, uid, name, namespace }), [view, uid, name, namespace]);
  const [details, setDetails] = useState<ResultOf<"details">>();
  const [error, setError] = useState("");
  const [tab, setTab] = useState("Overview");
  useEffect(() => {
    request(host, { type: "details", object }, "details").then(setDetails, (e) =>
      setError(message(e)),
    );
  }, [host, object]);
  const tabs = ["Overview", "YAML", "Events"];
  if (!kind.group && kind.plural === "pods") tabs.push("Metrics", "Logs");
  return (
    <aside
      id="resource-details"
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      <ResizeHandle panel="details" />
      <div className="line tabs">
        <strong>{name}</strong>
        {tabs.map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
        <button className="plain" aria-label="Close details" onClick={close}>
          <X />
        </button>
      </div>
      <div className="data">
        {tab === "Events" ? (
          <Events host={host} object={object} />
        ) : tab === "Metrics" ? (
          <PodMetrics gke={gke} host={host} object={object} />
        ) : error ? (
          <p role="alert">{error}</p>
        ) : !details ? (
          "Loading…"
        ) : tab === "Logs" ? (
          <Logs host={host} object={object} names={containers(details.object)} />
        ) : tab === "YAML" ? (
          <Yaml text={details.yaml} />
        ) : (
          <>
            <dl>
              {Object.entries({
                Kind: kind.kind,
                Namespace: namespace,
                Status: row.status,
                Ready: row.ready,
                Restarts: row.restarts,
                Created: row.createdAt,
                Containers: containers(details.object).join(", "),
                UID: uid,
              }).map(
                ([k, v]) =>
                  v != null &&
                  v !== "" && (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ),
              )}
            </dl>
            <Metadata metadata={record(details.object.metadata)} />
          </>
        )}
      </div>
    </aside>
  );
}

function Events({ host, object }: { host: Host; object: ObjectRef }) {
  const [events, setEvents] = useState<Resource[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    request(host, { type: "events", object }, "events").then(
      (r) =>
        setEvents(
          r.events.filter((e) => record(e.involvedObject ?? e.regarding).uid === object.uid),
        ),
      (e) => setError(message(e)),
    );
  }, [host, object]);
  return error ? (
    <p role="alert">{error}</p>
  ) : !events ? (
    "Loading…"
  ) : !events.length ? (
    "No related events."
  ) : (
    events.map((e, i) => (
      <div className="event" key={i}>
        <strong>{text(e.reason)}</strong> {text(e.lastTimestamp ?? e.eventTime)}
        <p>{text(e.message ?? e.note)}</p>
      </div>
    ))
  );
}

const limit = 1024 * 1024;
export function tail(value: string) {
  // Count a running partial line as one. Preserve the final newline if present.
  let i = value.endsWith("\n") ? value.length - 1 : value.length;
  for (let n = 0; n < 2000; n++) {
    if (i <= 0) {
      i = -1;
      break;
    }
    i = value.lastIndexOf("\n", i - 1);
  }
  const lines = value.slice(i + 1);
  if (lines.length <= limit / 3) return lines;
  const bytes = new TextEncoder().encode(lines);
  if (bytes.length <= limit) return lines;
  let start = bytes.length - limit;
  while ((bytes[start] & 192) === 128) start++;
  return new TextDecoder().decode(bytes.subarray(start));
}
function Logs({ host, object, names }: { host: Host; object: ObjectRef; names: string[] }) {
  const [container, setContainer] = useState(names[0]);
  if (!container) return <p>No containers found.</p>;
  return <LogStream key={container} {...{ host, object, names, container, setContainer }} />;
}
function LogStream({
  host,
  object,
  names,
  container,
  setContainer,
}: {
  host: Host;
  object: ObjectRef;
  names: string[];
  container: string;
  setContainer: (name: string) => void;
}) {
  const [output, setOutput] = useState("");
  const [follow, setFollow] = useState<boolean | null>(false);
  const [error, setError] = useState("");
  const log = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (follow === null) return;
    const c = new AbortController();
    const { signal } = c;
    setOutput("");
    setError("");
    async function read(follow: boolean) {
      try {
        for await (const p of payloads(
          host,
          { type: "podLogs", object, container, follow },
          signal,
        )) {
          if (signal.aborted) return;
          if (p.type === "log") setOutput((value) => tail(value + p.chunk));
        }
      } catch (e) {
        if (!signal.aborted) setError(message(e));
      } finally {
        if (!signal.aborted) setFollow(null);
      }
    }
    void read(follow);
    return () => c.abort();
  }, [host, object, container, follow]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [output]);
  return (
    <div className="log">
      <div className="line">
        <label className="container-select">
          <select
            aria-label="Container"
            title={container}
            value={container}
            onChange={(e) => setContainer(e.target.value)}
          >
            {names.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          <ChevronDown />
        </label>
        <button onClick={() => setFollow(follow ? null : true)}>
          {follow ? "Stop" : "Follow"}
        </button>
        <small>Starts with the last 200 lines</small>
      </div>
      {error && <p role="alert">{error}</p>}
      <pre ref={log}>
        {output || (!error && (follow === null ? "No log output." : "Waiting for logs…"))}
      </pre>
    </div>
  );
}
