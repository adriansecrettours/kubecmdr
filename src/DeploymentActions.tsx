import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EllipsisVertical, RotateCw } from "lucide-react";
import type { Host, ObjectRef } from "./host";
import { request } from "./transport";

type Props = {
  host: Host;
  object: ObjectRef;
  cluster: string;
  stale: boolean;
  notify: (notice: { text: string; error: boolean }) => void;
};

type Phase = "closed" | "checking" | "allowed" | "denied" | "unknown" | "confirm" | "sending";
const hints = {
  checking: "Checking permissions…",
  denied: "No permission to patch this deployment.",
  unknown: "Could not check permissions. Reopen to retry.",
  allowed: "",
};

export function DeploymentActions({ host, object, cluster, stale, notify }: Props) {
  const [phase, setPhase] = useState<Phase>("closed");
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const attempt = useRef(0);
  const sending = useRef(false);
  const restoreFocus = useRef(false);
  const menu = phase === "confirm" || phase === "sending" || phase === "closed" ? null : phase;
  const confirming = phase === "confirm" || phase === "sending";
  const { name, namespace } = object;

  function close(restore = true) {
    if (sending.current) return;
    attempt.current++;
    restoreFocus.current = restore;
    setPhase("closed");
  }

  async function open() {
    const current = ++attempt.current;
    setPhase("checking");
    try {
      const result = await request(host, { type: "checkDeploymentRestart", object }, "deploymentRestartAccess");
      if (current === attempt.current) setPhase(result.allowed === true ? "allowed" : "denied");
    } catch {
      if (current === attempt.current) setPhase("unknown");
    }
  }

  useLayoutEffect(() => {
    if (stale) close(false);
  }, [stale]);

  useLayoutEffect(() => {
    if (!menu) return;
    const panel = popup.current!;
    const anchor = trigger.current!.getBoundingClientRect();
    panel.style.left = Math.max(6, anchor.right - panel.offsetWidth) + "px";
    panel.style.top = (anchor.bottom + panel.offsetHeight + 8 < window.innerHeight
      ? anchor.bottom + 3 : Math.max(6, anchor.top - panel.offsetHeight - 3)) + "px";
    (panel.querySelector<HTMLButtonElement>("button:enabled") ?? panel).focus({ preventScroll: true });
    function outside(event: Event) {
      const node = event.target as Node;
      if (!panel.contains(node) && !trigger.current?.contains(node)) close(false);
    }
    const dismiss = () => close(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [menu]);

  useLayoutEffect(() => {
    if (!confirming) return;
    const modal = dialog.current!;
    modal.showModal();
    modal.querySelector("button")?.focus();
    return () => modal.close();
  }, [confirming]);

  useLayoutEffect(() => {
    if (phase === "closed" && restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus();
    }
  }, [phase]);

  async function restart() {
    if (sending.current || stale || phase !== "confirm") return;
    sending.current = true;
    setPhase("sending");
    const target = namespace + "/" + name;
    try {
      await request(host, { type: "restartDeployment", object }, "deploymentRestarted");
      notify({ text: "Restart requested for " + target + ".", error: false });
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : "";
      const text = code === "forbidden" ? "Access denied for " + target + "." :
        code === "rejected" || code === "notFound" || code === "invalidResource"
          ? "Restart rejected for " + target + ". Refresh and check the deployment."
          : "Could not confirm restart for " + target + ". Check rollout status before retrying.";
      notify({ text, error: true });
    } finally {
      sending.current = false;
      close();
    }
  }

  return <>
    <button ref={trigger} aria-label={`Actions for ${name} in ${namespace}`} aria-haspopup="menu"
      aria-expanded={!!menu} disabled={stale || !namespace || !object.uid || sending.current}
      title={stale ? "Waiting for current deployment data" : "Actions"}
      onClick={() => menu ? close() : open()}>
      <EllipsisVertical />
    </button>
    {menu && createPortal(
      <div className="deployment-menu" role="menu" aria-label="Deployment actions" tabIndex={-1}
        ref={popup} onKeyDown={event => { if (event.key === "Escape") close(); }}>
        <button role="menuitem" disabled={menu !== "allowed"} onClick={() => setPhase("confirm")}>
          <RotateCw /> Restart
        </button>
        {hints[menu] && <p role="status">{hints[menu]}</p>}
      </div>, document.body)}
    {confirming && createPortal(
      <dialog ref={dialog} className="restart-dialog" aria-labelledby="restart-title"
        onCancel={event => { event.preventDefault(); close(); }}
        onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); close(); } }}>
        <h2 id="restart-title">Restart deployment?</h2>
        <dl>
          <dt>Deployment</dt><dd>{name}</dd>
          <dt>Namespace</dt><dd>{namespace}</dd>
          <dt>Cluster</dt><dd>{cluster}</dd>
        </dl>
        <p>Kubernetes will replace pods using this deployment’s rollout strategy. A paused deployment waits until resumed.</p>
        <div>
          <button disabled={sending.current} onClick={() => close()}>Cancel</button>
          <button className="primary" disabled={sending.current} onClick={restart}>
            {sending.current ? "Requesting…" : "Restart"}
          </button>
        </div>
      </dialog>, document.body)}
  </>;
}
