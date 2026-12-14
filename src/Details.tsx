import { focusSearch } from "./TextSearch";
import { formatTimestamp } from "./timestamp";
import { useEffect, useMemo, useState, type RefObject } from "react";
import { X } from "lucide-react";
import type {
  Host,
  Kind,
  ObjectRef,
  Resource,
  ResultOf,
  Row,
  View,
} from "./host";
import { message, request } from "./transport";
import { Metadata } from "./Metadata";
import { ResizeHandle } from "./ResizeHandle";

import { record, text } from "./resourceValues";
import { Events } from "./ResourceEvents";
import { ResourceYaml } from "./ResourceYaml";
import { PodInspector } from "./PodInspector";
export { tail } from "./PodLogs";
function containers(resource: Resource) {
  const spec = record(resource.spec);
  return ["containers", "initContainers", "ephemeralContainers"].flatMap(
    (key) => {
      const list = spec[key];
      return Array.isArray(list)
        ? list.map((c) => text(record(c).name)).filter(Boolean)
        : [];
    },
  );
}

export type DetailsProps = {
  gke: boolean;
  host: Host;
  kind: Kind;
  row: Row;
  view: View;
  close: () => void;
  applied?: ResultOf<"yamlResult">;
  editButton?: RefObject<HTMLButtonElement | null>;
  editYaml?: (object: ObjectRef) => void;
  focusOnOpen?: boolean;
};
export function Details(props: DetailsProps) {
  const { kind, view, row } = props;
  if (!kind.group && kind.plural === "pods")
    return (
      <PodInspector
        key={JSON.stringify([
          view.connection,
          view.resource,
          view.generation,
          view.namespace,
          row.namespace,
          row.uid,
        ])}
        {...props}
      />
    );
  return <GenericDetails {...props} />;
}
function GenericDetails({
  host,
  kind,
  row,
  view,
  close,
  applied,
  editButton,
  editYaml,
  focusOnOpen,
}: DetailsProps) {
  const { uid, name, namespace } = row;
  const object = useMemo(
    () => ({ view, uid, name, namespace }),
    [view, uid, name, namespace],
  );
  const [details, setDetails] = useState<
    ResultOf<"details"> | ResultOf<"yamlResult"> | undefined
  >(applied);
  const [error, setError] = useState("");
  const [tab, setTab] = useState(applied ? "YAML" : "Overview");
  useEffect(() => {
    if (applied) return;
    let active = true;
    void request(host, { type: "details", object }, "details").then(
      (reply) => {
        if (active) setDetails(reply);
      },
      (e) => {
        if (active) setError(message(e));
      },
    );
    return () => {
      active = false;
    };
  }, [applied, host, object]);

  const tabs = ["Overview", "YAML", "Events"];
  return (
    <aside
      id="resource-details"
      onKeyDown={(e) => {
        focusSearch(e);
        if (e.key === "Escape") close();
      }}
    >
      <ResizeHandle panel="details" />
      <div className="line tabs">
        <strong>{name}</strong>
        {tabs.map((t) => (
          <button
            autoFocus={focusOnOpen && t === "Overview"}
            key={t}
            aria-pressed={tab === t}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
        <button className="plain" aria-label="Close details" onClick={close}>
          <X />
        </button>
      </div>
      <div className="data">
        {tab === "Events" ? (
          <Events host={host} object={object} />
        ) : error ? (
          <p role="alert">{error}</p>
        ) : tab === "YAML" ? (
          <ResourceYaml
            {...{ object, details, editButton, editYaml, focusOnOpen }}
          />
        ) : !details ? (
          "Loading…"
        ) : (
          <>
            <dl>
              {Object.entries({
                Kind: kind.kind,
                Namespace: namespace,
                Status: row.status,
                Ready: row.ready,
                Restarts: row.restarts,
                Created: formatTimestamp(row.createdAt),
                Containers: containers(details.object).join(", "),
                UID: uid,
              }).map(
                ([k, v]) =>
                  v != null &&
                  v !== "" && (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ),
              )}
            </dl>
            {focusOnOpen && (
              <p>
                Conditions and metadata are a snapshot from when you opened this
                panel.
              </p>
            )}
            <Conditions resource={details.object} />
            <Metadata metadata={record(details.object.metadata)} />
          </>
        )}
      </div>
    </aside>
  );
}

function Conditions({ resource }: { resource: Resource }) {
  const conditions = record(resource.status).conditions;
  if (!Array.isArray(conditions)) return null;
  return (
    <dl>
      {conditions.map((value, i) => {
        const { type, status, message, reason, lastTransitionTime } =
          record(value);
        return (
          <div key={i}>
            <dt>
              {text(type)} · {text(status)}
            </dt>
            <dd>
              {[text(reason), text(message)].filter(Boolean).join(" · ")}
              {text(lastTransitionTime) && (
                <p>Condition transition · {formatTimestamp(text(lastTransitionTime))}</p>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
