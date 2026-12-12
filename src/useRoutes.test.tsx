import { it, expect } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { fixtureHost, routesFrame } from "./fixtureHost.test-support";
import { useRoutes } from "./useRoutes";
it("routes ignores late frames", async () => {
  const host = fixtureHost();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const signals: AbortSignal[] = [];
  host.subscribe.mockImplementation(async function* (req, signal) {
    if (req.type !== "routes") throw Error();
    signals.push(signal);
    const generation = req.view.generation;
    if (req.view.connection === "old") await gate;
    yield { ...routesFrame, generation };
    yield {
      ...routesFrame,
      generation,
      sequence: 2,
      payload: { type: "end" as const },
    };
  });
  const { result, rerender, unmount } = renderHook(
    ({ id, ns }) => useRoutes(host, id, [ns]),
    { initialProps: { id: "old", ns: "a" } },
  );
  rerender({ id: "demo", ns: "a" });
  expect(signals[0].aborted).toBe(true);
  await waitFor(() =>
    expect(result.current.snapshot).toEqual(routesFrame.payload.snapshot),
  );
  rerender({ id: "demo", ns: "shop" });
  act(() => result.current.refresh());
  release();
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.generation).toBe(4);
  expect(result.current.snapshot).toEqual(routesFrame.payload.snapshot);
  unmount();
  expect(signals.every((s) => s.aborted)).toBe(true);
});
