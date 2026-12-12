import "@testing-library/jest-dom/vitest";
import { readFile } from "node:fs/promises";
import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { fixtureHost } from "./fixtureHost.test-support";
import type { Host, Frame } from "./host";
import { loadModel } from "./wasm";

afterEach(cleanup);
let evaluate: Host["evaluate"];
beforeAll(async () => {
  evaluate = await loadModel(await readFile("crates/wasm/pkg/kubecmdr_wasm_bg.wasm"));
});

async function start(denied = false) {
  const host = fixtureHost();
  const user = userEvent.setup();
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async (cmd) => {
    const reply = await call(cmd);
    if (reply.type === "kinds")
      reply.kinds.push({
        ...reply.kinds[2],
        id: "ns",
        kind: "Namespace",
        plural: "namespaces",
      });
    return reply;
  });
  const pod = (namespace: string, name = "api") => ({
    metadata: { namespace, name, uid: namespace + "-" + name },
  });
  const choices = ["dev", "ops", "qa"];
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  host.subscribe.mockImplementation(async function* (req): AsyncGenerator<Frame> {
    if ("object" in req || req.type === "clusterInfo" || req.type === "clusterHistory") return;
    const { resource, generation, namespace } = req.view;
    if (resource === "ns" && denied) throw new Error("Forbidden");
    const scopes = req.type === "namespaces" ? req.namespaces : namespace ? [namespace] : choices;
    const objects =
      resource === "ns"
        ? choices.map((name) => ({ metadata: { name, uid: name } }))
        : scopes.map((ns) => pod(ns));
    const base = { generation, subscription: "test" };
    yield {
      ...base,
      sequence: 1,
      payload: {
        type: "change",
        change: {
          generation,
          type: "snapshot",
          resourceVersion: "rv",
          objects,
        },
      },
    };
    if (req.type === "namespaces") {
      yield {
        ...base,
        sequence: 2,
        payload: {
          type: "change",
          change: {
            generation,
            type: "upsert",
            resourceVersion: "new",
            object: pod("ops", "worker"),
          },
        },
      };
      await promise;
      yield {
        ...base,
        sequence: 3,
        payload: {
          type: "change",
          change: {
            generation,
            type: "upsert",
            resourceVersion: "late",
            object: pod("ops", "late"),
          },
        },
      };
    }
  });
  render(<App host={{ ...host, evaluate }} />);
  await user.click(await screen.findByText("old-cluster"));
  await screen.findByRole("table");
  return { host, user, resolve };
}

const trigger = () => screen.getByRole("button", { name: /^Namespaces / });
const option = (name: string) => screen.getByRole("checkbox", { name });
const table = () => within(screen.getByRole("table"));

test("defaults to All despite the context, filters and immediately combines selected watches", async () => {
  const { host, user, resolve } = await start();
  expect(await table().findByText("qa")).toBeVisible();
  expect(table().getAllByText("api")).toHaveLength(3);
  expect(trigger()).toHaveTextContent("All namespaces");
  expect(screen.queryByText("Apply")).toBeNull();
  await user.click(trigger());
  const input = screen.getByLabelText("Find namespace");
  expect(input).toHaveFocus();
  expect(option("All namespaces")).toBeChecked();
  await user.type(input, "de");
  expect(screen.queryByRole("checkbox", { name: "qa" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Use/ })).toBeNull();
  await user.click(option("dev"));
  expect(input).toHaveValue("");
  expect(input).toHaveFocus();
  expect(option("dev")).toBeChecked();
  expect(option("All namespaces")).not.toBeChecked();
  expect(await table().findByText("dev")).toBeVisible();
  expect(table().queryByText("ops")).toBeNull();
  await user.keyboard("op{Enter}");
  expect(trigger()).toHaveTextContent("2 namespaces");
  expect(trigger()).toHaveAttribute("title", "dev, ops");
  expect(await table().findByText("worker")).toBeVisible();
  expect(table().getAllByText("api")).toHaveLength(2);
  expect(table().queryByText("qa")).toBeNull();
  await user.keyboard("{Escape}");
  expect(trigger()).toHaveFocus();
  await user.click(table().getByText("worker"));
  expect(host.call).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "details",
      object: expect.objectContaining({ namespace: "ops", name: "worker", uid: "ops-worker" }),
    }),
  );
  await user.click(screen.getByText("Logs"));
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({
    type: "podLogs",
    object: { namespace: "ops", name: "worker", uid: "ops-worker" },
  });
  const active = host.subscribe.mock.calls.find(([r]) => r.type === "namespaces")![1];
  await user.type(screen.getByLabelText("Search by name"), "work");
  expect(table().queryByText("api")).toBeNull();
  await user.click(screen.getByText("Refresh"));
  expect(active.aborted).toBe(true);
  expect(screen.getByLabelText("Search by name")).toHaveValue("work");
  await user.clear(screen.getByLabelText("Search by name"));
  expect(await table().findByText("worker")).toBeVisible();
  await user.click(trigger());
  await user.click(option("ops"));
  resolve();
  expect(table().queryByText("worker")).toBeNull();
  expect(table().queryByText("late")).toBeNull();
  await user.click(option("dev"));
  expect(option("All namespaces")).toBeChecked();
  expect(await table().findByText("qa")).toBeVisible();
  await user.click(screen.getByLabelText("Search by name"));
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("supports manual namespaces on denied discovery, preserves scope across kinds and resets on switch", async () => {
  const { user, host } = await start(true);
  await user.click(trigger());
  expect(await screen.findByText(/Cannot list namespaces/)).toBeVisible();
  const input = screen.getByLabelText("Find namespace");
  await user.type(input, "../bad{Enter}");
  expect(option("All namespaces")).toBeChecked();
  await user.clear(input);
  await user.type(input, "finance{Enter}");
  expect(option("finance")).toBeChecked();
  expect(await table().findByText("finance")).toBeVisible();
  await user.keyboard("fin{Enter}");
  expect(option("finance")).toBeChecked();
  expect(option("fin")).toBeChecked();
  await user.click(option("fin"));
  await user.click(screen.getByRole("button", { name: "Nodes" }));
  expect(screen.getByText("Cluster-wide")).toBeVisible();
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({ view: { namespace: null } });
  await user.click(screen.getByRole("button", { name: "Pods" }));
  expect(trigger()).toHaveTextContent("finance");
  await user.click(screen.getByRole("button", { name: /^Cluster / }));
  await user.click(screen.getByText("new-cluster"));
  await screen.findByRole("table");
  expect(await table().findByText("qa")).toBeVisible();
  expect(trigger()).toHaveTextContent("All namespaces");
});

test("keeps keyboard navigation after clearing a manual namespace", async () => {
  const { user } = await start(true);
  await user.click(trigger());
  await screen.findByText(/Cannot list namespaces/);
  await user.keyboard("finance{Enter}{ArrowUp}");
  expect(option("finance")).toHaveFocus();
  await user.keyboard(" ");
  expect(screen.queryByRole("checkbox", { name: "finance" })).toBeNull();
  expect(screen.getByLabelText("Find namespace")).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(option("All namespaces")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(trigger()).toHaveFocus();
  expect(trigger()).toHaveAttribute("aria-expanded", "false");
});
