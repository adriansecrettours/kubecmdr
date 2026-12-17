import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { Details } from "./Details";
import { GraphCanvas } from "./GraphCanvas";
import { StatusBadge } from "./StatusBadge";
import { fluxObject } from "./fluxGraph";
import type { FluxNode, Host, Kind, ObjectRef } from "./host";
import { request } from "./transport";
import { useReleaseGraphs } from "./useReleaseGraphs";
import { useKustomizationGraph } from "./useKustomizationGraph";

type Props = {
  host: Host;
  root: ObjectRef;
  kinds: Kind[];
  gke: boolean;
  onBack(): void;
};
type Selection = {
  object: ObjectRef;
  node: FluxNode;
  trigger: HTMLButtonElement;
};

export default function FluxGraph({
  host,
  root,
  kinds,
  gke,
  onBack,
}: Props): ReactElement {
  const parent = useKustomizationGraph(host, root);
  const { loading, removed, error, stale, generation } = parent;
  const { snapshot, releases, pending, toggleRelease, refresh } =
    useReleaseGraphs(host, root.view.connection, parent);
  const graph = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [selection, select] = useState<Selection>();
  const nodes = new Map(
    snapshot?.nodes.map(({ node }) => [node.row.uid, node]),
  );
  const resources = new Map(kinds.map((kind) => [kind.id, kind]));
  const rootKind = resources.get(root.view.resource)?.kind ?? "Kustomization";
  const partial =
    !!snapshot && (snapshot.truncated || snapshot.issues.length > 0);
  const selected = selection && nodes.get(selection.object.uid);
  const kind = selection && resources.get(selection.node.resource);
  // Partial snapshots can omit a live node. Keep its original view and UID.
  const lost =
    selection &&
    (!snapshot ||
      !kind ||
      (!selected &&
        (!partial ||
          snapshot.nodes.some(
            ({ node }) =>
              node.resource === selection.object.view.resource &&
              node.row.namespace === selection.object.namespace &&
              node.row.name === selection.object.name,
          ))));
  useLayoutEffect(() => {
    if (!selection || selected || lost || loading || stale) return;
    // The host checks the original UID. A failed list or denied GET alone
    // cannot tell us whether the selected object still exists.
    let active = true;
    request(
      host,
      { type: "details", object: selection.object },
      "details",
    ).catch((error) => {
      if (active && error?.code === "notFound")
        select((current) => (current === selection ? undefined : current));
    });
    return () => {
      active = false;
    };
  }, [host, selection, selected, lost, loading, stale, snapshot, generation]);
  const previous = useRef<Selection | undefined>(undefined);
  useLayoutEffect(() => {
    if (lost) {
      select(undefined);
      return;
    }
    const last = previous.current;
    previous.current = selection;
    if (selection || !last) return;
    // A topology change can remount every card while Details stays open.
    const card = last.trigger.isConnected
      ? last.trigger
      : Array.from(
          graph.current?.querySelectorAll<HTMLButtonElement>(
            "button[data-graph-uid]",
          ) ?? [],
        ).find((button) => button.dataset.graphUid === last.object.uid);
    (card ?? back.current)?.focus({ preventScroll: true });
  }, [selection, lost]);
  function open(node: FluxNode, trigger: HTMLButtonElement) {
    if (selection?.object.uid === node.row.uid) {
      document
        .querySelector<HTMLButtonElement>(
          '#resource-details .tabs [aria-pressed="true"]',
        )
        ?.focus({ preventScroll: true });
      return;
    }
    select({
      node,
      trigger,
      object: fluxObject(node, {
        connection: root.view.connection,
        generation,
      }),
    });
  }
  return (
    <>
      <section
        ref={graph}
        className="flux-graph"
        aria-label={rootKind + " graph"}
      >
        <div className="flux-graph-header">
          <button ref={back} autoFocus onClick={onBack}>
            <ArrowLeft />
            Back
          </button>
          <h1>
            {rootKind} · {root.namespace}/{root.name}
          </h1>
          {snapshot && (
            <StatusBadge label={snapshot.root.row.status || "Unknown"} />
          )}
          {!removed && (
            <button aria-label="Refresh graph" onClick={refresh}>
              <RefreshCw />
              Refresh
            </button>
          )}
        </div>
        {loading && <p role="status">Loading graph…</p>}
        {removed ? (
          <p role="alert">This {rootKind} was removed or replaced.</p>
        ) : (
          (partial || error) && (
            <div className="flux-graph-issues" role="status">
              <strong>
                {stale
                  ? "Stale graph"
                  : partial
                    ? "Partial graph"
                    : "Graph unavailable"}
              </strong>{" "}
              {snapshot?.truncated && "Some resources or links were omitted. "}
              {error} <button onClick={refresh}>Retry</button>
              {snapshot?.issues.map(({ parent, label, reason }, index) => {
                const origin =
                  parent &&
                  (parent === root.uid ? snapshot.root : nodes.get(parent));
                return (
                  <p key={index}>
                    {origin &&
                      `${resources.get(origin.resource)?.kind ?? origin.resource} ${origin.row.namespace ? origin.row.namespace + "/" : ""}${origin.row.name} · `}
                    {label} ·{" "}
                    {reason === "remote"
                      ? "Remote cluster unsupported"
                      : reason === "unavailable" &&
                          label === "Inventory" &&
                          origin &&
                          resources.get(origin.resource)?.kind === "HelmRelease"
                        ? "This HelmRelease has no reported inventory."
                        : reason}
                  </p>
                );
              })}
            </div>
          )
        )}
        {snapshot &&
          (snapshot.nodes.length ? (
            <GraphCanvas
              releases={releases}
              pending={pending}
              onRelease={toggleRelease}
              selectedUid={selection?.object.uid}
              snapshot={snapshot}
              kinds={kinds}
              onOpen={open}
            />
          ) : (
            !partial && (
              <p className="empty">No applied resources in this inventory.</p>
            )
          ))}
      </section>
      {selection && !lost && kind && (
        <Details
          key={selection.object.uid}
          focusOnOpen
          host={host}
          kind={kind}
          gke={gke}
          row={(selected ?? selection.node).row}
          view={selection.object.view}
          close={() => select(undefined)}
        />
      )}
    </>
  );
}
