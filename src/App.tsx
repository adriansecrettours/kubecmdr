import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import type { Host, ResultOf, Selection } from "./host";
import { message, request } from "./transport";
import { Connections } from "./Connections";
import { Explorer } from "./Explorer";

export type Active = ResultOf<"connected"> & { selection: Selection; label: string; identity: string };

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
  if (!expired) return <ActiveApp host={host} />;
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
  const [active, setActive] = useState<Active>();
  const [error, setError] = useState("");
  const [closing, setClosing] = useState(false);
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    request(host, { type: "capabilities" }, "capabilities").then(setCaps, (e) => setError(message(e)));
  }, [host]);
  async function close(logout: boolean) {
    setClosing(true);
    setError("");
    setActive(undefined);
    try {
      if (logout) {
        await request(host, { type: "logout" }, "loggedOut");
        setEnded(true);
      } else if (active)
        await request(host, { type: "disconnect", connection: active.connection }, "disconnected");
    } catch (e) {
      setError(message(e));
    } finally {
      setClosing(false);
    }
  }
  return (
    <div className="shell">
      <header>
        <div className="brand">
          <svg viewBox="0 0 32 34" aria-hidden="true">
            <path fill="#568bff" d="M16 1 30 9 16 17 2 9Z" />
            <path fill="#285de5" d="M2 11 15 18.5V33L2 25.5Z" />
            <path fill="#1038ac" d="M30 11 17 18.5V33L30 25.5Z" />
            <path fill="white" d="m16 6 5 3-5 3-5-3Z" />
          </svg>
          kubecmdr
        </div>
        {caps && (
          <span className="mode">
            {{ desktop: "Desktop", localWeb: "Local web", hosted: "Hosted" }[caps.mode]}
          </span>
        )}
        <span className="guard">
          <ShieldCheck />
          Read-only
        </span>
        {caps?.mode === "hosted" && !host.openSignIn && !ended && !closing && (
          <button onClick={() => close(true)}>Sign out</button>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {ended ? (
        <main>You’ve signed out. Reopen kubecmdr to sign in again.</main>
      ) : closing ? (
        <main>Closing session…</main>
      ) : caps ? (
        active ? (
          <Explorer
            host={host}
            active={active}
            local={caps.mode !== "hosted"}
            disconnect={() => close(false)}
          />
        ) : (
          <Connections host={host} caps={caps} connected={setActive} />
        )
      ) : (
        !error && <main>Opening kubecmdr…</main>
      )}
    </div>
  );
}
