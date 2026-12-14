import type { ObjectRef, PortEntry } from "./host";
import type { ForwardController } from "./usePortForwards";

// Discovery gives us opaque resource IDs. Keep the display kind alongside
// the reference for local matching, outside the host command.
export type ForwardObject = ObjectRef & { kind: string };

export function findForward(
  controller: ForwardController,
  object: ForwardObject,
  remote: number,
) {
  return controller.items.find(
    (f) =>
      f.kind === object.kind &&
      f.namespace === object.namespace &&
      f.uid === object.uid &&
      f.remote === remote,
  );
}

export function ForwardPorts({
  object,
  entries,
  controller,
  onSelect,
}: {
  object: ForwardObject;
  entries: PortEntry[];
  controller: ForwardController;
  onSelect: (entry: PortEntry) => void;
}) {
  return (
    <span className="forward-ports">
      {entries.map((entry, i) => {
        const key = entry.label + i;
        if (entry.protocol !== "TCP")
          return <span key={key}>{entry.label}</span>;
        const forward = findForward(controller, object, entry.port);
        return (
          <button
            key={key}
            type="button"
            className={forward ? "forward-port active" : "forward-port"}
            aria-haspopup="dialog"
            onClick={(event) => {
              event.stopPropagation();
              event.currentTarget.focus();
              onSelect(entry);
            }}
          >
            {entry.label}
            {forward && " → :" + forward.local}
          </button>
        );
      })}
    </span>
  );
}
