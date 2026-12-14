import type {
  Cleanup,
  Command,
  Frame,
  Host,
  Reply,
  Subscription,
  VolumeInfo,
  VolumeLauncher,
} from "./host";
import { displayInfo } from "./volumeInfo";

const lost = () =>
  new Error("Volume window disconnected. Open Browse Files again.");
const hello = "volume-ready";

// MessagePort close events aren't available on all supported browsers.
function monitor(port: MessagePort, peer: Window, life: AbortController) {
  let last = Date.now();
  const timer = setInterval(() => {
    if (peer.closed || Date.now() - last > 20000) life.abort();
    else port.postMessage({ ping: true });
  }, 5000);
  port.addEventListener("message", () => {
    last = Date.now();
  });
  const stop = () => life.abort();
  port.onmessageerror = stop;
  port.addEventListener("close", stop);
  window.addEventListener("pagehide", stop, { signal: life.signal });
  life.signal.addEventListener("abort", () => {
    clearInterval(timer);
    port.postMessage({ close: true });
    port.close();
  });
}

type Request = {
  id: number;
  command?: Command;
  subscription?: Subscription;
  cancel?: boolean;
  close?: boolean;
  ready?: string;
  ping?: boolean;
};
type Response = {
  id: number;
  reply?: Reply;
  frame?: Frame;
  error?: unknown;
  done?: boolean;
  close?: boolean;
  ticket?: string;
  info?: VolumeInfo;
};

export async function openWebVolume(
  host: Host,
  connection: AbortSignal,
): Promise<VolumeLauncher> {
  if (connection.aborted) throw lost();
  const child = window.open("/?volume", "_blank");
  if (!child) throw new Error("Allow pop-ups to browse this volume.");
  const life = new AbortController();
  const closed = life.signal;
  const { port1: port, port2 } = new MessageChannel();
  const streams = new Map<number, AbortController>();
  let ticket: string | undefined;
  let handle: string | undefined;
  let acknowledging = false;
  let delivered = false;
  let claimed: Promise<Reply> | undefined;
  let ending: Promise<Reply> | undefined;
  let finish!: (value?: Cleanup) => void;
  const cleanup = new Promise<Cleanup | undefined>((resolve) => {
    finish = resolve;
  });
  function end() {
    if (!handle) throw lost();
    return (ending ??= host
      .call({ type: "endVolume", handle })
      .then((reply) => {
        if (reply.type === "volumeEnded") finish(reply.cleanup);
        return reply;
      }));
  }
  async function call(command: Command) {
    if (command.type === "claimVolume" && ticket && command.ticket === ticket) {
      ticket = undefined;
      try {
        claimed = host.call(command);
        const reply = await claimed;
        if (reply.type !== "volumeClaimed") throw lost();
        handle = reply.handle;
        return reply;
      } finally {
        // Leave the child open to explain the failure, but release its claim key.
        if (!handle) finish();
      }
    }
    if (!handle || !("handle" in command) || command.handle !== handle)
      throw lost();
    if (command.type === "endVolume") return end();
    if (command.type === "extendVolume" && !ending) return host.call(command);
    throw lost();
  }
  async function dispatch({
    id,
    command,
    subscription,
    cancel,
    close,
    ping,
  }: Request) {
    if (closed.aborted) return;
    if (ping) {
      // Only a ping received on this child's private port proves liveness.
      if (!handle || ending || acknowledging) return;
      acknowledging = true;
      try {
        await host.call({ type: "ackVolume", handle });
      } catch {
        // A ping can race status attachment. The engine enforces expiry.
      } finally {
        acknowledging = false;
      }
      return;
    }
    if (close) return life.abort();
    if (!Number.isSafeInteger(id)) return;
    const send = (packet: Partial<Response>) => {
      if (!closed.aborted) port.postMessage({ ...packet, id });
    };
    try {
      if (cancel) return streams.get(id)?.abort();
      if (command) return send({ reply: await call(command) });
      if (
        !handle ||
        ending ||
        streams.has(id) ||
        !subscription ||
        (subscription.type !== "volumeStatus" &&
          subscription.type !== "volumeRead") ||
        subscription.handle !== handle
      )
        throw lost();
      const controller = new AbortController();
      streams.set(id, controller);
      try {
        for await (const frame of host.subscribe(
          subscription,
          controller.signal,
        )) {
          if (controller.signal.aborted) return;
          if (
            frame.payload.type === "volumeStatus" &&
            frame.payload.status.cleanup
          )
            finish(frame.payload.status.cleanup);
          send({ frame });
        }
        send({ done: true });
      } finally {
        streams.delete(id);
      }
    } catch (error) {
      send({ error });
    }
  }

  const stop = () => life.abort();
  connection.addEventListener("abort", stop, { signal: closed });
  monitor(port, child, life);
  closed.addEventListener("abort", async () => {
    port2.close();
    for (const stream of streams.values()) stream.abort();
    try {
      await claimed;
      if (handle) await end();
    } catch {
      /* The engine also cancels on status loss and owner expiry. */
    } finally {
      finish();
    }
  });
  await new Promise<void>((resolve, reject) => {
    const nonce = crypto.randomUUID();
    const timeout = setTimeout(stop, 15000);
    closed.addEventListener("abort", () => {
      clearTimeout(timeout);
      reject(lost());
    });
    function ready(event: MessageEvent) {
      if (
        event.origin !== location.origin ||
        event.source !== child ||
        event.data !== hello
      )
        return;
      window.removeEventListener("message", ready);
      port.onmessage = ({ data }) => {
        if (data?.ready !== nonce) return;
        clearTimeout(timeout);
        port.onmessage = ({ data }) => {
          if (data) void dispatch(data);
        };
        resolve();
      };
      child!.postMessage({ nonce }, location.origin, [port2]);
    }
    window.addEventListener("message", ready, { signal: closed });
  }).catch((error) => {
    child.close();
    throw error;
  });
  return {
    closed,
    cleanup,
    async deliver(value, info) {
      if (closed.aborted || child.closed || delivered || !value) throw lost();
      delivered = true;
      ticket = value;
      port.postMessage({ ticket, info: displayInfo(info) });
    },
    close() {
      stop();
      child.close();
    },
    focus() {
      child.focus();
    },
  };
}

export async function receiveVolume(): Promise<{ host: Host; ticket: string }> {
  const parent: Window | null = window.opener;
  if (!parent || parent.closed || location.hash) throw lost();
  const life = new AbortController();
  const signal = life.signal;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => life.abort(), 45000);
    const pending = new Map<number, (packet: Response) => void>();
    let sequence = 0;
    signal.addEventListener("abort", () => {
      clearTimeout(timeout);
      for (const receive of pending.values()) receive({ id: 0, error: lost() });
      pending.clear();
      reject(lost());
    });
    function accept(event: MessageEvent) {
      if (
        event.source !== parent ||
        event.origin !== location.origin ||
        !event.data?.nonce ||
        event.ports.length !== 1
      )
        return;
      window.removeEventListener("message", accept);
      const port = event.ports[0];
      window.opener = null;
      monitor(port, parent!, life);
      const host: Host = {
        volumeClosed: signal,
        async evaluate() {
          throw lost();
        },
        async call(command) {
          if (signal.aborted) throw lost();
          const id = ++sequence;
          return new Promise<Reply>((resolve, reject) => {
            pending.set(id, (packet) => {
              pending.delete(id);
              if (packet.reply) resolve(packet.reply);
              else reject(packet.error ?? lost());
            });
            port.postMessage({ id, command });
          });
        },
        async *subscribe(subscription, abort) {
          if (signal.aborted || abort.aborted) return;
          const id = ++sequence;
          const queue: Response[] = [];
          let wake: (() => void) | undefined;
          const stop = () => wake?.();
          pending.set(id, (packet) => {
            queue.push(packet);
            stop();
          });
          abort.addEventListener("abort", stop);
          try {
            port.postMessage({ id, subscription });
            while (!abort.aborted) {
              if (!queue.length)
                await new Promise<void>((resolve) => {
                  wake = resolve;
                });
              if (abort.aborted) return;
              if (signal.aborted) throw lost();
              const packet = queue.shift()!;
              if (packet.done) return;
              if (!packet.frame) throw packet.error ?? lost();
              yield packet.frame;
            }
          } finally {
            pending.delete(id);
            abort.removeEventListener("abort", stop);
            port.postMessage({ id, cancel: true });
          }
        },
      };
      port.onmessage = ({ data }: MessageEvent<Response>) => {
        if (data.close) life.abort();
        else if (data.ticket) {
          clearTimeout(timeout);
          host.volumeInfo = data.info;
          resolve({ host, ticket: data.ticket });
        } else pending.get(data.id)?.(data);
      };
      port.postMessage({ ready: event.data.nonce });
    }
    window.addEventListener("message", accept, { signal });
    parent.postMessage(hello, location.origin);
  });
}
