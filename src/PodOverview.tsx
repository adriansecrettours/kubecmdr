import { formatTimestamp } from "./timestamp";
import type { Resource } from "./host";
import type { OpenPodTab } from "./PodInspector";
import { list, podContainers, stateLabel } from "./podDetails";
import { record, text } from "./resourceValues";
import { Metadata } from "./Metadata";
export function Fields({ rows }: { rows: [string, unknown][] }) {
  const visible = rows.filter(
    ([, v]) => v != null && v !== "" && (!Array.isArray(v) || v.length),
  );
  return visible.length ? (
    <dl className="pod-fields">
      {visible.map(([label, value], i) => (
        <div key={i}>
          <dt>{label}</dt>
          <dd>
            {typeof value === "object" ? (
              <pre>{JSON.stringify(value, null, 2)}</pre>
            ) : (
              String(value)
            )}
          </dd>
        </div>
      ))}
    </dl>
  ) : (
    <small>None reported.</small>
  );
}
export function PodOverview({
  pod,
  open,
}: {
  pod: Resource;
  open: OpenPodTab;
}) {
  const meta = record(pod.metadata),
    s = record(pod.spec),
    status = record(pod.status);
  const conditions = list(status.conditions);
  const failing = podContainers(pod).filter((c) => c.failing);
  const unscheduled = conditions.find(
    (c) => c.type === "PodScheduled" && c.status === "False",
  );
  return (
    <>
      {unscheduled && (
        <div className="pod-warning">
          Pod not scheduled · {text(unscheduled.reason)}{" "}
          <button onClick={() => open("Events")}>View events</button>
        </div>
      )}
      {failing.map((c) => (
        <div key={c.name} className="pod-warning">
          <b>{c.name}</b> {stateLabel(c.status?.state)}
          {c.status?.ready === false ? " · Not ready" : ""}
          {Boolean(record(c.status?.lastState).terminated) && (
            <span>Previous · {stateLabel(c.status?.lastState)}</span>
          )}
          <button onClick={() => open("Containers", c.name)}>
            Inspect {c.name}
          </button>
        </div>
      ))}
      <div className="pod-grid">
        <section>
          <h3>Pod</h3>
          <Fields
            rows={[
              ["Phase", status.phase],
              [
                "Container names",
                podContainers(pod)
                  .map((c) => c.name)
                  .join(", "),
              ],
              ["Reason", status.reason],
              ["Message", status.message],
              ...list(meta.ownerReferences).map((o): [string, string] => [
                o.controller ? "Controlled by" : "Owner",
                text(o.kind) + " / " + text(o.name),
              ]),
              ["Node", s.nodeName],
              ["Pod IP", status.podIP],
              ["Host IP", status.hostIP],
              ["Created", formatTimestamp(text(meta.creationTimestamp))],
              ["Started", formatTimestamp(text(status.startTime))],
              ["UID", meta.uid],
            ]}
          />
        </section>
        <section>
          <h3>Configuration</h3>
          <Fields
            rows={[
              ["Service account", s.serviceAccountName],
              ["QoS class", status.qosClass],
              ["Restart policy", s.restartPolicy],
              ["Grace period (s)", s.terminationGracePeriodSeconds],
              ["Priority", s.priority],
              ["Priority class", s.priorityClassName],
              ["Runtime class", s.runtimeClassName],
              ["Security context", s.securityContext],
            ]}
          />
        </section>
        <section>
          <h3>Conditions</h3>
          {!conditions.length && <small>None reported.</small>}
          {conditions.map((c, i) => (
            <div className="pod-condition" key={i}>
              <b>{text(c.type)}</b> <span>{text(c.status)}</span>
              <div>
                {[text(c.reason), text(c.message)].filter(Boolean).join(" · ")}
              </div>
              {!!c.lastTransitionTime && (
                <small>Condition transition · {formatTimestamp(text(c.lastTransitionTime))}</small>
              )}
            </div>
          ))}
        </section>
      </div>
      <Metadata metadata={meta} />
    </>
  );
}
