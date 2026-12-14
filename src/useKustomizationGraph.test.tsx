import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  fixtureHost,
  graphRequest,
  graphSnapshot,
} from "./fixtureHost.test-support";
import type { Frame, ObjectRef, Subscription } from "./host";
import { useKustomizationGraph } from "./useKustomizationGraph";

const root = graphRequest.object;
const graph = { type: "fluxGraph", snapshot: graphSnapshot } as const;
const end = { type: "end" } as const;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup() {
  vi.useFakeTimers();
  const host = fixtureHost();
  const requests: {
    object: ObjectRef;
    signal: AbortSignal;
    reply(...data: Frame["payload"][]): void;
    fail(error: unknown): void;
  }[] = [];
  host.subscribe.mockImplementation(async function* (
    request: Subscription,
    signal: AbortSignal,
  ): AsyncGenerator<Frame> {
    if (request.type !== "fluxGraph") throw Error();
    const { object } = request;
    // Allow delayed responses even after cancellation.
    const frames = await new Promise<Frame["payload"][]>((resolve, fail) => {
      requests.push({
        object,
        signal,
        reply: (...data) => resolve(data),
        fail,
      });
    });
    let sequence = 0;
    for (const payload of frames)
      yield {
        subscription: "s",
        sequence: ++sequence,
        generation: object.view.generation,
        payload,
      };
  });
  const hook = renderHook(
    (props) => useKustomizationGraph(props.host, props.root),
    { initialProps: { host, root } },
  );
  return { ...hook, host, requests };
}

const tick = () => act(async () => vi.advanceTimersByTimeAsync(30000));

it("refresh_and_replacement never resurrects a removed root from a late timer read", async () => {
  const { requests, result } = setup();
  expect(requests).toHaveLength(1);
  await act(async () => requests[0].reply(graph, end));
  expect(result.current.snapshot).toEqual(graphSnapshot);
  await tick();
  expect(requests).toHaveLength(2);
  act(() => result.current.refresh());
  expect(requests[1].signal.aborted).toBe(true);
  expect(requests[2].object.uid).toBe(root.uid);
  expect(new Set(requests.map((r) => r.object.view.generation)).size).toBe(3);
  expect(result.current.generation).toBe(requests[2].object.view.generation);
  await act(async () =>
    requests[2].fail({ code: "notFound", message: "UID replaced" }),
  );
  await act(async () => requests[1].reply(graph, end));
  expect(result.current.removed).toBe(true);
  expect(result.current.snapshot).toBeUndefined();
  expect(result.current.loading).toBe(false);
  act(() => result.current.refresh());
  await tick();
  expect(requests).toHaveLength(3);
});

it("retries interruptions, displays partial success and retains stale data on failure", async () => {
  const { requests, result } = setup();
  await act(async () => requests[0].reply(graph));
  expect(result.current.error).toMatch(/interrupted/i);
  expect(result.current.snapshot).toBeUndefined();
  act(() => result.current.refresh());
  const partial = {
    ...graphSnapshot,
    issues: [{ parent: null, label: "Pods", reason: "denied" }],
  };
  await act(async () =>
    requests[1].reply({ type: "fluxGraph", snapshot: partial }, end),
  );
  expect(result.current.snapshot).toEqual(partial);
  expect(result.current.error).toBeUndefined();
  await tick();
  await act(async () =>
    requests[2].fail({ code: "network", message: "offline", retryable: true }),
  );
  expect(result.current).toMatchObject({
    snapshot: partial,
    stale: true,
    error: "offline",
  });
  await tick();
  await act(async () => requests[3].reply(graph, end));
  expect(result.current).toMatchObject({
    snapshot: graphSnapshot,
    stale: false,
  });
  expect(result.current.error).toBeUndefined();
});

it("rejects duplicate snapshots and same-name snapshots for another UID", async () => {
  const { requests, result } = setup();
  await act(async () => requests[0].reply(graph, graph, end));
  expect(result.current.snapshot).toBeUndefined();
  expect(result.current.error).toBeTruthy();
  const replacement = {
    ...graphSnapshot.root,
    row: { ...graphSnapshot.root.row, uid: "other" },
  };
  act(() => result.current.refresh());
  await act(async () =>
    requests[1].reply(
      { type: "fluxGraph", snapshot: { ...graphSnapshot, root: replacement } },
      end,
    ),
  );
  expect(result.current.snapshot).toBeUndefined();
  expect(result.current.error).toBeTruthy();
});

it("resets data on connection or UID change and ignores obsolete errors", async () => {
  const { host, requests, result, rerender } = setup();
  await act(async () => requests[0].reply(graph, end));
  rerender({ host, root: { ...root } });
  expect(requests).toHaveLength(1);
  const next = { ...root, view: { ...root.view, connection: "other" } };
  rerender({ host, root: next });
  expect(result.current.snapshot).toBeUndefined();
  expect(requests[1].object.view.connection).toBe("other");
  rerender({ host, root: { ...next, uid: "replacement" } });
  expect(requests[1].signal.aborted).toBe(true);
  await act(async () => requests[1].fail({ code: "notFound" }));
  expect(result.current.removed).toBe(false);
  expect(requests[2].object.uid).toBe("replacement");
});

it("skips busy ticks and cancels pending work on unmount", async () => {
  const { requests, unmount } = setup();
  await tick();
  expect(requests).toHaveLength(1);
  expect(requests[0].signal.aborted).toBe(false);
  unmount();
  expect(requests[0].signal.aborted).toBe(true);
  await tick();
  expect(requests).toHaveLength(1);
});

it("clears previously loaded data when graph access is revoked without marking the root removed", async () => {
  const { requests, result } = setup();
  await act(async () => requests[0].reply(graph, end));
  expect(result.current.snapshot).toEqual(graphSnapshot);
  await tick();
  await act(async () =>
    requests[1].fail({
      code: "forbidden",
      message: "Access denied",
      retryable: false,
    }),
  );
  expect(result.current.snapshot).toBeUndefined();
  expect(result.current).toMatchObject({
    removed: false,
    stale: false,
    error: "Access denied",
  });
  act(() => result.current.refresh());
  await act(async () => requests[2].reply(graph, end));
  expect(result.current.snapshot).toEqual(graphSnapshot);
});
