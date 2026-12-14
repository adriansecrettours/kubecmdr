import { quantity } from "./resourceValues";
export function AllocationTrack({
  usage,
  scale,
  requested = null,
  limit = null,
}: {
  usage: number | null;
  scale: number;
  requested?: number | null;
  limit?: number | null;
}) {
  function position(value: number | null) {
    if (value === null) return null;
    if (!scale) return 0;
    return Math.max(0, Math.min(100, (value / scale) * 100));
  }
  const fill = position(usage);
  const requestTick = position(requested);
  const limitTick = position(limit);
  const split =
    requestTick !== null &&
    limitTick !== null &&
    Math.abs(requestTick - limitTick) <= 2;
  return (
    <span
      aria-hidden="true"
      className={"allocation-track" + (split ? " split" : "")}
    >
      {fill !== null && <span style={{ width: fill + "%" }} />}
      {requestTick !== null && (
        <i className="allocation-request" style={{ left: requestTick + "%" }} />
      )}
      {limitTick !== null && (
        <i className="allocation-limit" style={{ left: limitTick + "%" }} />
      )}
    </span>
  );
}

export function CompactUsage({
  value,
  scale,
  children,
}: {
  value: number | null;
  scale: number;
  children: string;
}) {
  if (value === null) return children;
  const comparison =
    scale > 0
      ? Math.round((100 * value) / scale) +
        "% of the highest visible value in this column"
      : "All visible values in this column are zero";
  return (
    <span
      className="compact-usage"
      title={comparison}
      role="group"
      aria-label={children + ", " + comparison}
    >
      <AllocationTrack usage={value} scale={scale} />
      {children}
    </span>
  );
}

export function usageScales(
  rows: Iterable<{ cpu: number | null; memory: number | null } | undefined>,
) {
  let cpu = 0,
    memory = 0;
  for (const row of rows) {
    cpu = Math.max(cpu, row?.cpu ?? 0);
    memory = Math.max(memory, row?.memory ?? 0);
  }
  return { cpu, memory };
}

// VPA summaries contain comma-separated "container quantity" pairs.
export function recommendationCells(values: string[]) {
  let scale = 0;
  const entries = values.map((text) => {
    const pairs = text.split(", ").map((pair) => {
      const value = quantity(pair.slice(pair.lastIndexOf(" ") + 1));
      scale = Math.max(scale, value ?? 0);
      return { pair, value };
    });
    return { text, pairs };
  });
  return new Map(
    entries.map(({ text, pairs }) => [
      text,
      <>
        {pairs.map(({ pair, value }, i) => (
          <span key={i}>
            {i > 0 && ", "}
            <CompactUsage value={value} scale={scale}>
              {pair}
            </CompactUsage>
          </span>
        ))}
      </>,
    ]),
  );
}
