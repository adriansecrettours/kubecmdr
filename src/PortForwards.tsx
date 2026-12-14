import { useState } from "react";
import type { Forward } from "./host";
import { message } from "./transport";
import type { ForwardController } from "./usePortForwards";
import "./PortForwards.css";

export const address = (forward: Forward) => "127.0.0.1:" + forward.local;
export const statusLabel = (forward: Forward) =>
  forward.status === "active" ? "Active" : "Reconnecting";
export const openError =
  "Browser opening was blocked. Try Open again or copy the local address.";

export function ForwardActions({
  forward,
  controller,
  onOpenAttempt,
}: {
  onOpenAttempt?: () => void;
  forward: Forward;
  controller: ForwardController;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  async function run(action: "copy" | "open" | "stop") {
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      if (action === "copy") {
        await navigator.clipboard.writeText(address(forward));
        setCopied(true);
      } else if (action === "open") {
        onOpenAttempt?.();
        await controller.open(forward);
      } else await controller.stop(forward.id);
    } catch (e) {
      setError(
        action === "open"
          ? openError
          : action === "copy"
            ? "Copy failed. Select the local address to copy it manually."
            : message(e),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="forward-actions">
      {forward.scheme !== "tcp" && (
        <button
          disabled={busy || forward.status !== "active"}
          onClick={() => run("open")}
        >
          Open
        </button>
      )}
      <button disabled={busy} onClick={() => run("copy")}>
        Copy
      </button>
      <button
        className="forward-stop"
        disabled={busy}
        onClick={() => run("stop")}
      >
        Stop
      </button>
      {copied && <span role="status">Copied</span>}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

export function PortForwards({
  controller,
}: {
  controller: ForwardController;
}) {
  return (
    <div className="list forward-list">
      <table aria-label="Port Forwards">
        <thead>
          <tr>
            {[
              "Resource",
              "Namespace",
              "Remote port",
              "Local address",
              "Status",
              "Actions",
            ].map((label) => (
              <th className="configuration-header" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {controller.items.map((f) => (
            <tr key={f.id}>
              <td>
                {f.kind} / {f.name}
              </td>
              <td>{f.namespace}</td>
              <td>{f.remote}/TCP</td>
              <td>
                <code>{address(f)}</code>
              </td>
              <td>
                <span className={"forward-state " + f.status}>
                  {statusLabel(f)}
                </span>
              </td>
              <td>
                <ForwardActions forward={f} controller={controller} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!controller.items.length && (
        <p className="empty">
          No active forwards. Choose a TCP port in Pods or Services.
        </p>
      )}
    </div>
  );
}
