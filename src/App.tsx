import { useEffect, useRef, useState } from "react";
import { LogOut, ShieldCheck, X } from "lucide-react";
import type { Host, ResultOf, Selection } from "./host";
import { message, request } from "./transport";
import { Connections } from "./Connections";
import { ClusterControls } from "./ClusterControls";
import type { Catalog } from "./clusters";
import { Explorer } from "./Explorer";
import license from "../LICENSE?raw";
import { version } from "../package.json";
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
      <PanelSizes>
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

function ActiveApp({ host }: { host: Host }) {
  const [caps, setCaps] = useState<ResultOf<"capabilities">>();
  const [catalog, update] = useState<Catalog>({ sources: [], accounts: [], saved: [] });
  const generation = useRef(0);
  const [switching, setSwitching] = useState(false);
  const [active, setActive] = useState<Active>();
  const [sidebar, setSidebar] = useState(true);
  const [error, setError] = useState("");
  const [closing, setClosing] = useState(false);
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    request(host, { type: "capabilities" }, "capabilities").then(setCaps, (e) =>
      setError(message(e)),
    );
  }, [host]);
  async function connect(selection: Selection, adding = false) {
    // The engine invalidates the previous connection before it resolves the next one.
    setError("");
    const attempt = ++generation.current;
    setSwitching(!!active);
    setActive(undefined);
    try {
      const result = await request(host, { type: "connect", selection }, "connected");
      if (attempt !== generation.current) return;
      setActive({ ...result, selection, promptSave: adding });
    } catch (e) {
      if (attempt !== generation.current) return;
      if (!active) throw e; // Keep discovery inputs on the initial Connections page.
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
  const clusters = caps && { host, caps, catalog, update, connect };
  // Both browser adapters supply a session before capabilities resolve.
  const mode = caps?.mode ?? host.session?.mode ?? "desktop";
  const about = useRef<HTMLDialogElement>(null);
  const brand = (
    <>
      <svg viewBox="0 0 32 34" aria-hidden="true">
        <path fill="#568bff" d="M16 1 30 9 16 17 2 9Z" />
        <path fill="#285de5" d="M2 11 15 18.5V33L2 25.5Z" />
        <path fill="#1038ac" d="M30 11 17 18.5V33L30 25.5Z" />
        <path fill="white" d="m16 6 5 3-5 3-5-3Z" />
      </svg>
      <span>kubecmdr</span>
      {mode !== "desktop" && (
        <span className="mode">{mode === "localWeb" ? "Local web" : "Hosted"}</span>
      )}
    </>
  );
  return (
    <div className="shell">
      <header data-tauri-drag-region={mode === "desktop" ? "" : undefined}>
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
            disconnect={() => close(false)}
          />
        )}
        <span className="guard" title="Read-only">
          <ShieldCheck />
          Read-only
        </span>
        {caps?.mode === "hosted" && !host.openSignIn && !ended && !closing && (
          <button
            className="action"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => close(true)}
          >
            <LogOut />
            <span>Sign out</span>
          </button>
        )}
      </header>
      {mode !== "desktop" && (
        <dialog ref={about} className="about" aria-labelledby="about-title">
          <div className="line manager-heading">
            <h1 id="about-title">About kubecmdr</h1>
            <button className="plain" aria-label="Close" onClick={() => about.current?.close()}>
              <X />
            </button>
          </div>
          <p>Version {version} · © 2026 Dadasco sp. z o.o.</p>
          <pre tabIndex={0}>{license}</pre>
        </dialog>
      )}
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
            sidebar={sidebar}
            setSidebar={setSidebar}
          />
        ) : (
          <Connections {...clusters} />
        )
      ) : (
        !error && <main>Opening kubecmdr…</main>
      )}
    </div>
  );
}
