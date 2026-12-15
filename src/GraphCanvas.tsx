import {
  useState,
  useId,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
} from "react";
import {
  Background,
  ViewportPortal,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  ChevronLeft,
  ChevronRight,
  Maximize,
  Minus,
  Plus,
  Search,
  X,
} from "lucide-react";
import type { ReleaseBox } from "./useReleaseGraphs";
import { groupGraph, type ResourceGroup } from "./graphGroups";
import { StatusBadge, statusTone } from "./StatusBadge";
import type { FluxGraphSnapshot, FluxNode, GraphNode, Kind } from "./host";
import {
  card,
  edgeId,
  layoutGraph,
  topologyKey,
  edgeLabel,
  type GraphLayout,
} from "./kustomizationLayout";
import "@xyflow/react/dist/style.css";
import "./GraphCanvas.css";

type Props = {
  snapshot: FluxGraphSnapshot;
  kinds: Kind[];
  selectedUid?: string;
  pending?: Set<string>;
  releases?: Map<string, ReleaseBox>;
  onRelease?(node: FluxNode): void;
  onOpen(node: FluxNode, trigger: HTMLButtonElement): void;
};
type ResourceNode = Node<
  GraphNode & {
    kind: string;
    group?: ResourceGroup;
    toggle(group: ResourceGroup): void;
    focusDisclosure(button: HTMLButtonElement | null): void;

    dimmed: boolean;
    current: boolean;
    onOpen: Props["onOpen"];
    loadingRelease?: boolean;
    onRelease?: Props["onRelease"];
  },
  "resource"
>;
type Group = Node<{ label: string }, "applied">;
function ResourceCard({
  data: {
    node,
    scope,
    kind,
    dimmed,
    current,
    onOpen,
    onRelease,
    loadingRelease,
    group,
    toggle,

    focusDisclosure,
  },
}: NodeProps<ResourceNode>) {
  const { name, namespace, status } = node.row;
  if (group && !group.expanded) {
    const summary = group.summary;
    return (
      <button
        type="button"
        className={
          "graph-card graph-stack nodrag nopan" + (dimmed ? " dimmed" : "")
        }
        ref={focusDisclosure}
        data-disclosure={group.id}
        aria-expanded={false}
        aria-label={"Expand " + name + " · " + summary}
        onClick={() => toggle(group)}
      >
        <span className="graph-kind">
          <b>{group.label}</b>
          <ChevronRight size={16} />
        </span>
        <strong>× {group.items.length}</strong>
        <span>{namespace}</span>
        <span className="graph-health" title={summary}>
          <StatusBadge label={summary} tone={statusTone(status)} />
        </span>
      </button>
    );
  }
  return (
    <>
      {" "}
      <button
        type="button"
        data-graph-uid={node.row.uid}
        className={[
          "graph-card",
          "nodrag nopan",
          scope,
          dimmed ? "dimmed" : "",
          current ? "current" : "",
        ].join(" ")}
        onClick={(event) => onOpen(node, event.currentTarget)}
      >
        <span className="graph-kind">
          <b title={kind}>{kind}</b>
          {scope !== "applied" && (
            <span>{scope === "external" ? "External" : "Descendant"}</span>
          )}
        </span>
        <strong title={name}>{name}</strong>
        <span title={namespace ?? undefined}>
          {namespace ?? "Cluster scope"}
        </span>
        <span className="graph-health">
          <StatusBadge label={status || "Unknown"} />
          {node.reason && <span title={node.reason}>{node.reason}</span>}
        </span>
      </button>
      {onRelease && (
        <button
          type="button"
          className="graph-release nodrag nopan"
          title={
            loadingRelease
              ? "Loading resources. Click to cancel."
              : "Expand HelmRelease"
          }
          ref={focusDisclosure}
          data-disclosure={
            loadingRelease ? undefined : ":release/" + node.row.uid
          }
          aria-expanded={false}
          aria-label={
            (loadingRelease ? "Cancel loading" : "Expand") +
            " HelmRelease " +
            namespace +
            "/" +
            name
          }
          onClick={() => onRelease(node)}
        >
          {loadingRelease ? "Cancel…" : "+ Expand"}
        </button>
      )}
    </>
  );
}
type ExpandedBox = Node<
  {
    group: ResourceGroup;
    locked: boolean;
    toggle(group: ResourceGroup): void;
    focusDisclosure(button: HTMLButtonElement | null): void;
  },
  "expanded"
>;
function ExpandedGroup({
  data: { group, locked, toggle, focusDisclosure },
}: NodeProps<ExpandedBox>) {
  return (
    <div className="graph-expanded">
      <div className="graph-expanded-header">
        <strong title={group.label}>
          {group.label} {group.summary || "× " + group.items.length}
        </strong>
        <button
          type="button"
          className="graph-collapse nodrag nopan"
          style={{ pointerEvents: "auto" }}
          ref={focusDisclosure}
          data-disclosure={group.id}
          aria-expanded={true}
          aria-label={"Collapse " + group.label}
          disabled={locked}
          title={
            locked ? "Close Details to collapse" : "Collapse " + group.label
          }
          onClick={() => toggle(group)}
        >
          <Minus size={14} />
          Collapse
        </button>
      </div>
    </div>
  );
}
function AppliedGroup({ data: { label } }: NodeProps<Group>) {
  return (
    <div className="graph-applied" title={label}>
      {label}
    </div>
  );
}
// ELK already routes each link. Rendering its coordinates in one viewport SVG
// avoids depending on browser-specific handle measurements for read-only cards.
function Relationships({
  layout,
  snapshot,
  matched,
}: {
  layout: GraphLayout;
  snapshot: FluxGraphSnapshot;
  matched: Set<string>;
}) {
  const arrow = useId();
  const names = new Map(
    snapshot.nodes.map(({ node }) => [node.row.uid, node.row.name]),
  );
  return (
    <ViewportPortal>
      <svg className="graph-links">
        <defs>
          <marker
            id={arrow}
            viewBox="0 0 10 10"
            refX="10"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto"
          >
            <path d="M0,0 L10,5 L0,10 Z" fill="var(--connector)" />
          </marker>
        </defs>
        {snapshot.edges.map((edge) => {
          const id = edgeId(edge);
          const {
            path,
            label: { x, y },
          } = layout.routes.get(id)!;
          const label = edgeLabel(edge);
          const dimmed = !matched.has(edge.from) || !matched.has(edge.to);
          return (
            <g
              key={id}
              role="img"
              aria-label={[
                names.get(edge.from),
                label,
                names.get(edge.to),
              ].join(" ")}
              className={
                dimmed ? "react-flow__edge dimmed" : "react-flow__edge"
              }
            >
              <path
                className="react-flow__edge-path"
                d={path}
                strokeDasharray={edge.relation !== "owner" ? "6 4" : undefined}
                strokeLinejoin="round"
                markerEnd={"url(#" + arrow + ")"}
              />
              <text
                className="graph-relation"
                x={x}
                y={y}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {label}
              </text>
            </g>
          );
        })}
      </svg>
    </ViewportPortal>
  );
}
const nodeTypes = {
  resource: ResourceCard,
  applied: AppliedGroup,
  expanded: ExpandedGroup,
};

function useLayout(
  snapshot: FluxGraphSnapshot,
  containers: Map<string, string>,
) {
  const key = useMemo(
    () => topologyKey(snapshot, containers),
    [snapshot, containers],
  );
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ key: string; layout?: GraphLayout }>();
  const start = useEffectEvent((signal: AbortSignal) =>
    layoutGraph(snapshot, signal, containers),
  );
  useEffect(() => {
    const controller = new AbortController();
    start(controller.signal).then(
      (layout) => {
        if (!controller.signal.aborted) setResult({ key, layout });
      },
      () => {
        if (!controller.signal.aborted) setResult({ key });
      },
    );
    return () => controller.abort();
  }, [key, attempt]);
  return {
    layout: result?.key === key ? result.layout : undefined,
    failed: result?.key === key && !result.layout,
    retry: () => {
      setResult(undefined);
      retry((n) => n + 1);
    },
  };
}

const fitOptions = { padding: 24, maxZoom: 1.15 };
const colors = {
  good: "#29926e",
  warning: "#da9425",
  bad: "#d1414a",
  unknown: "#a18f87",
};

function filterOptions(active: string, values: string[]) {
  const choices = new Set(values);
  if (active) choices.add(active);
  return [...choices]
    .sort()
    .map((choice) => <option key={choice}>{choice}</option>);
}

function Canvas({
  snapshot,
  kinds,
  onOpen,
  onRelease,
  selectedUid,
  releases,
  pending,
}: Props) {
  const [expanded, setExpanded] = useState(new Set<string>());
  const view = useMemo(() => {
    const result = groupGraph(snapshot, expanded, selectedUid, kinds);
    const releaseByBox = new Map<string, ReleaseBox>();
    const inside = new Set<string>();
    for (const release of releases?.values() ?? []) {
      releaseByBox.set(release.id, release);
      result.groups.set(release.id, release);
      result.containers.set(release.release.row.uid, release.id);
      for (const item of release.items) {
        const uid = item.node.row.uid;
        inside.add(uid);
        const member = result.members.get(uid);
        result.containers.set(member?.id ?? uid, release.id);
      }
    }
    return { ...result, releaseByBox, inside };
  }, [snapshot, expanded, selectedUid, kinds, releases]);
  // A refresh can turn a selected singleton into a group. Keep it open
  // when Details closes so the original card can receive focus again.
  const selectedGroup = selectedUid && view.members.get(selectedUid)?.id;
  useEffect(() => {
    if (selectedGroup)
      setExpanded((previous) =>
        previous.has(selectedGroup)
          ? previous
          : new Set(previous).add(selectedGroup),
      );
  }, [selectedGroup]);
  const { layout, failed, retry } = useLayout(view.snapshot, view.containers);
  const [target, centerOn] = useState<{
    id: string;
    instant?: boolean;
    releaseUid?: string;
  }>();
  const focusId = useRef<string | undefined>(undefined);
  function focusDisclosure(button: HTMLButtonElement | null) {
    if (button && focusId.current === button.dataset.disclosure) {
      focusId.current = undefined;
      button.focus({ preventScroll: true });
    }
  }
  function toggleRelease(node: FluxNode) {
    const id = ":release/" + node.row.uid;
    focusId.current = id;
    centerOn({
      releaseUid: node.row.uid,
      id:
        releases?.has(node.row.uid) || pending?.has(node.row.uid)
          ? node.row.uid
          : id,
      instant: true,
    });
    onRelease?.(node);
  }
  function toggle(group: ResourceGroup) {
    const release = view.releaseByBox.get(group.id);
    if (release) {
      toggleRelease(release.release);
      return;
    }
    focusId.current = group.id;
    const next = new Set(expanded);
    if (group.expanded) next.delete(group.id);
    else next.add(group.id);
    centerOn({
      id: group.id,
      instant: true,
    });
    setExpanded(next);
  }

  const { fitView, setCenter, zoomIn, zoomOut, viewportInitialized } =
    useReactFlow();
  const fitted = useRef(false);
  useEffect(() => {
    if (layout && viewportInitialized && !fitted.current) {
      fitted.current = true;
      void fitView(fitOptions);
    }
  }, [layout, viewportInitialized, fitView]);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [current, select] = useState<string>();
  const query = search.trim().toLowerCase();
  const byId = new Map(kinds.map((k) => [k.id, k]));
  const resources = snapshot.nodes.map((entry) => ({
    ...entry,
    kind: byId.get(entry.node.resource)?.kind ?? entry.node.resource,
  }));
  const matches = resources.filter(
    ({ kind: label, node: { row } }) =>
      (!kind || label === kind) &&
      (!status || (row.status || "Unknown") === status) &&
      (!query ||
        row.name.toLowerCase().includes(query) ||
        row.namespace?.toLowerCase().includes(query)),
  );
  const matched = new Set(matches.map((m) => m.node.row.uid));
  function jump(delta: number) {
    const index = matches.findIndex((m) => m.node.row.uid === current);
    const next =
      matches[
        ((index < 0 && delta < 0 ? 0 : index) + delta + matches.length) %
          matches.length
      ].node.row.uid;
    const group = view.members.get(next);
    if (group && !group.expanded) setExpanded(new Set(expanded).add(group.id));
    centerOn({ id: next });
    select(next);
  }
  useEffect(() => {
    if (!layout || !target) return;
    if (target.releaseUid && pending?.has(target.releaseUid)) return;
    centerOn(undefined);
    const box = layout.boxes.get(target.id);
    const point = box ?? layout.get(target.id);
    if (!point) return;
    void setCenter(
      point.x + (box?.width ?? card.width) / 2,
      point.y + card.height / 2,
      {
        zoom: 1,
        duration: target.instant ? 0 : 220,
      },
    );
  }, [layout, target, setCenter, pending]);
  for (const group of view.groups.values()) {
    if (
      !group.expanded &&
      group.items.some((item) => matched.has(item.node.row.uid))
    )
      matched.add(group.id);
  }
  const nodes: (ResourceNode | Group | ExpandedBox)[] = [];
  if (layout) {
    const root = snapshot.root.row;
    if (layout.group) {
      const { x, y, width, height } = layout.group;
      nodes.push({
        id: ":applied",
        type: "applied",
        position: { x, y },
        width,
        height,
        measured: { width, height },
        data: { label: "Applied by " + root.namespace + "/" + root.name },
      });
    }
    for (const [id, { x, y, width, height }] of layout.boxes) {
      const group = view.groups.get(id)!;
      nodes.push({
        id: ":box/" + id,
        type: "expanded",
        position: { x, y },
        width,
        height,
        measured: { width, height },
        data: {
          group,
          locked:
            selectedGroup === id ||
            (view.releaseByBox.has(id) &&
              !!selectedUid &&
              group.items.some((item) => item.node.row.uid === selectedUid)),
          toggle,
          focusDisclosure,
        },
      });
    }
    for (const entry of view.snapshot.nodes) {
      const id = entry.node.row.uid;
      const group = view.groups.get(id);
      const resource = byId.get(entry.node.resource);
      nodes.push({
        id,
        type: "resource",
        position: layout.get(id)!,
        ...card,
        measured: card,
        zIndex: 2,
        style: { pointerEvents: "auto" },
        data: {
          ...entry,
          kind: byId.get(entry.node.resource)?.kind ?? entry.node.resource,
          group,
          toggle,
          focusDisclosure,

          onOpen,
          loadingRelease: pending?.has(id),
          onRelease:
            resource?.kind === "HelmRelease" &&
            resource.group === "helm.toolkit.fluxcd.io" &&
            resource.namespaced &&
            id !== root.uid &&
            onRelease &&
            !releases?.has(id) &&
            !view.inside.has(id)
              ? toggleRelease
              : undefined,
          dimmed: !matched.has(id),
          current: current === id && matched.has(id),
        },
      });
    }
  }
  const disabled = !matches.length || !layout;
  return (
    <div className="graph-canvas">
      <div className="graph-filters" onChange={() => select(undefined)}>
        <label>
          <Search />
          <input
            type="search"
            aria-label="Search by name or namespace"
            placeholder="Name or namespace"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !disabled) jump(e.shiftKey ? -1 : 1);
            }}
          />
        </label>
        <select
          aria-label="Kind"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="">All kinds</option>
          {filterOptions(
            kind,
            resources.map((m) => m.kind),
          )}
        </select>
        <select
          aria-label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">All statuses</option>
          {filterOptions(
            status,
            resources.map((m) => m.node.row.status || "Unknown"),
          )}
        </select>
        <div>
          <output>
            {matches.length} of {resources.length}
          </output>
          <button
            aria-label="Previous match"
            disabled={disabled}
            onClick={() => jump(-1)}
          >
            <ChevronLeft />
          </button>
          <button
            aria-label="Next match"
            disabled={disabled}
            onClick={() => jump(1)}
          >
            <ChevronRight />
          </button>
          <button
            aria-label="Clear filters"
            title="Clear filters"
            disabled={!search && !kind && !status && !current}
            onClick={() => {
              setSearch("");
              setKind("");
              setStatus("");
              select(undefined);
            }}
          >
            <X />
          </button>
        </div>
      </div>
      <div className="graph-stage">
        <ReactFlow
          nodes={nodes}
          nodeTypes={nodeTypes}
          minZoom={0.001}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          autoPanOnNodeFocus={false}
          edgesFocusable={false}
          edgesReconnectable={false}
          elementsSelectable={false}
          deleteKeyCode={null}
          disableKeyboardA11y
        >
          {layout && (
            <Relationships
              layout={layout}
              snapshot={view.snapshot}
              matched={matched}
            />
          )}
          <Background color="var(--line)" gap={20} />
          <Panel position="bottom-left" className="graph-zoom">
            <button
              aria-label="Zoom out"
              onClick={() => void zoomOut({ duration: 160 })}
            >
              <Minus />
            </button>
            <button
              aria-label="Zoom in"
              onClick={() => void zoomIn({ duration: 160 })}
            >
              <Plus />
            </button>
            <button
              aria-label="Fit view"
              title="Fit view"
              disabled={!layout}
              onClick={() => void fitView({ ...fitOptions, duration: 240 })}
            >
              <Maximize />
            </button>
          </Panel>
          <MiniMap<ResourceNode | Group | ExpandedBox>
            width={144}
            height={86}
            pannable
            zoomable
            nodeColor={(n) =>
              n.type === "resource"
                ? colors[statusTone(n.data.node.row.status)]
                : "var(--tint)"
            }
          />
        </ReactFlow>
        {!layout && (
          <div className="graph-loading" role="status">
            {failed ? (
              <>
                Could not lay out the graph.{" "}
                <button onClick={retry}>Retry</button>
              </>
            ) : (
              "Arranging resources…"
            )}
          </div>
        )}
      </div>
      <div className="graph-legend">
        <span>Ownership</span>
        <span>Reference</span>
        <span>External</span>Selector matches do not confirm live traffic.
      </div>
    </div>
  );
}
export function GraphCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}
