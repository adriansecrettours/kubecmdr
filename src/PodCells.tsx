import { CompactUsage } from "./AllocationTrack";
import { Check, CheckCheck, Circle, CircleHelp, Clock, X } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ContainerIndicator, PodUsageSample, Row } from "./host";
import { amount } from "./metrics";
import { usageFor } from "./usePodUsage";

const icons = {
  ready: Check,
  unready: Circle,
  waiting: Clock,
  failed: X,
  completed: CheckCheck,
  unknown: CircleHelp,
};
const labels = {
  ready: "Ready",
  unready: "Running, not ready",
  waiting: "Waiting",
  failed: "Failed",
  completed: "Completed",
  unknown: "Unknown",
};

function Tooltip({ anchor, label }: { anchor: HTMLElement; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // Sorting can move a mounted row without changing its anchor or label.
  useLayoutEffect(() => {
    const tip = ref.current!;
    function position() {
      const box = anchor.getBoundingClientRect();
      tip.style.left =
        Math.max(6, Math.min(box.left, innerWidth - tip.offsetWidth - 6)) +
        "px";
      tip.style.top =
        (box.bottom + tip.offsetHeight + 6 < innerHeight
          ? box.bottom + 5
          : Math.max(6, box.top - tip.offsetHeight - 5)) + "px";
    }
    position();
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  });
  return createPortal(
    <div role="tooltip" ref={ref} className="container-tooltip">
      {label}
    </div>,
    document.body,
  );
}

function Indicator({
  item,
  group,
}: {
  item: ContainerIndicator;
  group: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const Icon = icons[item.state];
  const label = [
    item.name + " (" + item.role + ")",
    labels[item.state],
    item.reason,
    item.restarts == null
      ? "Restarts unknown"
      : item.restarts + (item.restarts === 1 ? " restart" : " restarts"),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span
      tabIndex={0}
      role="img"
      aria-label={label}
      className={
        "container-indicator " + item.state + (group ? " group-start" : "")
      }
      onFocus={(e) => setAnchor(e.currentTarget)}
      onBlur={() => setAnchor(null)}
      onMouseEnter={(e) => setAnchor(e.currentTarget)}
      onMouseLeave={(e) => {
        if (document.activeElement !== e.currentTarget) setAnchor(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") setAnchor(null);
      }}
    >
      <Icon aria-hidden="true" />
      {anchor && <Tooltip anchor={anchor} label={label} />}
    </span>
  );
}

export function ContainerIndicators({
  containers,
}: {
  containers: ContainerIndicator[];
}) {
  return containers.length ? (
    <span className="pod-containers">
      {containers.map((item, i) => (
        <Indicator
          key={item.role + ":" + item.name}
          item={item}
          group={i > 0 && item.role !== containers[i - 1].role}
        />
      ))}
    </span>
  ) : (
    "—"
  );
}

export const podHeaders = {
  cpu: "CPU",
  memory: "Memory",
  ports: "Ports",
  controlledBy: "Controlled by",
};
export type PodSort = keyof typeof podHeaders;
export function isPodSort(key: string): key is PodSort {
  return key in podHeaders;
}

export function podValues(
  row: Row,
  samples: ReadonlyMap<string, PodUsageSample>,
  now: number,
) {
  return {
    ...usageFor(row, samples.get(row.namespace + "/" + row.name), now),
    ports: row.pod?.ports.join(", ") || null,
    controlledBy: row.pod?.controlledBy ?? null,
  };
}
export function podCell(
  values: ReturnType<typeof podValues>,
  key: PodSort,
  scales: { cpu: number; memory: number },
  ports?: ReactNode,
) {
  if (key === "ports" && ports != null) return ports;
  const value = values[key];
  if (value === null) return "—";
  if (key !== "cpu" && key !== "memory") return value;
  return (
    <CompactUsage value={values[key]} scale={scales[key]}>
      {amount(values[key]) + (key === "cpu" ? "m" : " Mi")}
    </CompactUsage>
  );
}
export function comparePodValues(
  a: string | number | null,
  b: string | number | null,
  descending: boolean,
) {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  const order =
    typeof a === "number" && typeof b === "number"
      ? a - b
      : String(a).localeCompare(String(b));
  return descending ? -order : order;
}
