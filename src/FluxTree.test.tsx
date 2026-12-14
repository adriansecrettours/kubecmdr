import { PanelSizes } from "./ResizeHandle";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fixtureHost, fluxNode } from "./fixtureHost.test-support";
import type { FluxSnapshot, Frame, Subscription } from "./host";
import { FluxTree } from "./FluxTree";

afterEach(cleanup);
function setup() {
  const host = fixtureHost();
  const kinds = [
    "GitRepository",
    "Kustomization",
    "Deployment",
    "ReplicaSet",
    "Pod",
    "HelmRelease",
  ].map((kind) => ({
    id: kind,
    kind,
    plural: kind.toLowerCase() + "s",
    group: "",
    namespaced: true,
    version: "v1",
    watchable: true,
    section: "generic",
  }));
  const node = (
    resource: string,
    name: string,
    expandable = true,
    status = "Ready",
  ) => ({ ...fluxNode(name, expandable, status), resource });
  let pod = node("Pod", "pod-a", false, "CrashLoopBackOff");
  let blocked = true;
  host.subscribe.mockImplementation(async function* (
    req: Subscription,
  ): AsyncGenerator<Frame> {
    if (req.type !== "flux") throw Error();
    const base = { subscription: "s", generation: req.view.generation };
    const from = req.parent?.uid;
    let snapshot: FluxSnapshot = {
      nodes: [
        { ...node("GitRepository", "repo", false), revision: "main@abcd" },
        {
          ...node("Kustomization", "app", true, "Failed"),
          reason: "BuildFailed",
        },
        node("HelmRelease", "chart"),
      ],
      edges: ["app", "chart"].map((to) => ({
        from: "repo",
        to,
        relation: "source",
      })),
      issues: [{ parent: null, label: "API groups", reason: "timeout" }],
    };
    if (from) {
      const child =
        from === "app"
          ? node("Deployment", "deploy")
          : from === "deploy"
            ? node("ReplicaSet", "rs")
            : pod;
      snapshot =
        from === "chart"
          ? {
              nodes: [],
              edges: [],
              issues: blocked
                ? [{ parent: from, label: "Inventory", reason: "denied" }]
                : [],
            }
          : {
              nodes: [child],
              edges: [
                {
                  from,
                  to: child.row.uid,
                  relation: from === "app" ? "inventory" : "owner",
                },
              ],
              issues: [],
            };
    }
    yield { ...base, sequence: 1, payload: { type: "flux", snapshot } };
    yield { ...base, sequence: 2, payload: { type: "end" } };
  });
  host.call.mockResolvedValue({
    type: "details",
    yaml: "",
    object: {
      status: {
        conditions: [
          {
            type: "Ready",
            status: "False",
            message: "Image unavailable",
            lastTransitionTime: "2026-01-01T00:00:00Z",
          },
        ],
      },
    },
  });
  render(
    <PanelSizes>
      <FluxTree host={host} connection="c" kinds={kinds} gke={false} />
    </PanelSizes>,
  );
  return {
    host,
    user: userEvent.setup(),
    replace() {
      pod = { ...pod, row: { ...pod.row, uid: "pod-b" } };
    },
    allow() {
      blocked = false;
    },
  };
}
test("flux drill-down follows keyboard expansion, restores focus and never retargets a replacement", async () => {
  const { host, user, replace } = setup();
  for (const name of ["app", "deploy", "rs"]) {
    const button = await screen.findByRole("button", {
      name: "Expand " + name,
    });
    button.focus();
    await user.keyboard("{Enter}");
    expect(button).toHaveAttribute("aria-expanded", "true");
  }
  const trigger = await screen.findByRole("button", { name: "pod-a" });
  expect(screen.getByText("CrashLoopBackOff")).toHaveClass("status-badge", "bad");
  expect(screen.getByText("BuildFailed")).toBeVisible();
  expect(screen.getByText("main@abcd")).toBeVisible();
  const list = trigger.closest(".flux-list")!;
  list.scrollTop = 90;
  await user.click(trigger);
  list.scrollTop = 125;
  expect(await screen.findByText("Image unavailable")).toBeVisible();
  expect(screen.getByText(/Condition transition/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Logs" })).toBeVisible();
  const [cmd] = host.call.mock.calls[0];
  const requestedUid = cmd.type === "details" && cmd.object.uid;
  expect(requestedUid).toBe("pod-a");
  await user.click(screen.getByLabelText("Refresh"));
  expect(host.call).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/snapshot from when you opened this panel/i)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "YAML" }));
  expect(screen.getByText(/snapshot from when you opened this panel/i)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Overview" }));
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  expect(list.scrollTop).toBe(90);
  await user.click(trigger);
  replace();
  await user.click(screen.getByLabelText("Refresh"));
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(host.call).toHaveBeenCalledTimes(2);
});
test("flux drill-down distinguishes partial discovery and denied HelmRelease inventory from empty", async () => {
  const { user, allow } = setup();
  await user.click(await screen.findByLabelText("Expand chart"));
  expect(screen.getByText(/Reconnect/)).toBeVisible();
  expect(screen.getByText(/Inventory.*denied/)).toBeVisible();
  allow();
  await user.click(screen.getByLabelText("Retry chart"));
  expect(await screen.findByText("No managed resources.")).toBeVisible();
});

test("flux drill-down restores only the last row when closing details", async () => {
  const { user, host } = setup();
  const first = await screen.findByRole("button", { name: "app" });
  const second = screen.getByRole("button", { name: "chart" });
  const list = first.closest(".flux-list")!;
  list.scrollTop = 40;
  await user.click(first);
  list.scrollTop = 240;
  await user.click(second);
  expect(list.scrollTop).toBe(240);
  expect(screen.getByRole("button", { name: "Overview" })).toHaveFocus();
  await user.click(second);
  expect(screen.getByRole("button", { name: "Overview" })).toHaveFocus();
  expect(host.call).toHaveBeenCalledTimes(2);
  list.scrollTop = 310;
  await user.keyboard("{Escape}");
  expect(second).toHaveFocus();
  expect(list.scrollTop).toBe(240);
});

test("graph_round_trip excludes same-kind rows outside the Flux group",async()=>{
 setup();
 expect(await screen.findByRole("button",{name:"app"})).toBeVisible();
 expect(screen.queryByRole("button",{name:/Graph/})).toBeNull();
});
