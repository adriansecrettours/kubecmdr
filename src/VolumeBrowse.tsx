import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Ellipsis, FolderOpen, ShieldCheck, X } from "lucide-react";
import { useNamespaceOptions } from "./Namespaces";
import type { Host, Kind, ObjectRef, VolumeOffer, VolumeLauncher } from "./host";
import { cleanupWarning } from "./volumeInfo";
import { message, request } from "./transport";

type Props = { host: Host; object: ObjectRef; cluster: string; namespaceKind?: Kind };
type Registry = {
  find(object: ObjectRef): VolumeLauncher | undefined;
  register(connection: string, offer: VolumeOffer, launcher: VolumeLauncher): void;
};
const Windows = createContext<Registry | null>(null);
function key(connection: string, name: string, namespace: string | null, uid: string) {
  return JSON.stringify([connection, name, namespace, uid]);
}

// Keep both binding identities so even an exclusive claim with a running helper
// can be focused without attempting another placement check.
export function VolumeWindows({ children }: { children: ReactNode }) {
  const [active] = useState(() => new Map<string, VolumeLauncher>());
  const [notices, setNotices] = useState<string[]>([]);
  useEffect(
    () => () => {
      for (const window of new Set(active.values())) window.close();
    },
    [active],
  );
  function find({ view, name, namespace, uid }: ObjectRef) {
    return active.get(key(view.connection, name, namespace, uid));
  }
  function register(connection: string, offer: VolumeOffer, launcher: VolumeLauncher) {
    const keys = [
      key(connection, offer.pv, null, offer.pvUid),
      key(connection, offer.claim, offer.namespace, offer.claimUid),
    ];
    for (const id of keys) active.set(id, launcher);
    function remove() {
      for (const id of keys) if (active.get(id) === launcher) active.delete(id);
    }
    launcher.closed.addEventListener("abort", remove, { once: true });
    void launcher.cleanup.then((result) => {
      remove();
      if (result?.type === "released" || (!result && !offer.temporaryClaim)) return;
      const name =
        offer.cluster +
        " · " +
        (result ? result.namespace + "/" + result.name : offer.namespace + "/" + offer.claim);
      setNotices((old) => [...old, cleanupWarning(name, offer.temporaryClaim, !result)]);
    });
  }
  return (
    <Windows.Provider value={{ find, register }}>
      {notices.map((notice) => (
        <div role="alert" key={notice} className="line volume-notice">
          <span>{notice}</span>
          <button
            className="plain"
            aria-label="Dismiss"
            onClick={() => setNotices((old) => old.filter((item) => item !== notice))}
          >
            <X />
          </button>
        </div>
      ))}
      {children}
    </Windows.Provider>
  );
}

export function VolumeBrowse({ host, object, cluster, namespaceKind }: Props) {
  const windows = useContext(Windows)!;
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<DOMRect>();
  const [dialog, setDialog] = useState(false);
  function close() {
    setMenu(undefined);
    setDialog(false);
    trigger.current?.focus();
  }
  function browse() {
    const existing = windows.find(object);
    if (existing) {
      close();
      existing.focus();
    } else {
      setMenu(undefined);
      setDialog(true);
    }
  }
  return (
    <>
      <button
        ref={trigger}
        className="plain"
        aria-label={"Actions for " + object.name}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(e) => setMenu(menu ? undefined : e.currentTarget.getBoundingClientRect())}
      >
        <Ellipsis />
      </button>
      {menu &&
        createPortal(
          <div
            role="menu"
            className="volume-menu"
            style={{
              right: Math.max(4, window.innerWidth - menu.right),
              top: menu.bottom + 48 > window.innerHeight ? menu.top - 44 : menu.bottom + 3,
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") close();
            }}
            onBlur={() => setMenu(undefined)}
          >
            <button
              autoFocus
              role="menuitem"
              className="plain"
              // WebKit blurs the focused item on mouse down, closing the menu before click.
              onMouseDown={(e) => {
                if (e.button === 0) e.preventDefault();
              }}
              onClick={browse}
            >
              <FolderOpen />
              Browse Files
            </button>
          </div>,
          document.body,
        )}
      {dialog &&
        createPortal(
          <Confirmation
            host={host}
            object={object}
            cluster={cluster}
            namespaceKind={namespaceKind}
            close={close}
          />,
          document.body,
        )}
    </>
  );
}

function localSetupCode(host: Host, error: unknown) {
  if (host.session?.mode !== "hosted" && error && typeof error === "object" && "code" in error) {
    return error.code;
  }
}

function RecoveryNamespace({
  host,
  object,
  cluster,
  reason,
  namespaceKind,
  close,
  accept,
}: Props & { reason: string; close: () => void; accept: (offer: VolumeOffer) => void }) {
  const options = useNamespaceOptions(host, object.view.connection, namespaceKind, true);
  const [choice, setChoice] = useState<string>();
  const namespace = choice ?? (options?.includes("default") ? "default" : "");
  const canCheck = options === null ? !!namespace.trim() : options?.includes(namespace);
  function choose(name: string) {
    setChoice(name);
    setError(undefined);
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function check() {
    if (busy || !canCheck) return;
    setBusy(true);
    setError(undefined);
    try {
      const { offer } = await request(
        host,
        { type: "inspectReleasedVolume", object, namespace },
        "volumeOffer",
      );
      if (!offer.temporaryClaim || offer.namespace !== namespace) {
        throw new Error("The returned binding does not match the selected recovery namespace.");
      }
      accept(offer);
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }
  return (
    <form
      className="volume-namespace"
      onSubmit={(event) => {
        event.preventDefault();
        void check();
      }}
    >
      <p>{reason}</p>
      <dl>
        <dt>Cluster</dt>
        <dd>{cluster}</dd>
        <dt>Persistent volume</dt>
        <dd>{object.name}</dd>
      </dl>
      <p className="volume-risk">
        Choose an existing trusted namespace for the temporary PVC and Job. Anyone who can create
        Pods there could mount the claim and access the volume’s data.
      </p>
      <label>
        Target namespace
        {options === null ? (
          <input
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            disabled={busy}
            value={namespace}
            onChange={(event) => choose(event.target.value)}
          />
        ) : (
          <select
            autoFocus
            required
            disabled={busy || !options?.length}
            value={namespace}
            onChange={(event) => choose(event.target.value)}
          >
            {!options?.includes("default") && (
              <option value="" disabled>
                {!options ? "Loading namespaces…" : options.length ? "Choose a namespace" : "No active namespaces"}
              </option>
            )}
            {options?.map((name) => <option key={name}>{name}</option>)}
          </select>
        )}
      </label>
      {options === null && <small>Cannot list namespaces. Enter a trusted namespace name.</small>}
      {error && <p role="alert">{error}</p>}
      <div className="line">
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy || !canCheck}>
          {busy ? "Checking…" : "Check namespace"}
        </button>
      </div>
    </form>
  );
}

function Confirmation({ host, object, cluster, namespaceKind, close }: Props & { close: () => void }) {
  const windows = useContext(Windows)!;
  const dialog = useRef<HTMLDialogElement>(null);
  const [offer, setOffer] = useState<VolumeOffer>();
  const [error, setError] = useState<string>();
  const [missingNamespace, setMissingNamespace] = useState<string>();
  const [missingPriority, setMissingPriority] = useState(false);
  const [confirmPriority, setConfirmPriority] = useState(false);
  const [confirmRebind, setConfirmRebind] = useState(false);
  const [trusted, setTrusted] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef<VolumeLauncher | undefined>(undefined);
  const [selection] = useState(object);
  useEffect(() => {
    const modal = dialog.current!;
    let active = true;
    modal.showModal();
    request(host, { type: "inspectVolume", object: selection }, "volumeOffer").then(
      (reply) => {
        if (active) setOffer(reply.offer);
      },
      (e) => {
        if (!active) return;
        const code = localSetupCode(host, e);
        if (code === "volumeNamespaceMissing") {
          setMissingNamespace(message(e));
        } else if (code === "volumePriorityMissing") {
          setMissingPriority(true);
        } else {
          setError(message(e));
        }
      },
    );
    return () => {
      active = false;
      modal.close();
      pending.current?.close();
    };
  }, [host, selection]);
  async function createPriority() {
    if (!missingPriority || !confirmPriority || busy) return;
    setBusy(true);
    try {
      const reply = await request(
        host,
        { type: "createVolumePriority", object: selection },
        "volumeOffer",
      );
      setOffer(reply.offer);
    } catch (e) {
      if (localSetupCode(host, e) === "volumeNamespaceMissing") {
        setMissingNamespace(message(e));
      } else {
        setError(message(e));
      }
    } finally {
      setMissingPriority(false);
      setBusy(false);
    }
  }
  const authorized = offer && (offer.hosted || trusted) && (!offer.temporaryClaim || confirmRebind);
  async function launch() {
    if (!authorized || !host.openVolumeWindow || busy) return;
    setBusy(true);
    try {
      const launcher = await host.openVolumeWindow();
      if (!dialog.current) return launcher.close();
      if (launcher.closed.aborted) throw new Error("Volume window closed.");
      pending.current = launcher;
      const reply = await request(
        host,
        {
          type: "startVolume",
          offer: offer.offer,
          trusted,
          ...(offer.temporaryClaim && { confirmRebind }),
        },
        "volumeStarted",
      );
      if (!dialog.current || launcher.closed.aborted) throw new Error("Volume window closed.");
      windows.register(selection.view.connection, offer, launcher);
      await launcher.deliver(reply.ticket, offer);
      pending.current = undefined;
      if (dialog.current) close();
    } catch (e) {
      pending.current?.close();
      pending.current = undefined;
      setError(message(e));
      setBusy(false);
    }
  }
  return (
    <dialog className="volume-confirm" ref={dialog} aria-labelledby="volume-title" onCancel={close}>
      <h1 className="line" id="volume-title">
        <ShieldCheck /> Browse files read-only
      </h1>
      {error ? (
        <p role="alert">{error}</p>
      ) : missingNamespace ? (
        <RecoveryNamespace
          namespaceKind={namespaceKind}
          host={host}
          object={selection}
          cluster={cluster}
          reason={missingNamespace}
          close={close}
          accept={(checked) => {
            setOffer(checked);
            setMissingNamespace(undefined);
          }}
        />
      ) : missingPriority ? (
        <>
          <p>
            The volume browser needs a PriorityClass that is missing from this cluster. It gives the
            helper low priority and prevents it from evicting other Pods to make room.
          </p>
          <dl>
            <dt>Cluster</dt>
            <dd>{cluster}</dd>
            <dt>PriorityClass</dt>
            <dd>kubecmdr-volume-browser</dd>
            <dt>Value</dt>
            <dd>-1</dd>
            <dt>Preemption policy</dt>
            <dd>Never</dd>
            <dt>Global default</dt>
            <dd>false</dd>
          </dl>
          <label>
            <input
              type="checkbox"
              checked={confirmPriority}
              disabled={busy}
              onChange={(e) => setConfirmPriority(e.target.checked)}
            />
            I authorize creating this cluster-wide PriorityClass. It will remain available to all
            namespaces after this session.
          </label>
          {busy && <p role="status">Creating the PriorityClass and checking the volume again…</p>}
        </>
      ) : !offer ? (
        <p role="status">Checking binding, consumers and permissions…</p>
      ) : (
        <>
          <dl>
            <dt>Cluster</dt>
            <dd>{offer.cluster}</dd>
            <dt>{offer.temporaryClaim ? "Target namespace" : "Namespace"}</dt>
            <dd>{offer.namespace}</dd>
            <dt>{offer.temporaryClaim ? "Temporary PVC and Job" : "Claim"}</dt>
            <dd>{offer.claim}</dd>
            <dt>Persistent volume</dt>
            <dd>{offer.pv}</dd>
            <dt>Access mode</dt>
            <dd>{offer.mode}</dd>
            <dt>Active consumers</dt>
            <dd>{offer.consumers.join(", ") || "None"}</dd>
            <dt>Helper image</dt>
            <dd>
              <code>{offer.image}</code>
            </dd>
          </dl>
          <p>
            Your identity creates, watches and deletes a temporary Job with a 30-minute deadline.
            Only its helper Pod receives exec requests.
            {offer.canExtend && " Extending by 30 minutes requires Job patch permission."}
          </p>
          <p className="volume-risk">
            You can see the entire claim, including files outside application subpaths. Live files
            can change between checks and reads. Reads compete for I/O and an exclusive mount may
            delay relocation until cleanup finishes.
          </p>
          {offer.temporaryClaim && (
            <>
              <p className="volume-risk">
                Only Released volumes with the Retain policy qualify. A temporary PVC in the target
                namespace will replace the old binding. kubecmdr saves the original claim name and
                namespace in PV annotations when known. Other users who can create Pods there could
                mount the claim. Keep Retain in effect until cleanup finishes. kubecmdr removes the
                Job and PVC. The PV returns to Released with the temporary claimRef. An interruption
                may leave the PVC behind. Check both objects under the name above and verify Retain
                before removing the PVC.
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={confirmRebind}
                  disabled={busy}
                  onChange={(e) => setConfirmRebind(e.target.checked)}
                />
                I authorize replacing this PV’s stale claimRef with the temporary PVC in{" "}
                {offer.namespace}.
              </label>
            </>
          )}
          {offer.hosted ? (
            <p>The operator approved this cluster and namespace for volume browsing.</p>
          ) : (
            <label>
              <input
                type="checkbox"
                checked={trusted}
                disabled={busy}
                onChange={(e) => setTrusted(e.target.checked)}
              />
              I trust the storage and writers and confirm that namespace admission enforces the
              helper restrictions and prevents injected sidecars and credentials.
            </label>
          )}
        </>
      )}
      {!missingNamespace && (
        <div className="line">
          <button onClick={close}>{error || (missingPriority && busy) ? "Close" : "Cancel"}</button>
          {missingPriority && (
            <button
              className="primary"
              disabled={busy || !confirmPriority}
              onClick={createPriority}
            >
              Create PriorityClass
            </button>
          )}
          {!error && offer && (
            <button className="primary" disabled={busy || !authorized} onClick={launch}>
              {busy ? "Opening…" : "Open browser"}
            </button>
          )}
        </div>
      )}
    </dialog>
  );
}
