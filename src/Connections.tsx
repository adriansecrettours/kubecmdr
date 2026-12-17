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
import type { Account, LocalFile, Provider, ResultOf, Selection } from "./host";
import { message, request } from "./transport";
import { describe, type ClusterProps } from "./clusters";
import { GoogleClusters } from "./GoogleClusters";
import { OidcRecovery, type Recovery } from "./OidcRecovery";
import { FileStorage } from "./OidcStorage";
import license from "../LICENSE?raw";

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

type ConnectionProps = ClusterProps & { adding?: boolean };

export function Connections({
  recovery,
  ...props
}: ConnectionProps & { recovery?: Recovery & { adding: boolean; cancel: () => void } }) {
  if (!recovery) return <Chooser {...props} />;
  return (
    <OidcRecovery
      {...recovery}
      host={props.host}
      reconnect={() => props.connect(recovery.selection, recovery.adding)}
    />
  );
}

function Chooser({
  host,
  caps,
  connect: choose,
  catalog,
  update,
  adding = false,
}: ConnectionProps) {
  const hosted = caps.mode === "hosted";
  const signedIn = hosted && !host.openSignIn;
  const pick = caps.mode === "desktop" && host.pickFile;
  const { sources, accounts } = catalog;
  const [local, setLocal] = useState<ResultOf<"localChoices">>();
  const [oauth, setOAuth] = useState<[boolean, boolean, boolean]>();
  const [custom, valid, bundled] = oauth ?? [];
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
    const result = await request(host, { type: "sources" }, "sources");
    const choices = hosted
      ? undefined
      : await request(host, { type: "localChoices" }, "localChoices");
    const status = await host.oauthStatus?.();
    if (!mounted.current) return;
    setOAuth(status);
    setLocal(choices);
    update({
      sources: hosted ? [] : result.sources,
      accounts: result.accounts.filter((a) => !hosted || a.provider === "google"),
      saved: choices?.saved ?? catalog.saved,
    });
  }
  function cancelLogin() {
    cancel.current = true;
    if (pending.current) {
      void host.call({ type: "signInCancel", attempt: pending.current }).catch(() => {});
      pending.current = "";
    }
  }
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    void run("Loading connections…", load);
    return () => {
      mounted.current = false;
      cancelLogin();
    };
  }, []);
  function signIn() {
    cancel.current = false;
    void run("Waiting for Google…", async () => {
      let start: ResultOf<"signInStart">;
      try {
        start = await request(host, { type: "signInStart" }, "signInStart");
      } catch (error) {
        const status = await host.oauthStatus?.().catch(() => undefined);
        if (status && !status[1] && mounted.current) {
          setOAuth(status);
          return;
        }
        throw error;
      }
      const { attempt } = start;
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
  function connect(selection: Selection) {
    void run("Connecting…", () => choose(selection, adding));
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
  const saved = adding ? [] : catalog.saved;
  const Container = adding ? "div" : "main";
  return (
    <Container className="connections">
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
            connect={connect}
          />
        ) : (
          <>
            {!adding && <h1>Connections</h1>}
            <p>
              {adding
                ? "Choose a cluster to connect, then give it a display name."
                : signedIn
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
                    <button className="choice" key={i} onClick={() => connect(s)}>
                      <Bookmark />
                      <span>
                        <strong>{label}</strong>
                        <small>{describe(catalog, s, label)}</small>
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
                      {!hosted && !adding && (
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
                        Forget {forget.label}? This removes its saved connections and disconnects
                        all sessions in this profile. External files are unchanged.
                      </p>
                      <div className="line">
                        <button onClick={() => setForget(undefined)}>Cancel</button>
                        <button
                          className="danger"
                          onClick={() =>
                            run("Removing account…", async () => {
                              await request(
                                host,
                                { type: "forget", account: forget.id },
                                "forgotten",
                              );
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
            {signedIn ? (
              <p>Sign out to switch Google accounts.</p>
            ) : (
              <h2>{adding ? "Sources" : "Add cluster"}</h2>
            )}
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
                            {!hosted && !pick && (
                              <p>
                                Start the server with --oauth-client FILE. Google Sign-In opens in a
                                separate tab.
                              </p>
                            )}
                            {valid === false && (
                              <p role="alert">
                                {custom
                                  ? "Custom client unavailable."
                                  : "No built-in client in this build."}{" "}
                                {custom && bundled
                                  ? "Switch to the built-in client or import a replacement under Advanced."
                                  : "Import a Google Desktop OAuth client JSON under Advanced."}
                              </p>
                            )}
                            <div className="line">
                              <button
                                className="primary"
                                disabled={valid === false}
                                onClick={signIn}
                              >
                                Sign in with Google <ArrowRight />
                              </button>
                            </div>
                            {pick && (
                              <details>
                                <summary>Advanced</summary>
                                {valid && (
                                  <p>
                                    {custom
                                      ? "Using a custom client."
                                      : "Using the built-in client."}
                                  </p>
                                )}
                                <div className="line">
                                  {file("oauth", "Import client")}
                                  {custom && bundled && host.resetOAuthClient && (
                                    <button
                                      onClick={() =>
                                        run("Switching client…", async () => {
                                          await host.resetOAuthClient!();
                                          await load();
                                        })
                                      }
                                    >
                                      Use built-in client
                                    </button>
                                  )}
                                </div>
                              </details>
                            )}
                          </>
                        ) : id === "adc" ? (
                          <>
                            <p>
                              Use an authorized_user JSON file. For other credential types, use
                              Google Sign-In.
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
                              {pick
                                ? " or select a file"
                                : " or configure a file at server startup"}
                              . For GKE contexts that require an executable, use Google Sign-In.
                            </p>
                            {sources.map((s) => (
                              <div key={s.id}>
                                <code>{s.label}</code>
                                <FileStorage
                                  host={host}
                                  source={s.id}
                                  contexts={s.contexts}
                                />
                                {s.contexts.length ? (
                                  s.contexts.map((c) => (
                                    <button
                                      key={c.name}
                                      className="choice"
                                      onClick={() =>
                                        connect({ type: "local", source: s.id, context: c.name })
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
            {caps.mode === "localWeb" && !adding && (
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
      {!adding && (
        <footer className="license">
          <details>
            <summary>Business Source License 1.1 · © 2026 Dadasco sp. z o.o.</summary>
            <pre>{license}</pre>
          </details>
        </footer>
      )}
    </Container>
  );
}
