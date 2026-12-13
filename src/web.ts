import type { Host, Command, Subscription, LayoutValues } from "./host";
import { openWebVolume } from "./volumeWeb";
export { receiveVolume } from "./volumeWeb";
import { loadModel } from "./wasm";
import { Interrupted, subscribe } from "./stream";

// The launch or hosted authentication flow supplies memory-only credentials.
// Never select the server mode from the hostname or an untrusted fragment.
export interface WebSession {
  headers: HeadersInit;
  signal?: AbortSignal;
  expired: () => void;
}

export async function webHost(session?: WebSession): Promise<Host> {
  const ended = new AbortController();
  const expire = () => {
    if (ended.signal.aborted) return;
    ended.abort();
    session?.expired();
  };
  session?.signal?.addEventListener("abort", expire, { once: true });
  if (session?.signal?.aborted) expire();
  async function post(
    path: "call" | "subscribe" | "yaml/review",
    body: Command | Subscription,
    signal?: AbortSignal,
  ) {
    if (ended.signal.aborted) throw new Error("Session ended.");
    const headers = new Headers(session?.headers);
    headers.set("Content-Type", "application/json");
    const result = await fetch("/api/v1/" + path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, ended.signal]) : ended.signal,
    }).catch(() => {
      throw new Interrupted();
    });
    if (result.status === 401) {
      expire();
      throw new Error("Session ended. Reopen kubecmdr.");
    }
    if (!result.ok) {
      if (result.status >= 500) throw new Interrupted();
      throw await result.json().catch(() => new Error("Request denied."));
    }
    return result;
  }
  let connection = new AbortController();
  const host: Host = {
    openVolumeWindow: () =>
      openWebVolume(host, AbortSignal.any([ended.signal, connection.signal])),
    evaluate: await loadModel(),
    async call(command) {
      const path = command.type === "reviewYaml" ? "yaml/review" : "call";
      const reply = await (await post(path, command)).json();
      if (reply.type === "loggedOut") expire();
      if (reply.type === "connected" || reply.type === "disconnected") {
        connection.abort();
        connection = new AbortController();
      }
      return reply;
    },
    subscribe(request, signal) {
      const active = AbortSignal.any([signal, ended.signal]);
      return subscribe(
        request,
        active,
        async () => {
          const opening = new AbortController();
          const timer = setTimeout(() => opening.abort(), 60000);
          try {
            const response = await post(
              "subscribe",
              request,
              AbortSignal.any([opening.signal, active]),
            );
            if (!response.body) throw new Interrupted();
            return response.body;
          } finally {
            clearTimeout(timer);
          }
        },
        undefined,
        expire,
      );
    },
  };
  return host;
}

export async function createHost(): Promise<Host> {
  // Pasting a fresh link into a previously opened tab only changes the hash.
  window.addEventListener("hashchange", () => {
    if (/^#[a-f0-9]{64}$/.test(location.hash)) location.reload();
  });
  const link = location.hash.slice(1);
  if (link) history.replaceState(null, "", location.pathname);
  const options = {
    cache: "no-store",
    mode: "same-origin",
    redirect: "error",
  } as const;
  const mode = await (await fetch("/api/v1/mode", options)).json();
  if (mode === "hosted") return hostedHost();
  if (mode !== "localWeb" || !/^[a-f0-9]{64}$/.test(link)) {
    throw new Error("Open a fresh terminal link.");
  }
  const launched = await fetch("/api/v1/launch", {
    ...options,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ link }),
  });
  if (!launched.ok) throw new Error("Launch link expired.");
  const { token, csrf, layout } = await launched.json();
  return localHost({
    Authorization: "Bearer " + token,
    "x-kubecmdr-csrf": csrf,
  }, layout);
}

async function localHost(headers: Record<string, string>, values: LayoutValues = {}): Promise<Host> {
  const session = new AbortController();
  let popup: Window | null = null;
  let timer: ReturnType<typeof setTimeout>;
  const host = await webHost({
    headers,
    signal: session.signal,
    expired() {
      clearTimeout(timer);
      session.abort();
      popup?.close();
      void fetch("/api/v1/call", {
        ...sameOriginPost,
        keepalive: true,
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "logout" }),
      }).catch(() => {});
    },
  });
  // Recheck even idle tabs with no active watch. Forget cancels the actual
  // connection in the engine immediately, before this UI cleanup.
  let accounts: string[] = [];
  let active: string | null | undefined;
  async function check() {
    try {
      timer = setTimeout(() => session.abort(), 15000);
      const reply = await host.call({ type: "sources" });
      if (reply.type !== "sources") throw new Error();
      const missing = (id: string) => !reply.accounts.some((a) => a.id === id);
      if (
        active !== undefined
          ? active && missing(active)
          : accounts.some(missing)
      )
        session.abort();
    } catch {
      session.abort();
    }
    clearTimeout(timer);
    if (!session.signal.aborted) timer = setTimeout(check, 5000);
  }
  timer = setTimeout(check, 5000);
  window.addEventListener("pagehide", () => session.abort(), {
    once: true,
    signal: session.signal,
  });
  // Serialize changes so rapid keyboard adjustments cannot arrive out of order.
  let pending = Promise.resolve();
  return {
    ...host,
    layout: {
      values,
      save(change) {
        Object.assign(values, change);
        pending = pending.then(async () => {
          const response = await fetch("/api/v1/layout", {
            ...sameOriginPost,
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify(change),
            keepalive: true,
          });
          if (response.status === 401) session.abort();
          if (!response.ok) throw new Error();
        }).catch(() => {
          console.warn("Could not save local layout. Changes are kept in this tab.");
        });
      },
    },
    session: { signal: session.signal, mode: "localWeb" },
    async call(command) {
      if (command.type === "signInStart") {
        // Reserve the new tab while the click's user activation is still live.
        popup = window.open("about:blank", "_blank");
        if (!popup)
          throw new Error("Allow pop-ups for Google Sign-In and try again.");
        popup.opener = null;
      }
      if (command.type === "signInCancel") {
        popup?.close();
        popup = null;
      }
      try {
        const reply = await host.call(command);
        if (reply.type === "sources")
          accounts = reply.accounts.map((a) => a.id);
        if (reply.type === "connected" && command.type === "connect")
          active =
            command.selection.type === "google"
              ? command.selection.account
              : null;
        if (reply.type === "disconnected") active = undefined;
        if (reply.type === "forgotten" && command.type === "forget")
          accounts = accounts.filter((id) => id !== command.account);
        if (reply.type === "signInStatus" && reply.account) popup = null;
        return reply;
      } catch (e) {
        if (command.type === "signInStart") {
          popup?.close();
          popup = null;
        }
        throw e;
      }
    },
    async openSignIn(attempt) {
      if (
        !popup ||
        popup.closed ||
        new URL(attempt.url).origin !== "https://accounts.google.com"
      )
        throw new Error("Could not open Google Sign-In.");
      popup.location.replace(attempt.url);
    },
  };
}

const sameOriginPost = {
  method: "POST",
  credentials: "same-origin",
  cache: "no-store",
  mode: "same-origin",
  redirect: "error",
} as const;

// Before the full-page redirect there is no engine owner or usable session.
async function signedOutHost(): Promise<Host> {
  let pending: string | undefined;
  return {
    evaluate: await loadModel(),
    subscribe() {
      throw new Error("Sign in first.");
    },
    async call(command) {
      switch (command.type) {
        case "capabilities":
          return {
            type: "capabilities",
            mode: "hosted",
            providers: ["google"],
            yamlEdits: false,
          };
        case "sources":
          return { type: "sources", accounts: [], sources: [] };
        case "signInStart": {
          const response = await fetch("/oauth/start", sameOriginPost);
          if (!response.ok)
            throw new Error(
              "Could not start Google Sign-In. Reload this page.",
            );
          const { url } = await response.json();
          if (new URL(url).origin !== "https://accounts.google.com")
            throw new Error("Invalid sign-in URL.");
          pending = url;
          return { type: "signInStart", attempt: { id: "redirect", url } };
        }
        case "signInCancel":
          pending = undefined;
          return { type: "signInCancelled" };
        default:
          throw new Error("Sign in first.");
      }
    },
    async openSignIn(attempt) {
      if (!pending || pending !== attempt.url)
        throw new Error("Sign-in expired.");
      location.assign(pending);
      pending = undefined;
    },
  };
}

async function hostedHost(): Promise<Host> {
  const response = await fetch("/api/v1/session", sameOriginPost);
  if (response.status === 401) return signedOutHost();
  if (!response.ok) throw new Error("Could not open hosted session.");
  const { tab, csrf, remaining } = await response.json();
  const headers = { "x-kubecmdr-tab": tab, "x-kubecmdr-csrf": csrf };
  const session = new AbortController();
  const deadline = setTimeout(() => session.abort(), remaining * 1000);
  let timer: ReturnType<typeof setTimeout>;
  const host = await webHost({
    headers,
    signal: session.signal,
    expired() {
      session.abort();
      clearTimeout(timer);
      clearTimeout(deadline);
      void fetch("/api/v1/close", {
        ...sameOriginPost,
        headers,
        keepalive: true,
      }).catch(() => {});
    },
  });
  async function check() {
    try {
      await Promise.race([
        host.call({ type: "capabilities" }),
        new Promise((_, reject) => {
          timer = setTimeout(reject, 15000);
        }),
      ]);
    } catch {
      session.abort();
    }
    clearTimeout(timer);
    if (!session.signal.aborted) timer = setTimeout(check, 5000);
  }
  timer = setTimeout(check, 5000);
  window.addEventListener("pagehide", () => session.abort(), {
    once: true,
    signal: session.signal,
  });
  return { ...host, session: { signal: session.signal, mode: "hosted" } };
}
