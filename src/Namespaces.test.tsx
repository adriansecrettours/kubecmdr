import "@testing-library/jest-dom/vitest";
import { readFile } from "node:fs/promises";
import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import configurationCases from "../fixtures/configuration.json";
import { App } from "./App";
import { fixtureHost } from "./fixtureHost.test-support";
import type { Host, Frame } from "./host";
import { loadModel } from "./wasm";

afterEach(cleanup);
let evaluate: Host["evaluate"];
beforeAll(async () => {
  evaluate = await loadModel(await readFile("crates/wasm/pkg/kubecmdr_wasm_bg.wasm"));
});

async function start(denied = false, resource?: string) {
  const host = fixtureHost();
  if (resource) host.extraKinds.push({
    id: "config", group: "", version: "v1", namespaced: true, watchable: true,
    section: "Configuration", kind: resource, plural: resource.toLowerCase() + "s",
  });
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
    if (req.type !== "view" && req.type !== "namespaces") return;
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
  host.evaluate.mockImplementation(evaluate);
  render(<App host={host} />);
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
  const usageScopes = host.subscribe.mock.calls.flatMap(([r]) => r.type === "podUsage" ? [r.view.namespace] : []);
  expect(usageScopes.slice(-2).sort()).toEqual(["dev", "ops"]);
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
  const lastView = host.subscribe.mock.calls.filter(([req]) => req.type === "view").at(-1)?.[0];
  expect(lastView).toMatchObject({ view: { resource: "n", namespace: null } });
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

test("failed_pods_open_filtered_table and recovery leaves a clearable empty list", async () => {
  const { host, user } = await start();
  await user.click(trigger());
  await user.click(option("dev"));
  await user.keyboard("{Escape}");
  await user.type(screen.getByLabelText("Search by name"), "previous");
  const original = host.subscribe.getMockImplementation()!;
  let recover!: () => void;
  const recovered = new Promise<void>((done) => (recover = done));
  host.subscribe.mockImplementation(async function* (req, signal): AsyncGenerator<Frame> {
    if (req.type === "workloads") {
      yield {
        subscription: "summary",
        generation: req.view.generation,
        sequence: 1,
        payload: {
          type: "workloads",
          allocations: {},
          charts: [
            {
              kind: "Pod",
              resource: "p",
              counts: { failed: 2, pending: 1 },
              error: null,
            },
          ],
        },
      };
      return;
    }
    if (req.type !== "view" || req.view.resource !== "p") return yield* original(req, signal);
    const { generation, namespace } = req.view;
    const objects = ["dev", "ops", "qa"]
      .filter((ns) => !namespace || ns === namespace)
      .map((ns) => ({
        kind: "Pod",
        apiVersion: "v1",
        metadata: { namespace: ns, name: ns + "-api", uid: ns },
        status: { phase: ns === "qa" ? "Pending" : "Failed" },
      }));
    const base = { generation, subscription: "live" };
    yield {
      ...base,
      sequence: 1,
      payload: {
        type: "change",
        change: {
          generation,
          type: "snapshot",
          resourceVersion: "1",
          objects,
        },
      },
    };
    await recovered;
    for (const [i, pod] of objects.entries()) {
      if (signal.aborted) return;
      yield {
        ...base,
        sequence: i + 2,
        payload: {
          type: "change",
          change: {
            generation,
            type: "upsert",
            resourceVersion: String(i + 2),
            object: { ...pod, status: { phase: "Running" } },
          },
        },
      };
    }
  });
  const button = (name: string) => screen.getByRole("button", { name });
  await user.click(button("Info"));
  button("Pods, Failed, 2").focus();
  await user.keyboard("{Enter}");
  const clear = await screen.findByRole("button", {
    name: "Clear Failed filter",
  });
  expect(clear).toBeVisible();
  expect(host.evaluate).toHaveBeenCalledWith(
    expect.objectContaining({
      query: expect.objectContaining({
        namespace: null,
        search: "",
        workloadStatus: "failed",
      }),
    }),
  );
  expect(trigger()).toHaveTextContent("All namespaces");
  expect(await table().findByText("ops-api")).toBeVisible();
  expect(table().queryByText("qa-api")).toBeNull();
  const search = screen.getByLabelText("Search by name");
  await user.type(search, "dev");
  expect(table().queryByText("ops-api")).toBeNull();
  await user.clear(search);
  await user.click(button("Name"));
  await user.click(button("dev-api"));
  await user.click(button("Close details"));
  await user.click(button("Refresh"));
  expect(await table().findByText("dev-api")).toBeVisible();
  expect(table().queryByText("qa-api")).toBeNull();
  await user.click(trigger());
  await user.click(option("qa"));
  expect(await screen.findByText("No matching resources.")).toBeVisible();
  await user.click(option("All namespaces"));
  await user.keyboard("{Escape}");
  expect(await table().findByText("ops-api")).toBeVisible();
  recover();
  expect(await screen.findByText("No matching resources.")).toBeVisible();
  await user.click(clear);
  expect(await table().findByText("ops-api")).toBeVisible();
  expect(table().getByText("dev-api")).toBeVisible();
  expect(table().getByText("qa-api")).toBeVisible();
});

function namespaceUsage(host: ReturnType<typeof fixtureHost>, kind?: string) {
  const pod = (namespace: string, name: string, phase = "Running") => ({
    apiVersion: "v1", kind: "Pod",
    metadata: {
      namespace, name, uid: namespace + "-" + name,
      ownerReferences: name === "api"
        ? [{ apiVersion: "apps/v1", kind: "ReplicaSet", uid: "rs", controller: true }]
        : [],
    },
    spec: { containers: [{ name: "app", resources: {
      requests: { cpu: "250m", memory: "128Mi" }, limits: { cpu: "1", memory: "1Gi" },
    } }] },
    status: { phase, containerStatuses: [{ name: "app", state: { running: {} } }] },
  });
  const pods = [
    pod("dev", "api"), pod("dev", "standalone"), pod("ops", "api"),
    pod("dev", "finished", "Succeeded"), pod("dev", "failed", "Failed"), pod("dev", "starting", "Pending"),
  ];
  const namespaces = ["dev", "ops", "qa"].map(name => ({
    apiVersion: "v1", kind: "Namespace", metadata: { name, uid: "ns-" + name },
    status: { phase: "Active" },
  }));
  const example = configurationCases.find(({ object }) => object.kind === kind);
  const config = [["dev", "primary"], ["dev", "secondary"], ["ops", "operations"], ["qa", "empty"]]
    .map(([namespace, name]) => ({ ...example?.object, metadata: { namespace, name, uid: name } }));
  let update!: () => void;
  const changed = new Promise<void>(resolve => { update = resolve; });
  host.subscribe.mockImplementation(async function* (req): AsyncGenerator<Frame> {
    if (req.type !== "view" && req.type !== "podUsage") return;
    const { generation, resource } = req.view;
    const base = { generation, sequence: 1, subscription: resource };
    if (req.type === "podUsage") {
      const samples = pods.map(({ metadata }, i) => ({
        ...metadata, timestamp: new Date().toISOString(),
        containers: [{ name: "app", cpu: i === 2 ? 0.8 : 0.125, memory: 0.25 }],
      }));
      yield { ...base, payload: { type: "podUsage", samples } };
      return;
    }
    yield { ...base, payload: { type: "change", change: {
      type: "snapshot", generation, resourceVersion: "1", objects: resource === "ns" ? namespaces : resource === "config" ? config : pods,
    } } };
    const livePods = kind && resource === "p";
    if (livePods) {
      await changed;
      yield { ...base, sequence: 2, payload: { type: "change", change: {
        type: "upsert", generation, resourceVersion: "2", object: pod("dev", "starting"),
      } } };
    }
    yield { ...base, sequence: livePods ? 3 : 2, payload: { type: "end" } };
  });
  return update;
}

test.each(["ResourceQuota", "LimitRange"])("%s shows namespace usage alongside configuration", async kind => {
  const { host, user } = await start(false, kind);
  const update = namespaceUsage(host, kind);
  await user.click(screen.getByRole("button", { name: kind + "s" }));
  const row = (name: string) => table().getByText(name).closest("tr")!;
  await table().findByText("primary");
  const cpu = await within(row("primary")).findByText("250m");
  const { cells } = configurationCases.find(({ object }) => object.kind === kind)!;
  expect(table().getAllByRole("columnheader").map(h => h.textContent)).toEqual([
    "Name", "Namespace", ...cells.map(([label]) => label), "CPU", "Memory", "Age",
  ]);
  for (const [, value] of cells) expect(within(row("primary")).getByText(value)).toBeVisible();
  expect(cpu.querySelector(".allocation-track > span")).toHaveStyle({ width: "12.5%" });
  expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  expect(within(row("primary")).getByText("512 Mi").querySelector(".allocation-track > span")).toHaveStyle({ width: "25%" });
  expect(row("secondary")).toHaveTextContent("250m512 Mi");
  expect(row("operations")).toHaveTextContent("800m256 Mi");
  expect(row("empty")).toHaveTextContent("——");
  await user.click(table().getByRole("button", { name: "Memory" }));
  expect(table().getAllByRole("row")[1]).toBe(row("operations"));
  await user.click(table().getByRole("button", { name: "CPU" }));
  expect(table().getAllByRole("row")[3]).toBe(row("operations"));
  expect(table().getAllByRole("row")[4]).toBe(row("empty"));
  update();
  expect(await within(row("primary")).findByText("375m")).toBeVisible();
  expect(row("secondary")).toHaveTextContent("375m768 Mi");
  expect(row("operations")).toHaveTextContent("800m256 Mi");
});

test("Namespaces sums running pods regardless of owner and isolates same-name pods", async () => {
  const { host, user } = await start();
  await user.click(trigger());
  await user.click(option("dev"));
  await user.keyboard("{Escape}");
  namespaceUsage(host);
  await user.click(screen.getByRole("button", { name: "Namespaces" }));
  const dev = (await table().findByText("dev")).closest("tr")!;
  expect(await within(dev).findByText("250m")).toBeVisible();
  expect(within(dev).getByText("512 Mi")).toBeVisible();
  expect(dev.querySelector(".allocation-track > span")).toHaveStyle({ width: "12.5%" });
  expect(dev.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(dev.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  expect(table().getByText("ops").closest("tr")).toHaveTextContent("800m256 Mi");
  expect(table().getByText("qa").closest("tr")!.querySelector(".allocation-track")).toBeNull();
  await user.click(table().getByRole("button", { name: "Memory" }));
  expect(table().getAllByRole("row")[1]).toHaveTextContent("ops");
  await user.click(table().getByRole("button", { name: "CPU" }));
  expect(table().getAllByRole("row")[1]).toBe(dev);
  expect(table().getAllByRole("row")[3]).toHaveTextContent("qa");
});

test.each(["ConfigMap", "Secret"])("%s usage counts each running pod once per referenced object", async kind => {
  const secret = kind === "Secret";
  const { host, user } = await start(false, secret ? undefined : kind);
  const object = (name: string, namespace = "dev") => ({
    apiVersion: "v1", kind, metadata: { name, namespace, uid: namespace + "-" + name, resourceVersion: "1" },
    ...(secret ? { type: "kubernetes.io/dockerconfigjson", keys: [".dockerconfigjson"] } : {}),
  });
  const objects = [object("shared"), object("shared", "ops"), object("extra"), object("unused")];
  const pod = (name: string, namespace = "dev", phase = "Running") => ({
    apiVersion: "v1", kind: "Pod", metadata: { name, namespace, uid: namespace + "-" + name },
    spec: {
      containers: [{
        name: "app", resources: { requests: { cpu: "250m", memory: "128Mi" }, limits: { cpu: "1", memory: "1Gi" } },
        envFrom: [{ configMapRef: { name: "shared" } }, { secretRef: { name: "shared" } }],
      }],
      volumes: name === "api" ? [
        { name: "repeat", configMap: { name: "shared" } },
        { name: "repeat-secret", secret: { secretName: "shared" } },
        { name: "combined", projected: { sources: [{ configMap: { name: "extra" } }, { secret: { name: "extra" } }] } },
      ] : [],
    },
    status: { phase, containerStatuses: [{ name: "app", state: { running: {} } }] },
  });
  const pods = [pod("api"), pod("worker"), pod("api", "ops"), pod("done", "dev", "Succeeded"), pod("waiting", "dev", "Pending")];
  let change!: () => void;
  const changed = new Promise<void>(resolve => { change = resolve; });
  host.subscribe.mockImplementation(async function* (req): AsyncGenerator<Frame> {
    if (req.type !== "view" && req.type !== "podUsage") return;
    const { generation, resource } = req.view;
    const base = { generation, sequence: 1, subscription: resource };
    if (req.type === "podUsage") {
      const samples = pods.map(({ metadata }, i) => ({
        ...metadata, timestamp: new Date().toISOString(),
        containers: [{ name: "app", cpu: (i + 1) / 8, memory: 0.25 }],
      }));
      yield { ...base, payload: { type: "podUsage", samples } };
      return;
    }
    yield { ...base, payload: { type: "change", change: {
      type: "snapshot", generation, resourceVersion: "1", objects: resource === "p" ? pods : objects,
    } } };
    if (resource !== "p") {
      yield { ...base, sequence: 2, payload: { type: "end" } };
      return;
    }
    await changed;
    const worker = pod("worker");
    worker.spec.containers[0].envFrom = [];
    yield { ...base, sequence: 2, payload: { type: "change", change: {
      type: "upsert", generation, resourceVersion: "2", object: worker,
    } } };
    yield { ...base, sequence: 3, payload: { type: "end" } };
  });
  host.call.mockClear();
  await user.click(screen.getByRole("button", { name: kind + "s" }));
  await table().findByText("extra");
  const row = (name: string, ns = "dev") => table().getAllByText(name)
    .map(node => node.closest("tr")!).find(tr => tr.cells[1].textContent === ns)!;
  const cpu = await within(row("shared")).findByText("375m");
  expect(row("shared")).toHaveTextContent("375m512 Mi");
  expect(row("shared", "ops")).toHaveTextContent("375m256 Mi");
  expect(row("extra")).toHaveTextContent("125m256 Mi");
  expect(row("unused")).toHaveTextContent("——");
  expect(cpu.querySelector(".allocation-track > span")).toHaveStyle({ width: "18.75%" });
  expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  expect(within(row("shared")).getByText("512 Mi").querySelector(".allocation-track > span")).toHaveStyle({ width: "25%" });
  if (secret) expect(row("shared")).toHaveTextContent("kubernetes.io/dockerconfigjson1");
  await user.click(table().getByRole("button", { name: "CPU" }));
  expect(table().getAllByRole("row")[1]).toBe(row("extra"));
  await user.click(table().getByRole("button", { name: "Memory" }));
  await user.click(table().getByRole("button", { name: "Memory" }));
  expect(table().getAllByRole("row")[1]).toBe(row("shared"));
  expect(table().getAllByRole("row")[4]).toBe(row("unused"));
  change();
  expect(await within(row("shared")).findByText("125m")).toBeVisible();
  expect(row("shared", "ops")).toHaveTextContent("375m256 Mi");
  expect(host.call.mock.calls.some(([cmd]) => cmd.type === "revealSecret" || cmd.type === "details")).toBe(false);
});
