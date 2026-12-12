import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Box,
  Cable,
  ChevronDown,
  Database,
  FileSliders,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Server,
} from "lucide-react";
import type { Host, Kind, Row, Sort, View } from "./host";
import type { Active } from "./App";
import { message, request } from "./transport";
import { Namespaces } from "./Namespaces";
import { ClusterInfo } from "./ClusterInfo";
import { Details } from "./Details";
import { ResizeHandle } from "./ResizeHandle";
import { useRows } from "./useRows";

const sections = [
  ["Cluster", Server],
  ["Workloads", Box],
  ["Network", Cable],
  ["Configuration", FileSliders],
  ["Storage", Database],
  ["Discovered", Layers],
] as const;
const key = (k: Kind) => k.plural + (k.group ? "." + k.group : "");
function group(k: Kind) {
  return sections.find(([label]) => label === k.section) ?? sections[5];
}
function title(k?: Kind) {
  if (!k) return "Info";
  if (group(k) === sections[5]) return k.kind + " · " + (k.group || "core") + "/" + k.version;
  if (key(k) === "events.events.k8s.io") return "Events · " + k.group;
  return k.kind + (k.kind === "Ingress" ? "es" : "s");
}

function useSidebar(sidebar: boolean) {
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 910);
  const [overlay, setOverlay] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = narrow ? overlay : sidebar;
  useEffect(() => {
    function resize() {
      const compact = window.innerWidth <= 910;
      setNarrow(compact);
      if (!compact) setOverlay(false);
    }
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useLayoutEffect(() => {
    // Choosing another kind remounts the toolbar. Focus its new button after the change.
    if (overlay) nav.current?.querySelector("input")?.focus();
    else if (!open) {
      const active = document.activeElement;
      if (active === document.body || nav.current?.contains(active)) trigger.current?.focus();
    }
  }, [open, overlay]);

  useEffect(() => {
    if (!overlay) return;
    function outside(e: Event) {
      const target = e.target as Node;
      if (!nav.current?.contains(target) && !trigger.current?.contains(target)) setOverlay(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOverlay(false);
    }
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [overlay]);
  return { nav, trigger, open, narrow, overlay, setOverlay };
}

export function Explorer({
  host,
  active,
  sidebar,
  setSidebar,
}: {
  host: Host;
  active: Active;
  sidebar: boolean;
  setSidebar: (open: boolean) => void;
}) {
  const { connection } = active;
  const { nav, trigger, open, narrow, overlay, setOverlay } = useSidebar(sidebar);
  const toggleLabel = open ? "Hide sidebar" : "Show sidebar";
  const [kinds, setKinds] = useState<Kind[]>();
  const [selected, setSelected] = useState<Kind>();
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [generation, setGeneration] = useState(1);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  function discover() {
    setError("");
    request(host, { type: "kinds", connection }, "kinds").then(
      ({ kinds }) => {
        const safe = kinds
          .filter((k) => !k.plural.includes("/") && key(k) !== "secrets")
          .sort(
            (a, b) =>
              sections.indexOf(group(a)) - sections.indexOf(group(b)) ||
              Number(key(b) === "pods") - Number(key(a) === "pods") ||
              title(a).localeCompare(title(b)),
          );
        setKinds(safe);
        setSelected(safe.find((k) => key(k) === "pods") ?? safe[0]);
      },
      (e) => setError(message(e)),
    );
  }
  useEffect(discover, [host, connection]);
  function choose(k?: Kind, ns = namespaces) {
    setOverlay(false);
    setSelected(k);
    setNamespaces(ns);
    setGeneration((n) => n + 1);
  }
  const view = useMemo(
    () =>
      selected && {
        connection,
        resource: selected.id,
        generation,
        namespace: selected.namespaced && namespaces.length === 1 ? namespaces[0] : null,
      },
    [connection, selected, generation, namespaces],
  );
  const heading = (
    <>
      <button
        className="sidebar-toggle"
        ref={trigger}
        aria-controls="resource-sidebar"
        aria-label={toggleLabel}
        title={toggleLabel}
        aria-expanded={open}
        onClick={() => (narrow ? setOverlay(!overlay) : setSidebar(!sidebar))}
      >
        {open ? <PanelLeftClose /> : <PanelLeftOpen />}
      </button>
      {narrow || !open ? (
        <label className="kind-select">
          <select
            aria-label="Resource kind"
            title={title(selected)}
            value={selected?.id ?? "info"}
            onChange={(e) => choose(kinds?.find((k) => k.id === e.target.value))}
          >
            <option value="info">Info</option>
            {kinds?.map((k) => (
              <option key={k.id} value={k.id}>
                {title(k)}
              </option>
            ))}
          </select>
          <ChevronDown />
        </label>
      ) : (
        <h1 title={title(selected)}>{title(selected)}</h1>
      )}
    </>
  );
  return (
    <>
      {error && (
        <p role="alert">
          {error} {!kinds && <button onClick={discover}>Retry</button>}
        </p>
      )}
      {!kinds ? (
        !error && <main>Discovering resources…</main>
      ) : (
        <div className="workspace">
          <nav ref={nav} hidden={!open} id="resource-sidebar" aria-label="Resources">
            {open && <ResizeHandle key={String(narrow)} panel={narrow ? "overlay" : "sidebar"} />}
            <div className="nav-scroll">
              <input
                type="search"
                aria-label="Filter kinds"
                placeholder="Filter resources"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              {sections.map((s) => {
                const [label, Icon] = s;
                const matches = kinds.filter(
                  (k) => group(k) === s && title(k).toLowerCase().includes(filter.toLowerCase()),
                );
                const info = s === sections[0] && "info".includes(filter.toLowerCase());
                return (
                  (info || matches.length > 0) && (
                    <div key={label}>
                      <h2>
                        <Icon />
                        {label}
                      </h2>
                      {info && (
                        <button aria-current={!selected} onClick={() => choose()}>
                          Info
                        </button>
                      )}
                      {matches.map((k) => (
                        <button key={k.id} aria-current={k === selected} onClick={() => choose(k)}>
                          {title(k)}
                        </button>
                      ))}
                    </div>
                  )
                );
              })}
            </div>
          </nav>
          <div className="resources">
            {selected && view ? (
              <Table
                key={selected.id}
                host={host}
                kind={selected}
                view={view}
                namespaces={selected.namespaced && namespaces.length > 1 ? namespaces : undefined}
                refresh={() => choose(selected)}
              >
                {heading}
                {selected.namespaced ? (
                  <Namespaces
                    host={host}
                    connection={connection}
                    kind={kinds.find((k) => key(k) === "namespaces")}
                    value={namespaces}
                    choose={(ns) => choose(selected, ns)}
                  />
                ) : (
                  <span>Cluster-wide</span>
                )}
              </Table>
            ) : (
              <ClusterInfo host={host} active={active}>
                {heading}
              </ClusterInfo>
            )}
          </div>
        </div>
      )}
    </>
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
  namespaces,
  children,
}: {
  namespaces?: string[];
  children: ReactNode;
  host: Host;
  kind: Kind;
  view: View;
  refresh: () => void;
}) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const [descending, setDescending] = useState(false);
  const [selection, select] = useState<{ view: View; uid: string }>();
  const uid = selection?.view === view ? selection.uid : undefined;
  const query = useMemo(
    () => ({ namespace: view.namespace, search, sort, descending }),
    [view.namespace, search, sort, descending],
  );
  const { result, status, error } = useRows(host, view, query, namespaces);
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
        {children}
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
        <span role="status" title={status} className={"watch" + (status === "Live" ? " live" : "")}>
          <span>{status.startsWith("Watch unavailable") ? "Manual refresh" : status}</span>
        </span>
        <button className="action" onClick={refresh} title="Refresh" aria-label="Refresh">
          <RefreshCw />
          <span>Refresh</span>
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="list">
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c}
                  aria-sort={sort !== c ? "none" : descending ? "descending" : "ascending"}
                >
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
              <tr
                key={r.uid}
                aria-selected={r.uid === uid}
                onClick={() => select({ view, uid: r.uid })}
              >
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
          <p className="empty">
            {search ? "No matching resources." : "No resources in this scope."}
          </p>
        )}
      </div>
      {row && (
        <Details
          key={row.uid}
          host={host}
          kind={kind}
          row={row}
          view={view}
          close={() => select(undefined)}
        />
      )}
    </>
  );
}
