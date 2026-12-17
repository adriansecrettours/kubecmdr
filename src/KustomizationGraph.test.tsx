import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ELK, { type ElkNode } from "elkjs/lib/elk.bundled.js";
import {
  fixtureHost,
  fluxNode,
  graphSnapshot,
} from "./fixtureHost.test-support";
import type { Frame, Subscription } from "./host";
import { FluxTree } from "./FluxTree";
import { PanelSizes } from "./ResizeHandle";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const button = (name: RegExp | string) => screen.getByRole("button", { name });
// The header appears before the real ELK layout finishes in the test worker.
// Wait for the accessible control without changing other query deadlines.
const findExpandPods = () =>
  screen.findByRole("button", { name: /Expand Pods/ }, { timeout: 4000 });

function setup(helm = false) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "Worker",
    class {
      onmessage!: (e: { data: ElkNode }) => void;
      postMessage(input: ElkNode) {
        void new ELK().layout(input).then((data) => this.onmessage({ data }));
      }
      terminate() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(960);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  const host = fixtureHost();
  const original = host.subscribe.getMockImplementation()!;
  const graph = structuredClone(graphSnapshot);
  const release = { ...fluxNode("store", true), resource: "HelmRelease" };
  if (helm) {
    graph.nodes = [graph.nodes[0], { node: release, scope: "applied" }];
    graph.edges = [];
  }
  const releaseGraph = { ...structuredClone(graphSnapshot), root: release };
  let fail = false;
  const roots = ["a", "b"];
  const kinds = ["Kustomization", "Pod", "git", "HelmRelease"].map((kind) => ({
    id: kind,
    kind,
    plural: kind.toLowerCase() + "s",
    group:
      kind === "HelmRelease"
        ? "helm.toolkit.fluxcd.io"
        : kind === "Kustomization"
          ? "kustomize.toolkit.fluxcd.io"
          : "",
    namespaced: true,
    version: "v1",
    watchable: true,
    section: "generic",
  }));
  host.subscribe.mockImplementation(async function* (
    req: Subscription,
    signal: AbortSignal,
  ): AsyncGenerator<Frame> {
    if (req.type !== "flux" && req.type !== "fluxGraph") {
      yield* original(req, signal);
      return;
    }
    const base = {
      subscription: "s",
      generation:
        req.type === "flux" ? req.view.generation : req.object.view.generation,
    };
    if (req.type === "fluxGraph") {
      if (fail) throw Object.assign(Error("Disconnected"), { retryable: true });
      yield {
        ...base,
        sequence: 1,
        payload: {
          type: "fluxGraph",
          snapshot:
            req.object.uid === release.row.uid
              ? structuredClone(releaseGraph)
              : structuredClone(graph),
        },
      };
    } else {
      yield {
        ...base,
        sequence: 1,
        payload: {
          type: "flux",
          snapshot: req.parent
            ? { nodes: [], edges: [], issues: [] }
            : {
                nodes: [
                  ...roots.map((id) => fluxNode(id)),
                  graphSnapshot.root,
                  ...(helm ? [release] : []),
                ],
                edges: roots.map((from) => ({
                  from,
                  to: "checkout",
                  relation: "source",
                })),
                issues: [],
              },
        },
      };
    }
    yield { ...base, sequence: 2, payload: { type: "end" } };
  });
  const view = (connection: string) => (
    <PanelSizes>
      <FluxTree {...{ host, connection, kinds }} gke={false} />
    </PanelSizes>
  );
  const { rerender } = render(view("a"));
  const user = userEvent.setup();
  async function open() {
    const trigger = (
      await screen.findAllByRole("button", { name: /Graph/ })
    )[1];
    await user.click(trigger);
    await screen.findByRole("button", { name: /Back/ });
    return trigger;
  }
  return {
    graph,
    releaseGraph,
    host,
    user,
    open,
    removeSecondPath: () => roots.pop(),
    switchConnection: () => rerender(view("b")),
    fail: () => {
      fail = true;
    },
  };
}

test("graph_round_trip keeps the crashing Pod logs and restores the second tree path", async () => {
  const { host, user, open, graph } = setup();
  const expand = await screen.findAllByLabelText("Expand checkout");
  await user.click(expand[1]);
  const tree = expand[1].closest(".flux-list")!;
  tree.scrollTop = 180;
  expect(
    host.subscribe.mock.calls.filter(([r]) => r.type === "fluxGraph"),
  ).toHaveLength(0);
  expect(screen.getAllByRole("button", { name: /Graph/ })).toHaveLength(2);
  const trigger = await open();
  expect(tree).not.toBeVisible();
  await user.click(await findExpandPods());
  const pod = await screen.findByRole("button", { name: /CrashLoopBackOff/ });
  pod.focus();
  await user.keyboard("{Enter}");
  const [opened] = host.call.mock.calls[0];
  expect(opened.type === "details" && opened.object.uid).toBe(
    "checkout-api-76bf-crash",
  );
  await user.click(button("Logs"));
  const log = await screen.findByText("old log");
  graph.nodes[5].node.row.status = "Running";
  await user.click(button("Refresh graph"));
  expect(button(/checkout-api-76bf-crash.*Running/)).toBe(pod);
  expect(log).toBeVisible();
  await user.click(button("Close details"));
  expect(pod).toHaveFocus();
  await user.click(button(/Back/));
  expect(trigger).toHaveFocus();
  expect(tree.scrollTop).toBe(180);
  expect(expand[1]).toHaveAttribute("aria-expanded", "true");
  expect(expand[0]).toHaveAttribute("aria-expanded", "false");
});

test("graph_round_trip reports partial origins, truncation and stale results", async () => {
  const { graph, open, user, fail } = setup();
  graph.issues = [
    { parent: "checkout-api", label: "ConfigMap settings", reason: "denied" },
  ];
  graph.truncated = true;
  await open();
  expect(
    await screen.findByText(/checkout-api.*ConfigMap settings.*denied/),
  ).toBeVisible();
  expect(screen.getByText(/omitted/i)).toBeVisible();
  fail();
  await user.click(button(/Retry/));
  expect(await screen.findByText(/Stale/)).toBeVisible();
  expect(await findExpandPods()).toBeVisible();
});

test("graph_round_trip distinguishes remote, unavailable and empty inventory and falls back to tree focus", async () => {
  const { graph, open, user, removeSecondPath } = setup();
  graph.nodes = [];
  graph.edges = [];
  graph.issues = [{ parent: "checkout", label: "Inventory", reason: "remote" }];
  const trigger = await open();
  expect(await screen.findByText(/Remote cluster unsupported/)).toBeVisible();
  expect(screen.queryByText(/No applied/)).toBeNull();
  graph.issues[0].reason = "unavailable";
  await user.click(button(/Retry/));
  expect(screen.getByText(/Inventory.*unavailable/)).toBeVisible();
  graph.issues = [];
  await user.click(button(/Retry/));
  expect(screen.getByText(/No applied/)).toBeVisible();
  const tree = trigger.closest(".flux-list")!;
  removeSecondPath();
  await user.click(button(/Back/));
  expect(tree).toHaveFocus();
});

test("graph_round_trip closes a replaced selection and resets on connection change", async () => {
  const { graph, open, user, switchConnection } = setup();
  await open();
  await user.click(await findExpandPods());
  (await screen.findByRole("button", { name: /CrashLoopBackOff/ })).focus();
  await user.keyboard("{Enter}");
  expect(button("Logs")).toBeVisible();
  const [pod] = graph.nodes.splice(5, 1);
  graph.truncated = true;
  graph.edges = [];
  await user.click(button("Refresh graph"));
  expect(button("Logs")).toBeVisible();
  pod.node.row.uid = "new";
  graph.nodes.push(pod);
  graph.edges = [];
  await user.click(button("Refresh graph"));
  expect(screen.queryByRole("complementary")).toBeNull();
  switchConnection();
  expect(screen.queryByRole("button", { name: /Back/ })).toBeNull();
  expect(await screen.findAllByRole("button", { name: /Graph/ })).toHaveLength(
    2,
  );
});

test("graph_round_trip returns focus to the selected Pod after an unrelated link changes during Logs", async () => {
  const { graph, open, user } = setup();
  await open();
  await user.click(await findExpandPods());
  const original = await screen.findByRole("button", {
    name: /CrashLoopBackOff/,
  });
  original.focus();
  await user.keyboard("{Enter}");
  await user.click(button("Logs"));
  const log = await screen.findByText("old log");
  graph.edges = graph.edges.filter((edge) => edge.relation !== "routesTo");
  await user.click(button("Refresh graph"));
  const current = await screen.findByRole("button", {
    name: /CrashLoopBackOff/,
  });
  expect(log).toBeVisible();
  await user.click(button("Close details"));
  expect(current).toHaveFocus();
});

test("graph_round_trip verifies an omitted UID and ignores late or inconclusive failures", async () => {
  const { graph, host, user, open } = setup();
  graph.nodes[5].scope = "applied";
  await open();
  (await screen.findByRole("button", { name: /CrashLoopBackOff/ })).focus();
  await user.keyboard("{Enter}");
  const [pod] = graph.nodes.splice(5, 1);
  graph.edges = [];
  graph.issues = [{ parent: "checkout", label: "Pod", reason: "notFound" }];
  host.call.mockClear();
  host.call.mockRejectedValueOnce({ code: "forbidden" });
  await user.click(button("Refresh graph"));
  expect(button("Logs")).toBeVisible();
  expect(host.call).toHaveBeenLastCalledWith({
    type: "details",
    object: expect.objectContaining({ uid: pod.node.row.uid }),
  });
  let reject!: (reason: unknown) => void;
  host.call.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  await user.click(button("Refresh graph"));
  graph.nodes.push(pod);
  await user.click(button("Refresh graph"));
  reject({ code: "notFound" });
  await screen.findByRole("button", { name: /CrashLoopBackOff/ });
  expect(button("Logs")).toBeVisible();
  graph.nodes.pop();
  host.call.mockRejectedValueOnce({ code: "notFound" });
  await user.click(button("Refresh graph"));
  expect(screen.queryByRole("complementary")).toBeNull();
});

test("keeps a selected singleton visible when refresh adds a sibling and Details closes", async () => {
  const { graph, open, user } = setup();
  const [sibling] = graph.nodes.splice(4, 1);
  graph.edges = graph.edges.filter((e) => e.to !== sibling.node.row.uid);
  await open();
  await user.click(
    await screen.findByRole("button", { name: /CrashLoopBackOff/ }),
  );
  await screen.findByRole("button", { name: "Close details" });
  graph.nodes.push(sibling);
  graph.edges = structuredClone(graphSnapshot.edges);
  await user.click(button("Refresh graph"));
  await screen.findByRole("button", { name: /checkout-api-76bf-ready/ });
  await user.click(button("Close details"));
  expect(button(/checkout-api-76bf-crash/)).toHaveFocus();
});

test("opens a HelmRelease graph from the tree and from a Kustomization card", async () => {
  const { user, host } = setup(true);
  const trigger = await screen.findByRole("button", {
    name: "Graph for default/store",
  });
  await user.click(trigger);
  await screen.findByRole("region", { name: "HelmRelease graph" });
  await findExpandPods();
  expect(host.subscribe).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "fluxGraph",
      object: expect.objectContaining({
        uid: "store",
        view: expect.objectContaining({ resource: "HelmRelease" }),
      }),
    }),
    expect.anything(),
  );
  await user.click(button("Back"));
  expect(trigger).toHaveFocus();
  await user.click(
    screen.getAllByRole("button", { name: "Graph for default/checkout" })[0],
  );
  const expand = await screen.findByRole("button", {
    name: "Expand HelmRelease default/store",
  });
  expect(screen.queryByText("checkout-service")).toBeNull();
  await user.click(expand);
  await screen.findByText("checkout-service");
  expect(screen.getAllByText("checkout-ingress")).toHaveLength(1);
  expect(
    screen.getByRole("region", { name: "Kustomization graph" }),
  ).toBeVisible();
  expect(button(/Collapse HelmRelease/)).toHaveFocus();
  await user.click(button(/Expand Pods/));
  await screen.findByRole("button", { name: /CrashLoopBackOff/ });
  expect(document.querySelectorAll(".graph-expanded")).toHaveLength(2);
  await user.click(button(/Collapse HelmRelease/));
  expect(
    await screen.findByRole("button", { name: /Expand HelmRelease/ }),
  ).toHaveFocus();
  expect(screen.queryByText("checkout-service")).toBeNull();
  expect(screen.getByText("checkout-ingress")).toBeVisible();
});

test("inline release reports missing inventory and refreshes without leaving the parent", async () => {
  const { releaseGraph, user } = setup(true);
  const original = releaseGraph.nodes;
  releaseGraph.nodes = [];
  releaseGraph.edges = [];
  releaseGraph.issues = [
    { parent: "store", label: "Inventory", reason: "unavailable" },
  ];
  await user.click(
    (
      await screen.findAllByRole("button", {
        name: "Graph for default/checkout",
      })
    )[0],
  );
  await user.click(
    await screen.findByRole("button", { name: /Expand HelmRelease/ }),
  );
  await screen.findByText(/no reported inventory/);
  releaseGraph.nodes = original;
  releaseGraph.issues = [];
  await user.click(button("Refresh graph"));
  await screen.findByText("checkout-service");
  expect(screen.queryByText(/no reported inventory/)).toBeNull();
});

test("cancels a slow inline inventory read and ignores its late result", async () => {
  const { host, user } = setup(true);
  const original = host.subscribe.getMockImplementation()!;
  let done!: () => void;
  const wait = new Promise<void>((resolve) => {
    done = resolve;
  });
  let pending: AbortSignal | undefined;
  host.subscribe.mockImplementation(async function* (
    req: Subscription,
    signal: AbortSignal,
  ) {
    if (req.type === "fluxGraph" && req.object.uid === "store") {
      pending = signal;
      await wait;
    }
    yield* original(req, signal);
  });
  await user.click(
    (
      await screen.findAllByRole("button", {
        name: "Graph for default/checkout",
      })
    )[0],
  );
  await user.click(
    await screen.findByRole("button", { name: /Expand HelmRelease/ }),
  );
  await user.click(
    await screen.findByRole("button", { name: /Cancel loading HelmRelease/ }),
  );
  expect(pending?.aborted).toBe(true);
  done();
  await screen.findByRole("button", { name: /Expand HelmRelease/ });
  expect(screen.queryByText("checkout-service")).toBeNull();
});
