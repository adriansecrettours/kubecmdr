import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, RefreshCw, Search } from "lucide-react";
import type { Host, Kind } from "./host";
import { Details } from "./Details";
import { Namespaces } from "./Namespaces";
import { useRoutes } from "./useRoutes";
import {
  routeRows,
  filterRoutes,
  groupRoutes,
  parentLabel,
  type RouteRow,
} from "./routeRows";
import "./Routes.css";

export function supportsRoutes(k: Kind) {
  return (
    k.namespaced &&
    ((k.group === "networking.k8s.io" &&
      k.kind === "Ingress" &&
      k.plural === "ingresses") ||
      (k.group === "gateway.networking.k8s.io" &&
        ["HTTPRoute", "GRPCRoute"].includes(k.kind) &&
        k.plural === k.kind.toLowerCase() + "s"))
  );
}
type Props = {
  host: Host;
  connection: string;
  kinds: Kind[];
  namespaces: string[];
  choose(ns: string[]): void;
  gke: boolean;
  children: ReactNode;
};
function action({ rule }: RouteRow) {
  const redirect = rule.filters.find((f) => f.startsWith("RequestRedirect"));
  if (redirect) return redirect.replace("RequestRedirect", "Redirect");
  const [first, ...rest] = rule.backends;
  if (!first)
    return rule.filters.length ? "Filters only" : "Missing destination";
  return first.label + (rest.length ? " + " + rest.length : "");
}
function ruleSummary({ match }: RouteRow) {
  const count = match.conditions.length;
  return [
    match.method,
    match.mode,
    count ? "+" + count + " condition" + (count === 1 ? "" : "s") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function facts(row: RouteRow) {
  const { source, parent, rule, match } = row;
  const listeners = parent.listeners
    .filter((l) => l.host === row.host)
    .map((l) => l.description);
  const constraint = [parent.section, parent.port].filter(Boolean).join(" · ");
  return (
    <>
      <strong>
        {source.kind} · {source.row.namespace}/{source.row.name}
      </strong>
      <p>
        {parentLabel(parent)} {constraint} ·{" "}
        {parent.kind === "IngressClass" ? "Acceptance" : "Parent status"}{" "}
        {parent.status}
      </p>
      {parent.listenersPartial && <p>Listener information incomplete</p>}
      {source.addresses.length > 0 && (
        <p>Published addresses · {source.addresses.join(", ")}</p>
      )}
      {parent.kind === "Gateway" &&
        !listeners.length &&
        !parent.listenersPartial && (
          <p>
            {parent.gatewayKnown
              ? "No matching HTTP listeners"
              : "Listener information unavailable"}
          </p>
        )}
      {[
        ...listeners,
        ...parent.evidence,
        ...match.conditions,
        ...rule.filters,
      ].map((line, i) => (
        <p key={i}>{line}</p>
      ))}
      {rule.backends.map((b, i) => (
        <p key={i}>
          {b.namespace}/<strong>{b.label}</strong>
          {source.kind !== "Ingress" && " · Weight " + (b.weight ?? "default")}
          {b.filters.map((f, j) => (
            <span key={j}> · {f}</span>
          ))}
        </p>
      ))}
    </>
  );
}
export function Routes({
  host,
  connection,
  kinds,
  namespaces,
  choose,
  gke,
  children,
}: Props) {
  const { snapshot, generation, loading, error, refresh } = useRoutes(
    host,
    connection,
    namespaces,
  );
  const [query, setQuery] = useState("");
  const [grouped, setGrouped] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [selection, select] = useState<string>();
  const [inspect, setInspect] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const all = useMemo(() => (snapshot ? routeRows(snapshot) : []), [snapshot]);
  const rows = useMemo(() => filterRoutes(all, query), [all, query]);
  const [limit, setLimit] = useState(250);
  const visible = useMemo(() => rows.slice(0, limit), [rows, limit]);
  const visibleSet = useMemo(() => new Set(visible), [visible]);
  const groups = useMemo(
    () => (grouped ? groupRoutes(rows) : []),
    [grouped, rows],
  );
  const selected = rows.find((r) => r.id === selection);
  const kind = selected && kinds.find((k) => k.id === selected.source.resource);
  function toggle(id?: string) {
    select(selection === id ? undefined : id);
    setInspect(false);
  }
  function changeSearch(value: string) {
    setQuery(value);
    if (!selected) setLimit(250);
    setCollapsed(new Set());
    if (selected && !filterRoutes([selected], value).length) toggle();
  }
  function heading(
    key: string,
    label: string,
    count: number,
    ids: RouteRow[],
    nested = false,
  ) {
    const open = !collapsed.has(key);
    return (
      <tr
        className={nested ? "route-group route-host" : "route-group"}
        key={key}
      >
        <td colSpan={5}>
          <button
            onClick={() => {
              const next = new Set(collapsed);
              if (open) {
                next.add(key);
                if (selected && ids.includes(selected)) toggle();
              } else next.delete(key);
              setCollapsed(next);
            }}
            aria-expanded={open}
          >
            {open ? <ChevronDown /> : <ChevronRight />}
            {label} <small>{count}</small>
          </button>
        </td>
      </tr>
    );
  }
  function matchRow(r: RouteRow) {
    const open = selected === r;
    return (
      <Fragment key={r.id}>
        <tr
          tabIndex={0}
          aria-expanded={open}
          aria-selected={open}
          onClick={() => toggle(r.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggle(r.id);
            }
          }}
        >
          {!grouped && <td>{r.host}</td>}
          <td>
            <code>{r.match.path}</code>
          </td>
          <td>{ruleSummary(r)}</td>
          <td>{action(r)}</td>
          <td>{r.source.row.namespace}</td>
          {!grouped && <td>{parentLabel(r.parent)}</td>}
          <td>
            <span className="route-status" data-status={r.parent.status}>
              {r.parent.status}
            </span>
          </td>
        </tr>
        {open && (
          <tr className="route-info">
            <td colSpan={grouped ? 5 : 7}>
              <div className="line">
                <button
                  ref={trigger}
                  disabled={!kind}
                  onClick={() => setInspect(true)}
                >
                  Open source
                </button>
                <button onClick={() => toggle()}>Close</button>
              </div>
              {facts(r)}
            </td>
          </tr>
        )}
      </Fragment>
    );
  }
  return (
    <>
      <div className="line toolbar routes-bar">
        {children}
        <span role="status">
          {loading
            ? "Loading…"
            : rows.length + (rows.length === 1 ? " match" : " matches")}
        </span>
        <Namespaces
          host={host}
          connection={connection}
          kind={kinds.find((k) => !k.group && k.plural === "namespaces")}
          value={namespaces}
          choose={(ns) => {
            toggle();
            setCollapsed(new Set());
            choose(ns);
          }}
        />
        <label className="search">
          <Search />
          <input
            type="search"
            aria-label="Search routes"
            placeholder="Search host, path, backend…"
            value={query}
            onChange={(e) => changeSearch(e.target.value)}
          />
        </label>
        <div className="route-modes">
          {["Table", "Gateway → Host"].map((mode, i) => (
            <button
              key={mode}
              aria-pressed={grouped === !!i}
              onClick={() => {
                setGrouped(!!i);
                setCollapsed(new Set());
              }}
            >
              {mode}
            </button>
          ))}
        </div>
        <button
          className="action"
          aria-label="Refresh"
          onClick={() => {
            toggle();
            setCollapsed(new Set());
            refresh();
          }}
        >
          <RefreshCw />
          <span>Refresh</span>
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {snapshot && (
        <div className="route-scroll">
          {snapshot.truncated && (
            <p role="alert">
              Partial inventory. Limit reached. Narrow the namespace selection.
            </p>
          )}
          {snapshot.issues.map((issue, i) => (
            <p key={i} role="alert">
              Partial inventory · {issue.kind} {issue.namespace} ·{" "}
              {issue.reason}
            </p>
          ))}
          {!rows.length ? (
            <p className="empty">
              {all.length
                ? "No matching routes."
                : snapshot.issues.length || snapshot.truncated
                  ? "Routes unavailable."
                  : "No routing rules found."}
            </p>
          ) : (
            <table aria-label="Route matches">
              <thead>
                <tr>
                  {!grouped && <th>Host</th>}
                  <th>Path / RPC</th>
                  <th>Match</th>
                  <th>Backend / Action</th>
                  <th>Namespace</th>
                  {!grouped && <th>Gateway / Class</th>}
                  <th>Parent status</th>
                </tr>
              </thead>
              <tbody>
                {grouped
                  ? groups.map((g) => {
                      const members = g.hosts.flatMap((h) => h.rows);
                      return (
                        <Fragment key={g.key}>
                          {heading(g.key, g.label, members.length, members)}
                          {!collapsed.has(g.key) &&
                            !members.some((r) => visibleSet.has(r)) && (
                              <tr>
                                <td colSpan={5}>
                                  Matches beyond the current batch.{" "}
                                  <button onClick={() => changeSearch(g.label)}>
                                    Search for {g.label}
                                  </button>
                                </td>
                              </tr>
                            )}
                          {!collapsed.has(g.key) &&
                            g.hosts.map((h) => {
                              const key = JSON.stringify([g.key, h.label]);
                              const batch = h.rows.filter((r) =>
                                visibleSet.has(r),
                              );
                              if (!batch.length) return null;
                              return (
                                <Fragment key={key}>
                                  {heading(
                                    key,
                                    h.label,
                                    h.rows.length,
                                    h.rows,
                                    true,
                                  )}
                                  {!collapsed.has(key) && batch.map(matchRow)}
                                </Fragment>
                              );
                            })}
                        </Fragment>
                      );
                    })
                  : visible.map(matchRow)}
              </tbody>
              {rows.length > limit && (
                <tfoot>
                  <tr>
                    <td colSpan={grouped ? 5 : 7}>
                      <button onClick={() => setLimit((n) => n + 250)}>
                        Show more · {limit} of {rows.length} matches displayed
                      </button>
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          )}
        </div>
      )}
      {inspect && selected && kind && (
        <Details
          focusOnOpen
          host={host}
          kind={kind}
          gke={gke}
          row={selected.source.row}
          view={{
            connection,
            generation,
            resource: kind.id,
            namespace: selected.source.row.namespace,
          }}
          close={() => {
            setInspect(false);
            trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}
