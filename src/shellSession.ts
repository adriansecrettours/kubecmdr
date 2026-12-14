import type { Command, Frame, Host, ObjectRef } from "./host";
import { request } from "./transport";

export type ShellEvent =
  | { type: "ready" }
  | { type: "output"; data: Uint8Array }
  | { type: "exit"; code: number | null }
  | { type: "error"; message: string; recoverable?: true };

export interface ShellSession {
  readonly signal: AbortSignal;
  events: AsyncIterable<ShellEvent>;
  input(data: Uint8Array): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

const inputChunkSize = 16 * 1024;
const inputLimit = 512 * 1024;
const disconnected = "Container shell disconnected.";

function errorCode(error: unknown): unknown {
  return error && typeof error === "object" && "code" in error
    ? error.code
    : null;
}

function errorMessage(error: unknown): string {
  switch (errorCode(error)) {
    case "unauthorized":
      return "Check cluster credentials or sign in again.";
    case "forbidden":
      return "Kubernetes access denied.";
    case "containerUnavailable":
      return "The selected container is no longer available or running.";
    case "shellUnavailable":
      return "Container shell unavailable.";
    case "shellBusy":
      return "Container shell input is busy.";
    default:
      return disconnected;
  }
}

function validSize(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= 65535;
}

export function startShell(
  host: Host,
  object: ObjectRef,
  container: string,
): ShellSession {
  const { connection, generation } = object.view;
  const abort = new AbortController();
  const inputs: Uint8Array[] = [];
  let pendingBytes = 0;
  let size: { cols: number; rows: number } | undefined;
  let writing = false;
  let shell: string | undefined;
  let closed = false;
  let ended = false;
  let failure: string | undefined;
  let overflow = false;
  let source: AsyncIterator<Frame> | undefined;
  let next: Frame | undefined;
  let wake: (() => void) | undefined;

  function stopWrites() {
    ended = true;
    inputs.length = 0;
    pendingBytes = 0;
    size = undefined;
    overflow = false;
  }

  function close() {
    if (closed) return;
    closed = true;
    stopWrites();
    abort.abort();
    next = undefined;
    wake?.();
    void Promise.resolve()
      .then(() => source?.return?.())
      .catch(() => {});
    if (shell)
      void request(
        host,
        { type: "shellClose", connection, shell },
        "shellAck",
      ).catch(() => {});
    shell = undefined;
  }

  function fail(message: string) {
    if (closed) return;
    failure = message;
    close();
  }

  async function read() {
    try {
      source ??= host
        .subscribe({ type: "podShell", object, container }, abort.signal)
        [Symbol.asyncIterator]();
      const result = await source.next();
      if (closed) return;
      if (result.done || !result.value) {
        fail(disconnected);
        return;
      }
      next = result.value;
      wake?.();
    } catch (error) {
      fail(errorMessage(error));
    }
  }

  async function flush() {
    if (writing || ended || !shell) return;
    writing = true;
    try {
      while (!ended) {
        let command: Command;
        let length = 0;
        if (size) {
          command = { type: "shellResize", connection, shell, ...size };
          size = undefined;
        } else {
          const bytes = inputs.shift();
          if (!bytes) break;
          length = bytes.length;
          command = {
            type: "shellInput",
            connection,
            shell,
            data: btoa(String.fromCharCode(...bytes)),
          };
        }
        await request(host, command, "shellAck");
        if (!ended) pendingBytes -= length;
      }
    } catch (error) {
      if (!ended) {
        // The server drops the control handle before the final frames drain.
        if (errorCode(error) === "shellUnavailable") stopWrites();
        else fail(errorMessage(error));
      }
    } finally {
      writing = false;
    }
  }

  async function* events(): AsyncGenerator<ShellEvent> {
    let sequence = 1;
    let subscription: string | undefined;
    let exit: { code: number | null } | undefined;
    try {
      while (!closed) {
        if (overflow) {
          overflow = false;
          yield {
            type: "error",
            message:
              "Shell input exceeds the 512 KiB pending limit. This input was discarded.",
            recoverable: true,
          };
          continue;
        }
        if (!next) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
          continue;
        }
        const frame = next;
        next = undefined;
        const { payload } = frame;
        if (
          frame.generation !== generation ||
          frame.sequence !== sequence++ ||
          typeof frame.subscription !== "string" ||
          !frame.subscription ||
          (subscription && frame.subscription !== subscription) ||
          !payload
        ) {
          fail(disconnected);
          break;
        }

        if (!subscription && payload.type === "shellReady") {
          subscription = shell = frame.subscription;
          void flush();
          yield { type: "ready" };
        } else if (
          subscription &&
          !exit &&
          payload.type === "shellOutput" &&
          typeof payload.data === "string"
        ) {
          const data = Uint8Array.from(atob(payload.data), (byte) =>
            byte.charCodeAt(0),
          );
          yield { type: "output", data };
        } else if (
          subscription &&
          !exit &&
          payload.type === "shellExit" &&
          (payload.code === null ||
            (Number.isInteger(payload.code) &&
              payload.code >= -2147483648 &&
              payload.code <= 2147483647))
        ) {
          exit = { code: payload.code };
          shell = undefined;
          stopWrites();
        } else if (exit && payload.type === "end") {
          close();
          yield { type: "exit", code: exit.code };
          return;
        } else {
          fail(disconnected);
          break;
        }
        if (!closed) void read();
      }
    } catch {
      fail(disconnected);
    } finally {
      close();
    }
    if (failure) yield { type: "error", message: failure };
  }

  // Start one read immediately. Subsequent reads follow the consumer's demand.
  void read();
  return {
    signal: abort.signal,
    events: events(),
    input(data) {
      if (ended || !data.length) return;
      if (pendingBytes + data.length > inputLimit) {
        overflow = true;
        wake?.();
        return;
      }
      pendingBytes += data.length;
      for (let offset = 0; offset < data.length; offset += inputChunkSize)
        inputs.push(
          new Uint8Array(data.subarray(offset, offset + inputChunkSize)),
        );
      void flush();
    },
    resize(cols, rows) {
      if (ended || !validSize(cols) || !validSize(rows)) return;
      size = { cols, rows };
      void flush();
    },
    close,
  };
}
