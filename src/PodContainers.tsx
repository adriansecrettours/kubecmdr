import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Resource } from "./host";
import type { OpenPodTab } from "./PodInspector";
import { Fields } from "./PodOverview";
import { list, stateLabel, type PodContainer } from "./podDetails";
import { record, text } from "./resourceValues";
function Variable({ variable }: { variable: Resource }) {
  const [revealed, reveal] = useState<Resource>();
  const visible = revealed === variable;
  const name = text(variable.name);
  const source = record(variable.valueFrom);
  const secret = record(source.secretKeyRef);
  return variable.valueFrom ? (
    <Fields
      rows={[
        [
          name,
          source.secretKeyRef
            ? "Secret · " + text(secret.name) + " / " + text(secret.key)
            : source,
        ],
      ]}
    />
  ) : (
    <div className="pod-variable">
      <span>{name}</span>
      <button
        aria-label={(visible ? "Hide " : "Reveal ") + name}
        onClick={() => reveal(visible ? undefined : variable)}
      >
        {visible ? "Hide" : "Reveal"}
      </button>
      {visible && <code>{text(variable.value) || "(empty)"}</code>}
    </div>
  );
}
function ContainerInfo({
  item,
  open,
}: {
  item: PodContainer;
  open: OpenPodTab;
}) {
  const { spec: s, status: c, name } = item;
  return (
    <>
      <div className="pod-actions">
        <button onClick={() => open("Logs", name)}>Current logs</button>
        <button
          aria-label={"Previous logs for " + name}
          onClick={() => open("Logs", name, true)}
        >
          Previous logs
        </button>
        <button onClick={() => open("Metrics", name)}>View metrics</button>
      </div>
      <div className="pod-grid">
        <section>
          <h3>Runtime</h3>
          <Fields
            rows={[
              ["Image", s.image],
              ["Image ID", c?.imageID],
              ["Pull policy", s.imagePullPolicy],
              ["Container ID", c?.containerID],
              ["Current state", c?.state],
              [
                "Previous state",
                c?.lastState && Object.keys(record(c.lastState)).length
                  ? c.lastState
                  : null,
              ],
              ["Started", c?.started],
              ["Restart policy", s.restartPolicy],
              ["Target container", s.targetContainerName],
            ]}
          />
        </section>
        <section>
          <h3>Resources and health</h3>
          <Fields
            rows={[
              ["Requests", record(s.resources).requests],
              ["Limits", record(s.resources).limits],
              ["Claims", record(s.resources).claims],
              ["Resize policy", s.resizePolicy],
              ["Startup", s.startupProbe],
              ["Liveness", s.livenessProbe],
              ["Readiness", s.readinessProbe],
              ["Lifecycle", s.lifecycle],
            ]}
          />
        </section>
        <section>
          <h3>Configuration</h3>
          <Fields
            rows={[
              ["Command", s.command],
              ["Arguments", s.args],
              ["Working directory", s.workingDir],
              ["Ports", s.ports],
              ["Mounts", s.volumeMounts],
              ["Devices", s.volumeDevices],
              ["Security context", s.securityContext],
              ["Environment sources", s.envFrom],
            ]}
          />
          {list(s.env).map((variable, i) => (
            <Variable key={i} variable={variable} />
          ))}
        </section>
      </div>
    </>
  );
}
export function PodContainers({
  items,
  expanded,
  toggle,
  open,
  onShell,
  shellLimitReached,
}: {
  items: PodContainer[];
  expanded: Set<string>;
  toggle: (name: string) => void;
  open: OpenPodTab;
  shellLimitReached?: boolean;
  onShell?: (name: string) => void;
}) {
  const reasonId = useId();
  if (!items.length) return <p>No containers declared.</p>;
  return items.map(({ group, name, spec, status, failing }, i) => {
    const show = expanded.has(name);
    const state = record(status?.state);
    const running = Boolean(
      state.running && !state.waiting && !state.terminated,
    );
    const canStart = running && !shellLimitReached;
    const reason = running
      ? "Local browser limit of two shells reached. Close an active or connecting shell to start another."
      : "The container must be running to start a shell.";
    const reasonForRow = `${reasonId}-${i}`;
    return (
      <section className="pod-container" key={name}>
        <div className={onShell ? "pod-container-heading" : undefined}>
          <button
            className="pod-summary"
            aria-expanded={show}
            onClick={() => toggle(name)}
          >
            <ChevronRight />
            <strong>{name}</strong>
            <small>
              {group === "app"
                ? "Application"
                : group === "init"
                  ? spec.restartPolicy === "Always"
                    ? "Init sidecar"
                    : "Init"
                  : "Ephemeral"}
            </small>
            <span className={failing ? "pod-failing" : ""}>
              {stateLabel(state)}
            </span>
            <span>
              {status?.ready == null
                ? "Readiness unknown"
                : status.ready
                  ? "Ready"
                  : "Not ready"}{" "}
              · {String(status?.restartCount ?? "—")} restarts
            </span>
          </button>
          {onShell && (
            <>
              <button
                type="button"
                className="pod-shell-launch"
                disabled={!canStart}
                aria-describedby={canStart ? undefined : reasonForRow}
                title={canStart ? undefined : reason}
                onClick={() => onShell(name)}
              >
                Start Pod Shell
              </button>
              {!canStart && (
                <span className="pod-shell-reason" id={reasonForRow}>
                  {reason}
                </span>
              )}
            </>
          )}
        </div>
        {show && <ContainerInfo item={items[i]} open={open} />}
      </section>
    );
  });
}
