import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { ChevronDown, ChevronUp, Maximize2, Minimize2, X } from "lucide-react";
import type { Host, ObjectRef } from "./host";
import { startShell, type ShellSession } from "./shellSession";
import { ShellTerminal } from "./ShellTerminal";
import "./ShellDock.css";

type OpenShell = (object: ObjectRef, container: string) => void;

type ShellTab = {
  id: number;
  object: ObjectRef;
  container: string;
  number: number;
  session: ShellSession;
};

type Launcher = { open: OpenShell; limitReached: boolean };
const OpenShellContext = createContext<Launcher | undefined>(undefined);

export function useOpenShell(): Launcher | undefined {
  return useContext(OpenShellContext);
}

export function ShellProvider({
  host,
  cluster,
  children,
}: {
  host: Host;
  cluster: string;
  children: ReactNode;
}) {
  if (host.session?.mode === "hosted") return <>{children}</>;
  return (
    <LocalShellProvider host={host} cluster={cluster}>
      {children}
    </LocalShellProvider>
  );
}

function LocalShellProvider({
  host,
  cluster,
  children,
}: {
  host: Host;
  cluster: string;
  children: ReactNode;
}) {
  const tabs = useRef(new Map<number, ShellTab>());
  const serial = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const explorer = useRef<HTMLDivElement>(null);
  const [entries, setEntries] = useState<ShellTab[]>([]);
  const [active, setActive] = useState<number>();
  const [collapsed, setCollapsed] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [ended, setEnded] = useState(host.session?.signal.aborted);
  const signal = host.session?.signal;

  useLayoutEffect(() => {
    const sessions = tabs.current;
    function closeAll() {
      const remaining = [...sessions.values()];
      sessions.clear();
      for (const { session } of remaining) session.close();
    }
    function end() {
      closeAll();
      setActive(undefined);
      setEntries([]);
      setEnded(true);
    }
    if (signal?.aborted) end();
    else signal?.addEventListener("abort", end, { once: true });
    return () => {
      signal?.removeEventListener("abort", end);
      closeAll();
    };
  }, [signal]);

  // Reserve HTTP/1.1 connections for watches, logs, commands and session checks.
  function atLimit(sessions: Iterable<ShellTab>) {
    return (
      host.session?.mode === "localWeb" &&
      [...sessions].filter((tab) => !tab.session.signal.aborted).length >= 2
    );
  }

  function open(object: ObjectRef, container: string) {
    if (signal?.aborted || atLimit(tabs.current.values())) return;
    if (!tabs.current.size) {
      const focused = document.activeElement;
      opener.current = focused instanceof HTMLElement ? focused : null;
    }
    const numbers = new Set(
      [...tabs.current.values()]
        .filter(
          (tab) =>
            tab.object.name === object.name &&
            tab.object.namespace === object.namespace &&
            tab.container === container,
        )
        .map((tab) => tab.number),
    );
    let number = 1;
    while (numbers.has(number)) number++;
    const id = ++serial.current;
    const session = startShell(host, object, container);
    tabs.current.set(id, { id, number, object, container, session });
    if (host.session?.mode === "localWeb") {
      session.signal.addEventListener(
        "abort",
        () => {
          if (tabs.current.has(id)) setEntries([...tabs.current.values()]);
        },
        { once: true },
      );
    }
    setEntries([...tabs.current.values()]);
    setCollapsed(false);
    setActive(id);
  }

  function close(id: number) {
    const tab = tabs.current.get(id);
    if (!tab) return;
    tabs.current.delete(id);
    tab.session.close();
    setEntries([...tabs.current.values()]);

    const index = entries.findIndex((entry) => entry.id === id);
    const neighbor = entries[index + 1] ?? entries[index - 1];
    if (!neighbor) {
      setActive(undefined);
      setCollapsed(false);
      setMaximized(false);
      // Wait until the explorer is interactive again after maximizing.
      queueMicrotask(() => {
        if (tabs.current.size || !explorer.current) return;
        const target = opener.current?.isConnected
          ? opener.current
          : explorer.current.querySelector<HTMLButtonElement>(
              ".sidebar-toggle",
            );
        target?.focus({ preventScroll: true });
        opener.current = null;
      });
    } else {
      if (id === active) setActive(neighbor.id);
      if (id !== active || collapsed) {
        queueMicrotask(() => {
          explorer.current
            ?.querySelector<HTMLElement>(
              `[role="tab"][data-shell-tab="${neighbor.id}"]`,
            )
            ?.focus({ preventScroll: true });
        });
      }
    }
  }

  return (
    <OpenShellContext
      value={ended ? undefined : { open, limitReached: atLimit(entries) }}
    >
      <div
        className={"shell-explorer" + (entries.length ? " has-shells" : "")}
        ref={explorer}
      >
        <div className="shell-explorer-content" inert={maximized}>
          {children}
        </div>
        {!!entries.length && (
          <ShellDock
            entries={entries}
            active={active}
            cluster={cluster}
            close={close}
            select={(id) => {
              setActive(id);
              setCollapsed(false);
            }}
            collapsed={collapsed}
            maximized={maximized}
            toggleCollapse={() => {
              setCollapsed(!collapsed);
              setMaximized(false);
            }}
            toggleMaximize={() => setMaximized(!maximized)}
          />
        )}
      </div>
    </OpenShellContext>
  );
}

function tabLabel(tab: ShellTab) {
  return `${tab.object.name} / ${tab.container}${tab.number > 1 ? ` (${tab.number})` : ""}`;
}

function ShellDock({
  entries,
  active,
  cluster,
  select,
  close,
  collapsed,
  maximized,
  toggleCollapse,
  toggleMaximize,
}: {
  entries: ShellTab[];
  active: number | undefined;
  cluster: string;
  select: (id: number) => void;
  close: (id: number) => void;
  collapsed: boolean;
  maximized: boolean;
  toggleCollapse: () => void;
  toggleMaximize: () => void;
}) {
  const id = useId();
  const dock = useRef<HTMLElement>(null);
  const tablist = useRef<HTMLDivElement>(null);
  const [{ extent, workspaceMin, dockMin }, setBounds] = useState(() => ({
    extent: window.innerHeight,
    workspaceMin: 380,
    dockMin: 140,
  }));
  const [requested, setRequested] = useState<number>();
  const drag = useRef<{ id: number; offset: number } | null>(null);

  useLayoutEffect(() => {
    const parent = dock.current!.parentElement!;
    function measure() {
      const styles = getComputedStyle(parent);
      setBounds({
        extent: parent.clientHeight || window.innerHeight,
        workspaceMin:
          parseFloat(styles.getPropertyValue("--workspace-min-height")) || 380,
        dockMin:
          parseFloat(styles.getPropertyValue("--shell-dock-min-height")) || 140,
      });
    }
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(parent);
    if (!observer) window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      if (!observer) window.removeEventListener("resize", measure);
    };
  }, []);

  useLayoutEffect(() => {
    tablist.current
      ?.querySelector('[role="tab"][aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);

  const canResize = !collapsed && !maximized;
  const max = Math.max(dockMin, extent - workspaceMin);
  function clamp(value: number) {
    return Math.min(max, Math.max(dockMin, Math.round(value)));
  }
  const height = clamp(requested ?? extent * 0.35);

  function tabKeys(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = entries.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowLeft":
        next = index === 0 ? last : index - 1;
        break;
      case "ArrowRight":
        next = index === last ? 0 : index + 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      case "Delete":
        event.preventDefault();
        close(entries[index].id);
        return;
      default:
        return;
    }
    event.preventDefault();
    tablist.current
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      [next]?.focus();
  }

  return (
    <section
      aria-label="Pod shell dock"
      className={"shell-dock" + (maximized ? " is-maximized" : "")}
      ref={dock}
      style={canResize ? { height } : undefined}
    >
      {canResize && (
        <div
          className="resize-handle shell-dock-resize"
          role="separator"
          aria-label="Resize Pod shells"
          aria-controls={id}
          aria-orientation="horizontal"
          aria-valuemin={dockMin}
          aria-valuemax={max}
          aria-valuenow={height}
          aria-valuetext={`${height} pixels`}
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp") setRequested(clamp(height + 16));
            else if (event.key === "ArrowDown")
              setRequested(clamp(height - 16));
            else if (event.key === "Home") setRequested(dockMin);
            else if (event.key === "End") setRequested(max);
            else return;
            event.preventDefault();
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || drag.current) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {
              id: event.pointerId,
              offset: height + event.clientY,
            };
          }}
          onPointerMove={(event) => {
            if (drag.current?.id === event.pointerId)
              setRequested(clamp(drag.current.offset - event.clientY));
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        />
      )}
      <div className="shell-dock-bar">
        <div
          className="shell-dock-tabs"
          ref={tablist}
          role="tablist"
          aria-label="Pod shells"
        >
          {entries.map((tab, index) => {
            const label = tabLabel(tab);
            const selected = tab.id === active;
            return (
              <div className="shell-dock-tab" key={tab.id}>
                <button
                  id={`${id}-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  data-shell-tab={tab.id}
                  aria-selected={selected}
                  aria-controls={`${id}-panel-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => select(tab.id)}
                  onKeyDown={(event) => tabKeys(event, index)}
                  title={`${tab.object.namespace ?? "—"} / ${label}`}
                >
                  {label}
                </button>
                <button
                  type="button"
                  className="plain"
                  aria-label={`Close ${label}`}
                  title={`Close ${label}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => close(tab.id)}
                >
                  <X />
                </button>
              </div>
            );
          })}
        </div>
        <div className="shell-dock-controls">
          {!collapsed && (
            <button
              type="button"
              className="plain"
              aria-label={
                maximized ? "Restore Pod shells size" : "Maximize Pod shells"
              }
              title={
                maximized ? "Restore Pod shells size" : "Maximize Pod shells"
              }
              onClick={toggleMaximize}
            >
              {maximized ? <Minimize2 /> : <Maximize2 />}
            </button>
          )}
          <button
            type="button"
            className="plain"
            aria-label={collapsed ? "Expand Pod shells" : "Collapse Pod shells"}
            title={collapsed ? "Expand Pod shells" : "Collapse Pod shells"}
            aria-expanded={!collapsed}
            aria-controls={id}
            onClick={toggleCollapse}
          >
            {collapsed &&
              `${entries.length} ${entries.length === 1 ? "shell" : "shells"}`}
            {collapsed ? <ChevronUp /> : <ChevronDown />}
          </button>
        </div>
      </div>
      <div className="shell-dock-body" id={id} hidden={collapsed}>
        {entries.map((tab) => {
          const visible = !collapsed && tab.id === active;
          return (
            <div
              className="shell-dock-panel"
              key={tab.id}
              id={`${id}-panel-${tab.id}`}
              role="tabpanel"
              aria-labelledby={`${id}-tab-${tab.id}`}
              hidden={!visible}
            >
              <dl className="shell-dock-target">
                <div>
                  <dt>Cluster</dt>
                  <dd>{cluster}</dd>
                </div>
                <div>
                  <dt>Namespace</dt>
                  <dd>{tab.object.namespace ?? "—"}</dd>
                </div>
                <div>
                  <dt>Pod</dt>
                  <dd>{tab.object.name}</dd>
                </div>
                <div>
                  <dt>Container</dt>
                  <dd>{tab.container}</dd>
                </div>
                <div>
                  <dt>Shell</dt>
                  <dd>
                    <kbd>bash -i</kbd> when available, otherwise{" "}
                    <kbd>/bin/sh -i</kbd>
                  </dd>
                </div>
              </dl>
              <div className="shell-dock-terminal">
                <ShellTerminal session={tab.session} visible={visible} />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
