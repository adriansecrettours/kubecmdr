import { useEffect, useRef, useState } from "react";
import { ToolbarPicker } from "./ToolbarPicker";
import { Search } from "lucide-react";
import type { Host, Kind } from "./host";
import { payloads } from "./transport";

type Props = {
  host: Host;
  connection: string;
  kind?: Kind;
  value: string[];
  choose: (ns: string[]) => void;
};

export function Namespaces(props: Props) {
  const { value } = props;
  const summary = !value.length
    ? "All namespaces"
    : value.length === 1
      ? value[0]
      : value.length + " namespaces";

  return (
    <ToolbarPicker
      label={"Namespaces " + summary}
      summary={summary}
      title={value.join(", ") || summary}
    >
      {() => <Options {...props} />}
    </ToolbarPicker>
  );
}

export function useNamespaceOptions(
  host: Host,
  connection: string,
  kind: Kind | undefined,
  activeOnly = false,
) {
  const [options, setOptions] = useState<string[] | null>();
  useEffect(() => {
    setOptions(undefined);
    if (!kind) return;
    const c = new AbortController();
    async function list(resource: string) {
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
          return result.rows
            .filter((row) => !activeOnly || row.status === "Active")
            .map((row) => row.name);
        }
      }
      return null;
    }
    void list(kind.id)
      .catch(() => null)
      .then((names) => {
        if (!c.signal.aborted) setOptions(names);
        c.abort();
      });
    return () => c.abort();
  }, [host, connection, kind, activeOnly]);
  return kind ? options : null;
}

function Options({ host, connection, kind, value, choose }: Props) {
  const search = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState("");
  const options = useNamespaceOptions(host, connection, kind);
  const text = filter.trim().toLowerCase();
  const names = new Set([...(options ?? []), ...value]);
  const matches = [...names].filter((name) => name.includes(text));
  const manual =
    (!options || !matches.length) &&
    !names.has(text) &&
    /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(text);
  function toggle(name: string) {
    const removing = value.includes(name);
    if (name) choose(removing ? value.filter((n) => n !== name) : [...value, name]);
    else if (value.length) choose([]);
    if (filter || (removing && !options?.includes(name))) {
      setFilter("");
      search.current?.focus();
    }
  }

  return (
    <div className="picker-dialog" role="dialog" aria-label="Choose namespaces">
      <label className="search">
        <Search />
        <input
          ref={search}
          type="search"
          autoFocus
          aria-label="Find namespace"
          placeholder="Find namespace"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            if (!text) return;
            const name = names.has(text) || manual ? text : matches[0];
            if (name) toggle(name);
          }}
        />
      </label>
      <label>
        <input type="checkbox" checked={!value.length} onChange={() => toggle("")} />
        All namespaces
      </label>
      <div className="picker-options">
        {!kind || options === null ? (
          <small>Cannot list namespaces. Type a name and press Enter.</small>
        ) : !options ? (
          <small>Loading namespaces…</small>
        ) : (
          !matches.length && (
            <small>{text ? "No matching namespaces." : "No namespaces found."}</small>
          )
        )}
        {matches.map((name) => (
          <label key={name}>
            <input type="checkbox" checked={value.includes(name)} onChange={() => toggle(name)} />
            {name}
          </label>
        ))}
        {manual && (
          <button className="plain" onClick={() => toggle(text)}>
            Use “{text}”
          </button>
        )}
      </div>
    </div>
  );
}
