import type { Host, ResultOf, Selection } from "./host";

export type Saved = ResultOf<"localChoices">["saved"][number];
export type Catalog = Pick<ResultOf<"sources">, "accounts" | "sources"> & { saved: Saved[] };
export type ClusterProps = {
  host: Host;
  caps: ResultOf<"capabilities">;
  catalog: Catalog;
  update: (catalog: Catalog) => void;
  connect: (selection: Selection, adding?: boolean) => Promise<void>;
};

export function key(s: Selection) {
  return JSON.stringify(
    s.type === "local"
      ? [s.source, s.context]
      : [s.account, s.project, s.location, s.cluster, s.endpoint],
  );
}

export function name(s: Selection) {
  return s.type === "local" ? s.context : s.cluster;
}

export function describe(catalog: Catalog, s: Selection, label: string) {
  const identity =
    s.type === "local"
      ? catalog.sources.find((x) => x.id === s.source)?.label
      : catalog.accounts.find((x) => x.id === s.account)?.label;
  const extra = name(s) === label ? "" : name(s);
  const target =
    s.type === "local"
      ? extra
      : [s.project, s.location, extra, s.endpoint.toUpperCase()].filter(Boolean).join(" / ");
  return [identity, target].filter(Boolean).join(" · ");
}

export function Target({ catalog, entry }: { catalog: Catalog; entry: Saved }) {
  const details = describe(catalog, entry.selection, entry.label);
  return (
    <span className="target">
      <strong title={entry.label}>{entry.label}</strong>
      <small title={details}>{details}</small>
    </span>
  );
}
