import { useRouteUsage, WorkloadCell } from "./WorkloadUsage";
import { usageScales } from "./AllocationTrack";
import { comparePodValues } from "./PodCells";
import { StatusBadge } from "./StatusBadge";
import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, RefreshCw, Search } from "lucide-react";
import type { Host, Kind, RouteParent } from "./host";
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
    match.mode,
    count ? "+" + count + " condition" + (count === 1 ? "" : "s") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function parentFacts(parent: RouteParent, host: string, index: number) {
  const listeners = parent.listeners
    .filter((l) => l.host === host)
    .map((l) => l.description);
  const constraint = [parent.section, parent.port].filter(Boolean).join(" · ");
  return (
    <div key={index}>
      <p>
        {parentLabel(parent)} {constraint} ·{" "}
        {parent.kind === "IngressClass" ? "Acceptance" : "Parent status"}{" "}
        <StatusBadge label={parent.status} />
      </p>
      {parent.listenersPartial && <p>Listener information incomplete</p>}
      {parent.kind === "Gateway" &&
        !listeners.length &&
        !parent.listenersPartial && (
          <p>
            {parent.gatewayKnown
              ? "No matching HTTP listeners"
              : "Listener information unavailable"}
          </p>
        )}
      {[...listeners, ...parent.evidence].map((line, i) => (
        <p key={i}>{line}</p>
      ))}
    </div>
  );
}
function facts({ source, host, rule, match }: RouteRow) {
  return (
    <>
      <strong>
        {source.kind} · {source.row.namespace}/{source.row.name}
      </strong>
      {source.addresses.length > 0 && (
        <p>Published addresses · {source.addresses.join(", ")}</p>
      )}
      {source.parents.map((parent, i) => parentFacts(parent, host, i))}
      {[...match.conditions, ...rule.filters].map((line, i) => (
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
  const [selection, select] = useState<string>();
  const [inspect, setInspect] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const all = useMemo(() => (snapshot ? routeRows(snapshot) : []), [snapshot]);
  const rows = useMemo(() => filterRoutes(all, query), [all, query]);
  const [limit, setLimit] = useState(250);
  const usage = useRouteUsage(
    host,
    connection,
    generation,
    kinds,
    namespaces,
    rows,
  );
  const [sort, setSort] = useState<{
    field: "cpu" | "memory";
    descending: boolean;
  }>();
  const groups = useMemo(() => {
    const groups = groupRoutes(rows);
    if (sort)
      groups.sort((a, b) =>
        comparePodValues(
          usage.get(a.label)?.[sort.field].usage ?? null,
          usage.get(b.label)?.[sort.field].usage ?? null,
          sort.descending,
        ),
      );
    return groups;
  }, [rows, sort, usage]);
  const peaks = useMemo(
    () =>
      usageScales(
        Array.from(usage.values(), (t) => ({
          cpu: t.cpu.usage,
          memory: t.memory.usage,
        })),
      ),
    [usage],
  );
  const fields = ["cpu", "memory"] as const;
  const visible = groups.slice(0, limit);
  const selected = rows.find((r) => r.id === selection);
  const kind = selected && kinds.find((k) => k.id === selected.source.resource);
  function toggle(id?: string) {
    select(selection === id ? undefined : id);
    setInspect(false);
  }
  function changeSearch(value: string) {
    setQuery(value);
    if (!selected) setLimit(250);

    if (selected && !filterRoutes([selected], value).length) toggle();
  }
  function matcher(r: RouteRow) {
    const open = selected === r;
    return (
      <Fragment key={r.id}>
        <button
          className="route-matcher"
          aria-expanded={open}
          onClick={() => toggle(r.id)}
        >
          {open ? <ChevronDown /> : <ChevronRight />}
          {r.match.method && <strong>{r.match.method}</strong>}
          <code>{r.match.path}</code>
          <span>→</span>
          <span>{action(r)}</span>
          <small>{ruleSummary(r)}</small>
        </button>
        {open && (
          <div className="route-info">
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
          </div>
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
            : groups.length +
              (groups.length === 1 ? " hostname" : " hostnames")}
        </span>
        <Namespaces
          host={host}
          connection={connection}
          kind={kinds.find((k) => !k.group && k.plural === "namespaces")}
          value={namespaces}
          choose={(ns) => {
            toggle();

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
        <button
          className="action"
          aria-label="Refresh"
          onClick={() => {
            toggle();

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
                  <th>URL</th>
                  <th>Matchers</th>
                  {fields.map((field) => (
                    <th
                      key={field}
                      className="route-usage"
                      aria-sort={
                        sort?.field !== field
                          ? "none"
                          : sort.descending
                            ? "descending"
                            : "ascending"
                      }
                    >
                      <button
                        onClick={() =>
                          setSort({
                            field,
                            descending:
                              sort?.field === field && !sort.descending,
                          })
                        }
                      >
                        {field === "cpu" ? "CPU" : "Memory"}
                        {sort?.field === field && (
                          <span aria-hidden="true">
                            {sort.descending ? "↓" : "↑"}
                          </span>
                        )}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map(({ label, rows }) => (
                  <tr key={label}>
                    <td>{label}</td>
                    <td>{rows.map(matcher)}</td>
                    {fields.map((field) => (
                      <td key={field} className="route-usage">
                        <WorkloadCell
                          reading={usage.get(label)?.[field]}
                          field={field}
                          peak={peaks[field]}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              {groups.length > limit && (
                <tfoot>
                  <tr>
                    <td colSpan={4}>
                      <button onClick={() => setLimit((n) => n + 250)}>
                        Show more · {limit} of {groups.length} hostnames
                        displayed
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
