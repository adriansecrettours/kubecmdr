import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { fixtureHost } from "./fixtureHost.test-support";
import type { Frame } from "./host";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function start() {
  const host = fixtureHost();
  const original = host.subscribe.getMockImplementation()!;
  const calls: AbortSignal[] = [];
  let code = "";
  const containers = [
    { name: "first", cpu: 0.125, memory: 0.5 },
    { name: "second", cpu: 0.025, memory: 0.25 },
  ];
  let stale = false;
  host.subscribe.mockImplementation(async function* (req, signal): AsyncGenerator<Frame> {
    if (req.type !== "podMetrics") return yield* original(req, signal);
    calls.push(signal);
    if (code) throw { code };
    yield {
      sequence: 1,
      generation: req.object.view.generation,
      subscription: "m",
      payload: {
        type: "podMetrics",
        partial: false,
        timestamp: new Date(Date.now() - (stale ? 180000 : 0)).toISOString(),
        containers,
      },
    };
  });
  const user = userEvent.setup();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  await screen.findByText("first, second");
  return {
    user,
    host,
    calls,
    containers,
    fail: (s: string) => (code = s),
    age: () => (stale = true),
  };
}
const tab = () => screen.getByRole("button", { name: "Metrics" });
const graph = (name: string) => screen.getByRole("slider", { name: name + " history" });

test("Metrics reads only the selected Pod, charts summed container usage and cancels on tab change", async () => {
  const { user, host, calls, containers } = await start();
  expect(calls).toHaveLength(0);
  await user.click(tab());
  expect(await screen.findByText("150 mCPU")).toBeVisible();
  expect(screen.getByText("768 MiB")).toBeVisible();
  expect(
    within(screen.getByRole("table", { name: "Container metrics" })).getByText("first"),
  ).toBeVisible();
  expect(host.subscribe).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "podMetrics",
      object: expect.objectContaining({ uid: "uid", name: "api", namespace: "default" }),
    }),
    expect.any(AbortSignal),
  );
  vi.useFakeTimers();
  fireEvent.click(screen.getByLabelText("Refresh pod metrics"));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  containers[0].cpu = 0;
  await act(async () => vi.advanceTimersByTimeAsync(30000));
  expect(calls).toHaveLength(3);
  expect(graph("CPU usage")).toHaveAttribute("aria-valuetext", expect.stringContaining("25 mCPU"));
  expect(graph("Memory working set")).toHaveAttribute(
    "aria-valuetext",
    expect.stringContaining("768 MiB"),
  );
  fireEvent.click(screen.getByText("Logs"));
  expect(calls.at(-1)?.aborted).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(60000));
  expect(calls).toHaveLength(3);
  expect(screen.queryByRole("slider")).toBeNull();
});
test("handles forbidden, unavailable and stale Pod metrics without drawing false zeros", async () => {
  const { user, fail, age } = await start();
  fail("forbidden");
  await user.click(tab());
  expect(await screen.findByRole("alert")).toHaveTextContent(/access denied.*metrics.k8s.io/i);
  fail("notFound");
  await user.click(screen.getByLabelText("Refresh pod metrics"));
  expect(screen.getByRole("alert")).toHaveTextContent(/unavailable/i);
  fail("");
  age();
  await user.click(screen.getByLabelText("Refresh pod metrics"));
  expect(screen.getByRole("alert")).toHaveTextContent(/older than 2 minutes/i);
  expect(screen.queryByRole("slider")).toBeNull();
});

test("GKE Pod history uses the selected UID, keeps live readings on denial and converts cloud units", async () => {
  const { user, host, fail } = await start();
  const original = host.subscribe.getMockImplementation()!;
  let denial = "forbidden";
  host.subscribe.mockImplementation(async function* (req, signal) {
    if (req.type !== "podHistory") return yield* original(req, signal);
    if (denial) throw { code: denial, retryable: false };
    yield {
      sequence: 1,
      generation: req.object.view.generation,
      subscription: "c",
      payload: {
        type: "metricHistory",
        end: Math.floor(Date.now() / 60000) * 60000,
        partial: false,
        points: [
          {
            timestamp: Math.floor(Date.now() / 60000) * 60000,
            cpu: 0.01,
            memory: 0.125,
            ready: null,
          },
        ],
      },
    };
  });
  await user.click(tab());
  expect(await screen.findByText(/monitoring.timeSeries.list/)).toBeVisible();
  expect(screen.getByText("150 mCPU")).toBeVisible();
  expect(host.subscribe).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "podHistory",
      object: expect.objectContaining({ uid: "uid", namespace: "default", name: "api" }),
    }),
    expect.any(AbortSignal),
  );
  denial = "reauthenticate";
  await user.click(screen.getByLabelText("Refresh pod metrics"));
  expect(await screen.findByText(/Sign in again/)).toBeVisible();
  denial = "";
  fail("forbidden");
  await user.click(screen.getByLabelText("Refresh pod metrics"));
  expect(await screen.findByText("10 mCPU")).toBeVisible();
  expect(screen.getByText("128 MiB")).toBeVisible();
  expect(graph("Memory used")).toBeVisible();
  expect(screen.queryByText(/monitoring.timeSeries.list/)).toBeNull();
});

test("highlights linked metrics", async () => {
  const { user } = await start();
  await user.click(
    within(screen.getByRole("complementary")).getByRole("button", {
      name: "Containers",
    }),
  );
  await user.click(screen.getByText("View metrics"));
  expect((await screen.findByText("first")).closest("tr")).toHaveAttribute(
    "aria-current",
    "true",
  );
});
