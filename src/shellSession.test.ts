import { expect, it, vi } from "vitest";
import type { Frame, Host, ObjectRef, Subscription } from "./host";
import { startShell } from "./shellSession";

const object: ObjectRef = {
  view: {
    connection: "cluster",
    resource: "pods",
    namespace: "dev",
    generation: 7,
  },
  name: "api",
  namespace: "dev",
  uid: "old-uid",
};

const frame = (sequence: number, payload: Frame["payload"]): Frame => ({
  generation: 7,
  subscription: "shell",
  sequence,
  payload,
});
const ready = frame(1, { type: "shellReady" });
const ack = { type: "shellAck" } as const;

it.each([
  { name: "EOF", frames: [ready] },
  { name: "opening generation", frames: [{ ...ready, generation: 8 }] },
  {
    name: "sequence gap",
    frames: [ready, frame(3, { type: "shellOutput", data: "YQ==" })],
  },
  {
    name: "generation change",
    frames: [
      ready,
      { ...frame(2, { type: "shellOutput", data: "YQ==" }), generation: 8 },
    ],
  },
  {
    name: "subscription change",
    frames: [
      ready,
      {
        ...frame(2, { type: "shellOutput", data: "YQ==" }),
        subscription: "other",
      },
    ],
  },
  {
    name: "missing end",
    frames: [ready, frame(2, { type: "shellExit", code: 0 })],
  },
  {
    name: "output before ready",
    frames: [frame(1, { type: "shellOutput", data: "YQ==" })],
  },
  { name: "end before exit", frames: [ready, frame(2, { type: "end" })] },
  {
    name: "output after exit",
    frames: [
      ready,
      frame(2, { type: "shellExit", code: 0 }),
      frame(3, { type: "shellOutput", data: "YQ==" }),
    ],
  },
])("shell_never_reopens after $name", async ({ frames }) => {
  const open = vi.fn(async function* () {
    yield* frames;
  });
  const host = {
    subscribe: open,
    call: vi.fn(async () => ack),
  } as unknown as Host;
  const session = startShell(host, object, "main");
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(
    { type: "podShell", object, container: "main" },
    expect.any(AbortSignal),
  );
  const received = [];
  for await (const event of session.events) received.push(event);
  expect(session.signal.aborted).toBe(true);
  expect(received.at(-1)).toEqual({
    type: "error",
    message: "Container shell disconnected.",
  });
  expect(
    received.every((event) => event.type === "ready" || event.type === "error"),
  ).toBe(true);
  expect(open).toHaveBeenCalledTimes(1);
});

it("shell_order_and_cancel keeps writes ordered while coalescing resize", async () => {
  const sentBytes: number[] = [];
  let maxConcurrentInput = 0;
  let concurrent = 0;
  let lastSize: [number, number] | undefined;
  let finishInput = () => {};
  const unsubscribe = vi.fn();
  const call = vi.fn<Host["call"]>(async (command) => {
    if (command.type === "shellInput") {
      maxConcurrentInput = Math.max(maxConcurrentInput, ++concurrent);
      sentBytes.push(
        ...Array.from(atob(command.data), (byte) => byte.charCodeAt(0)),
      );
      await new Promise<void>((resolve) => {
        finishInput = resolve;
      });
      concurrent--;
    }
    if (command.type === "shellResize") lastSize = [command.cols, command.rows];
    return ack;
  });
  const open = vi.fn(async function* (_request, signal: AbortSignal) {
    try {
      yield ready;
      if (!signal.aborted)
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
    } finally {
      unsubscribe();
    }
  });
  const host = { call, subscribe: open } as unknown as Host;
  const session = startShell(host, object, "main");
  const events = session.events[Symbol.asyncIterator]();
  const paste = Uint8Array.from({ length: 16387 }, (_, index) => index % 256);
  const pastedBytes = Array.from(paste);
  session.resize(0, 0);
  session.resize(80, 24);
  session.resize(107, 30);
  expect((await events.next()).value).toEqual({ type: "ready" });
  expect(lastSize).toEqual([107, 30]);
  const pending = events.next();
  session.input(paste);
  paste.fill(0);
  session.resize(109, 31);
  session.resize(112, 33);
  expect(sentBytes).toHaveLength(16384);
  expect(lastSize).toEqual([107, 30]);
  finishInput();
  await vi.waitFor(() => expect(sentBytes).toEqual(pastedBytes));
  finishInput();
  await vi.waitFor(() => expect(lastSize).toEqual([112, 33]));
  expect(maxConcurrentInput).toBe(1);
  const late = Uint8Array.of(99);
  session.input(late);
  await vi.waitFor(() =>
    expect(sentBytes).toHaveLength(pastedBytes.length + 1),
  );
  session.input(late);
  session.close();
  session.close();
  finishInput();
  expect((await pending).done).toBe(true);
  await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));
  expect(sentBytes).toHaveLength(pastedBytes.length + 1);
  expect(call.mock.calls.filter(([cmd]) => cmd.type === "shellClose")).toEqual([
    [{ type: "shellClose", connection: "cluster", shell: "shell" }],
  ]);
  expect(open).toHaveBeenCalledTimes(1);
});

it("reports overflow while retaining the accepted bytes and session", async () => {
  const call = vi.fn<Host["call"]>(async () => ack);
  const host = {
    call,
    async *subscribe() {
      yield ready;
    },
  } as unknown as Host;
  const session = startShell(host, object, "main");
  const events = session.events[Symbol.asyncIterator]();
  session.input(new Uint8Array(512 * 1024 + 1));
  expect((await events.next()).value).toMatchObject({
    type: "error",
    recoverable: true,
  });
  expect((await events.next()).value).toEqual({ type: "ready" });
  session.input(Uint8Array.of(13));
  expect(call).toHaveBeenCalledWith({
    type: "shellInput",
    connection: "cluster",
    shell: "shell",
    data: "DQ==",
  });
  session.close();
});

it("preserves output bytes and reports orderly exit", async () => {
  const call = vi.fn<Host["call"]>(async () => ack);
  const host = {
    call,
    async *subscribe() {
      yield ready;
      yield frame(2, { type: "shellOutput", data: "ww==" });
      yield frame(3, { type: "shellOutput", data: "qRuB" });
      yield frame(4, { type: "shellExit", code: null });
      yield frame(5, { type: "end" });
    },
  } as unknown as Host;
  const session = startShell(host, object, "main");
  const received = [];
  for await (const event of session.events) {
    received.push(event);
    if (event.type === "exit") {
      expect(session.signal.aborted).toBe(true);
      session.resize(112, 33);
      session.input(Uint8Array.of(13));
    }
  }
  expect(received).toEqual([
    { type: "ready" },
    { type: "output", data: Uint8Array.of(0xc3) },
    { type: "output", data: Uint8Array.of(0xa9, 0x1b, 0x81) },
    { type: "exit", code: null },
  ]);
  expect(call).not.toHaveBeenCalled();
});

it("shows allowlisted error copy without rendering transport messages", async () => {
  const host = {
    async *subscribe() {
      throw { code: "forbidden", message: "raw upstream response" };
    },
  } as unknown as Host;
  const session = startShell(host, object, "main");
  const received = [];
  for await (const event of session.events) received.push(event);
  expect(received).toEqual([
    { type: "error", message: "Kubernetes access denied." },
  ]);
});

it("reports overflow during a quiet stream and counts input awaiting acknowledgement", async () => {
  let acknowledge!: (reply: typeof ack) => void;
  const ackInput = new Promise<typeof ack>((resolve) => {
    acknowledge = resolve;
  });
  const call = vi.fn<Host["call"]>((command) =>
    command.type === "shellInput" ? ackInput : Promise.resolve(ack),
  );
  const host = {
    call,
    async *subscribe(_request: Subscription, signal: AbortSignal) {
      yield ready;
      if (!signal.aborted)
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
    },
  } as unknown as Host;
  const session = startShell(host, object, "main");
  const events = session.events[Symbol.asyncIterator]();
  expect((await events.next()).value).toEqual({ type: "ready" });
  const next = events.next();
  session.input(new Uint8Array(512 * 1024));
  session.input(Uint8Array.of(13));
  expect((await next).value).toMatchObject({
    type: "error",
    recoverable: true,
  });
  expect(
    call.mock.calls.filter(([cmd]) => cmd.type === "shellInput"),
  ).toHaveLength(1);
  session.close();
  acknowledge(ack);
});

it("retains final output when the server closes controls ahead of the exit frame", async () => {
  const call = vi.fn<Host["call"]>(async () => {
    throw { code: "shellUnavailable" };
  });
  const host = {
    call,
    async *subscribe() {
      yield ready;
      yield frame(2, { type: "shellOutput", data: "YQ==" });
      yield frame(3, { type: "shellExit", code: 0 });
      yield frame(4, { type: "end" });
    },
  } as unknown as Host;
  const session = startShell(host, object, "main");
  const events = session.events[Symbol.asyncIterator]();
  expect((await events.next()).value).toEqual({ type: "ready" });
  session.input(Uint8Array.of(13));
  expect((await events.next()).value).toEqual({
    type: "output",
    data: Uint8Array.of(97),
  });
  expect((await events.next()).value).toEqual({ type: "exit", code: 0 });
  expect((await events.next()).done).toBe(true);
  expect(call).toHaveBeenCalledTimes(1);
});
