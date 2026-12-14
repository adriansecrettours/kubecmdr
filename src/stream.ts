import type { Frame, Subscription } from "./host";

export class Interrupted extends Error {
  constructor() {
    super("Stream interrupted. Refresh to resync.");
  }
}

class Oversized extends Error {
  constructor() {
    super(
      "Resource data too large. Select a narrower namespace or a different resource.",
    );
  }
}

type Packet =
  | { heartbeat: true }
  | Frame
  | { error: unknown }
  | { resync: true }
  | { expired: true };

// Read on demand. Only the server queues complete frames.
export async function* decode(
  body: ReadableStream<Uint8Array>,
  timeout = 60000,
  maxLength = 64 * 1024 * 1024,
  signal?: AbortSignal,
): AsyncGenerator<Packet> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    while (!signal?.aborted) {
      const timer = setTimeout(cancel, timeout);
      const { done, value } = await reader
        .read()
        .finally(() => clearTimeout(timer));
      if (done) {
        decoder.decode();
        if (pending) throw new Interrupted();
        return;
      }
      const offset = pending.length;
      pending += decoder.decode(value, { stream: true });
      let start = 0;
      for (
        let i = pending.indexOf("\n", offset);
        i >= 0;
        i = pending.indexOf("\n", start)
      ) {
        if (i - start > maxLength) throw new Oversized();
        yield JSON.parse(pending.slice(start, i));
        start = i + 1;
      }
      pending = pending.slice(start);
      if (pending.length > maxLength) throw new Oversized();
    }
  } catch (error) {
    if (error instanceof Oversized) throw error;
    throw new Interrupted();
  } finally {
    signal?.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

async function* readFrames(
  signal: AbortSignal,
  open: () => Promise<ReadableStream<Uint8Array>>,
  expire?: () => void,
): AsyncGenerator<Frame> {
  if (signal.aborted) return;
  try {
    for await (const packet of decode(
      await open(),
      undefined,
      undefined,
      signal,
    )) {
      if (signal.aborted) return;
      if (!packet || typeof packet !== "object" || "resync" in packet)
        throw new Interrupted();
      if ("heartbeat" in packet) continue;
      if ("expired" in packet) {
        expire?.();
        throw new Error("Session expired.");
      }
      if ("error" in packet) throw packet.error;
      yield packet;
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

export async function* subscribe(
  request: Subscription,
  signal: AbortSignal,
  open: () => Promise<ReadableStream<Uint8Array>>,
  delay = 250,
  expire?: () => void,
): AsyncGenerator<Frame> {
  if (request.type === "podShell") {
    // ShellSession validates the original frames for both web and desktop.
    for await (const frame of readFrames(signal, open, expire)) {
      if (signal.aborted) return;
      yield frame;
      if (frame.payload?.type === "end") return;
    }
    return;
  }
  // Volume subscriptions carry a private handle. The engine stamps the
  // generation from the inspection that issued it.
  let generation =
    "handle" in request
      ? undefined
      : ("object" in request ? request.object.view : request.view).generation;
  const resources = request.type === "view" || request.type === "namespaces";
  const snapshot =
    request.type === "clusterHistory" || request.type === "podHistory"
      ? "metricHistory"
      : request.type === "clusterInfo" ||
          request.type === "flux" ||
          request.type === "fluxGraph" ||
          request.type === "routes" ||
          request.type === "workloads" ||
          request.type === "podUsage" ||
          request.type === "podMetrics" ||
          request.type === "volumeRead" ||
          request.type === "podFiles"
        ? request.type
        : undefined;
  let delivered = 0;
  let retries = 0;
  while (!signal.aborted) {
    let expected = 1;
    let subscription = "";
    try {
      for await (const packet of readFrames(signal, open, expire)) {
        if (signal.aborted) return;
        const { payload } = packet;
        generation ??= packet.generation;
        if (
          !Number.isSafeInteger(packet.generation) ||
          packet.generation !== generation ||
          packet.sequence !== expected ||
          !packet.subscription ||
          (expected > 1 && packet.subscription !== subscription) ||
          !payload
        )
          throw new Interrupted();
        if (
          resources &&
          expected === 1 &&
          (payload.type !== "change" || payload.change?.type !== "snapshot")
        )
          throw new Interrupted();
        if (
          request.type === "volumeStatus" &&
          payload.type !== "volumeStatus" &&
          payload.type !== "end"
        )
          throw new Interrupted();
        if (snapshot && payload.type !== (expected === 1 ? snapshot : "end"))
          throw new Interrupted();
        if (
          payload.type === "change" &&
          payload.change?.generation !== generation
        )
          throw new Interrupted();
        subscription = packet.subscription;
        expected++;
        yield { ...packet, sequence: ++delivered };
        if (payload.type === "end") return;
      }
      throw new Interrupted();
    } catch (e) {
      if (signal.aborted) return;
      if (!(e instanceof Interrupted) || !resources || retries >= 5) throw e;
      yield {
        generation: request.view.generation,
        subscription,
        sequence: ++delivered,
        payload: { type: "status", message: "Data stale. Reconnecting…" },
      };
      await pause(delay * 2 ** retries++ * (0.5 + Math.random() / 2), signal);
    }
  }
}
