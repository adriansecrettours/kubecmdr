import type { Host, Command, Subscription } from "./host";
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
    path: "call" | "subscribe",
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
  return {
    evaluate: await loadModel(),
    async call(command) {
      const reply = await (await post("call", command)).json();
      if (reply.type === "loggedOut") expire();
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
}

export const createHost = () => webHost();
