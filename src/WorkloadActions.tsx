import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EllipsisVertical, RotateCw, Scaling, Trash2, Plus, Minus } from "lucide-react";
import type { Host, ObjectRef } from "./host";
import { request } from "./transport";

type Props = {
  kind: "Deployment" | "StatefulSet";
  host: Host;
  object: ObjectRef;
  cluster: string;
  stale: boolean;
  notify: (notice: { text: string; error: boolean }) => void;
};

const icons = { Restart: RotateCw, Scale: Scaling, Delete: Trash2 };
type Action = keyof typeof icons;
type Access = "checking" | "denied" | "unknown" | "allowed";
const checking: Record<Action, Access> = { Restart: "checking", Scale: "checking", Delete: "checking" };
const maxReplicas = 2147483647;

export function WorkloadActions({ kind, host, object, cluster, stale, notify }: Props) {
  const stateful = kind === "StatefulSet";
  const label = stateful ? "StatefulSet" : "deployment";
  const reply = stateful ? "statefulSet" : "deployment";
  const [menu, setMenu] = useState(false);
  const [access, setAccess] = useState(checking);
  const [action, setAction] = useState<Action | null>(null);
  const [scale, setScale] = useState<{ replicas: number; resourceVersion: string } | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const attempt = useRef(0);
  const sending = useRef(false);
  const restoreFocus = useRef(false);
  const replicas = Number(value);
  const valid = /^\d+$/.test(value) && replicas <= maxReplicas;
  const canSubmit = action === "Scale" ? scale && valid && replicas !== scale.replicas :
    action === "Delete" ? value === object.name : action === "Restart";
  const { name, namespace } = object;

  function close(restore = true) {
    if (sending.current) return;
    attempt.current++;
    restoreFocus.current = restore;
    setAction(null);
    setMenu(false);
  }

  function open() {
    const current = ++attempt.current;
    setMenu(true);
    setAccess(checking);
    function check(key: Action, result: Promise<{ allowed: boolean }>) {
      const update = (status: Access) => {
        if (current === attempt.current) setAccess(prev => ({ ...prev, [key]: status }));
      };
      result.then(reply => update(reply.allowed === true ? "allowed" : "denied"), () => update("unknown"));
    }
    check("Restart", request(host, { type: `check${kind}Restart`, object }, `${reply}RestartAccess`));
    check("Scale", request(host, { type: `check${kind}Scale`, object }, `${reply}ScaleAccess`));
    check("Delete", request(host, { type: `check${kind}Delete`, object }, `${reply}DeleteAccess`));
  }

  async function choose(key: Action) {
    const current = ++attempt.current;
    setMenu(false);
    setAction(key);
    setScale(null);
    setValue("");
    if (key !== "Scale") return;
    try {
      const result = await request(host, { type: `read${kind}Scale`, object }, `${reply}Scale`);
      if (current !== attempt.current) return;
      setScale(result);
      setValue(String(result.replicas));
    } catch {
      if (current !== attempt.current) return;
      close();
      notify({ text: "Could not read replicas for " + namespace + "/" + name + ". Refresh and try again.", error: true });
    }
  }

  useLayoutEffect(() => () => { attempt.current++; }, []);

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
    if (!panel.contains(document.activeElement) || document.activeElement === panel) {
      (panel.querySelector<HTMLButtonElement>("button:enabled") ?? panel).focus({ preventScroll: true });
    }
    function outside(event: Event) {
      const node = event.target as Node;
      if (!panel.contains(node) && !trigger.current?.contains(node)) close(false);
    }
    function dismiss(event: Event) {
      if (event.target instanceof Node && panel.contains(event.target)) return;
      close(false);
    }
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
  }, [menu, access]);

  useLayoutEffect(() => {
    if (!action) return;
    const modal = dialog.current!;
    modal.showModal();
    (modal.querySelector("input") ?? modal.querySelector("button"))?.focus();
    return () => modal.close();
  }, [action]);

  useLayoutEffect(() => {
    if (scale && action === "Scale") dialog.current?.querySelector("input")?.select();
  }, [scale, action]);

  useLayoutEffect(() => {
    if (!action && !menu && restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus();
    }
  }, [action, menu]);

  async function submit() {
    if (sending.current || stale || !canSubmit || !action) return;
    sending.current = true;
    setBusy(true);
    const target = namespace + "/" + name;
    try {
      if (action === "Scale" && scale) {
        await request(host, { type: `scale${kind}`, object, replicas, resourceVersion: scale.resourceVersion }, `${reply}Scaled`);
      } else if (action === "Delete") {
        await request(host, { type: `delete${kind}`, object }, `${reply}Deleted`);
      } else {
        await request(host, { type: `restart${kind}`, object }, `${reply}Restarted`);
      }
      const operation = action === "Delete" ? "Deletion" : action;
      notify({ text: operation + " requested for " + target + ".", error: false });
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : "";
      const text = code === "forbidden" ? "Access denied for " + target + "." :
        code === "rejected" || code === "notFound" || code === "invalidResource"
          ? action + " rejected for " + target + ". Refresh and check the " + label + "."
          : "Could not confirm " + action.toLowerCase() + " for " + target + ". Check live status before retrying.";
      notify({ text, error: true });
    } finally {
      sending.current = false;
      setBusy(false);
      close();
    }
  }

  return <>
    <button ref={trigger} aria-label={`Actions for ${name} in ${namespace}`} aria-haspopup="menu"
      aria-expanded={!!menu} disabled={stale || !namespace || !object.uid || sending.current}
      title={stale ? `Waiting for current ${label} data` : "Actions"}
      onClick={() => menu ? close() : open()}>
      <EllipsisVertical />
    </button>
    {menu && createPortal(
      <div className="workload-menu" role="menu" aria-label={`${kind} actions`} tabIndex={-1}
        ref={popup} onKeyDown={event => { if (event.key === "Escape") close(); }}>
        {(Object.keys(icons) as Action[]).map(key => {
          const Icon = icons[key];
          const status = access[key];
          return <div key={key} className={key === "Delete" ? "delete-action" : undefined}>
            <button role="menuitem" disabled={status !== "allowed"} onClick={() => choose(key)}>
              <Icon /> {key}
            </button>
            {status !== "allowed" && <p role="status">{status === "checking" ? "Checking permissions…" :
              status === "denied" ? "No permission to " + key.toLowerCase() + " this " + label + "." :
              "Could not check permissions. Reopen to retry."}</p>}
          </div>;
        })}
      </div>, document.body)}
    {action && createPortal(
      <dialog ref={dialog} className="restart-dialog" aria-labelledby="restart-title"
        onCancel={event => { event.preventDefault(); close(); }}
        onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); close(); } }}>
        <h2 id="restart-title">{action} {label}?</h2>
        <dl>
          <dt>{kind}</dt><dd>{name}</dd>
          <dt>Namespace</dt><dd>{namespace}</dd>
          <dt>Cluster</dt><dd>{cluster}</dd>
        </dl>
        {action === "Restart" && <p>{stateful
          ? "Restart updates the Pod template. With OnDelete, existing Pods keep running until you delete them. A rolling update partition can limit which Pods restart."
          : "Kubernetes will replace pods using this deployment’s rollout strategy. A paused deployment waits until resumed."}</p>}
        {action === "Scale" && (scale ? <>
          <label htmlFor="replicas">Replicas (currently {scale.replicas})</label>
          <fieldset className="replica-controls" disabled={busy}>
            <button aria-label="Decrease replicas" disabled={!valid || replicas === 0} onClick={() => setValue(String(replicas - 1))}><Minus /></button>
            <input id="replicas" type="number" min={0} max={maxReplicas} step={1} value={value}
              aria-invalid={!valid} onChange={event => setValue(event.target.value)} />
            <button aria-label="Increase replicas" disabled={!valid || replicas === maxReplicas} onClick={() => setValue(String(replicas + 1))}><Plus /></button>
          </fieldset>
          {!valid && <p>Enter a whole number from 0 to {maxReplicas}.</p>}
          {stateful && valid && replicas < scale.replicas &&
            <p className="action-warning">Scaling down may delete persistent volume claims for removed Pods, depending on the retention policy.</p>}
          {valid && replicas === 0 && <p className="action-warning">Scaling to zero will stop all replicas.</p>}
        </> : <p role="status">Loading replicas…</p>)}
        {action === "Delete" && <>
          <p className="action-warning">{stateful
            ? "Deleting this StatefulSet also deletes its Pods. Its retention policy may delete their persistent volume claims."
            : "Deleting this deployment also deletes its managed ReplicaSets and Pods."}</p>
          <label htmlFor="delete-name">Type <strong>{name}</strong> to confirm deletion</label>
          <input id="delete-name" autoComplete="off" spellCheck={false} disabled={busy}
            value={value} onChange={event => setValue(event.target.value)} />
        </>}
        <div>
          <button disabled={busy} onClick={() => close()}>Cancel</button>
          <button className={action === "Delete" ? "confirm-delete" : "primary"} disabled={busy || !canSubmit} onClick={submit}>
            {busy ? "Requesting…" : action}
          </button>
        </div>
      </dialog>, document.body)}
  </>;
}
