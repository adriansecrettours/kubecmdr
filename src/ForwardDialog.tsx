import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { findForward, type ForwardObject } from "./ForwardPorts";
import {
  ForwardActions,
  address,
  statusLabel,
  openError,
} from "./PortForwards";
import type { PortEntry, Scheme } from "./host";
import type { ForwardController } from "./usePortForwards";
import { message } from "./transport";

function defaultScheme(port: number): Scheme {
  if (port === 443) return "https";
  return [80, 8080, 9090].includes(port) ? "http" : "tcp";
}

export function ForwardDialog({
  object,
  entry,
  cluster,
  controller,
  onClose,
}: {
  object: ForwardObject;
  entry: PortEntry;
  cluster: string;
  controller: ForwardController;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const forward = findForward(controller, object, entry.port);
  const [local, setLocal] = useState("");
  const [scheme, setScheme] = useState(() => defaultScheme(entry.port));
  const [auto, setAuto] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const managed = useRef(false);
  useLayoutEffect(() => {
    const trigger = document.activeElement;
    const modal = dialog.current!;
    modal.showModal();
    return () => {
      modal.close();
      if (trigger instanceof HTMLElement) trigger.focus();
    };
  }, []);
  useLayoutEffect(() => {
    if (managed.current && !forward) {
      onClose();
      return;
    }
    managed.current = !!forward;
  }, [forward, onClose]);
  useLayoutEffect(() => {
    dialog.current
      ?.querySelector<HTMLElement>(forward ? "button:enabled" : "input")
      ?.focus();
  }, [forward?.id]);

  async function start(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const port = local === "" ? null : Number(local);
    if (port !== null && (!/^\d+$/.test(local) || port < 1 || port > 65535)) {
      setError("Enter a port from 1 to 65535 or leave it blank.");
      return;
    }
    setPending(true);
    setError("");
    const { kind, ...ref } = object;
    try {
      const started = await controller.start({
        type: "startForward",
        object: ref,
        remote: entry.port,
        local: port,
        scheme,
      });
      if (auto) await controller.open(started).catch(() => setError(openError));
    } catch (e) {
      setError(message(e));
    } finally {
      setPending(false);
    }
  }
  function close() {
    if (!pending || forward) onClose();
  }
  return (
    <dialog
      ref={dialog}
      className="forward-dialog"
      aria-labelledby="forward-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
      }}
    >
      <h2 id="forward-title">
        {forward ? "Active port forward" : "Forward port"}
      </h2>
      <div className="forward-target">
        <strong>
          {object.kind} / {object.name}
        </strong>
        <div>
          {cluster} / {object.namespace} · {entry.port}/TCP
          {entry.target && " → Pod :" + entry.target}
        </div>
      </div>
      {forward ? (
        <>
          <p>Local address · {statusLabel(forward)}</p>
          <code>{address(forward)}</code>
          <div className="forward-footer">
            <ForwardActions
              key={forward.id}
              forward={forward}
              onOpenAttempt={() => setError("")}
              controller={controller}
            />
            <button onClick={close}>Close</button>
          </div>
        </>
      ) : (
        <form onSubmit={start}>
          <fieldset disabled={pending}>
            <label htmlFor="forward-local">Local port</label>
            <div className="line">
              <code>127.0.0.1:</code>
              <input
                id="forward-local"
                inputMode="numeric"
                placeholder="Auto-assign"
                value={local}
                onChange={(e) => {
                  setLocal(e.target.value);
                  setError("");
                }}
              />
            </div>
            <p>Leave blank to use an available local port.</p>
            <div className="line">
              <label>
                <input
                  type="checkbox"
                  checked={auto}
                  disabled={scheme === "tcp"}
                  onChange={(e) => setAuto(e.target.checked)}
                />{" "}
                Open in browser
              </label>
              <select
                aria-label="Browser protocol"
                value={scheme}
                onChange={(e) => {
                  setScheme(e.target.value as Scheme);
                  if (e.target.value === "tcp") setAuto(false);
                }}
              >
                <option value="tcp">TCP only</option>
                <option value="http">HTTP</option>
                <option value="https">HTTPS</option>
              </select>
            </div>
            <div className="forward-footer">
              <button type="button" onClick={close}>
                Cancel
              </button>
              <button className="primary" type="submit">
                Start forwarding
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
