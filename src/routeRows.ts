import type {
  RouteMatch,
  RouteParent,
  RouteRule,
  RouteSnapshot,
  RouteSource,
} from "./host";

export type RouteRow = {
  id: string;
  source: RouteSource;
  rule: RouteRule;
  match: RouteMatch;
  host: string;
};
type HostRows = { label: string; rows: RouteRow[] };

export function parentLabel(p: RouteParent) {
  const name = [p.namespace, p.name].filter(Boolean).join("/");
  return p.kind === "Gateway"
    ? name
    : [p.kind, name].filter(Boolean).join(" · ");
}

export function routeRows(snapshot: RouteSnapshot): RouteRow[] {
  const rows: RouteRow[] = [];
  outer: for (const source of snapshot.sources) {
    for (const [ri, rule] of source.rules.entries()) {
      for (const [mi, match] of rule.matches.entries()) {
        for (const [hi, host] of rule.hosts.entries()) {
          if (rows.length >= Math.min(64000, snapshot.matchLimit)) break outer;
          const id = JSON.stringify([source.kind, source.row.uid, ri, mi, hi]);
          rows.push({ id, source, rule, match, host });
        }
      }
    }
  }
  return rows.sort(
    (a, b) =>
      a.host.localeCompare(b.host) ||
      a.match.path.localeCompare(b.match.path) ||
      (a.source.row.namespace ?? "").localeCompare(
        b.source.row.namespace ?? "",
      ) ||
      a.source.kind.localeCompare(b.source.kind) ||
      a.source.row.name.localeCompare(b.source.row.name),
  );
}
export function filterRoutes(rows: RouteRow[], query: string) {
  const term = query.trim().toLowerCase();
  if (!term) return rows;
  const includes = (v: string) => v.toLowerCase().includes(term);
  return rows.filter(
    ({ source, rule, match, host }) =>
      [
        host,
        match.path,
        match.method,
        source.kind,
        source.row.name,
        source.row.namespace ?? "",
      ].some(includes) ||
      source.parents.some((parent) => includes(parentLabel(parent))) ||
      rule.backends.some((b) => includes(b.namespace + "/" + b.label)) ||
      rule.filters.some(includes),
  );
}
export function groupRoutes(rows: RouteRow[]): HostRows[] {
  const groups = new Map<string, HostRows>();
  for (const row of rows) {
    const group = groups.get(row.host);
    if (group) group.rows.push(row);
    else groups.set(row.host, { label: row.host, rows: [row] });
  }
  return [...groups.values()];
}
