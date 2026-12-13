import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { fixtureHost, fluxNode as node } from "./fixtureHost.test-support";
import type { FluxSnapshot, Frame, Subscription } from "./host";
import { useFlux } from "./useFlux";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
function setup(inventoryDelay = 0) {
  const host = fixtureHost();
  let app = "app";
  let interrupted = false;
  let blocked = true;
  const branchRequests: AbortSignal[] = [];
  host.subscribe.mockImplementation(async function* (
    req: Subscription,
    signal: AbortSignal,
  ): AsyncGenerator<Frame> {
    if (req.type !== "flux") throw Error();
    const base = { subscription: "s", generation: req.view.generation };
    let snapshot: FluxSnapshot = {
      nodes: [node("a"), node("b"), node(app, true, "Failed")],
      edges: ["a", "b"].map((from) => ({ from, to: app, relation: "source" })),
      issues: [],
    };
    if (req.parent) {
      branchRequests.push(signal);
      if (inventoryDelay)
        await new Promise((resolve) => setTimeout(resolve, inventoryDelay));
      if (blocked)
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve()),
        );
      snapshot = {
        nodes: [node(blocked ? "late" : "child", false, "Failed")],
        edges: [{ from: req.parent.uid, to: "child", relation: "inventory" }],
        issues: [],
      };
    }
    yield { ...base, sequence: 1, payload: { type: "flux", snapshot } };
    if (!interrupted) yield { ...base, sequence: 2, payload: { type: "end" } };
  });
  return {
    host,
    branchRequests,
    release() {
      blocked = false;
    },
    interrupt() {
      interrupted = true;
    },
    replace() {
      app = "replacement";
    },
  };
}
it("flux lifecycle shares visible reads, cancels last path and tolerates rapid reopen", async () => {
  const { host, branchRequests, release } = setup();
  const { result } = renderHook(() => useFlux(host, "c"));
  await act(async () => {});
  expect(result.current.expanded).toEqual(new Set(["a", "b"]));
  expect(branchRequests).toHaveLength(0);
  const toggle = (path: string) => act(async () => result.current.toggle(path));
  await toggle("a/app");
  await toggle("b/app");
  expect(branchRequests).toHaveLength(1);
  const oldSignal = branchRequests[0];
  await toggle("a");
  expect(oldSignal.aborted).toBe(false);
  await toggle("b/app");
  expect(oldSignal.aborted).toBe(true);
  release();
  await toggle("b/app");
  expect(branchRequests).toHaveLength(2);
  expect(result.current.tree.nodesByUid.has("late")).toBe(false);
  expect(result.current.tree.nodesByUid.has("child")).toBe(true);
  expect(result.current.tree.counts.Failed).toBe(1);
});
it("flux lifecycle refreshes visible UIDs only and labels interrupted replies stale", async () => {
  vi.useFakeTimers();
  const f = setup();
  f.release();
  const { result } = renderHook(() => useFlux(f.host, "c"));
  await act(async () => {});
  await act(async () => result.current.toggle("a/app"));
  await act(async () => vi.advanceTimersByTimeAsync(30000));
  expect(f.branchRequests).toHaveLength(2);
  f.replace();
  await act(async () => result.current.refresh());
  expect(f.branchRequests).toHaveLength(2);
  expect(result.current.tree.nodesByUid.has("child")).toBe(false);
  expect(result.current.expanded.has("a/app")).toBe(false);
  f.interrupt();
  await act(async () => result.current.refresh());
  expect(result.current.stale).toBe(true);
  expect(result.current.issues).toHaveLength(1);
});
it("flux lifecycle clears the old connection before a new response", async () => {
  const f = setup();
  function View({ id }: { id: string }) {
    const c = useFlux(f.host, id);
    return c.tree.roots.length ? "old-cluster" : null;
  }
  const view = render(<View id="a" />);
  await screen.findByText("old-cluster");
  f.interrupt();
  view.rerender(<View id="b" />);
  await act(async () => {});
  expect(screen.queryByText("old-cluster")).toBeNull();
});
it("flux lifecycle keeps a branch failure local and retries on refresh", async () => {
  const f = setup();
  f.release();
  const { result } = renderHook(() => useFlux(f.host, "c"));
  await act(async () => {});
  f.host.subscribe.mockImplementationOnce(async function* () {
    throw Error("denied");
  });
  await act(async () => result.current.toggle("a/app"));
  expect(result.current.branches.get("app")).toMatchObject({
    loading: false,
    error: "denied",
  });
  expect(result.current.issues).toEqual([]);
  await act(async () => result.current.refresh());
  expect(result.current.branches.get("app")?.error).toBeUndefined();
  expect(result.current.tree.nodesByUid.has("child")).toBe(true);
});
it("flux lifecycle refreshes descendants only through surviving parent edges", async () => {
  const f = setup();
  f.release();
  let replacement = false;
  const ids: string[] = [];
  f.host.subscribe.mockImplementation(async function* (
    req: Subscription,
  ): AsyncGenerator<Frame> {
    if (req.type !== "flux") throw Error();
    const base = { subscription: "s", generation: req.view.generation };
    const uid = req.parent?.uid;
    const child = uid === "app" ? (replacement ? "new" : "deployment") : "pod";
    if (uid) ids.push(uid);
    const snapshot: FluxSnapshot = uid
      ? {
          nodes: [node(child, uid === "app")],
          edges: [{ from: uid, to: child, relation: "inventory" }],
          issues: [],
        }
      : { nodes: [node("app", true)], edges: [], issues: [] };
    yield { ...base, sequence: 1, payload: { type: "flux", snapshot } };
    yield { ...base, sequence: 2, payload: { type: "end" } };
  });
  const { result } = renderHook(() => useFlux(f.host, "c"));
  await act(async () => {});
  await act(async () => result.current.toggle("app"));
  await act(async () => result.current.toggle("app/deployment"));
  await act(async () => result.current.refresh());
  expect(ids).toEqual(["app", "deployment", "app", "deployment"]);
  replacement = true;
  await act(async () => result.current.refresh());
  expect(ids.at(-1)).toBe("app");
  expect(result.current.tree.nodesByUid.has("pod")).toBe(false);
  expect(result.current.expanded.has("app/deployment")).toBe(false);
});

it("flux lifecycle prefers fresh shared health after a partial refresh", async () => {
  const host = fixtureHost();
  host.subscribe.mockImplementation(async function* (
    req: Subscription,
  ): AsyncGenerator<Frame> {
    if (req.type !== "flux") throw Error();
    const { generation } = req.view;
    const base = { subscription: "s", generation };
    const parent = req.parent?.uid;
    if (parent === "a" && generation > 1) throw Error("denied");
    const snapshot: FluxSnapshot = parent
      ? {
          nodes: [
            {
              ...node(
                "deployment",
                true,
                generation === 1 ? "Ready" : "Failed",
              ),
              resource: "deploy",
            },
            node("release", true, "Failed"),
          ],
          edges: ["deployment", "release"].map((to) => ({
            from: parent,
            to,
            relation: "inventory",
          })),
          issues: [],
        }
      : {
          nodes: [node("a", true), node("b", true), node("release", true)],
          edges: [],
          issues: [],
        };
    yield { ...base, sequence: 1, payload: { type: "flux", snapshot } };
    yield { ...base, sequence: 2, payload: { type: "end" } };
  });
  const { result } = renderHook(() => useFlux(host, "c"));
  await act(async () => {});
  await act(async () => result.current.toggle("a"));
  await act(async () => result.current.toggle("b"));
  expect(result.current.tree.nodesByUid.get("deployment")?.row.status).toBe(
    "Ready",
  );
  await act(async () => result.current.refresh());
  const { branches, tree } = result.current;
  expect(branches.get("a")).toMatchObject({ stale: true, error: "denied" });
  expect(branches.get("b")?.stale).toBe(false);
  for (const uid of ["b", "a"]) {
    expect(
      tree.childrenByUid.get(uid)?.map((child) => child.row.status),
    ).toEqual(["Failed", "Ready"]);
  }
});

it("lets inventory finish across a polling tick and resumes automatic refresh", async () => {
  vi.useFakeTimers();
  const f = setup(12000);
  f.release();
  const { result } = renderHook(() => useFlux(f.host, "c"));
  await act(async () => vi.advanceTimersByTimeAsync(20000));
  await act(async () => result.current.toggle("a/app"));
  await act(async () => vi.advanceTimersByTimeAsync(12000));
  expect(result.current.tree.nodesByUid.has("child")).toBe(true);
  expect(result.current.generation).toBe(1);
  await act(async () => vi.advanceTimersByTimeAsync(28000));
  expect(result.current.generation).toBe(2);
  await act(async () => result.current.refresh());
  expect(f.branchRequests[1].aborted).toBe(true);
});

it("graph_round_trip pauses pending tree reads and polling, then resumes expanded paths", async () => {
  vi.useFakeTimers();
  const f = setup();
  const { result, rerender } = renderHook(
    (paused) => useFlux(f.host, "c", paused),
    { initialProps: false },
  );
  await act(async () => {});
  await act(async () => result.current.toggle("a/app"));
  rerender(true);
  expect(f.branchRequests[0].aborted).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(60000));
  expect(f.host.subscribe).toHaveBeenCalledTimes(2);
  f.release();
  rerender(false);
  await act(async () => {});
  expect(result.current.expanded.has("a/app")).toBe(true);
  expect(result.current.tree.nodesByUid.has("child")).toBe(true);
});
