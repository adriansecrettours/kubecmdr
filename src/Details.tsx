import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Copy, Pencil, X } from "lucide-react";
import type { Host, Kind, ObjectRef, Resource, ResultOf, Row, View } from "./host";
import { message, payloads, request } from "./transport";
import { Metadata } from "./Metadata";
import { Yaml } from "./Yaml";
import { ContainerSelect, PodFiles } from "./PodFiles";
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
  applied,
  editButton,
  editYaml,
  focusOnOpen,
}: {
  gke: boolean;
  host: Host;
  kind: Kind;
  row: Row;
  view: View;
  close: () => void;
  applied?: ResultOf<"yamlResult">;
  editButton?: RefObject<HTMLButtonElement | null>;
  editYaml?: (object: ObjectRef) => void;
  focusOnOpen?: boolean;
}) {
  const { uid, name, namespace } = row;
  const object = useMemo(() => ({ view, uid, name, namespace }), [view, uid, name, namespace]);
  const [details, setDetails] = useState<ResultOf<"details"> | ResultOf<"yamlResult"> | undefined>(applied);
  const [error, setError] = useState("");
  const [tab, setTab] = useState(applied ? "YAML" : "Overview");
  const [copyStatus, setCopyStatus] = useState("");
  const yaml = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (applied) return;
    let active = true;
    void request(host, { type: "details", object }, "details").then(
      (reply) => {
        if (active) setDetails(reply);
      },
      (e) => {
        if (active) setError(message(e));
      },
    );
    return () => {
      active = false;
    };
  }, [applied, host, object]);

  async function copyYaml(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus("YAML copied");
    } catch {
      const code = yaml.current?.querySelector("pre");
      const selection = document.getSelection();
      if (!code || !selection) return;
      const range = document.createRange();
      range.selectNodeContents(code);
      selection.removeAllRanges();
      selection.addRange(range);
      setCopyStatus("YAML selected. Use your keyboard to copy it.");
    }
  }
  const tabs = ["Overview", "YAML", "Events"];
  if (!kind.group && kind.plural === "pods") tabs.push("Metrics", "Logs", "Files");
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
          <button autoFocus={focusOnOpen && t === "Overview"} key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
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
        ) : tab === "YAML" ? (
          <>
            <div className="line">
              {editYaml && (
                <button
                  type="button"
                  className="action"
                  aria-label="Edit YAML"
                  title="Edit YAML"
                  ref={editButton}
                  onClick={() => editYaml(object)}
                >
                  <Pencil aria-hidden="true" />
                  <span>Edit YAML</span>
                </button>
              )}
              {details && (
                <button
                  type="button"
                  className="action"
                  aria-label="Copy YAML"
                  title="Copy YAML"
                  onClick={() => void copyYaml(details.yaml)}
                >
                  <Copy aria-hidden="true" />
                  <span>Copy YAML</span>
                </button>
              )}
              {copyStatus && <span role="status">{copyStatus}</span>}
            </div>
            {focusOnOpen ? <p>YAML is a snapshot from when you opened this panel.</p> :
              !editYaml && <p>YAML editing is unavailable in this session.</p>}
            {details ? (
              <div ref={yaml}>
                <Yaml text={details.yaml} />
              </div>
            ) : "Loading…"}
          </>
        ) : !details ? (
          "Loading…"
        ) : tab === "Files" ? (
          <PodFiles host={host} object={object} names={containers(details.object)} />
        ) : tab === "Logs" ? (
          <Logs host={host} object={object} names={containers(details.object)} />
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
            {focusOnOpen && <p>Conditions and metadata are a snapshot from when you opened this panel.</p>}
            <Conditions resource={details.object} />
            <Metadata metadata={record(details.object.metadata)} />
          </>
        )}
      </div>
    </aside>
  );
}

function Conditions({ resource }: { resource: Resource }) {
  const conditions = record(resource.status).conditions;
  if (!Array.isArray(conditions)) return null;
  return (
    <dl>
      {conditions.map((value, i) => {
        const { type, status, message, reason, lastTransitionTime } = record(value);
        return (
          <div key={i}>
            <dt>{text(type)} · {text(status)}</dt>
            <dd>
              {[text(reason), text(message)].filter(Boolean).join(" · ")}
              {text(lastTransitionTime) && <p>Condition transition · {text(lastTransitionTime)}</p>}
            </dd>
          </div>
        );
      })}
    </dl>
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
        <ContainerSelect {...{ names, container, setContainer }} />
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
