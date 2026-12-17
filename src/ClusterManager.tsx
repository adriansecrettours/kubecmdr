import { type SubmitEvent, useLayoutEffect, useRef, useState } from "react";
import { Bookmark, Boxes, Pencil, Plus, Trash2, X } from "lucide-react";
import { OidcStorage } from "./OidcStorage";
import { Connections } from "./Connections";
import { key, Target, type ClusterProps, type Saved } from "./clusters";
import { message, request } from "./transport";

type Props = ClusterProps & {
  current: Saved;
  adding: boolean;
  close: () => void;
  save: () => void;
};
type Action = { type: "edit" | "remove"; entry: Saved };

export function ClusterManager({ current, adding, close, save, ...props }: Props) {
  const { catalog, caps, host, update } = props;
  const [add, setAdd] = useState(adding);
  const [editContext, setEditContext] = useState<string>();
  const [action, setAction] = useState<Action>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const hosted = caps.mode === "hosted";
  const currentKey = key(current.selection);
  const selection = action?.entry.selection;
  const contexts =
    selection?.type === "local"
      ? catalog.sources.find((s) => s.id === selection.source)?.contexts
      : undefined;
  const title = add ? "Add cluster" : "Manage clusters";

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    if (!action) dismiss.current?.focus();
  }, [action, add]);

  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!action || !selection || pending) return;
    const fields = new FormData(e.currentTarget);
    setError("");
    setPending(true);
    try {
      if (action.type === "remove") {
        if (!hosted) await request(host, { type: "removeConnection", selection }, "removed");
        update({
          ...catalog,
          saved: catalog.saved.filter((s) => key(s.selection) !== key(selection)),
        });
      } else {
        const label = String(fields.get("name")).trim();
        if (!label) throw new Error("Enter a display name.");
        const context = fields.get("context");
        const next =
          selection.type === "local" && typeof context === "string" && context !== selection.context
            ? { ...selection, context }
            : selection;
        if (!hosted)
          await request(
            host,
            {
              type: "editConnection",
              selection,
              label,
              ...(next !== selection && next.type === "local" ? { context: next.context } : {}),
            },
            "saved",
          );
        update({
          ...catalog,
          saved: catalog.saved.map((s) =>
            key(s.selection) === key(selection) ? { selection: next, label } : s,
          ),
        });
      }
      setAction(undefined);
    } catch (e) {
      setError(message(e));
    } finally {
      setPending(false);
    }
  }
  function cancel() {
    setError("");
    setAction(undefined);
  }
  function dismissDialog() {
    dialog.current?.close();
    close();
  }
  function leave() {
    if (pending) return;
    if (action) cancel();
    else dismissDialog();
  }
  function row(entry: Saved, active = false) {
    const Icon = active ? Boxes : Bookmark;
    const saved = !active || catalog.saved.some((s) => key(s.selection) === currentKey);
    return (
      <div key={key(entry.selection)} className="manager-row">
        <Icon />
        <Target entry={entry} catalog={catalog} />
        {saved ? (
          <>
            <button
              className="plain"
              aria-label={"Edit " + entry.label}
              title="Edit"
              onClick={() => {
                setEditContext(undefined);
                setAction({ type: "edit", entry });
              }}
            >
              <Pencil />
            </button>
            <button
              className="plain danger"
              aria-label={"Remove " + entry.label}
              title="Remove"
              onClick={() => setAction({ type: "remove", entry })}
            >
              <Trash2 />
            </button>
          </>
        ) : (
          <button
            aria-label="Save current cluster"
            title="Save current cluster"
            onClick={() => {
              dialog.current?.close();
              save();
            }}
          >
            <Bookmark />
            Save
          </button>
        )}
      </div>
    );
  }
  const others = catalog.saved.filter((s) => key(s.selection) !== currentKey);
  return (
    <dialog
      className="cluster-manager"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        leave();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          leave();
        }
      }}
      onClick={(e) => {
        if (e.target === dialog.current) leave();
      }}
    >
      <div>
        <div className="line manager-heading">
          <h1>{title}</h1>
          <button
            className="plain"
            ref={dismiss}
            aria-label="Close"
            disabled={pending}
            onClick={dismissDialog}
          >
            <X />
          </button>
        </div>
        {add ? (
          <Connections {...props} adding />
        ) : action ? (
          <form className="connections" onSubmit={submit}>
            <h2>{action.type === "edit" ? "Edit cluster" : "Remove cluster?"}</h2>
            <Target entry={action.entry} catalog={catalog} />
            {action.type === "edit" ? (
              <>
                <label>
                  Display name
                  <input
                    name="name"
                    autoFocus
                    defaultValue={action.entry.label}
                    readOnly={pending}
                  />
                </label>
                {selection?.type === "local" && contexts && contexts.length > 0 && (
                  <label>
                    Context
                    <select
                      name="context"
                      defaultValue={selection.context}
                      onChange={(e) => setEditContext(e.currentTarget.value)}
                      disabled={pending}
                    >
                      {!contexts.some((c) => c.name === selection.context) && (
                        <option value={selection.context}>{selection.context}</option>
                      )}
                      {contexts.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <small>Changing the saved context leaves the current connection open.</small>
                  </label>
                )}
                {!hosted && selection?.type === "local" && (
                  <OidcStorage
                    host={host}
                    source={selection.source}
                    context={editContext ?? selection.context}
                  />
                )}
              </>
            ) : (
              <p>
                Only this saved entry will be removed. Your connection, credentials and files stay
                intact.
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="line manager-footer">
              <button
                type="button"
                disabled={pending}
                autoFocus={action.type === "remove"}
                onClick={cancel}
              >
                Cancel
              </button>
              <button className={action.type === "edit" ? "primary" : "danger"} disabled={pending}>
                {action.type === "edit" ? "Save changes" : "Remove cluster"}
              </button>
            </div>
          </form>
        ) : (
          <>
            <h2>Current cluster</h2>
            <div className="group">{row(current, true)}</div>
            {others.length > 0 && (
              <>
                <h2>Other saved clusters</h2>
                <div className="group">{others.map((s) => row(s))}</div>
              </>
            )}
            <div className="line manager-footer">
              <small>
                {hosted
                  ? "Saved in this tab until reload or sign out."
                  : "Changes apply only to your kubecmdr profile."}
              </small>
              <button className="primary" onClick={() => setAdd(true)}>
                <Plus />
                Add cluster
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
