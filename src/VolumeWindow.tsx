import { memo, useEffect, useState } from "react";
import { Clock, Database, ShieldCheck } from "lucide-react";
import type { Host, VolumeStatus, Cleanup } from "./host";
import { message, payloads, request } from "./transport";
import { cleanupWarning } from "./volumeInfo";
import { FileBrowser } from "./FileBrowser";

type Props = { host: Host; ticket: string };

export function VolumeWindow(props: Props) {
  return <Session key={props.ticket} {...props} />;
}

// A countdown tick should not re-sort and render thousands of file rows.
const VolumeFiles = memo(function VolumeFiles({ host, handle }: { host: Host; handle: string }) {
  return <FileBrowser source={{ kind: "volume", host, handle }} />;
});

const progress = {
  starting: "Starting temporary Job…",
  scheduling: "Scheduling helper Pod…",
  mounting: "Mounting volume read-only…",
  ending: "Ending session and checking cleanup…",
  ended: "Session ended",
};

function Session({ host, ticket }: Props) {
  const [status, setStatus] = useState<VolumeStatus>();
  const [error, setError] = useState<string>();
  const [cleanup, setCleanup] = useState<Cleanup>();
  const [stop, setStop] = useState<() => void>();
  const [handle, setHandle] = useState<string>();
  const [deadline, setDeadline] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [extending, setExtending] = useState(false);
  const [denied, setDenied] = useState<string>();
  const info = host.volumeInfo;
  const title = info ? [info.cluster, info.namespace, info.claim].join(" / ") : "Volume";
  useEffect(() => {
    document.title = title + " · Read-only · kubecmdr";
  }, [title]);

  function sync(seconds: number) {
    const time = Date.now();
    setNow(time);
    setDeadline(time + seconds * 1000);
  }
  useEffect(() => {
    const life = new AbortController();
    const signal = life.signal;
    let handle: string | undefined;
    let mounted = true;
    let ending: Promise<void> | undefined;
    function end() {
      life.abort();
      if (mounted) setStop(undefined);
      if (!handle) return;
      ending ??= request(host, { type: "endVolume", handle }, "volumeEnded")
        .then((reply) => {
          if (mounted) setCleanup(reply.cleanup);
        })
        .catch((e) => {
          if (mounted) setError((previous) => previous ?? message(e));
        });
    }
    async function run() {
      try {
        handle = (await request(host, { type: "claimVolume", ticket }, "volumeClaimed")).handle;
        if (signal.aborted) return;
        setHandle(handle);
        for await (const payload of payloads(host, { type: "volumeStatus", handle }, signal)) {
          if (signal.aborted) return;
          if (payload.type !== "volumeStatus") continue;
          setStatus(payload.status);
          sync(payload.status.remaining);
          if (payload.status.cleanup) setCleanup(payload.status.cleanup);
          if (payload.status.phase === "ended") return;
        }
        if (!signal.aborted) setError("Volume status connection lost.");
      } catch (e) {
        if (!signal.aborted) setError(message(e));
      } finally {
        end();
      }
    }
    setStop(() => end);
    window.addEventListener("pagehide", end, { signal });
    host.volumeClosed?.addEventListener("abort", end, { signal });
    if (host.volumeClosed?.aborted) end();
    else void run();
    return () => {
      mounted = false;
      end();
    };
  }, [host, ticket]);

  const phase = stop ? (status?.phase ?? "starting") : "ended";
  const ready = phase === "ready";
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
  useEffect(() => {
    if (!ready) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ready]);
  async function extend() {
    if (!handle || extending) return;
    setExtending(true);
    setDenied(undefined);
    try {
      sync((await request(host, { type: "extendVolume", handle }, "volumeExtended")).remaining);
    } catch (e) {
      setDenied(message(e));
    } finally {
      setExtending(false);
    }
  }

  return (
    <div className="shell volume-window">
      <header>
        <Database />
        <h1 title={title}>{title}</h1>
        <span className="line">
          <ShieldCheck />
          Read-only
        </span>
        {ready && (
          <>
            <span className="line volume-countdown">
              <Clock />
              {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")} left
            </span>
            {info?.canExtend && (
              <button
                title="Extend by 30 minutes"
                disabled={extending || !remaining}
                onClick={extend}
              >
                Extend
              </button>
            )}
          </>
        )}
        {stop && phase !== "ending" && phase !== "ended" && (
          <button onClick={stop}>{ready ? "End session" : "Cancel"}</button>
        )}
      </header>
      <main>
        {ready ? (
          <>
            {remaining <= 120 && (
              <p role="alert">
                {remaining ? "Session expires soon." : "Session time elapsed. Checking status…"}
              </p>
            )}
            {denied && <p role="alert">Couldn’t extend session. {denied}</p>}
            {handle && remaining > 0 && <VolumeFiles key={handle} host={host} handle={handle} />}
          </>
        ) : (
          <div className="volume-progress">
            <p role="status">
              {phase === "starting" && info?.temporaryClaim
                ? "Preparing temporary PVC and Job…"
                : progress[phase]}
            </p>
            {phase !== "ended" && <progress aria-label="Session progress" />}
            {phase === "ended" && handle && !cleanup && !error && <small>Checking cleanup…</small>}
            {cleanup?.type === "released" && (
              <small>
                {info?.temporaryClaim
                  ? "Temporary Job and PVC cleanup complete."
                  : "Temporary Job released."}
              </small>
            )}
            {(status?.reason || error) && <p role="alert">{status?.reason ?? error}</p>}
            {phase === "ended" && error && handle && !cleanup && info?.temporaryClaim && (
              <p role="alert">{cleanupWarning(info.namespace + "/" + info.claim, true, true)}</p>
            )}
            {cleanup?.type === "pending" && (
              <p role="alert">
                {cleanupWarning(cleanup.namespace + "/" + cleanup.name, info?.temporaryClaim)}
              </p>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
