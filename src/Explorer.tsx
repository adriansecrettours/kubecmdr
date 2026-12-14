import { formatTimestamp } from "./timestamp";
import { needsRoutingInventory, useRoutingInventory, useWorkloadUsage, workloadKey, WorkloadCell } from "./WorkloadUsage";
import { useMetrics } from "./metrics";
import { useWorkloads } from "./useWorkloads";
import { recommendationCells, usageScales } from "./AllocationTrack";
import { StatusBadge } from "./StatusBadge";
import { WorkloadActions } from "./WorkloadActions";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Routes, supportsRoutes } from "./Routes";
import {
  ArrowDown,
  ArrowUp,
  Box,
  Cable,
  Database,
  FileSliders,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Server,
  X,
} from "lucide-react";
import type { Host, Kind, ObjectRef, PortEntry, ResultOf, Row, Sort, View, WorkloadStatus } from "./host";
import type { Active } from "./App";
import { message, request } from "./transport";
import { ToolbarPicker } from "./ToolbarPicker";
import { Namespaces } from "./Namespaces";
import { statusLabel } from "./Workloads";
import { FluxTree, supportsFlux } from "./FluxTree";
import { CronCalendar } from "./CronCalendar";
import { ClusterInfo } from "./ClusterInfo";
import { Details } from "./Details";
import { isCoreSecret } from "./host";
import { SecretDetails } from "./SecretDetails";
import { ResizeHandle } from "./ResizeHandle";
import { compareNodes, isNodeSort, nodeCell, nodeHeaders, type NodeSort, type NodeMetrics } from "./NodeCells";
import { ShellProvider } from "./ShellDock";
import { usePodUsage } from "./usePodUsage";
import {
  ContainerIndicators, comparePodValues, isPodSort, podCell, podHeaders, podValues, type PodSort,
} from "./PodCells";
import { usePortForwards, type ForwardController } from "./usePortForwards";
import { PortForwards } from "./PortForwards";
import { ForwardDialog } from "./ForwardDialog";
import { ForwardPorts, type ForwardObject } from "./ForwardPorts";
import { useRows } from "./useRows";
import { VolumeBrowse } from "./VolumeBrowse";
import { YamlEditor } from "./YamlEditor";

type DismissGuard = RefObject<((proceed: () => void) => void) | null>;


// Keep the full schema visible even when the first snapshot is empty.
export const configurationHeaders: Partial<Record<string, string[]>> = {
  Secret: ["Type", "Keys"],
  ResourceQuota: ["Used / hard"],
  LimitRange: ["Item type", "Min", "Max", "Default limit", "Default request"],
  HorizontalPodAutoscaler: ["Target", "Metrics", "Min", "Max", "Current", "Desired"],
  VerticalPodAutoscaler: ["Target", "Update mode", "Recommended CPU", "Recommended memory"],
  PodDisruptionBudget: ["Current healthy", "Desired healthy", "Disruptions allowed"],
  PriorityClass: ["Value", "Global default"],
  RuntimeClass: ["Handler"],
  Lease: ["Holder", "Duration", "Last renewal"],
  MutatingWebhookConfiguration: ["Webhooks", "Failure policies"],
  ValidatingWebhookConfiguration: ["Webhooks", "Failure policies"],
  MutatingAdmissionPolicy: ["Mutations", "Failure policy"],
  ValidatingAdmissionPolicy: ["Validations", "Failure policy"],
  MutatingAdmissionPolicyBinding: ["Policy name", "Match resources"],
  ValidatingAdmissionPolicyBinding: ["Policy name", "Match resources"],
};

const sections = [
  ["Cluster", Server],
  ["Workloads", Box],
  ["Network", Cable],
  ["Configuration", FileSliders],
  ["Storage", Database],
  ["Discovered", Layers],
] as const;
const key = (k: Kind) => k.plural + (k.group ? "." + k.group : "");
const prefix = (k: Kind) => k.group || "core";
function group(k: Kind) {
  return sections.find(([label]) => label === k.section) ?? sections[5];
}
function title(k?: Kind) {
  if (!k) return "Info";
  if (group(k) === sections[5]) return k.kind + " · " + prefix(k) + "/" + k.version;
  if (k.kind.endsWith("Policy")) return k.kind.slice(0, -1) + "ies";
  return k.kind + (k.kind.endsWith("Class") || k.kind === "Ingress" ? "es" : "s");
}

function menuSections(kinds: Kind[]) {
  return sections.map((section) => {
    const groups = new Map<string, Kind[]>();
    for (const k of kinds) {
      if (group(k) !== section) continue;
      const name = section === sections[5] ? prefix(k) : "";
      const members = groups.get(name);
      if (members) members.push(k);
      else groups.set(name, [k]);
    }
    return {
      section,
      groups: [...groups]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, members]) => ({
          name,
          // Check adjacent sorted kinds before filtering so version labels stay stable.
          entries: members.map((k, i) => {
            const duplicate = members[i - 1]?.kind === k.kind || members[i + 1]?.kind === k.kind;
            const label = name ? k.kind + (duplicate ? " · " + k.version : "") : title(k);
            return { k, label, full: title(k) };
          }),
        })),
    };
  });
}

function ResourceOptions({
  close,
  renderMenu,
}: {
  close: () => void;
  renderMenu: (query: string) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const options = useRef<HTMLDivElement>(null);
  return (
    <div className="picker-dialog" role="dialog" aria-label="Choose resource">
      <label className="search">
        <Search />
        <input
          autoFocus
          type="search"
          aria-label="Find resource"
          placeholder="Find resource"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && query) {
              options.current?.querySelector("button")?.click();
            }
          }}
        />
      </label>
      <div
        className="picker-options resource-options"
        ref={options}
        onClick={(e) => {
          if ((e.target as Element).closest("button")) close();
        }}
      >
        {renderMenu(query)}
      </div>
    </div>
  );
}

function useSidebar(sidebar: boolean) {
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 910);
  const [overlay, setOverlay] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = narrow ? overlay : sidebar;
  useEffect(() => {
    function resize() {
      const compact = window.innerWidth <= 910;
      setNarrow(compact);
      if (!compact) setOverlay(false);
    }
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useLayoutEffect(() => {
    // Choosing another kind remounts the toolbar. Focus its new button after the change.
    if (overlay) nav.current?.querySelector("input")?.focus();
    else if (!open) {
      const active = document.activeElement;
      if (active === document.body || nav.current?.contains(active)) trigger.current?.focus();
    }
  }, [open, overlay]);

  useEffect(() => {
    if (!overlay) return;
    function outside(e: Event) {
      const target = e.target as Node;
      if (!nav.current?.contains(target) && !trigger.current?.contains(target)) setOverlay(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOverlay(false);
    }
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [overlay]);
  return { nav, trigger, open, narrow, overlay, setOverlay };
}

export function Explorer({
  host,
  active,
  portForwarding,
  yamlEdits,
  cluster,
  dismissGuard,
  navigate,
  sidebar,
  setSidebar,
}: {
  host: Host;
  active: Active;
  portForwarding: boolean;
  yamlEdits: boolean;
  cluster: string;
  dismissGuard: DismissGuard;
  navigate: (proceed: () => void) => void;
  sidebar: boolean;
  setSidebar: (open: boolean) => void;
}) {
  const { connection } = active;
  const controller = usePortForwards(host, connection, portForwarding);
  const [overview, setOverview] = useState(false);
  const [dialog, setDialog] = useState<{ object: ForwardObject; entry: PortEntry }>();
  const { nav, trigger, open, narrow, overlay, setOverlay } = useSidebar(sidebar);
  const toggleLabel = open ? "Hide sidebar" : "Show sidebar";
  const [kinds, setKinds] = useState<Kind[]>();
  const [selected, setSelected] = useState<Kind>();
  const [flux, setFlux] = useState(false);
  const [routes,setRoutes] = useState(false);
  const [incomplete,setIncomplete] = useState(false);
  const routing = kinds?.some(supportsRoutes);
  const available = kinds?.some(supportsFlux);
  const caption = overview ? "Port Forwards" : !kinds ? "Resources" : routes ? "Routes" : flux ? "FluxCD" : title(selected);
  const [workloadStatus, setWorkloadStatus] = useState<WorkloadStatus>();
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [generation, setGeneration] = useState(1);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const menu = useMemo(() => menuSections(kinds ?? []), [kinds]);
  const namespaceKind = kinds?.find((k) => key(k) === "namespaces");
  function renderMenu(query: string) {
    const search = query.toLowerCase();
    const results = menu.map(({ section, groups }) => {
      const [label, Icon] = section;
      const matches = groups.flatMap(({ name, entries }) => {
        const buttons = entries
          .filter(({ full }) => full.toLowerCase().includes(search))
          .map(({ k, label, full }) => (
            <button
              key={k.id}
              value={k.id}
              aria-current={!overview && k === selected}
              aria-label={full}
              title={full}
              onClick={() => choose(k)}
            >
              {label}
            </button>
          ));
        if (!name || !buttons.length) return buttons;
        return (
          <div className="api-group" role="group" aria-label={name} key={name}>
            <h3>{name}</h3>
            {buttons}
          </div>
        );
      });
      const showForwards = label === "Network" && portForwarding && "port forwards".includes(search);
      const showRoutes = label === "Network" && routing && "routes".includes(search);
      const showFlux = section === sections[0] && available && "fluxcd".includes(search);
      const info = !!kinds && section === sections[0] && "info".includes(search);
      return (
        (showForwards || showRoutes || info || showFlux || matches.length > 0) && (
          <div key={label}>
            <h2>
              <Icon />
              {label}
            </h2>
            {info && (
              <button aria-current={!selected && !flux && !routes && !overview} onClick={() => choose()}>
                Info
              </button>
            )}
            {showRoutes && (
              <button aria-current={routes} onClick={() => choose("routes")}>
                Routes
              </button>
            )}
            {showForwards && (
              <button aria-current={overview} onClick={() => choose("forwards")}>
                Port Forwards <span className="forward-count">{controller.items.length}</span>
              </button>
            )}
            {showFlux && (
              <button aria-current={flux} onClick={() => choose("flux")}>
                FluxCD
              </button>
            )}
            {matches}
          </div>
        )
      );
    });
    return results.some(Boolean) ? results : <small>No matching resources.</small>;
  }

  function discover() {
    setError("");
    request(host, { type: "kinds", connection }, "kinds").then(
      ({ kinds, routeDiscoveryIncomplete }) => {
        setIncomplete(!!routeDiscoveryIncomplete);
        const hasModernEvents = kinds.some((k) => key(k) === "events.events.k8s.io");
        const safe = kinds
          .filter((k) => !k.plural.includes("/"))
          .filter((k) => k.group !== "" || (k.plural !== "secrets" && k.kind !== "Secret") || isCoreSecret(k))
          .map((k) => isCoreSecret(k) ? { ...k, section: "Configuration" } : k)
          .filter((k) => !hasModernEvents || key(k) !== "events")
          .sort(
            (a, b) =>
              sections.indexOf(group(a)) - sections.indexOf(group(b)) ||
              Number(key(b) === "pods") - Number(key(a) === "pods") ||
              title(a).localeCompare(title(b)),
          );
        setKinds(safe);
        setSelected(safe.find((k) => key(k) === "pods") ?? safe.find((k) => !isCoreSecret(k)));
      },
      (e) => setError(message(e)),
    );
  }
  useEffect(discover, [host, connection]);
  function choose(target?: Kind | "flux" | "routes" | "forwards", ns = namespaces, status = target === selected ? workloadStatus : undefined) {
    navigate(() => {
      setOverview(target === "forwards");
      setRoutes(target === "routes");
      setFlux(target === "flux");
      setWorkloadStatus(status);
      setOverlay(false);
      setSelected(typeof target === "string" ? undefined : target);
      setNamespaces(ns);
      setGeneration((n) => n + 1);
    });
  }
  const view = useMemo(
    () =>
      selected && {
        connection,
        resource: selected.id,
        generation,
        namespace: selected.namespaced && namespaces.length === 1 ? namespaces[0] : null,
      },
    [connection, selected, generation, namespaces],
  );
  const heading = (
    <>
      <button
        className="sidebar-toggle"
        ref={trigger}
        aria-controls="resource-sidebar"
        aria-label={toggleLabel}
        title={toggleLabel}
        aria-expanded={open}
        onClick={() => (narrow ? setOverlay(!overlay) : setSidebar(!sidebar))}
      >
        {open ? <PanelLeftClose /> : <PanelLeftOpen />}
      </button>
      {narrow || !open ? (
        <ToolbarPicker label="Resource kind" summary={caption} title={caption}>
          {(close) => <ResourceOptions close={close} renderMenu={renderMenu} />}
        </ToolbarPicker>
      ) : (
        <h1 title={caption}>{caption}</h1>
      )}
    </>
  );
  return (
    <ShellProvider host={host} cluster={cluster}>
      {error && (
        <p role="alert">
          {error} {!kinds && <button onClick={discover}>Retry</button>}
        </p>
      )}
      {controller.failures.map((failure) => (
        <div role="alert" key={failure.id} className="restart-notice">
          {failure.message}
          <button aria-label="Dismiss forward failure" onClick={() => controller.dismiss(failure.id)}><X /></button>
        </div>
      ))}
      {!kinds && !portForwarding ? (
        !error && <main>Discovering resources…</main>
      ) : (
        <div className="workspace">
          <nav ref={nav} hidden={!open} id="resource-sidebar" aria-label="Resources">
            {open && <ResizeHandle key={String(narrow)} panel={narrow ? "overlay" : "sidebar"} />}
            <div className="nav-scroll">
              <input
                type="search"
                aria-label="Filter kinds"
                placeholder="Filter resources"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              {renderMenu(filter)}
            </div>
          </nav>
          <div className="resources">
            {incomplete && !routing && <p role="alert">Route discovery incomplete. Reconnect to retry.</p>}
            {overview ? (
              <>
                <div className="line toolbar">{heading}<span>{controller.items.length} · All namespaces</span></div>
                <PortForwards controller={controller} />
              </>
            ) : !kinds ? (
              <>
                <div className="line toolbar">{heading}</div>
                {!error && <main>Discovering resources…</main>}
              </>
            ) : routes ? (
              <Routes host={host} connection={connection} kinds={kinds} gke={active.selection.type === "google"}
                namespaces={namespaces} choose={(ns) => choose("routes", ns)}>
                {heading}
              </Routes>
            ) : flux ? (
              <FluxTree host={host} connection={connection} kinds={kinds} gke={active.selection.type === "google"}>
                {heading}
              </FluxTree>
            ) : selected && view ? (
              <Table
                forwards={portForwarding ? controller : undefined}
                onForward={(object, entry) => setDialog({ object, entry })}
                kinds={kinds}
                key={selected.id}
                host={host}
                kind={selected}
                gke={active.selection.type === "google"}
                view={view}
                namespaceKind={namespaceKind}
                namespaces={selected.namespaced && namespaces.length > 1 ? namespaces : undefined}
                yamlEdits={yamlEdits}
                cluster={cluster}
                dismissGuard={dismissGuard}
                navigate={navigate}
                refresh={() => setGeneration((n) => n + 1)}
                workloadStatus={workloadStatus}
                clearStatus={() => setWorkloadStatus(undefined)}
              >
                {heading}
                {selected.namespaced ? (
                  <Namespaces
                    host={host}
                    connection={connection}
                    kind={namespaceKind}
                    value={namespaces}
                    choose={(ns) => choose(selected, ns)}
                  />
                ) : (
                  <span>Cluster-wide</span>
                )}
              </Table>
            ) : (
              <ClusterInfo
                host={host}
                active={active}
                onSelect={(resource, status) => {
                  const kind = kinds.find((k) => k.id === resource);
                  if (kind) choose(kind, [], status);
                }}
              >
                {heading}
              </ClusterInfo>
            )}
          </div>
          {dialog && <ForwardDialog {...dialog} cluster={cluster} controller={controller} onClose={() => setDialog(undefined)} />}
        </div>
      )}
    </ShellProvider>
  );
}

function columnTitle(column: Sort) {
  if (column === "claimNamespace") return "Claim namespace";
  if (column === "claimName") return "Claim name";
  return column[0].toUpperCase() + column.slice(1);
}

function statusLabelForRow(row: Row) {
  return row.listStatus?.label ?? row.status;
}

const negativeConditions = new Set(["Degraded", "Failed", "Stalled"]);

function cell(row: Row, key: Sort) {
  if (key === "age") {
    const t = row.ageSeconds;
    return t === null
      ? "—"
      : t < 60
        ? t + "s"
        : t < 3600
          ? Math.floor(t / 60) + "m"
          : t < 86400
            ? Math.floor(t / 3600) + "h"
            : Math.floor(t / 86400) + "d";
  }
  if (key === "status") {
    const label = statusLabelForRow(row);
    if (!label) return "—";
    const value = row.listStatus?.conditionStatus;
    if (value !== undefined) {
      const description = label + ": " + (value || "Unknown");
      const known = value === "True" || value === "False";
      const good = (value === "True") !== negativeConditions.has(label);
      const tone = known ? (good ? "good" : "bad") : "unknown";
      return <StatusBadge label={label} tone={tone} description={description} />;
    }
    return <StatusBadge label={label} />;
  }
  return row[key] ?? "—";
}
type TableProps = {
  kinds: Kind[];
  forwards?: ForwardController;
  onForward: (object: ForwardObject, entry: PortEntry) => void;
  gke: boolean;
  namespaceKind?: Kind;
  namespaces?: string[];
  children: ReactNode;
  host: Host;
  kind: Kind;
  view: View;
  yamlEdits: boolean;
  cluster: string;
  dismissGuard: DismissGuard;
  navigate: (proceed: () => void) => void;
  refresh: () => void;
  workloadStatus?: WorkloadStatus;
  clearStatus: () => void;
};

function RoutingTable(props: TableProps) {
  const routes = useRoutingInventory(props.host, props.view, props.kinds, props.kind);
  return <ResourceTable {...props} routingInventory={routes} />;
}

function Table(props: TableProps) {
  if (needsRoutingInventory(props.kind)) return <RoutingTable {...props} />;
  return key(props.kind) === "nodes"
    ? <NodesTable key={props.view.connection} {...props} />
    : <ResourceTable {...props} />;
}

function NodesTable(props: TableProps) {
  const metrics = useMetrics(props.host, props.view.connection);
  const workloads = useWorkloads(props.host, props.view.connection);
  const result = metrics.result;
  const allocations = workloads.data?.allocations;
  const nodeMetrics = useMemo<NodeMetrics>(() => {
    const nodes: NodeMetrics["nodes"] = new Map();
    if (result?.type === "clusterInfo" && !result.nodesError) {
      for (const row of result.rows) {
        const fresh = !result.metricsError && row.sample && !row.sample.stale;
        nodes.set(row.name, fresh ? row : { ...row, cpu: null, memory: null });
      }
    }
    return { nodes, allocations };
  }, [result, allocations]);
  function refresh() {
    props.refresh();
    metrics.refresh();
    workloads.refresh();
  }
  return <ResourceTable {...props} refresh={refresh} nodeMetrics={nodeMetrics} />;
}

function ResourceTable({
  forwards,
  onForward,
  routingInventory, kinds, nodeMetrics,
  gke,
  host,
  kind,
  view,
  yamlEdits,
  cluster,
  dismissGuard,
  navigate,
  refresh,
  workloadStatus,
  clearStatus,
  namespaces,
  namespaceKind,
  children,
}: TableProps & { nodeMetrics?: NodeMetrics; routingInventory?: ReturnType<typeof useRoutingInventory> }) {
  const [search, setSearch] = useState("");
  const [calendar, setCalendar] = useState(false);
  const pods = key(kind) === "pods";
  const [sort, setSort] = useState<Sort | NodeSort | PodSort>("name");
  const [descending, setDescending] = useState(false);
  const [selection, select] = useState<{ view: View; uid: string }>();
  const [edit, setEdit] = useState<{
    object: ObjectRef;
    cluster: string;
    kind: Kind;
    row: Row;
    unavailable: boolean;
  }>();
  const [completed, setCompleted] = useState<{
    generation: number;
    row: Row;
    result: ResultOf<"yamlResult">;
    pending: boolean;
  }>();
  const editorDismiss = useRef<((proceed: () => void) => void) | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const restoreFocus = useRef(false);
  const localSort = isNodeSort(sort) || isPodSort(sort);
  const modelSort = localSort ? "name" : sort;
  const modelDescending = !localSort && descending;
  const query = useMemo(
    () => ({ namespace: view.namespace, search, sort: modelSort, descending: modelDescending, workloadStatus }),
    [view.namespace, search, modelSort, modelDescending, workloadStatus],
  );
  const { result, status, error } = useRows(host, view, query, namespaces);
  const applied = completed?.generation === view.generation ? completed : undefined;
  const selectedUid = selection?.view === view ? selection.uid : undefined;
  const uid = applied?.pending ? applied.row.uid : selectedUid;
  // Keep the host result visible until the refresh delivers the next snapshot.
  const row = result ? result.rows.find((r) => r.uid === uid) : applied?.pending ? applied.row : undefined;
  const actionKind = kind.version === "v1" && kind.namespaced && (
    (key(kind) === "deployments.apps" && kind.kind === "Deployment") ||
    (key(kind) === "statefulsets.apps" && kind.kind === "StatefulSet")
  ) ? kind.kind : null;
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const secret = isCoreSecret(kind);
  const stale = !!error || /stale|disconnected|reconnecting/i.test(status);
  const selectedButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (secret && uid && (!row || stale)) select(undefined);
  }, [secret, uid, row, stale]);
  const edited = edit?.object;
  const scopedName = edited?.namespace ? edited.namespace + "/" + edited.name : edited?.name;
  const metadata = scopedName ? result?.state.objects[scopedName]?.metadata : undefined;
  const unavailable = !!edited && (
    !!edit.unavailable ||
    (result?.state.generation === edited.view.generation &&
      (!metadata || typeof metadata !== "object" || !("uid" in metadata) ||
        metadata.uid !== edited.uid ||
        ("deletionTimestamp" in metadata && typeof metadata.deletionTimestamp === "string")))
  );
  useLayoutEffect(() => {
    if (unavailable && edit && !edit.unavailable) setEdit({ ...edit, unavailable: true });
  }, [edit, unavailable]);

  useLayoutEffect(() => {
    if (!edit) return;
    dismissGuard.current = (proceed) => editorDismiss.current?.(() => {
      restoreFocus.current = true;
      setEdit(undefined);
      proceed();
    });
    return () => {
      dismissGuard.current = null;
    };
  }, [edit, dismissGuard]);

  useLayoutEffect(() => {
    if (!applied?.pending || result?.state.generation !== view.generation) return;
    select(row ? { view, uid: row.uid } : undefined);
    setCompleted({ ...applied, pending: false });
    if (!row && document.activeElement === document.body) table.current?.focus();
  }, [applied, result, row, view]);

  useLayoutEffect(() => {
    if (edit || !restoreFocus.current) return;
    restoreFocus.current = false;
    (editButton.current ?? table.current)?.focus();
  }, [edit, row]);

  function finish(result: ResultOf<"yamlResult">) {
    if (!edit) return;
    setCompleted({ generation: view.generation + 1, row: edit.row, result, pending: true });
    restoreFocus.current = true;
    setEdit(undefined);
    refresh();
  }

  function changeSelection(next?: Row) {
    navigate(() => {
      setCompleted(undefined);
      select(next ? { view, uid: next.uid } : undefined);
    });
  }

  const volumes =
    !!host.openVolumeWindow && ["persistentvolumes", "persistentvolumeclaims"].includes(key(kind));
  const pv = key(kind) === "persistentvolumes";
  const searchLabel = pv ? "Search name or claim" : "Search by name";
  const usage = useWorkloadUsage(host, view, namespaces, kind, kinds, result, routingInventory);
  const samples = usePodUsage(host, pods ? view : undefined, namespaces);
  const visible = useMemo(() => {
    const now = Date.now();
    const rows = result?.rows.map(r => ({
      row: r, totals: usage?.get(workloadKey(r, kind.kind)), values: pods ? podValues(r, samples, now) : undefined,
    }));
    if (isNodeSort(sort))
      rows?.sort((a, b) => compareNodes(a.row, b.row, sort, descending, nodeMetrics));
    else if (usage && (sort === "cpu" || sort === "memory"))
      rows?.sort((a, b) => comparePodValues(a.totals?.[sort].usage ?? null, b.totals?.[sort].usage ?? null, descending));
    else if (pods && isPodSort(sort))
      rows?.sort((a, b) => comparePodValues(a.values![sort], b.values![sort], descending));
    return rows;
  }, [result, samples, pods, sort, descending, nodeMetrics, usage, kind.kind]);
  const scales = useMemo(() => usageScales(visible?.map(({values, totals}) =>
    totals ? { cpu: totals.cpu.usage, memory: totals.memory.usage } : values
  ) ?? []), [visible]);
  const headers = kind.section === "Configuration" ? configurationHeaders[kind.kind] : undefined;
  function ports(row: Row, entries?: PortEntry[]) {
    if (!forwards || !entries?.length) return;
    const object = { view, kind: kind.kind, name: row.name, namespace: row.namespace, uid: row.uid };
    return <ForwardPorts object={object} entries={entries} controller={forwards} onSelect={entry => onForward(object, entry)} />;
  }
  const columns: (Sort | NodeSort | PodSort | { label: string; value: (row: Row) => ReactNode })[] = ["name"];
  if (pv) columns.push("claimNamespace", "claimName");
  if (kind.namespaced) columns.push("namespace");
  if (
    [
      "pods",
      "deployments.apps",
      "daemonsets.apps",
      "statefulsets.apps",
      "replicasets.apps",
      "jobs.batch",
    ].includes(key(kind))
  )
    columns.push("ready");
  if (headers) {
    headers.forEach((label, index) => {
      const read = (row: Row) => row.configuration?.cells[index]?.value ?? "—";
      if (label === "Last renewal") {
        columns.push({ label, value: row => {
          const value = read(row);
          return value === "—" ? value : <time dateTime={value}>{formatTimestamp(value)}</time>;
        } });
        return;
      }
      const recommendations = label === "Recommended CPU" || label === "Recommended memory"
        ? recommendationCells(result?.rows.map(read) ?? [])
        : undefined;
      columns.push({ label, value: row => recommendations?.get(read(row)) ?? read(row) });
    });
  } else if (key(kind) === "nodes") {
    columns.push("ipAddress", "kubeVersion", "schedulable", "conditions", "nodeCpu", "nodeMemory");
  } else if (result?.rows.some(statusLabelForRow)) columns.push("status");
  if (pods) columns.push("restarts", "cpu", "memory", "ports", "controlledBy");
  if (key(kind) === "services") {
    columns.push(
      { label: "Cluster IP", value: (row) => row.service?.clusterIp },
      { label: "External IP", value: (row) => row.service?.externalIp },
      { label: "Ports", value: (row) => ports(row, row.service?.portEntries) ?? row.service?.ports },
    );
  }
  if (usage) columns.push("cpu", "memory");
  columns.push("age");
  return (
    <>
      <div className="line toolbar">
        {children}
        <label className="search">
          <Search />
          <input
            aria-label={searchLabel}
            placeholder={searchLabel}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <span role="status" title={status} className={"watch" + (status === "Live" ? " live" : "")}>
          <span>{status.startsWith("Watch unavailable") ? "Manual refresh" : status}</span>
        </span>
        <button className="action" onClick={() => navigate(refresh)} title="Refresh" aria-label="Refresh">
          <RefreshCw />
          <span>Refresh</span>
        </button>
      </div>
      {workloadStatus && (
        <button
          className="workload-filter"
          aria-label={"Clear " + statusLabel(workloadStatus) + " filter"}
          onClick={clearStatus}
        >
          Status · {statusLabel(workloadStatus)} <X />
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {applied && (
        <p role="status">
          {applied.result.written
            ? applied.result.adjusted ? "Changes applied. Kubernetes adjusted the result." : "Changes applied"
            : "No changes needed"}
        </p>
      )}
      {notice && <div className="restart-notice" role={notice.error ? "alert" : "status"}>
        {notice.text}
        <button aria-label="Dismiss notification" onClick={() => setNotice(undefined)}><X /></button>
      </div>}
      {key(kind) === "cronjobs.batch" && (
        <div className="cron-mode" role="group" aria-label="CronJobs view">
          <button aria-pressed={!calendar} onClick={() => setCalendar(false)}>List</button>
          <button aria-pressed={calendar} onClick={() => {
            navigate(() => {
              setCompleted(undefined);
              select(undefined);
              setCalendar(true);
            });
          }}>Calendar</button>
        </div>
      )}
      {calendar ? (
        result && <CronCalendar
          key={view.generation}
          model={result}
          stale={stale}
        />
      ) : (
        <div className="list">
          <table ref={table} tabIndex={-1} aria-label={title(kind)}
            className={usage && ["HorizontalPodAutoscaler", "ResourceQuota", "LimitRange", "Secret"].includes(kind.kind)
              ? "configuration-usage" : undefined}>
            <thead>
              <tr>
                {columns.map((c) => typeof c === "object" ? (
                  <th className="configuration-header" key={c.label}>{c.label}</th>
                ) : (
                  <th
                    key={c}
                    aria-sort={sort !== c ? "none" : descending ? "descending" : "ascending"}
                  >
                    <button
                      onClick={() => {
                        setDescending(c === sort && !descending);
                        setSort(c);
                      }}
                    >
                      {pods && c === "ready" ? "Containers" : isNodeSort(c) ? nodeHeaders[c] : isPodSort(c) ? podHeaders[c] : columnTitle(c)}
                      {c === sort && (descending ? <ArrowDown /> : <ArrowUp />)}
                    </button>
                  </th>
                ))}
                {actionKind && <th className="workload-actions">Actions</th>}
                {volumes && <th aria-label="Actions" />}
              </tr>
            </thead>
            <tbody>
              {visible?.map(({ row: r, values, totals }) => (
                <tr
                  className={kind.kind === "VerticalPodAutoscaler" || key(kind) === "services" ? "single-line-row" : undefined}
                  key={r.uid}
                  aria-selected={r.uid === uid}
                  onClick={() => changeSelection(r)}
                >
                  {columns.map((c) => typeof c === "object" ? (
                    <td className="configuration-cell" key={c.label}>{c.value(r) ?? "—"}</td>
                  ) : (
                    <td key={c}>
                      {c === "name" ? <button className="plain" ref={r.uid === uid ? selectedButton : undefined}>{r.name}</button>
                      : pods && c === "ready" ? <ContainerIndicators containers={r.pod?.containers ?? []} />
                      : isNodeSort(c) ? nodeCell(r, c, nodeMetrics)
                      : usage && (c === "cpu" || c === "memory") ? <WorkloadCell reading={totals?.[c]} field={c} peak={scales[c]} />
                      : isPodSort(c) ? podCell(values!, c, scales, c === "ports" ? ports(r, r.pod?.portEntries) : undefined)
                      : cell(r, c)}
                    </td>
                  ))}
                  {volumes && (
                    <td className="volume-actions" onClick={(event) => event.stopPropagation()}>
                      <VolumeBrowse
                        cluster={cluster}
                        namespaceKind={namespaceKind}
                        key={view.generation}
                        host={host}
                        object={{ view, name: r.name, namespace: r.namespace ?? null, uid: r.uid }}
                      />
                    </td>
                  )}
                  {actionKind && (
                    <td className="workload-actions" onClick={event => event.stopPropagation()}>
                      <WorkloadActions kind={actionKind} key={view.generation} host={host} cluster={cluster}
                        object={{ view, name: r.name, namespace: r.namespace, uid: r.uid }}
                        stale={stale} notify={setNotice} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {result && !result.rows.length && !error && (
            <p className="empty">
              {search || workloadStatus ? "No matching resources." : "No resources in this scope."}
            </p>
          )}
        </div>
      )}
      {row && (secret ? (
        !stale && <SecretDetails host={host} view={view} row={row} close={() => {
          selectedButton.current?.focus();
          changeSelection();
        }} />
      ) : (
        <Details
          gke={gke}
          key={view.generation + ":" + row.uid}
          host={host}
          kind={kind}
          row={row}
          view={view}
          close={() => changeSelection()}
          applied={applied?.row.uid === row.uid ? applied.result : undefined}
          editButton={editButton}
          editYaml={yamlEdits
            ? (object) => setEdit({ object, cluster, kind, row, unavailable: false })
            : undefined}
        />
      ))}
      {edit && (
        <YamlEditor
          host={host}
          object={edit.object}
          cluster={edit.cluster}
          kind={edit.kind}
          unavailable={unavailable}
          dismissGuard={editorDismiss}
          close={() => {
            restoreFocus.current = true;
            setEdit(undefined);
          }}
          finish={finish}
        />
      )}
    </>
  );
}
