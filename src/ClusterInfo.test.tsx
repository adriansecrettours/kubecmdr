import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { fixtureHost } from "./fixtureHost.test-support";
import type { ClusterSnapshot, Frame } from "./host";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function snapshot(): ClusterSnapshot {
  const timestamp = new Date().toISOString();
  return {
    type: "clusterInfo",
    nodesError: null,
    metricsError: null,
    nodes: [
      {
        name: "worker-a",
        ready: true,
        cpu: 1,
        memory: 0.5,
        allocatableCpu: 2,
        allocatableMemory: 4,
        timestamp,
      },
      {
        name: "worker-b",
        ready: false,
        cpu: 1,
        memory: 2,
        allocatableCpu: 6,
        allocatableMemory: 6,
        timestamp,
      },
    ],
  };
}

async function start(info = snapshot(), podsOnly = false) {
  const host = fixtureHost();
  const user = userEvent.setup();
  const subscribe = host.subscribe.getMockImplementation()!;
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async (cmd) => {
    const reply = await call(cmd);
    if (podsOnly && reply.type === "kinds") reply.kinds = reply.kinds.slice(0, 1);
    return reply;
  });
  const scans: AbortSignal[] = [];
  let hold = false;
  let release!: () => void;
  const gate = new Promise<void>((done) => (release = done));
  host.subscribe.mockImplementation(async function* (req, signal): AsyncGenerator<Frame> {
    if (req.type !== "clusterInfo") return yield* subscribe(req, signal);
    scans.push(signal);
    if (hold) await gate;
    yield { sequence: 1, generation: req.view.generation, subscription: "test", payload: info };
  });
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await screen.findByText("api");
  return { user, host, scans, release, hold: () => (hold = true) };
}
const button = (name: string) => screen.getByRole("button", { name });

test("Cluster comes first with Info before Nodes, while Pods remains the default", async () => {
  const { user, host, scans } = await start();
  const nav = within(screen.getByRole("navigation"));
  expect(nav.getAllByRole("heading")[0]).toHaveTextContent("Cluster");
  expect(
    nav
      .getAllByRole("button")
      .slice(0, 3)
      .map((b) => b.textContent),
  ).toEqual(["Info", "Nodes", "Pods"]);
  expect(button("Pods")).toHaveAttribute("aria-current", "true");
  expect(scans).toHaveLength(0);
  await user.click(button("Namespaces All namespaces"));
  await user.type(screen.getByLabelText("Find namespace"), "dev{Enter}{Escape}");
  await user.click(screen.getByText("api"));
  await user.click(screen.getByText("Logs"));
  await screen.findByText("old log");
  await user.type(nav.getByLabelText("Filter kinds"), "iNf");
  expect(nav.getAllByRole("button")).toEqual([button("Info")]);
  const previous = host.signals.slice();
  await user.click(button("Info"));
  expect(button("Info")).toHaveAttribute("aria-current", "true");
  expect(previous.every((s) => s.aborted)).toBe(true);
  expect(await screen.findByText("worker-a")).toBeVisible();
  expect(screen.getByText("prod · us")).toBeVisible();
  expect(screen.getByText("old")).toBeVisible();
  expect(screen.getByText("Not ready")).toBeVisible();
  expect(screen.getByRole("meter", { name: "CPU usage" })).toHaveAttribute("value", "25");
  expect(screen.getByRole("meter", { name: "Memory working set" })).toHaveAttribute("value", "25");
  await user.click(button("Hide sidebar"));
  const picker = screen.getByLabelText("Resource kind");
  expect(picker).toHaveDisplayValue("Info");
  expect(scans).toHaveLength(1);
  await user.selectOptions(picker, "p");
  expect(screen.getByLabelText("Namespaces dev")).toBeVisible();
  expect(screen.queryByText("old log")).toBeNull();
});

test("the narrow picker offers Info without Nodes and stale samples never inflate totals", async () => {
  vi.stubGlobal("innerWidth", 390);
  const info = snapshot();
  info.nodes[1].timestamp = "2020-01-01T00:00:00Z";
  const { user } = await start(info, true);
  await user.selectOptions(screen.getByLabelText("Resource kind"), "Info");
  expect(await screen.findByText(/Stale/)).toBeVisible();
  expect(screen.getAllByText(/1 of 2 reporting/).length).toBeGreaterThan(0);
  expect(screen.queryByRole("meter", { name: "CPU usage" })).toBeNull();
  expect(screen.getByText("worker-b")).toBeVisible();
});

test("keeps available capacity on metrics denial and distinguishes a missing API", async () => {
  const info = snapshot();
  info.metricsError = "forbidden";
  info.nodes.forEach((n) => (n.timestamp = n.memory = n.cpu = null));
  const { user } = await start(info);
  await user.click(button("Info"));
  expect(await screen.findByText(/access denied.*metrics.k8s.io/i)).toBeVisible();
  expect(screen.getByText(/8 cores allocatable/)).toBeVisible();
  info.metricsError = "notFound";
  await user.click(button("Refresh"));
  expect(await screen.findByText(/Metrics API unavailable/i)).toBeVisible();
  expect(screen.queryByText(/access denied/i)).toBeNull();
});

test("keeps usage on node denial without inventing a total or readiness", async () => {
  const info = snapshot();
  info.nodesError = "forbidden";
  info.nodes.forEach((n) => (n.ready = n.allocatableCpu = n.allocatableMemory = null));
  const { user } = await start(info);
  await user.click(button("Info"));
  expect(await screen.findByText(/access denied.*core/i)).toBeVisible();
  expect(screen.getByText("worker-b")).toBeVisible();
  expect(screen.getByText("2.5 GiB")).toBeVisible();
  expect(screen.queryByRole("meter")).toBeNull();
});

test("serializes polling and manual refresh and cancels in-flight reads when switching", async () => {
  const { user, hold, release, scans } = await start();
  await user.click(button("Info"));
  await screen.findByText("worker-a");
  vi.useFakeTimers();
  fireEvent.click(button("Refresh"));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  hold();
  await act(async () => vi.advanceTimersByTimeAsync(90000));
  expect(scans).toHaveLength(3);
  expect(button("Refresh")).toBeDisabled();
  vi.useRealTimers();
  await user.click(screen.getByRole("button", { name: /^Cluster / }));
  await user.click(await screen.findByText("new-cluster"));
  expect(scans.at(-1)?.aborted).toBe(true);
  release();
  expect(await screen.findByText("api")).toBeVisible();
  expect(screen.queryByText("worker-a")).toBeNull();
});

test("unknown readiness is not counted as zero and real zero usage remains visible", async () => {
  const info = snapshot();
  info.nodes.forEach((n) => {
    n.cpu = 0;
    n.ready = null;
  });
  const { user } = await start(info);
  await user.click(button("Info"));
  expect(await screen.findByText("0 cores")).toBeVisible();
  expect(screen.queryByText("0 / 2", { selector: "strong" })).toBeNull();
  expect(screen.getByText("— / 2")).toBeVisible();
  expect(screen.getByRole("meter", { name: "CPU usage" })).toHaveAttribute("value", "0");
});

test("shows the local context and handles an empty inventory without fake metrics", async () => {
  const host = fixtureHost();
  const user = userEvent.setup();
  render(<App host={host} />);
  await user.click(await screen.findByText("Kubeconfig"));
  await user.click(await screen.findByText("context"));
  await user.click(await screen.findByRole("button", { name: "Info" }));
  expect(await screen.findByText("No nodes found.")).toBeVisible();
  expect(screen.getByText("Kubeconfig context").parentElement).toHaveTextContent(
    /^contextKubeconfig context$/,
  );
  expect(screen.queryByRole("meter")).toBeNull();
});

test("graphs real cluster totals, breaks partial series and clears history when leaving Info", async () => {
  const info = snapshot();
  const { user, scans } = await start(info);
  await user.click(button("Info"));
  await screen.findByText("worker-a");
  const chart = (name: string) => screen.getByRole("slider", { name: name + " history" });
  expect(chart("CPU usage").getAttribute("aria-valuetext")).toContain("2 cores");
  expect(chart("Memory working set").getAttribute("aria-valuetext")).toContain("2.5 GiB");
  expect(chart("Ready nodes").getAttribute("aria-valuetext")).toContain("1 node");
  vi.useFakeTimers();
  const advance = async () => {
    info.nodes.forEach((n) => (n.timestamp = new Date(Date.now() + 30000).toISOString()));
    await act(async () => vi.advanceTimersByTimeAsync(30000));
  };
  fireEvent.click(button("Refresh"));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  info.nodes[1].cpu = null;
  await advance();
  expect(chart("CPU usage")).toHaveAttribute("aria-valuetext", expect.stringContaining("No data"));
  info.nodes[1].cpu = 2;
  await advance();
  const cpu = chart("CPU usage");
  expect(cpu).toHaveAttribute("aria-valuetext", expect.stringContaining("3 cores"));
  fireEvent.keyDown(cpu, { key: "Home" });
  expect(cpu).toHaveAttribute("aria-valuetext", expect.stringContaining("2 cores"));
  expect(scans).toHaveLength(4);
  vi.useRealTimers();
  await user.click(button("Pods"));
  await user.click(button("Info"));
  await screen.findByText("worker-a");
  expect(chart("CPU usage")).toHaveAttribute("aria-valuemax", "0");
});

test("GKE loads an hour of Cloud Monitoring independently of live metrics and stops on navigation", async () => {
  const { user, host } = await start();
  const original = host.subscribe.getMockImplementation()!;
  const queries: AbortSignal[] = [];
  host.subscribe.mockImplementation(async function* (req, signal) {
    if (req.type !== "clusterHistory") return yield* original(req, signal);
    queries.push(signal);
    const timestamp = Math.floor(Date.now() / 60000) * 60000;
    yield {
      sequence: 1,
      subscription: "history",
      generation: req.view.generation,
      payload: {
        type: "metricHistory",
        end: timestamp,
        partial: true,
        points: [
          { timestamp: timestamp - 120000, cpu: 4, memory: 2, ready: null },
          { timestamp, cpu: 5, memory: 3, ready: null },
        ],
      },
    };
  });
  await user.click(button("Info"));
  expect(await screen.findByText("5 cores")).toBeVisible();
  expect(screen.getByText("Memory used")).toBeVisible();
  expect(screen.getByText(/Partial history/)).toBeVisible();
  expect(screen.getByText("worker-a")).toBeVisible();
  const chart = screen.getByRole("slider", { name: "CPU usage history" });
  expect(chart.querySelector("path")).toBeNull();
  expect(chart.querySelector("circle")?.getAttribute("cx")).not.toBe("0%");
  await user.click(button("Live"));
  expect(screen.getByText("2 cores")).toBeVisible();
  expect(screen.getByText("Memory working set")).toBeVisible();
  vi.useFakeTimers();
  fireEvent.click(button("Cloud Monitoring · 1h"));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(queries).toHaveLength(2);
  await act(async () => vi.advanceTimersByTimeAsync(60000));
  expect(queries).toHaveLength(3);
  fireEvent.click(button("Pods"));
  expect(queries.at(-1)?.aborted).toBe(true);
  const count = queries.length;
  await act(async () => vi.advanceTimersByTimeAsync(60000));
  expect(queries).toHaveLength(count);
});

test("kubeconfig clusters never request Google history", async () => {
  const host = fixtureHost();
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async (cmd) => {
    const reply = await call(cmd);
    if (reply.type === "localChoices")
      reply.saved = [
        {
          label: "local-cluster",
          selection: { type: "local", source: "file", context: "context" },
        },
      ];
    return reply;
  });
  const user = userEvent.setup();
  render(<App host={host} />);
  await user.click(await screen.findByText("local-cluster"));
  await user.click(await screen.findByText("api"));
  await user.click(await screen.findByText("Metrics"));
  await user.click(button("Info"));
  await screen.findByText("Kubeconfig context");
  expect(host.subscribe.mock.calls.some(([req]) => req.type.endsWith("History"))).toBe(false);
  expect(screen.queryByText(/Cloud Monitoring/)).toBeNull();
});
