import { useEffect, useRef, useState } from "react";
import type { Host, ResultOf, Selection } from "./host";
import { key } from "./clusters";
import { oidcInfo } from "./OidcStorage";
import { request } from "./transport";

type Local = Extract<Selection, { type: "local" }>;
type Info = ResultOf<"oidcInfo">;
export type Recovery = {
  selection: Local;
  info?: Info;
  failure?: string;
};
type Props = Recovery & { host: Host; reconnect: () => Promise<void>; cancel: () => void };

export function needsRecovery(info?: Info) {
  return info?.state === "login" || info?.state === "unsaved" || info?.state === "reconnect";
}

export function oidcFailure(error: unknown) {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.startsWith("oidc")
  )
    return error.code;
}

function guidance(code?: string) {
  switch (code) {
    case undefined:
      return "";
    case "oidcTemporary":
      return "The sign-in service is temporarily unavailable. Check your connection and retry.";
    case "oidcIssuer":
      return "Check the issuer, TLS certificates and client settings before trying again.";
    case "oidcLogin":
      return "Sign-in was declined or expired. Try again or renew credentials externally.";
    case "oidcBrowser":
      return "Browser sign-in could not finish. Try again or renew credentials externally.";
    case "oidcStorage":
      return "Check secure storage and kubeconfig access, then try again.";
    default:
      return "Check your kubeconfig and reload it to try again.";
  }
}

export function OidcRecovery(props: Props) {
  return <Attempt key={key(props.selection)} {...props} />;
}

function Attempt({ host, selection, info: initial, failure, reconnect, cancel }: Props) {
  const { source, context } = selection;
  const [info, setInfo] = useState(initial);
  const [error, setError] = useState(
    failure === "oidcLogin" || failure === "oidcUnsaved" ? "" : guidance(failure),
  );
  const [pendingSave, setPendingSave] = useState(failure === "oidcUnsaved");
  const [busy, setBusy] = useState("");
  const stopped = useRef(false);
  const attempt = useRef<string | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);
  function cancelAttempt() {
    window.clearTimeout(timer.current);
    if (attempt.current) {
      void host.call({ type: "oidcCancel", attempt: attempt.current }).catch(() => {});
      attempt.current = undefined;
    }
  }
  function stop() {
    stopped.current = true;
    cancelAttempt();
  }
  useEffect(() => {
    let stale = false;
    stopped.current = false;
    if (!initial)
      void oidcInfo(host, source, context).then(
        (result) => {
          if (!stale) setInfo(result);
        },
        () => {
          if (!stale) setError(guidance("oidcStorage"));
        },
      );
    return () => {
      stale = true;
      stop();
    };
  }, [host, source, context, initial]);

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await action();
    } catch (e) {
      if (stopped.current) return;
      const code = oidcFailure(e);
      cancelAttempt();
      if (code === "oidcUnsaved") {
        setPendingSave(true);
        if (unsaved) setError("Credentials still could not be saved.");
      } else setError(guidance(code ?? "unknown"));
      setBusy("");
    }
  }

  async function poll(id: string) {
    const { complete } = await request(host, { type: "oidcStatus", attempt: id }, "oidcProgress");
    if (stopped.current) return;
    if (complete) {
      attempt.current = undefined;
      await reconnect();
    } else {
      timer.current = window.setTimeout(
        () => void run("Waiting for browser sign-in…", () => poll(id)),
        1000,
      );
    }
  }
  async function signIn() {
    if (!info?.snapshot) return;
    const { attempt: id } = await request(
      host,
      { type: "oidcBegin", source, context, snapshot: info.snapshot },
      "oidcStarted",
    );
    attempt.current = id;
    if (stopped.current) return stop();
    await poll(id);
  }
  async function retrySave() {
    await request(host, { type: "oidcRetrySave", source, context }, "oidcDone");
    if (!stopped.current) await reconnect();
  }

  const unsaved = info?.state === "unsaved" || pendingSave;
  const temporary = failure === "oidcTemporary";
  const heading = unsaved
    ? "Save credentials for"
    : temporary || info?.state === "reconnect"
      ? "Reconnect to"
      : "Sign-in required for";
  return (
    <main className="connections" style={{ overflowWrap: "anywhere" }}>
      <h1>
        {heading} {context}
      </h1>
      {info?.issuer && <p>Issuer · {info.issuer}</p>}
      {unsaved ? (
        <p role="alert">
          New credentials are only in memory. If you quit before saving, you may need to sign in
          again. Check secure storage and file access, then retry the save.
        </p>
      ) : (
        <p>You can also renew credentials with your usual tool, then reload.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">{busy}</p>}
      <div className="line">
        {unsaved ? (
          <button
            className="primary"
            disabled={!!busy}
            onClick={() => run("Saving credentials…", retrySave)}
          >
            Retry save
          </button>
        ) : temporary ? (
          <button
            className="primary"
            disabled={!!busy}
            onClick={() => run("Connecting…", reconnect)}
          >
            Retry
          </button>
        ) : (
          info?.issuer &&
          info.snapshot && (
            <button
              className="primary"
              disabled={!!busy}
              onClick={() => run("Waiting for browser sign-in…", signIn)}
            >
              Sign in with browser
            </button>
          )
        )}
        <button disabled={!!busy} onClick={() => run("Connecting…", reconnect)}>
          Reload kubeconfig
        </button>
        <button
          onClick={() => {
            stop();
            cancel();
          }}
        >
          Cancel
        </button>
      </div>
    </main>
  );
}
