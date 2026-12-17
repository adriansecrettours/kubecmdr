import { type KeyboardEvent, type SubmitEvent, useEffect, useRef, useState } from "react";
import {
  Bookmark,
  Boxes,
  Check,
  ChevronDown,
  FileKey2,
  Plus,
  SlidersHorizontal,
  TriangleAlert,
  Unplug,
} from "lucide-react";
import type { Active } from "./App";
import { key, name, Target, type ClusterProps, type Saved } from "./clusters";
import { ClusterManager } from "./ClusterManager";
import { message, request } from "./transport";

type Panel = "menu" | "save" | "manage" | "add";

export function ClusterControls({
  active,
  disconnect,
  noRefresh,
  ...props
}: ClusterProps & { active: Active; noRefresh?: boolean; disconnect: () => void }) {
  const { host, caps, catalog, update, connect } = props;
  const { selection } = active;
  const currentKey = key(selection);
  const saved = catalog.saved.find((s) => key(s.selection) === currentKey);
  const current = saved ?? { selection, label: name(selection) };
  const [panel, setPanel] = useState<Panel | undefined>(
    active.promptSave && !saved ? "save" : undefined,
  );
  const [submitted, setSubmitted] = useState<string>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const hosted = caps.mode === "hosted";
  const managing = panel === "manage" || panel === "add";
  const others = catalog.saved.filter((s) => key(s.selection) !== currentKey);
  const known = new Set([currentKey, ...others.map((s) => key(s.selection))]);
  const contexts = hosted
    ? []
    : catalog.sources
        .flatMap((source) =>
          source.contexts.map((c) => ({
            label: c.name,
            selection: { type: "local" as const, source: source.id, context: c.name },
          })),
        )
        .filter((c) => !known.has(key(c.selection)));

  useEffect(() => {
    if (!panel || managing) return;
    function outside(e: Event) {
      if (!container.current?.contains(e.target as Node)) setPanel(undefined);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [panel, managing]);

  function close() {
    setPanel(undefined);
    trigger.current?.focus();
  }

  function navigate(e: KeyboardEvent) {
    if (managing) return;
    if (e.key === "Escape" && panel) {
      e.preventDefault();
      close();
      return;
    }
    if (panel === "save" || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    if (!panel && !e.key.startsWith("Arrow")) return;
    e.preventDefault();
    if (!panel) {
      setPanel("menu");
      return;
    }
    const items = Array.from(
      container.current!.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:enabled'),
    );
    const index = items.indexOf(e.target as HTMLButtonElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : index + (e.key === "ArrowUp" ? -1 : 1);
    items[(next + items.length) % items.length].focus();
  }

  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    const form = e.currentTarget;
    const draft = String(new FormData(form).get("name"));
    const label = draft.trim() || null;
    setSubmitted(draft);
    setError("");
    setPending(true);
    try {
      if (!hosted) await request(host, { type: "saveConnection", selection, label }, "saved");
      if (!container.current) return;
      update({
        ...catalog,
        saved: [...catalog.saved, { selection, label: label ?? current.label }],
      });
      if (form.isConnected) close();
    } catch (e) {
      setError(message(e) || "Could not save this connection.");
    } finally {
      setPending(false);
    }
  }

  function option(entry: Saved, active = false) {
    const Icon = entry.selection.type === "local" ? FileKey2 : Boxes;
    return (
      <button
        key={key(entry.selection)}
        className="plain"
        role="menuitemradio"
        aria-checked={active}
        disabled={pending && !active}
        autoFocus={active}
        tabIndex={-1}
        onClick={() => (active ? close() : connect(entry.selection))}
      >
        <Icon />
        <Target entry={entry} catalog={catalog} />
        {active && <Check />}
      </button>
    );
  }
  const feedback = pending
    ? "Saving…"
    : error
      ? "Save failed"
      : saved && submitted !== undefined
        ? "Saved"
        : "";
  return (
    <div className="cluster" ref={container} onKeyDown={navigate}>
      <button
        className="cluster-trigger"
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={panel === "menu"}
        aria-label={["Cluster " + current.label, feedback].filter(Boolean).join(" · ")}
        onClick={() => setPanel(panel ? undefined : "menu")}
      >
        <strong title={current.label}>{current.label}</strong>
        <span
          className={error ? "feedback danger" : "feedback"}
          aria-live="polite"
          title={error || feedback}
        >
          {feedback && (
            <>
              {error ? <TriangleAlert /> : saved ? <Check /> : null}
              <span title={error || feedback}>{feedback}</span>
            </>
          )}
        </span>
        <ChevronDown />
      </button>
      {noRefresh && (
        <small role="status" style={{ whiteSpace: "normal" }}>
          Sign in again when this token expires.
        </small>
      )}
      {panel === "menu" && (
        <div role="menu" aria-label="Clusters" className="cluster-popover">
          <div className="cluster-list">
            {option(current, true)}
            {others.length > 0 && (
              <>
                <h2>{hosted ? "Saved in this tab" : "Saved clusters"}</h2>
                {others.map((s) => option(s))}
              </>
            )}
            {contexts.length > 0 && (
              <>
                <h2>Kubeconfig contexts</h2>
                {contexts.map((s) => option(s))}
              </>
            )}
          </div>
          <div className="cluster-actions">
            {!saved && (
              <button
                className="plain"
                role="menuitem"
                tabIndex={-1}
                disabled={pending}
                onClick={() => setPanel("save")}
              >
                <Bookmark />
                Save current cluster…
              </button>
            )}
            <button
              className="plain"
              role="menuitem"
              tabIndex={-1}
              disabled={pending}
              onClick={() => setPanel("manage")}
            >
              <SlidersHorizontal />
              Manage clusters…
            </button>
            <button
              className="plain"
              role="menuitem"
              tabIndex={-1}
              disabled={pending}
              onClick={() => setPanel("add")}
            >
              <Plus />
              Add cluster…
            </button>
            <button
              className="plain"
              role="menuitem"
              tabIndex={-1}
              disabled={pending}
              onClick={disconnect}
            >
              <Unplug />
              Disconnect
            </button>
          </div>
        </div>
      )}
      {panel === "save" && (
        <div className="cluster-popover save" role="dialog" aria-label="Save connection">
          <form onSubmit={submit}>
            <label>
              Display name
              <input
                name="name"
                autoFocus
                defaultValue={error ? submitted : current.label}
                readOnly={pending}
              />
            </label>
            {hosted && <small>Saved only in this tab until reload or sign out.</small>}
            {error && <p role="alert">{error}</p>}
            <div className="line">
              <button type="button" onClick={close}>
                Cancel
              </button>
              <button className="primary" aria-disabled={pending}>
                Save connection
              </button>
            </div>
          </form>
        </div>
      )}
      {managing && (
        <ClusterManager
          {...props}
          current={current}
          adding={panel === "add"}
          close={close}
          save={() => setPanel("save")}
        />
      )}
    </div>
  );
}
