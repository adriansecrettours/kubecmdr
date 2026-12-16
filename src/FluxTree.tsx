import { StatusBadge } from "./StatusBadge";
import {
  lazy,
  Suspense,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import { Details } from "./Details";
import { fluxCycle, fluxObject } from "./fluxGraph";
import type { Host, Kind, FluxNode, ObjectRef, FluxIssue } from "./host";
import { useFlux } from "./useFlux";
import "./FluxTree.css";

const KustomizationGraph = lazy(() => import("./KustomizationGraph"));

export function supportsFlux({ group, kind }: Kind) {
  switch (group) {
    case "source.toolkit.fluxcd.io":
      return [
        "GitRepository",
        "HelmRepository",
        "OCIRepository",
        "Bucket",
        "HelmChart",
      ].includes(kind);
    case "helm.toolkit.fluxcd.io":
      return kind === "HelmRelease";
    case "kustomize.toolkit.fluxcd.io":
      return kind === "Kustomization";
    default:
      return false;
  }
}

function warning(issue: FluxIssue, index: number) {
  return (
    <p key={index} className="flux-warning">
      {issue.label} ·{" "}
      {issue.reason === "remote" ? "Remote cluster unsupported" : issue.reason}
    </p>
  );
}

type Selection = {
  mode: "graph" | "details";
  object: ObjectRef;
  trigger: HTMLButtonElement;
  scroll: number;
};
type Props = {
  host: Host;
  connection: string;
  kinds: Kind[];
  gke: boolean;
  children?: ReactNode;
};

export function FluxTree(props: Props) {
  return <ConnectedTree key={props.connection} {...props} />;
}

function ConnectedTree({ host, connection, kinds, gke, children }: Props) {
  const [selection, select] = useState<Selection>();
  const graph = selection?.mode === "graph" ? selection.object : undefined;
  const model = useFlux(host, connection, !!graph);
  const { tree, issues, refresh } = model;
  const resources = new Map(kinds.map((kind) => [kind.id, kind]));
  const list = useRef<HTMLDivElement>(null);
  const selected =
    selection?.mode === "details"
      ? tree.nodesByUid.get(selection.object.uid)
      : undefined;
  const kind = selected && resources.get(selected.resource);
  // Hold the original View across background refreshes and close on UID removal.
  useLayoutEffect(() => {
    if (selection?.mode === "details" && !selected) select(undefined);
  }, [selection, selected]);

  const restored = useRef<HTMLButtonElement | null>(null);
  const previous = useRef<Selection | undefined>(undefined);
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = selection;
    if (selection || !last || !list.current) return;
    list.current.scrollTop = last.scroll;
    restored.current = last.trigger.isConnected ? last.trigger : null;
    (restored.current ?? list.current).focus({ preventScroll: true });
  }, [selection]);

  // On Back the resumed summary can remove the path we just focused.
  useLayoutEffect(() => {
    const button = restored.current;
    if (!button || document.activeElement === button) return;
    restored.current = null;
    if (
      !selection &&
      !button.isConnected &&
      document.activeElement === document.body
    )
      list.current?.focus({ preventScroll: true });
  }, [tree, selection]);

  function openDetails(node: FluxNode, trigger: HTMLButtonElement) {
    const same = selection?.object.uid === node.row.uid;
    select({
      mode: "details",
      object: same
        ? selection.object
        : fluxObject(node, { connection, generation: model.generation }),
      trigger,
      scroll: list.current!.scrollTop,
    });
    // The existing panel won't remount or autofocus when reopening the same UID.
    if (same)
      document
        .querySelector<HTMLButtonElement>(
          '#resource-details .tabs [aria-pressed="true"]',
        )
        ?.focus({ preventScroll: true });
  }

  const global: FluxIssue[] = [];
  const byParent = new Map<string, FluxIssue[]>();
  for (const issue of issues) {
    if (!issue.parent || !tree.nodesByUid.has(issue.parent)) global.push(issue);
    else {
      const group = byParent.get(issue.parent) ?? [];
      group.push(issue);
      byParent.set(issue.parent, group);
    }
  }
  function rows(nodes: FluxNode[], prefix = ""): ReactNode {
    return (
      <ul>
        {nodes.map((node) => {
          const { row, expandable, reason, revision } = node;
          const { name, uid, status, namespace } = row;
          const path = prefix + uid;
          const cycle = fluxCycle(path);
          const children = tree.childrenByUid.get(uid) ?? [];
          const open = !cycle && model.expanded.has(path);
          const branch =
            open && expandable ? model.branches.get(uid) : undefined;
          const resource = resources.get(node.resource);
          const failed = branch && (branch.error || branch.issues.length > 0);
          return (
            <li key={uid}>
              <div className="flux-row">
                <div>
                  {!cycle && (expandable || children.length > 0) && (
                    <button
                      className="plain"
                      aria-label={(open ? "Collapse " : "Expand ") + name}
                      aria-expanded={open}
                      onClick={() => model.toggle(path)}
                    >
                      <ChevronRight />
                    </button>
                  )}
                </div>
                <div className="flux-id">
                  <span>{resource?.kind ?? node.resource}</span>
                  <button
                    className="plain"
                    disabled={!resource}
                    aria-controls={
                      selected?.row.uid === uid ? "resource-details" : undefined
                    }
                    onClick={(e) => openDetails(node, e.currentTarget)}
                  >
                    {name}
                  </button>
                  {cycle && <span>Cycle reference</span>}
                </div>
                <div className="flux-meta">
                  <span>{namespace ?? "Cluster-wide"}</span>
                  {revision && <span title="Revision">{revision}</span>}
                </div>
                <div className="flux-health">
                  <StatusBadge label={status} />
                  {reason && reason !== status && <span>{reason}</span>}
                </div>
                {(resource?.kind === "Kustomization" ||
                  resource?.kind === "HelmRelease") &&
                  supportsFlux(resource) && (
                    <button
                      className="flux-graph-button"
                      aria-label={"Graph for " + namespace + "/" + name}
                      onClick={(e) =>
                        select({
                          mode: "graph",
                          object: fluxObject(node, {
                            connection,
                            generation: model.generation,
                          }),
                          trigger: e.currentTarget,
                          scroll: list.current!.scrollTop,
                        })
                      }
                    >
                      Graph
                    </button>
                  )}
              </div>
              {byParent.get(uid)?.map(warning)}
              {branch?.loading && <p role="status">Loading resources…</p>}
              {branch?.stale && <p className="flux-warning">Stale branch</p>}
              {branch?.issues.map(warning)}
              {failed && (
                <p className="flux-warning">
                  {branch.error ?? "Partial results"}{" "}
                  <button aria-label={"Retry " + name} onClick={refresh}>
                    Retry
                  </button>
                </p>
              )}
              {open && children.length > 0 && rows(children, path + "/")}
              {branch &&
                !failed &&
                !branch.loading &&
                !branch.stale &&
                !children.length && <p>No managed resources.</p>}
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <>
      <div hidden={!!graph} className="line toolbar flux-toolbar">
        {children ?? <h1>FluxCD</h1>}
        <span>All namespaces</span>
        <button className="action" aria-label="Refresh" onClick={refresh}>
          <RefreshCw />
          <span>Refresh</span>
        </button>
      </div>
      <div hidden={!!graph} className="flux-list" tabIndex={-1} ref={list}>
        <div className="flux-counts">
          <strong>Flux objects</strong>
          {Object.entries(tree.counts).map(([status, count]) => (
            <StatusBadge key={status} label={status} count={count} />
          ))}
        </div>
        {model.loading && <p role="status">Loading Flux objects…</p>}
        {model.stale && <p className="flux-warning">Stale results</p>}
        {!!global.length && (
          <p className="flux-warning">
            Partial results · Counts may be incomplete.{" "}
            <button onClick={refresh}>Retry</button>
          </p>
        )}
        {global.map(warning)}
        {global.some(
          (i) =>
            i.label === "API groups" || i.label.endsWith(".toolkit.fluxcd.io"),
        ) && <p>Reconnect to retry API discovery.</p>}
        {!model.loading && !issues.length && !tree.nodesByUid.size && (
          <p className="empty">No Flux objects found.</p>
        )}
        {!!tree.roots.length && rows(tree.roots)}
        {!!tree.unlinked.length && (
          <>
            <h2>Unlinked</h2>
            <p>No reachable source or a circular reference.</p>
            {rows(tree.unlinked)}
          </>
        )}
      </div>
      {graph && (
        <Suspense
          fallback={
            <button onClick={() => select(undefined)}>Back to FluxCD</button>
          }
        >
          <KustomizationGraph
            key={JSON.stringify([connection, graph.uid])}
            root={graph}
            host={host}
            kinds={kinds}
            gke={gke}
            onBack={() => select(undefined)}
          />
        </Suspense>
      )}
      {selection && selected && kind && (
        <Details
          key={selected.row.uid}
          focusOnOpen
          host={host}
          kind={kind}
          gke={gke}
          row={selected.row}
          view={selection.object.view}
          close={() => select(undefined)}
        />
      )}
    </>
  );
}
