import type { Hit } from "./searchMatches";
import { useRef, useState, useEffect, memo, type ReactNode } from "react";
import "./Yaml.css";

function scalarType(value: string) {
  if (/^(?:true|false|null|~)$/i.test(value)) return "literal";
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value))
    return "number";
  return "string";
}

function quotedEnd(line: string, start: number) {
  const quote = line[start];
  for (let i = start + 1; i < line.length; i++) {
    if (quote === '"' && line[i] === "\\") i++;
    else if (line[i] === quote) {
      if (quote === "'" && line[i + 1] === "'") i++;
      else return i + 1;
    }
  }
  return line.length;
}

const flowPunctuation = "[]{},";
function plainEnd(line: string, start: number, flow: boolean) {
  for (let i = start; i < line.length; i++) {
    if (flow && flowPunctuation.includes(line[i])) return i;
    if (line[i] === "#" && /\s/.test(line[i - 1])) return i;
    if (line[i] !== ":") continue;
    const next = line[i + 1];
    if (!next || /\s/.test(next) || (flow && flowPunctuation.includes(next)))
      return i;
  }
  return line.length;
}

// Keep all text available for copying, but only mount dense groups of marks
// near the viewport. The active group mounts immediately for keyboard scrolling.
function MatchGroup({
  text,
  offset,
  hits,
  active,
}: {
  text: string;
  offset: number;
  hits: Hit[];
  active: Hit | null;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry.isIntersecting),
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const selected =
    active && active.end > offset && active.start < offset + text.length;
  return (
    <span ref={ref}>
      {visible || selected ? markedSlice(text, offset, hits, active) : text}
    </span>
  );
}

export function markedSlice(
  text: string,
  offset: number,
  hits: Hit[],
  active: Hit | null,
): ReactNode {
  let lo = 0,
    hi = hits.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (hits[mid].end <= offset) lo = mid + 1;
    else hi = mid;
  }
  if (lo === hits.length || hits[lo].start >= offset + text.length) return text;
  const parts: ReactNode[] = [];
  const batch = 256;
  if (hits.length > 4096 && hits[lo + batch]?.start < offset + text.length) {
    for (
      let i = lo;
      i < hits.length && hits[i].start < offset + text.length;
      i += batch
    ) {
      const start = i === lo ? offset : hits[i].start;
      const end = Math.min(
        offset + text.length,
        hits[i + batch]?.start ?? Infinity,
      );
      parts.push(
        <MatchGroup
          key={i}
          text={text.slice(start - offset, end - offset)}
          offset={start}
          hits={hits}
          active={active}
        />,
      );
    }
    return parts;
  }
  let cursor = 0;
  for (
    let i = lo;
    i < hits.length && hits[i].start < offset + text.length;
    i++
  ) {
    const hit = hits[i];
    const start = Math.max(0, hit.start - offset);
    if (cursor < start) parts.push(text.slice(cursor, start));
    // Adjacent inactive matches can share one background on dense output.
    while (
      hit !== active &&
      i + 1 < hits.length &&
      hits[i].end < offset + text.length &&
      hits[i + 1] !== active &&
      hits[i + 1].start === hits[i].end
    )
      i++;
    cursor = hits[i].end - offset;
    parts.push(
      <mark key={start} data-active={hit === active || undefined}>
        {text.slice(start, cursor)}
      </mark>,
    );
  }
  parts.push(text.slice(cursor));
  return parts;
}

// Scan the serialized resource without evaluating YAML. Untouched slices preserve
// all whitespace and punctuation, including line endings, when copied.
function highlight(text: string, hits: Hit[], active: Hit | null) {
  const paint = (value: string, offset: number) =>
    markedSlice(value, offset, hits, active);
  if (text.length > 256 * 1024) return paint(text, 0);
  const parts: ReactNode[] = [];
  let cursor = 0;
  let flow = 0;
  let blockIndent = -1;
  for (const match of text.matchAll(/[^\n]+/g)) {
    const line = match[0];
    let i = line.search(/\S/);
    if (i < 0) continue;
    let parent = i;
    if (i <= blockIndent) blockIndent = -1;
    const inBlock = blockIndent >= 0;
    while (i < line.length) {
      if (parts.length >= 8000) return paint(text, 0);
      if (/\s/.test(line[i])) {
        i++;
        continue;
      }
      const start = i;
      const ch = line[i];
      let type: string;
      let value: string;
      if (inBlock || ch === "#") {
        type = inBlock ? "string" : "comment";
        value = line.slice(start);
        i = line.length;
      } else if (ch === "-" && (!line[i + 1] || /\s/.test(line[i + 1]))) {
        type = "marker";
        value = ch;
        parent = start;
        i++;
      } else if (flowPunctuation.includes(ch)) {
        if (ch === "[" || ch === "{") flow++;
        if (ch === "]" || ch === "}") flow = Math.max(0, flow - 1);
        i++;
        continue;
      } else {
        const quoted = ch === "'" || ch === '"';
        i = quoted ? quotedEnd(line, start) : plainEnd(line, start, flow > 0);
        value = line.slice(start, i).trimEnd();
        while (i < line.length && /\s/.test(line[i])) i++;
        if (line[i] === ":") {
          type = "key";
          parent = start;
          i++;
        } else {
          type = scalarType(value);
          if (/^[|>](?:[+-]?[1-9]?|[1-9][+-])$/.test(value))
            blockIndent = parent;
        }
        if (!value) continue;
      }
      const from = match.index + start;
      if (cursor < from) parts.push(paint(text.slice(cursor, from), cursor));
      parts.push(
        <span key={from} className={"yaml-" + type}>
          {paint(value, from)}
        </span>,
      );
      cursor = from + value.length;
    }
  }
  parts.push(paint(text.slice(cursor), cursor));
  return parts;
}

export const Yaml = memo(function Yaml({
  text,
  trailingLine = false,
  hits = [],
  active = null,
}: {
  text: string;
  trailingLine?: boolean;
  hits?: Hit[];
  active?: Hit | null;
}) {
  return (
    <pre className="yaml">
      {highlight(text, hits, active)}
      {trailingLine && text.endsWith("\n") ? "\u200b" : null}
    </pre>
  );
});
