import { type SubmitEvent, useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Bookmark, BookmarkCheck, Boxes } from "lucide-react";
import type { Active } from "./App";
import type { Host } from "./host";
import { message, request } from "./transport";

export function ClusterControls({
  host,
  active,
  local,
  disconnect,
}: {
  host: Host;
  active: Active;
  local: boolean;
  disconnect: () => void;
}) {
  const { identity, label, selection } = active;
  const name = selection.type === "local" ? selection.context : selection.cluster;
  const extra = name === label ? "" : name;
  const target =
    selection.type === "local"
      ? extra
      : [selection.project, selection.location, extra, selection.endpoint.toUpperCase()]
          .filter(Boolean)
          .join(" / ");
  const details = [identity, target].filter(Boolean).join(" · ");
  return (
    <div className="cluster">
      <Boxes />
      <div className="target">
        <strong title={label}>{label}</strong>
        <small title={details}>{details}</small>
      </div>
      {local && <SaveConnection host={host} active={active} />}
      <button className="action" aria-label="Switch cluster" title="Switch cluster" onClick={disconnect}>
        <ArrowLeftRight />
        <span>Switch cluster</span>
      </button>
    </div>
  );
}

function SaveConnection({ host, active }: { host: Host; active: Active }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<string>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = saved === undefined ? "Save" : "Saved";

  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (!container.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    const form = e.currentTarget;
    const name = String(new FormData(form).get("name")).trim();
    setError("");
    setPending(true);
    try {
      await request(
        host,
        { type: "saveConnection", selection: active.selection, label: name || null },
        "saved",
      );
      setSaved(name);
      if (form.isConnected) close();
    } catch (e) {
      setError(message(e));
    } finally {
      setPending(false);
    }
  }

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div
      className="save"
      ref={container}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") close();
      }}
    >
      <button
        ref={trigger}
        className="action"
        title={label}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setError("");
          setOpen(!open);
        }}
      >
        {saved === undefined ? <Bookmark /> : <BookmarkCheck />}
        <span aria-live="polite">{label}</span>
      </button>
      {open && (
        <div role="dialog" aria-label="Save connection">
          <form onSubmit={submit}>
            <label>
              Display name
              <input name="name" autoFocus defaultValue={saved ?? active.label} readOnly={pending} />
            </label>
            {error && <p role="alert">{error}</p>}
            <button className="primary" aria-disabled={pending}>
              Save connection
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
