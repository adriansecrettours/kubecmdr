import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { Resource } from "./host";
import "./Metadata.css";

const visibleRows = 12;

function entries(map: unknown) {
  if (!map || typeof map !== "object" || Array.isArray(map)) return [];
  return Object.entries(map)
    .filter((pair): pair is [string, string] => typeof pair[1] === "string")
    .sort(([a], [b]) => a.localeCompare(b));
}

function formatValue(value: string) {
  if (value.length <= 65536 && /^\s*(?:\{|\[)/.test(value)) {
    try {
      const parsed = JSON.parse(value);
      // Bound indentation before allocating the pretty-printed string.
      let depth = 0;
      let budget = 262144 - value.length;
      for (const [token] of value.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],:]/g)) {
        if (token[0] === '"') continue;
        if (token === "{" || token === "[") depth++;
        if (token === "}" || token === "]") depth--;
        budget -= 2 + depth * 2;
        if (depth > 32 || budget < 0) return value;
      }
      // Only reformat if parsing preserved the tokens (including large IDs).
      // Skip quoted strings when removing insignificant whitespace.
      const compact = value.replace(/"(?:[^"\\]|\\.)*"|\s+/g, (token) =>
        token.trim(),
      );
      if (JSON.stringify(parsed) === compact)
        return JSON.stringify(parsed, null, 2);
    } catch {
      // Annotations can contain arbitrary text, including JSON fragments.
    }
  }
  return value;
}

function Entry({ name, value }: { name: string; value: string }) {
  const [open, setOpen] = useState(false);
  const long =
    value.length > 120 ||
    value.split(/\r\n?|\n/, 3).length > 2 ||
    (name === "kubectl.kubernetes.io/last-applied-configuration" &&
      value !== "");
  return (
    <div className={open && long ? "metadata-expanded" : undefined}>
      <dt>{name}</dt>
      <dd>
        {long ? (
          <>
            <button
              className="plain"
              aria-expanded={open}
              aria-label={`${open ? "Hide" : "Show"} value for ${name}`}
              onClick={() => setOpen(!open)}
            >
              {open ? <ChevronDown /> : <ChevronRight />}
              {open ? "Hide value" : "Show value"}
            </button>
            {open && <pre tabIndex={0}>{formatValue(value)}</pre>}
          </>
        ) : (
          value || <em>Empty</em>
        )}
      </dd>
    </div>
  );
}

function Group({ title, map }: { title: string; map: unknown }) {
  const [all, setAll] = useState(false);
  const pairs = entries(map);
  return (
    <section>
      <h2>
        {title} <span>{pairs.length}</span>
      </h2>
      <dl>
        {pairs
          .slice(0, all ? pairs.length : visibleRows)
          .map(([name, value]) => (
            <Entry key={name} name={name} value={value} />
          ))}
      </dl>
      {pairs.length > visibleRows && (
        <button
          className="plain"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `Show ${pairs.length - visibleRows} more`}{" "}
          {title.toLowerCase()}
        </button>
      )}
    </section>
  );
}

export function Metadata({ metadata }: { metadata: Resource }) {
  return (
    <div className="resource-metadata">
      <Group title="Labels" map={metadata.labels} />
      <Group title="Annotations" map={metadata.annotations} />
    </div>
  );
}
