import { focusSearch } from "./TextSearch";
import { formatTimestamp } from "./timestamp";
import { PodConfiguration } from "./PodConfiguration";
import { useEffect, useState, useRef } from "react";
import { X, RefreshCw, Maximize2, Minimize2 } from "lucide-react";
import type { DetailsProps } from "./Details";
import type { ResultOf } from "./host";
import { message, request } from "./transport";
import { podContainers } from "./podDetails";
import { ResizeHandle } from "./ResizeHandle";
import { PodContainers } from "./PodContainers";
import { useOpenShell } from "./ShellDock";
import { PodOverview } from "./PodOverview";
import { Events } from "./ResourceEvents";
import { PodMetrics } from "./PodMetrics";
import { Logs } from "./PodLogs";
import { ResourceYaml } from "./ResourceYaml";
import { PodFiles } from "./PodFiles";
import "./PodInspector.css";
const tabs = [
  "Overview",
  "Containers",
  "Networking",
  "Storage",
  "Scheduling",
  "Events",
  "Metrics",
  "Logs",
  "Files",
  "YAML",
] as const;
export type PodTab = (typeof tabs)[number];
export type OpenPodTab = (
  tab: PodTab,
  name?: string,
  previous?: boolean,
) => void;
export function PodInspector({
  host,
  view,
  row,
  close,
  gke,
  focusOnOpen,
  applied,
  editButton,
  editYaml,
}: DetailsProps) {
  const { uid, name, namespace } = row;
  const launcher = useOpenShell();
  // Details remounts this component when its identity or scope changes.
  const [object] = useState(() => ({ view, uid, name, namespace }));
  const [tab, setTab] = useState<PodTab>(applied ? "YAML" : "Overview");
  const [expanded, expand] = useState(false);
  const [snapshot, setSnapshot] = useState<
    (ResultOf<"details"> | ResultOf<"yamlResult">) & {
      time: string;
      revision: number;
    }
  >();
  const [attempt, reload] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState<Set<string>>();
  const [target, setTarget] = useState<{ name?: string; previous?: boolean }>(
    {},
  );
  const focusDestination = useRef(false);
  const open: OpenPodTab = (tab, name, previous) => {
    if (tab === "Containers" && name) setOpened(new Set([name]));
    focusDestination.current = true;
    setTarget({ name, previous });
    setTab(tab);
  };
  function toggle(name: string) {
    const next = new Set(opened);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setOpened(next);
  }
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusDestination.current)
      selected.current?.focus({ preventScroll: true });
    focusDestination.current = false;
    selected.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [tab]);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError("");
    (applied && !attempt
      ? Promise.resolve(applied)
      : request(host, { type: "details", object }, "details")
    )
      .then(
        (r) => {
          if (!active) return;
          const items = podContainers(r.object);
          const valid = (name: string) => items.some((c) => c.name === name);
          setTarget((old) => (old.name && !valid(old.name) ? {} : old));
          setOpened((old) => {
            const keep = new Set([...(old ?? [])].filter(valid));
            const initial =
              items.find((c) => c.failing) ??
              items.find((c) => c.group === "app") ??
              items[0];
            if (!keep.size && initial && (!old || old.size))
              keep.add(initial.name);
            return keep;
          });
          setSnapshot({
            ...r,
            revision: attempt,
            time: formatTimestamp(Date.now()),
          });
        },
        (e) => {
          if (active) setError(message(e));
        },
      )
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [object, host, attempt, applied]);
  const pod = snapshot?.object;
  const items = podContainers(pod ?? {});
  const names = items.map((c) => c.name);
  return (
    <aside
      id="resource-details"
      className={"pod-inspector" + (expanded ? " is-expanded" : "")}
      onKeyDown={(e) => {
        focusSearch(e);
        if (e.key === "Escape") close();
      }}
    >
      <ResizeHandle panel="details" />
      <div className="pod-heading">
        <strong title={namespace + "/" + name}>{name}</strong>
        <span>{namespace}</span>
        <b>{row.status}</b>
        <span>
          {row.ready ?? "—"} ready · {row.restarts ?? "—"} restarts
        </span>
        <div>
          <small>
            {snapshot &&
              (snapshot.revision === 0
                ? "Snapshot from when you opened this panel · "
                : "Snapshot · ") + snapshot.time}
          </small>
          <button
            className="plain"
            title="Refresh Pod"
            aria-label="Refresh Pod"
            disabled={busy}
            onClick={() => reload((v) => v + 1)}
          >
            <RefreshCw />
          </button>
          <button
            className="plain"
            aria-label={expanded ? "Restore" : "Expand"}
            title={expanded ? "Restore" : "Expand"}
            onClick={() => expand(!expanded)}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </button>
          <button className="plain" aria-label="Close details" onClick={close}>
            <X />
          </button>
        </div>
      </div>
      <div className="line tabs">
        {tabs.map((t) => (
          <button
            key={t}
            ref={tab === t ? selected : null}
            autoFocus={focusOnOpen && t === "Overview"}
            aria-pressed={tab === t}
            onClick={() => {
              if (t !== tab) {
                setTarget({});
                setTab(t);
              }
            }}
          >
            {t}
          </button>
        ))}
      </div>
      {error && (
        <div role="alert">
          {snapshot && "Stale snapshot · "}
          {error} <button onClick={() => reload((v) => v + 1)}>Retry</button>
        </div>
      )}
      <div className="data" key={tab}>
        {tab === "Events" ? (
          <Events pod host={host} object={object} />
        ) : tab === "Metrics" ? (
          <PodMetrics
            highlight={target.name}
            host={host}
            object={object}
            gke={gke}
          />
        ) : tab === "YAML" ? (
          <ResourceYaml
            key={snapshot?.revision}
            details={snapshot}
            {...{ object, editButton, editYaml }}
          />
        ) : !snapshot || !pod ? (
          busy ? (
            "Loading…"
          ) : null
        ) : tab === "Logs" ? (
          <Logs
            host={host}
            object={object}
            names={names}
            initialContainer={target.name}
            initialPrevious={target.previous}
          />
        ) : tab === "Files" ? (
          <PodFiles host={host} object={object} names={names} />
        ) : tab === "Containers" ? (
          <PodContainers
            onShell={launcher && ((container) => launcher.open(object, container))}
            shellLimitReached={launcher?.limitReached}
            items={items}
            key={snapshot.revision}
            expanded={opened ?? new Set()}
            toggle={toggle}
            open={open}
          />
        ) : tab !== "Overview" ? (
          <PodConfiguration tab={tab} pod={pod} />
        ) : (
          <PodOverview pod={pod} open={open} />
        )}
      </div>
    </aside>
  );
}
