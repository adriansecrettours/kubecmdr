import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fixtureHost } from "./fixtureHost.test-support";
import type { Forward, Reply } from "./host";
import { usePortForwards } from "./usePortForwards";

const forward: Forward = {
  id: "one",
  kind: "Pod",
  uid: "old",
  namespace: "dev",
  name: "api",
  remote: 80,
  local: 51001,
  scheme: "http",
  status: "active",
};
const input = {
  type: "startForward",
  local: null,
  remote: 80,
  scheme: "http",
  object: {
    name: "api",
    uid: "old",
    namespace: "dev",
    view: { connection: "c", resource: "p", namespace: null, generation: 1 },
  },
} as const;
const listed = (items: Forward[] = []): Reply => ({
  type: "forwards",
  items,
  failures: [],
});
function pending() {
  let resolve!: (reply: Reply) => void;
  const promise = new Promise<Reply>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const tick = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });

it("ignores_old_list_after_stop", async () => {
  const host = fixtureHost();
  const old = pending();
  host.call
    .mockResolvedValueOnce(listed([forward]))
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(listed());
  const { result } = renderHook(() => usePortForwards(host, "c", true));
  await act(async () => {});
  await tick();
  await act(() => result.current.stop(forward.id));
  expect(result.current.items).toEqual([]);
  expect(host.call).toHaveBeenCalledTimes(3);
  await act(async () => old.resolve(listed([forward])));
  expect(result.current.items).toEqual([]);
  expect(host.call).toHaveBeenCalledTimes(4);
  await expect(result.current.open(forward)).rejects.toThrow();
  expect(host.openForward).not.toHaveBeenCalled();
});

it("discards pending starts and auto-open across a switch and same-name replacement", async () => {
  const host = fixtureHost();
  const start = pending();
  const replacement = { ...forward, id: "two", uid: "new" };
  host.call
    .mockResolvedValueOnce(listed())
    .mockReturnValueOnce(start.promise)
    .mockResolvedValueOnce(listed([replacement]));
  const { result, rerender } = renderHook(
    (c) => usePortForwards(host, c, true),
    { initialProps: "c" },
  );
  const old = result.current;
  const action = old.start(input).then(old.open);
  rerender("other");
  await act(async () => {
    start.resolve({ type: "forwardStarted", forward });
    await expect(action).rejects.toThrow();
  });
  expect(result.current.items).toEqual([replacement]);
  await expect(old.open(forward)).rejects.toThrow();
  await expect(result.current.open(forward)).rejects.toThrow();
  expect(host.openForward).not.toHaveBeenCalled();
});

it("reconciles an ambiguous start and retries failed polls until empty, remembering dismissal by id", async () => {
  const host = fixtureHost();
  const failure = { id: "gone", message: "Target lost" };
  host.call
    .mockResolvedValueOnce(listed())
    .mockRejectedValueOnce(new Error("Interrupted"))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({
      type: "forwards",
      items: [forward],
      failures: [failure],
    })
    .mockResolvedValueOnce({
      type: "forwards",
      items: [],
      failures: [failure, { ...failure, id: "two" }],
    });
  const { result } = renderHook(() => usePortForwards(host, "c", true));
  await act(async () => {
    await expect(result.current.start(input)).rejects.toThrow("Interrupted");
  });
  await tick();
  expect(result.current.items).toEqual([forward]);
  expect(result.current.failures).toEqual([failure]);
  act(() => result.current.dismiss("gone"));
  await tick();
  expect(result.current.failures).toEqual([{ ...failure, id: "two" }]);
  await tick();
  expect(host.call).toHaveBeenCalledTimes(5);
});

it("never calls a disabled host", async () => {
  const host = fixtureHost();
  const { result } = renderHook(() => usePortForwards(host, "c", false));
  await tick();
  await expect(result.current.start(input)).rejects.toThrow();
  await expect(result.current.stop("one")).rejects.toThrow();
  await expect(result.current.open(forward)).rejects.toThrow();
  expect(host.call).not.toHaveBeenCalled();
  expect(host.openForward).not.toHaveBeenCalled();
});

it("rejects TCP and keeps a started web forward if a popup is blocked", async () => {
  const host = fixtureHost();
  host.openForward.mockRejectedValueOnce(new Error("Blocked"));
  const { result } = renderHook(() => usePortForwards(host, "c", true));
  await act(async () => {
    const tcp = await result.current.start({ ...input, scheme: "tcp" });
    await expect(
      result.current.open({ ...tcp, scheme: "http" }),
    ).rejects.toThrow();
    expect(host.openForward).not.toHaveBeenCalled();
    await result.current.stop(tcp.id);
    const web = await result.current.start(input);
    await expect(result.current.open(web)).rejects.toThrow("Blocked");
    expect(host.openForward).toHaveBeenCalledWith("c", web);
  });
  expect(result.current.items).toMatchObject([{ uid: "old", scheme: "http" }]);
});

it("does not auto-open a late start when a newer stop has won", async () => {
  const host = fixtureHost();
  const start = pending();
  host.call.mockResolvedValueOnce(listed()).mockReturnValueOnce(start.promise);
  const { result } = renderHook(() => usePortForwards(host, "c", true));
  await act(async () => {});
  const action = result.current.start(input).then(result.current.open);
  await act(() => result.current.stop(forward.id));
  await act(async () => {
    start.resolve({ type: "forwardStarted", forward });
    await expect(action).rejects.toThrow();
  });
  expect(result.current.items).toEqual([]);
  expect(host.openForward).not.toHaveBeenCalled();
});

it("clears state and ends polling on session expiry", async () => {
  const session = new AbortController();
  const host = {
    ...fixtureHost(),
    session: { signal: session.signal, mode: "localWeb" as const },
  };
  host.call.mockResolvedValueOnce(listed([forward]));
  const { result } = renderHook(() => usePortForwards(host, "c", true));
  await act(async () => {});
  expect(result.current.items).toEqual([forward]);
  act(() => session.abort());
  expect(result.current.items).toEqual([]);
  await tick();
  expect(host.call).toHaveBeenCalledTimes(1);
  await expect(result.current.open(forward)).rejects.toThrow();
});
