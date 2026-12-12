import { useId, useState } from "react";
import { amount, type Point } from "./metrics";

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function Trend({
  history,
  field,
  label,
  unit,
  factor = 1,
  windowEnd,
}: {
  history: Point[];
  field: "ready" | "cpu" | "memory";
  label: string;
  unit: string;
  factor?: number;
  windowEnd?: number;
}) {
  const id = useId();
  const [cursor, setCursor] = useState<number>();
  const last = history.length - 1;
  const values = history.map((p) => (p[field] === null ? null : p[field] * factor));
  if (!values.some((v) => v !== null)) return null;
  const peak = Math.max(...values.map((v) => v ?? 0));
  const end = windowEnd ?? history[last].checked;
  const start = windowEnd === undefined ? Math.min(history[0].checked, end - 30000) : end - 3600000;
  const x = (i: number) => (100 * (history[i].checked - start)) / (end - start);
  const y = (value: number) => 55 - (48 * value) / (peak || 1);
  const index =
    cursor === undefined
      ? last
      : Math.max(
          0,
          history.findIndex((p) => p.checked >= cursor),
        );
  const value = values[index];
  const format = (n: number) =>
    amount(n) +
    " " +
    (n === 1 && (unit === "nodes" || unit === "cores") ? unit.slice(0, -1) : unit);
  const text =
    clock.format(history[index].checked) + " · " + (value === null ? "No data" : format(value));
  const segments: { x: number; y: number }[][] = [];
  values.forEach((v, i) => {
    if (v === null) return;
    if (!i || values[i - 1] === null || history[i].checked - history[i - 1].checked > 65000)
      segments.push([]);
    segments.at(-1)!.push({ x: x(i), y: y(v) });
  });
  function inspect(clientX: number, box: DOMRect) {
    const time = start + ((end - start) * (clientX - box.left)) / box.width;
    const nearest = history.reduce((best, p) =>
      Math.abs(p.checked - time) < Math.abs(best.checked - time) ? p : best,
    );
    setCursor(nearest.checked);
  }
  return (
    <figure
      className="trend"
      role="slider"
      aria-label={label + " history"}
      tabIndex={0}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={index}
      aria-valuetext={text}
      onKeyDown={(e) => {
        let next = index;
        if (e.key === "ArrowLeft" || e.key === "ArrowDown") next--;
        else if (e.key === "ArrowRight" || e.key === "ArrowUp") next++;
        else if (e.key === "Home") next = 0;
        else if (e.key === "End") next = last;
        else if (e.key === "Escape") {
          setCursor(undefined);
          return;
        } else return;
        e.preventDefault();
        setCursor(history[Math.max(0, Math.min(next, last))].checked);
      }}
      onBlur={() => setCursor(undefined)}
      onPointerDown={(e) => {
        e.currentTarget.focus({ preventScroll: true });
        inspect(e.clientX, e.currentTarget.getBoundingClientRect());
      }}
      onPointerMove={(e) => inspect(e.clientX, e.currentTarget.getBoundingClientRect())}
      onPointerLeave={(e) => {
        if (e.pointerType !== "touch") setCursor(undefined);
      }}
    >
      <figcaption>
        {cursor !== undefined ? text : !last ? "First reading" : "Peak · " + format(peak)}
      </figcaption>
      <svg aria-hidden="true" className="trend-plot" width="100%" height="60">
        <defs>
          <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".22" />
            <stop offset="1" stopColor="currentColor" stopOpacity=".03" />
          </linearGradient>
        </defs>
        {[7, 31, 55].map((h) => (
          <line
            key={h}
            x2="100%"
            y1={h}
            y2={h}
            stroke="#dce4ef"
            strokeWidth="1"
            strokeDasharray={h === 55 ? undefined : "3 3"}
          />
        ))}
        <svg viewBox="0 0 100 60" width="100%" height="60" preserveAspectRatio="none">
          {segments.map((points, i) => {
            if (points.length < 2) return null;
            const line = "M" + points.map((p) => p.x + "," + p.y).join(" L");
            return (
              <g key={i}>
                <path d={line + " V55 H" + points[0].x + " Z"} fill={"url(#" + id + ")"} />
                <path
                  d={line}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            );
          })}
        </svg>
        {cursor !== undefined && (
          <line
            x1={x(index) + "%"}
            x2={x(index) + "%"}
            y1="2"
            y2="58"
            stroke="currentColor"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        )}
        {values.map((v, i) =>
          v === null ? null : (
            <circle
              key={i}
              cx={x(i) + "%"}
              cy={y(v)}
              r={index === i ? 3.5 : 1.75}
              fill="currentColor"
              stroke={index === i ? "white" : "none"}
              strokeWidth="1"
            />
          ),
        )}
      </svg>
      <footer>
        <time>{clock.format(start)}</time>
        <time>{clock.format(end)}</time>
      </footer>
    </figure>
  );
}
