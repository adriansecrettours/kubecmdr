import { useEffect, useRef, useState } from "react";
import { LogOut, ShieldCheck } from "lucide-react";
import type { Host, ResultOf, Selection } from "./host";
import { message, request } from "./transport";
import { oidcInfo } from "./OidcStorage";
import { needsRecovery, oidcFailure, type Recovery } from "./OidcRecovery";
import { Connections } from "./Connections";
import { ClusterControls } from "./ClusterControls";
import { describe, key, name, type Catalog } from "./clusters";
import { VolumeWindows } from "./VolumeBrowse";
import { Explorer } from "./Explorer";
import { About, Logo } from "./About";
import { PanelSizes } from "./ResizeHandle";

export type Active = ResultOf<"connected"> & { selection: Selection; promptSave: boolean };

export function App({ host }: { host: Host }) {
  const session = host.session;
  const [expired, setExpired] = useState(session?.signal.aborted);
  useEffect(() => {
    if (!session) return;
    const end = () => setExpired(true);
    if (session.signal.aborted) end();
    else session.signal.addEventListener("abort", end, { once: true });
    return () => session.signal.removeEventListener("abort", end);
  }, [session]);
  if (!expired)
    return (
      <PanelSizes layout={host.layout}>
        <ActiveApp host={host} />
      </PanelSizes>
    );
  return (
    <main>
      Session ended.{" "}
      {session?.mode === "hosted" ? (
        <a href="/">Reopen kubecmdr</a>
      ) : (
        "Press Enter in the server terminal and open a fresh link."
      )}
    </main>
  );
}

const sidebarOpenKey = "kubecraft.sidebar.open";

function savedSidebarOpen() {
  try {
    return localStorage.getItem(sidebarOpenKey) !== "false";
  } catch {
    return true;
  }
}

function ActiveApp({ host }: { host: Host }) {
  const [caps, setCaps] = useState<ResultOf<"capabilities">>();
  const [catalog, update] = useState<Catalog>({ sources: [], accounts: [], saved: [] });
  const generation = useRef(0);
  const [switching, setSwitching] = useState(false);
  const [recovery, setRecovery] = useState<Recovery & { adding: boolean }>();
  const [noRefresh, setNoRefresh] = useState(false);
  const [advisory, setAdvisory] = useState<Recovery>();
  const [active, setActive] = useState<Active>();
  const [sidebar, setSidebar] = useState(() => host.layout ? host.layout.values.open ?? true : savedSidebarOpen());
  function changeSidebar(open: boolean) {
    setSidebar(open);
    if (host.layout) return host.layout.save({ open });
    try {
      localStorage.setItem(sidebarOpenKey, String(open));
    } catch {
      // Keep the choice for this session when storage is unavailable.
    }
  }
  const [error, setError] = useState("");
  const [closing, setClosing] = useState(false);
  const [ended, setEnded] = useState(false);
  const dismissGuard = useRef<((proceed: () => void) => void) | null>(null);
  function navigate(proceed: () => void) {
    if (dismissGuard.current) dismissGuard.current(proceed);
    else proceed();
  }
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void host.onCloseRequest?.(() => {
      if (disposed || !dismissGuard.current) return false;
      // Tauri needs the decision during the event. Confirmed discards close separately.
      let deciding = true;
      let prevent = true;
      dismissGuard.current(() => {
        if (deciding) prevent = false;
        else if (!disposed) void host.closeWindow?.().catch((e) => setError(message(e)));
      });
      deciding = false;
      return prevent;
    }).then(
      (stop) => {
        if (disposed) stop();
        else unlisten = stop;
      },
      (e) => {
        if (!disposed) setError(message(e));
      },
    );
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [host]);
  useEffect(() => {
    request(host, { type: "capabilities" }, "capabilities").then(setCaps, (e) =>
      setError(message(e)),
    );
  }, [host]);
  async function recover(connection: Active["connection"], notice: Recovery) {
    const current = ++generation.current;
    setAdvisory(undefined);
    setActive(undefined);
    setSwitching(true);
    await request(host, { type: "disconnect", connection }, "disconnected").catch(() => {});
    if (current === generation.current) {
      setRecovery({ ...notice, adding: false });
      setSwitching(false);
    }
  }
  useEffect(() => {
    if (!active || active.selection.type !== "local" || caps?.mode === "hosted" || active.oidc === false)
      return;
    const { selection, connection } = active;
    const current = generation.current;
    let stale = false;
    let observedOidc = active.oidc === true;
    let timer: number | undefined;
    async function check() {
      let info = await oidcInfo(host, selection.source, selection.context).catch(() => undefined);
      if (stale || current !== generation.current) return;
      // Older hosts can report none between a file edit and revocation.
      // Keep observing if the original authentication type is unknown.
      if (info?.state === "none" && observedOidc) info = { ...info, state: "reconnect" };
      if (info?.revoked || info?.state === "reconnect") {
        await recover(connection, { selection, info });
        return;
      }
      if (info) {
        // Renewal may need attention while existing streams are still healthy.
        setAdvisory(needsRecovery(info) ? { selection, info } : undefined);
        observedOidc = info.state !== "none";
        setNoRefresh(info.state === "noRefresh");
      }
      timer = window.setTimeout(check, 2000);
    }
    void check();
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [host, active, caps]);
  async function connect(selection: Selection, adding = false) {
    // The engine invalidates the previous connection before it resolves the next one.
    setError("");
    const attempt = ++generation.current;
    setSwitching(!!active || !!recovery);
    setRecovery(undefined);
    setNoRefresh(false);
    setAdvisory(undefined);
    setActive(undefined);
    try {
      const result = await request(host, { type: "connect", selection }, "connected");
      if (attempt !== generation.current) return;
      setActive({ ...result, selection, promptSave: adding });
    } catch (e) {
      if (attempt !== generation.current) return;
      if (selection.type === "local" && caps?.mode !== "hosted") {
        const failure = oidcFailure(e);
        const info = await oidcInfo(host, selection.source, selection.context).catch(
          () => undefined,
        );
        if (attempt !== generation.current) return;
        if (failure || needsRecovery(info)) {
          setRecovery({ selection, info, failure, adding });
          return;
        }
      }
      if (!active && !recovery) throw e; // Keep discovery inputs on the initial Connections page.
      setError(message(e));
    } finally {
      if (attempt === generation.current) setSwitching(false);
    }
  }
  async function close(logout: boolean) {
    generation.current++;
    setSwitching(false);
    setClosing(true);
    setError("");
    setActive(undefined);
    try {
      if (logout) {
        await request(host, { type: "logout" }, "loggedOut");
        update({ sources: [], accounts: [], saved: [] });
        setEnded(true);
      } else if (active)
        await request(host, { type: "disconnect", connection: active.connection }, "disconnected");
    } catch (e) {
      setError(message(e));
    } finally {
      setClosing(false);
    }
  }
  const clusters = caps && {
    host,
    caps,
    catalog,
    update,
    connect: (selection: Selection, adding?: boolean) => {
      if (!dismissGuard.current) return connect(selection, adding);
      navigate(() => void connect(selection, adding));
      return Promise.resolve();
    },
  };
  const selection = active?.selection;
  const saved = selection && catalog.saved.find((entry) => key(entry.selection) === key(selection));
  const label = selection ? (saved ? saved.label : name(selection)) : "";
  const cluster = selection
    ? [label, describe(catalog, selection, label)].filter(Boolean).join(" · ")
    : "";
  const guard = caps?.yamlEdits ? "YAML editing available" : "YAML editing disabled";

  // Both browser adapters supply a session before capabilities resolve.
  const mode = caps?.mode ?? host.session?.mode ?? "desktop";
  const about = useRef<HTMLDialogElement>(null);
  const brand = (
    <>
      <Logo />
      <span>kubecmdr</span>
      {mode !== "desktop" && (
        <span className="mode">{mode === "localWeb" ? "Local web" : "Hosted"}</span>
      )}
    </>
  );
  return (
    <div className="shell">
      <header
        data-tauri-drag-region={mode === "desktop" ? "" : undefined}
        data-macos-controls={mode === "desktop" && navigator.platform.startsWith("Mac") ? "" : undefined}
      >
        {mode === "desktop" ? (
          <div className="brand" title="kubecmdr">
            {brand}
          </div>
        ) : (
          <button
            type="button"
            className="brand plain"
            aria-label="About kubecmdr"
            aria-haspopup="dialog"
            title="About kubecmdr"
            onClick={() => about.current?.showModal()}
          >
            {brand}
          </button>
        )}
        {active && clusters && (
          <ClusterControls
            key={active.connection}
            {...clusters}
            active={active}
            noRefresh={noRefresh}
            disconnect={() => navigate(() => void close(false))}
          />
        )}
        {caps && (
          <span className="guard" title={guard}>
            <ShieldCheck />
            {guard}
          </span>
        )}
        {active && advisory && (
          <button
            style={{ whiteSpace: "normal" }}
            onClick={() => navigate(() => void recover(active.connection, advisory))}
          >
            {advisory.info?.state === "unsaved"
              ? "Unsaved credentials · Disconnect to retry save"
              : "Sign-in required · Disconnect to sign in"}
          </button>
        )}
        {caps?.mode === "hosted" && !host.openSignIn && !ended && !closing && (
          <button
            className="action"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => navigate(() => void close(true))}
          >
            <LogOut />
            <span>Sign out</span>
          </button>
        )}
      </header>
      {mode !== "desktop" && (
        <dialog ref={about} className="about-dialog" aria-labelledby="about-title">
          <About close={() => about.current?.close()} />
        </dialog>
      )}
      <VolumeWindows>
        {error && <p role="alert">{error}</p>}
        {ended ? (
          <main>You’ve signed out. Reopen kubecmdr to sign in again.</main>
        ) : closing ? (
          <main>Closing session…</main>
        ) : switching ? (
          <main role="status">Connecting…</main>
        ) : clusters ? (
          active ? (
            <Explorer
              key={active.connection}
              host={host}
              active={active}
              portForwarding={clusters.caps.portForwarding && mode !== "hosted"}
              yamlEdits={clusters.caps.yamlEdits}
              cluster={cluster}
              dismissGuard={dismissGuard}
              navigate={navigate}
              sidebar={sidebar}
              setSidebar={changeSidebar}
            />
          ) : (
            <Connections
              {...clusters}
              recovery={
                recovery && {
                  ...recovery,
                  cancel: () => {
                    generation.current++;
                    setRecovery(undefined);
                  },
                }
              }
            />
          )
        ) : (
          !error && <main>Opening kubecmdr…</main>
        )}
      </VolumeWindows>
    </div>
  );
}
