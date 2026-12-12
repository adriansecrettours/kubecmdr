import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowLeftRight,
  Bookmark,
  Box,
  Boxes,
  Cable,
  Database,
  FileSliders,
  Layers,
  RefreshCw,
  Search,
  Server,
} from "lucide-react";
import type { Host, Kind, Row, Sort, View } from "./host";
import type { Active } from "./App";
import { message, payloads, request } from "./transport";
import { Details } from "./Details";
import { useRows } from "./useRows";

const sections = [
  [
    "Workloads",
    Box,
    ["pods", "deployments.apps", "statefulsets.apps", "daemonsets.apps", "jobs.batch", "cronjobs.batch"],
  ],
  ["Network", Cable, ["services", "ingresses.networking.k8s.io"]],
  ["Configuration", FileSliders, ["configmaps"]],
  ["Storage", Database, ["persistentvolumes", "persistentvolumeclaims"]],
  ["Cluster", Server, ["nodes", "namespaces", "events", "events.events.k8s.io"]],
  ["Discovered", Layers, []],
] as const;
const key = (k: Kind) => k.plural + (k.group ? "." + k.group : "");
function group(k: Kind) {
  return sections.find(([, , ids]) => ids.some((id) => id === key(k))) ?? sections[5];
}
function title(k: Kind) {
  if (group(k) === sections[5]) return k.kind + " · " + (k.group || "core") + "/" + k.version;
  if (key(k) === "events.events.k8s.io") return "Events · " + k.group;
  return k.kind + (k.kind === "Ingress" ? "es" : "s");
}

export function Explorer({
  host,
  active,
  local,
  disconnect,
}: {
  host: Host;
  active: Active;
  local: boolean;
  disconnect: () => void;
}) {
  const { connection, selection, label } = active;
  const [kinds, setKinds] = useState<Kind[]>();
  const [selected, setSelected] = useState<Kind>();
  const [namespace, setNamespace] = useState<string | null>(active.namespace);
  const [generation, setGeneration] = useState(1);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [name, setName] = useState(label);
  const [filter, setFilter] = useState("");
  function discover() {
    setError("");
    request(host, { type: "kinds", connection }, "kinds").then(
      ({ kinds }) => {
        const safe = kinds
          .filter((k) => !k.plural.includes("/") && key(k) !== "secrets")
          .sort((a, b) => title(a).localeCompare(title(b)));
        setKinds(safe);
        setSelected(safe.find((k) => key(k) === "pods") ?? safe[0]);
      },
      (e) => setError(message(e)),
    );
  }
  useEffect(discover, [host, connection]);
  function choose(k: Kind, ns = namespace) {
    setSelected(k);
    setNamespace(ns);
    setGeneration((n) => n + 1);
  }
  const view = useMemo(
    () =>
      selected && {
        connection,
        resource: selected.id,
        generation,
        namespace: selected.namespaced ? namespace : null,
      },
    [connection, selected, generation, namespace],
  );
  return (
    <>
      <div className="cluster line">
        <Boxes />
        <div className="target">
          <strong title={label}>{label}</strong>
          <small>
            {active.identity} ·{" "}
            {selection.type === "local"
              ? selection.context
              : [
                  selection.project,
                  selection.location,
                  selection.cluster,
                  selection.endpoint.toUpperCase(),
                ].join(" / ")}
          </small>
        </div>
        {local && (
          <button onClick={() => setSaving(!saving)}>
            <Bookmark />
            {saved ? "Saved" : "Save"}
          </button>
        )}
        <button onClick={disconnect}>
          <ArrowLeftRight />
          Switch cluster
        </button>
      </div>
      {saving && (
        <form
          className="line save"
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            try {
              await request(
                host,
                { type: "saveConnection", selection, label: name.trim() || null },
                "saved",
              );
              setSaved(true);
              setSaving(false);
            } catch (e) {
              setError(message(e));
            }
          }}
        >
          <input aria-label="Display name" value={name} onChange={(e) => setName(e.target.value)} />
          <button>Save connection</button>
        </form>
      )}
      {error && (
        <p role="alert">
          {error} {!kinds && <button onClick={discover}>Retry</button>}
        </p>
      )}
      {!kinds ? (
        !error && <main>Discovering resources…</main>
      ) : !selected || !view ? (
        <main>No listable resources found.</main>
      ) : (
        <div className="workspace">
          <nav aria-label="Resources">
            <input
              type="search"
              aria-label="Filter kinds"
              placeholder="Filter resources"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {sections.map((s) => {
              const [label, Icon, ids] = s;
              const matches = kinds.filter(
                (k) => group(k) === s && title(k).toLowerCase().includes(filter.toLowerCase()),
              );
              const order = (k: Kind) => ids.findIndex((id) => id === key(k));
              return (
                matches.length > 0 && (
                  <div key={label}>
                    <h2>
                      <Icon />
                      {label}
                    </h2>
                    {matches
                      .sort((a, b) => order(a) - order(b))
                      .map((k) => (
                        <button key={k.id} aria-current={k === selected} onClick={() => choose(k)}>
                          {title(k)}
                        </button>
                      ))}
                  </div>
                )
              );
            })}
          </nav>
          <div className="resources">
            <div className="line scope">
              <select
                className="kind-select"
                aria-label="Resource kind"
                value={selected.id}
                onChange={(e) => choose(kinds.find((k) => k.id === e.target.value)!)}
              >
                {kinds.map((k) => (
                  <option key={k.id} value={k.id}>
                    {title(k)}
                  </option>
                ))}
              </select>
              <h1>{title(selected)}</h1>
              {selected.namespaced ? (
                <Namespaces
                  host={host}
                  connection={connection}
                  kind={kinds.find((k) => key(k) === "namespaces")}
                  value={namespace}
                  choose={(ns) => choose(selected, ns)}
                />
              ) : (
                <span>Cluster-wide</span>
              )}
            </div>
            <Table
              key={generation}
              host={host}
              kind={selected}
              view={view}
              refresh={() => choose(selected)}
            />
          </div>
        </div>
      )}
    </>
  );
}

function Namespaces({
  host,
  connection,
  kind,
  value,
  choose,
}: {
  host: Host;
  connection: string;
  kind?: Kind;
  value: string | null;
  choose: (ns: string | null) => void;
}) {
  const [ns, setNs] = useState(value ?? "");
  const [options, setOptions] = useState<string[]>([]);
  useEffect(() => {
    if (!kind) return;
    const c = new AbortController();
    async function list(resource: string) {
      try {
        const view = { connection, resource, generation: 1, namespace: null };
        for await (const p of payloads(host, { type: "view", view }, c.signal)) {
          if (p.type === "change" && p.change.type === "snapshot") {
            const result = await host.evaluate({
              state: { generation: null, resourceVersion: null, objects: {} },
              change: p.change,
              query: {
                namespace: null,
                search: "",
                sort: "name",
                descending: false,
                now: new Date().toISOString(),
              },
            });
            if (!c.signal.aborted) setOptions(result.rows.map((row) => row.name));
            return;
          }
        }
      } catch {
        /* Namespace listing is optional. Manual entry remains available. */
      } finally {
        c.abort();
      }
    }
    void list(kind.id);
    return () => c.abort();
  }, [host, connection, kind]);
  return (
    <form
      className="line"
      onSubmit={(e) => {
        e.preventDefault();
        choose(ns.trim() || null);
        setNs(ns.trim());
      }}
    >
      <input
        aria-label="Namespace"
        list="namespaces"
        placeholder="All namespaces"
        value={ns}
        onChange={(e) => setNs(e.target.value)}
      />
      <datalist id="namespaces">
        {options.map((n) => (
          <option key={n}>{n}</option>
        ))}
      </datalist>
      <button>Apply</button>
      <button
        type="button"
        onClick={() => {
          setNs("");
          choose(null);
        }}
      >
        All namespaces
      </button>
    </form>
  );
}

function cell(row: Row, key: Sort) {
  if (key === "age") {
    const t = row.ageSeconds;
    return t === null
      ? "—"
      : t < 60
        ? t + "s"
        : t < 3600
          ? Math.floor(t / 60) + "m"
          : t < 86400
            ? Math.floor(t / 3600) + "h"
            : Math.floor(t / 86400) + "d";
  }
  if (key === "status") {
    const tone = /^(Running|Ready|Active|Bound|Available|Succeeded|Complete)$/.test(row.status)
      ? "good"
      : /Failed|BackOff|Error|Warning|NotReady|Lost/.test(row.status)
        ? "bad"
        : "";
    return <span className={"health " + tone}>{row.status}</span>;
  }
  return row[key] ?? "—";
}
function Table({
  host,
  kind,
  view,
  refresh,
}: {
  host: Host;
  kind: Kind;
  view: View;
  refresh: () => void;
}) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const [descending, setDescending] = useState(false);
  const [uid, setUid] = useState("");
  const query = useMemo(
    () => ({ namespace: view.namespace, search, sort, descending }),
    [view.namespace, search, sort, descending],
  );
  const { result, status, error } = useRows(host, view, query);
  const row = result?.rows.find((r) => r.uid === uid);
  const columns: Sort[] = ["name"];
  if (kind.namespaced) columns.push("namespace");
  if (
    ["pods", "deployments.apps", "daemonsets.apps", "statefulsets.apps", "jobs.batch"].includes(
      key(kind),
    )
  )
    columns.push("ready");
  columns.push("status");
  if (key(kind) === "pods") columns.push("restarts");
  columns.push("age");
  return (
    <>
      <div className="line toolbar">
        <label className="search">
          <Search />
          <input
            aria-label="Search by name"
            placeholder="Search by name"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {kind.namespaced && <small>Scope · {view.namespace ?? "All"}</small>}
        <span role="status" className={status === "Live" ? "live" : ""}>
          {status}
        </span>
        <button onClick={refresh}>
          <RefreshCw />
          Refresh
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="list">
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c} aria-sort={sort !== c ? "none" : descending ? "descending" : "ascending"}>
                  <button
                    onClick={() => {
                      setDescending(c === sort && !descending);
                      setSort(c);
                    }}
                  >
                    {c[0].toUpperCase() + c.slice(1)}
                    {c === sort && (descending ? <ArrowDown /> : <ArrowUp />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result?.rows.map((r) => (
              <tr key={r.uid} aria-selected={r.uid === uid} onClick={() => setUid(r.uid)}>
                {columns.map((c) => (
                  <td key={c}>
                    {c === "name" ? <button className="plain">{r.name}</button> : cell(r, c)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {result && !result.rows.length && !error && (
          <p className="empty">{search ? "No matching resources." : "No resources in this scope."}</p>
        )}
      </div>
      {row && (
        <Details key={row.uid} host={host} kind={kind} row={row} view={view} close={() => setUid("")} />
      )}
    </>
  );
}
