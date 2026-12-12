import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Bookmark,
  ChevronDown,
  Cloud,
  FileKey2,
  FolderOpen,
  KeyRound,
  Trash2,
  UserRound,
} from "lucide-react";
import type { Account, Host, LocalFile, Provider, ResultOf, Selection } from "./host";
import { message, request } from "./transport";
import type { Active } from "./App";
import { GoogleClusters } from "./GoogleClusters";

const choices = [
  ["google", Cloud, "Google Sign-In", "Browse GKE clusters with a Google account."],
  [
    "adc",
    KeyRound,
    "Application Default Credentials (ADC)",
    "Use existing Google credentials on this Mac.",
  ],
  ["kubeconfig", FileKey2, "Kubeconfig", "Choose a context from a trusted file."],
] as const;

export function Connections({
  host,
  caps,
  connected,
}: {
  host: Host;
  caps: ResultOf<"capabilities">;
  connected: (active: Active) => void;
}) {
  const hosted = caps.mode === "hosted";
  const signedIn = hosted && !host.openSignIn;
  const pick = caps.mode === "desktop" && host.pickFile;
  const [sources, setSources] = useState<ResultOf<"sources">>();
  const [local, setLocal] = useState<ResultOf<"localChoices">>();
  const [panel, setPanel] = useState<Provider | undefined>(hosted ? "google" : undefined);
  const [account, setAccount] = useState<Account>();
  const [forget, setForget] = useState<Account>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const pending = useRef("");
  const [waiting, setWaiting] = useState(false);
  const cancel = useRef(false);
  async function run(label: string, fn: () => Promise<void>) {
    setError("");
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
    }
  }
  async function load() {
    setSources(await request(host, { type: "sources" }, "sources"));
    if (!hosted) setLocal(await request(host, { type: "localChoices" }, "localChoices"));
  }
  function cancelLogin() {
    cancel.current = true;
    if (pending.current) {
      void host.call({ type: "signInCancel", attempt: pending.current }).catch(() => {});
      pending.current = "";
    }
  }
  useEffect(() => {
    void run("Loading connections…", load);
    return cancelLogin;
  }, []);
  function signIn() {
    cancel.current = false;
    void run("Waiting for Google…", async () => {
      const { attempt } = await request(host, { type: "signInStart" }, "signInStart");
      if (cancel.current) {
        await host.call({ type: "signInCancel", attempt: attempt.id });
        return;
      }
      pending.current = attempt.id;
      setWaiting(true);
      try {
        if (!host.openSignIn) throw new Error("This host cannot open Google Sign-In.");
        await host.openSignIn(attempt);
        if (hosted && !accounts.length) return;
        while (!cancel.current) {
          const { account } = await request(
            host,
            { type: "signInStatus", attempt: attempt.id },
            "signInStatus",
          );
          if (cancel.current) return;
          if (account) {
            pending.current = "";
            setWaiting(false);
            setAccount(account);
            await load();
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      } catch (e) {
        if (!cancel.current) {
          cancelLogin();
          throw e;
        }
      } finally {
        setWaiting(false);
      }
    });
  }
  function connect(
    selection: Selection,
    identity: string,
    label = selection.type === "local" ? selection.context : selection.cluster,
  ) {
    void run("Connecting…", async () =>
      connected({
        ...(await request(host, { type: "connect", selection }, "connected")),
        selection,
        identity,
        label,
      }),
    );
  }
  function file(file: LocalFile, label: string) {
    return (
      pick && (
        <button
          onClick={() =>
            run("Reading file…", async () => {
              await host.pickFile!(file);
              await load();
            })
          }
        >
          <FolderOpen />
          {label}
        </button>
      )
    );
  }
  const saved = local?.saved ?? [];
  const accounts = sources?.accounts.filter((a) => !hosted || a.provider === "google") ?? [];
  const identity = (s: Selection) =>
    s.type === "local"
      ? sources?.sources.find((x) => x.id === s.source)?.label
      : accounts.find((x) => x.id === s.account)?.label;
  return (
    <main className="connections">
      <fieldset disabled={!!busy}>
        {account ? (
          <GoogleClusters
            key={account.id}
            host={host}
            account={account}
            back={() => {
              setAccount(undefined);
              setError("");
            }}
            connect={(s) => connect(s, account.label)}
          />
        ) : (
          <>
            <h1>Connections</h1>
            <p>
              {signedIn
                ? "Choose your Google account to browse allowed GKE clusters."
                : saved.length
                  ? "Choose a saved cluster or add another connection."
                  : "Add a cluster to start exploring Kubernetes resources."}
            </p>
            {saved.length > 0 && (
              <>
                <h2>Saved clusters</h2>
                <section className="group">
                  {saved.map(({ selection: s, label }, i) => (
                    <button
                      className="choice"
                      key={i}
                      onClick={() => connect(s, identity(s) ?? "", label)}
                    >
                      <Bookmark />
                      <span>
                        <strong>{label}</strong>
                        <small>
                          {identity(s)} ·{" "}
                          {s.type === "local"
                            ? s.context
                            : [s.project, s.location, s.cluster, s.endpoint.toUpperCase()].join(" / ")}
                        </small>
                      </span>
                      <ArrowRight />
                    </button>
                  ))}
                </section>
              </>
            )}
            {accounts.length > 0 && (
              <>
                <h2>Accounts</h2>
                <section className="group">
                  {accounts.map((a) => (
                    <div key={a.id} className="line">
                      <button
                        className="choice"
                        onClick={() => {
                          setError("");
                          setAccount(a);
                        }}
                      >
                        <UserRound />
                        <span>
                          {a.label}
                          <small>{a.provider === "adc" ? "ADC" : "Google"}</small>
                        </span>
                        <ArrowRight />
                      </button>
                      {!hosted && (
                        <button
                          className="plain"
                          aria-label={"Forget " + a.label}
                          onClick={() => setForget(a)}
                        >
                          <Trash2 />
                        </button>
                      )}
                    </div>
                  ))}
                  {forget && (
                    <div className="panel">
                      <p>
                        Forget {forget.label}? This removes its saved connections and disconnects all
                        sessions in this profile. External files are unchanged.
                      </p>
                      <div className="line">
                        <button onClick={() => setForget(undefined)}>Cancel</button>
                        <button
                          className="danger"
                          onClick={() =>
                            run("Removing account…", async () => {
                              await request(host, { type: "forget", account: forget.id }, "forgotten");
                              setForget(undefined);
                              await load();
                            })
                          }
                        >
                          Forget account
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </>
            )}
            {signedIn ? <p>Sign out to switch Google accounts.</p> : <h2>Add cluster</h2>}
            <section className="group" hidden={signedIn}>
              {choices
                .filter(([id]) => caps.providers.includes(id) && (!hosted || id === "google"))
                .map(([id, Icon, label, description]) => (
                  <div key={id}>
                    <button
                      aria-expanded={panel === id}
                      className="choice"
                      onClick={() => {
                        setError("");
                        setPanel(panel === id ? undefined : id);
                      }}
                    >
                      <Icon />
                      <span>
                        <strong>{label}</strong>
                        <small>{description}</small>
                      </span>
                      <ChevronDown />
                    </button>
                    {panel === id && (
                      <div className="panel">
                        {id === "google" ? (
                          <>
                            {!hosted && (
                              <p>
                                {pick
                                  ? "For first use, import a Desktop OAuth client JSON from Google Cloud."
                                  : "Start the server with --oauth-client FILE. Google Sign-In opens in a separate tab."}
                              </p>
                            )}
                            <div className="line">
                              <button className="primary" onClick={signIn}>
                                Sign in with Google <ArrowRight />
                              </button>
                              {file("oauth", "Import client")}
                            </div>
                          </>
                        ) : id === "adc" ? (
                          <>
                            <p>
                              Use an authorized_user JSON file. For other credential types, use Google
                              Sign-In.
                            </p>
                            <code>{local?.adc.label}</code>
                            <div className="line">
                              <button
                                className="primary"
                                disabled={!local}
                                onClick={() =>
                                  run("Checking credentials…", async () => {
                                    if (!local) return;
                                    const { account } = await request(
                                      host,
                                      { type: "activateAdc", source: local.adc.id },
                                      "adcActivated",
                                    );
                                    setAccount(account);
                                    await load();
                                  })
                                }
                              >
                                Use ADC
                              </button>
                              {file("adc", "Choose ADC file")}
                            </div>
                          </>
                        ) : (
                          <>
                            <p>
                              Use ~/.kube/config
                              {pick ? " or select a file" : " or configure a file at server startup"}.
                              For GKE contexts that require an executable, use Google Sign-In.
                            </p>
                            {sources?.sources.map((s) => (
                              <div key={s.id}>
                                <code>{s.label}</code>
                                {s.contexts.length ? (
                                  s.contexts.map((c) => (
                                    <button
                                      key={c.name}
                                      className="choice"
                                      onClick={() =>
                                        connect(
                                          { type: "local", source: s.id, context: c.name },
                                          s.label,
                                        )
                                      }
                                    >
                                      <span>
                                        {c.name}
                                        <small>{c.namespace}</small>
                                      </span>
                                      <ArrowRight />
                                    </button>
                                  ))
                                ) : (
                                  <p>No readable contexts.</p>
                                )}
                              </div>
                            ))}
                            {file("kubeconfig", "Choose kubeconfig")}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ))}
            </section>
            {caps.mode === "localWeb" && (
              <p className="hint">
                Keep your launch link private. It grants access to this local profile.
              </p>
            )}
          </>
        )}
      </fieldset>
      {busy && (
        <div className="line notice" role="status">
          {busy}
          {waiting && (
            <button
              onClick={() => {
                cancelLogin();
                setWaiting(false);
              }}
            >
              Cancel sign-in
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
