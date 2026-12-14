import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { fixtureHost } from "./fixtureHost.test-support";
import type { Frame, PodUsageSample, Row } from "./host";
import { usageFor, usePodUsage } from "./usePodUsage";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const view = {
  connection: "local",
  generation: 1,
  resource: "pods",
  namespace: null,
};
const now = Date.now();
const sample: PodUsageSample = {
  namespace: "dev",
  name: "api",
  uid: null,
  timestamp: new Date(now).toISOString(),
  containers: [{ name: "api", cpu: 0, memory: 0 }],
};
const row: Row = {
  namespace: "dev",
  name: "api",
  uid: "new",
  createdAt: new Date(now - 3000).toISOString(),
  ready: "1/1",
  status: "Running",
  restarts: 0,
  ageSeconds: 3,
  pod: {
    controlledBy: null,
    ports: [],
    portEntries: [],
    containers: [
      {
        name: "api",
        role: "app",
        state: "ready",
        running: true,
        restarts: 0,
        reason: null,
      },
    ],
  },
};
it("rejects replaced, stale, and incomplete samples while preserving zeros", () => {
  expect(usageFor(row, sample, now)).toEqual({ cpu: 0, memory: 0 });
  expect(usageFor(row, { ...sample, uid: "old" }, now).cpu).toBeNull();
  expect(
    usageFor(
      row,
      { ...sample, timestamp: new Date(now - 5000).toISOString() },
      now,
    ).cpu,
  ).toBeNull();
  expect(usageFor(row, sample, now + 120001).cpu).toBeNull();
  expect(usageFor(row, sample, now - 60001).cpu).toBeNull();
  const pod = row.pod!;
  const sidecar = {
    ...pod.containers[0],
    name: "sidecar",
    role: "init" as const,
  };
  const multi = {
    ...row,
    pod: { ...pod, containers: [...pod.containers, sidecar] },
  };
  expect(usageFor(multi, sample, now).memory).toBeNull();
  expect(
    usageFor(
      multi,
      {
        ...sample,
        containers: [
          ...sample.containers,
          { name: "sidecar", cpu: 0.125, memory: 0.5 },
        ],
      },
      now,
    ),
  ).toEqual({ cpu: 125, memory: 512 });
  sidecar.running = false;
  expect(usageFor(multi, sample, now).memory).toBe(0);
});
it("polls scopes independently, skips overlap and drops obsolete subscriptions", async () => {
  vi.useFakeTimers();
  const host = fixtureHost();
  const scopes: (string | null)[] = [];
  host.subscribe.mockImplementation(
    async function* (req, signal): AsyncGenerator<Frame> {
      if (req.type !== "podUsage") throw Error();
      const ns = req.view.namespace;
      scopes.push(ns);
      if (ns === "qa") throw Error("forbidden");
      if (ns === "slow")
        await new Promise((resolve) =>
          signal.addEventListener("abort", resolve),
        );
      yield {
        generation: req.view.generation,
        sequence: 1,
        subscription: "s",
        payload: { type: "podUsage", samples: [sample] },
      };
    },
  );
  const { result, rerender, unmount } = renderHook(
    (ns: string[]) => usePodUsage(host, view, ns),
    { initialProps: ["dev", "qa", "slow"] },
  );
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(scopes).toEqual(["dev", "qa", "slow", "dev", "qa"]);
  expect(result.current.has("dev/api")).toBe(true);
  expect(result.current.has("qa/api")).toBe(false);
  rerender(["qa"]);
  expect(result.current.size).toBe(0);
  expect(host.subscribe.mock.calls[2][1].aborted).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(result.current.size).toBe(0);
  rerender([]);
  expect(scopes.at(-1)).toBeNull();
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("requires a strictly newer sample when a replacement has no metrics UID", () => {
  const replacement = { ...row, createdAt: sample.timestamp };
  expect(usageFor(replacement, sample, now).cpu).toBeNull();
  expect(usageFor(replacement, { ...sample, uid: row.uid }, now).cpu).toBe(0);
});
