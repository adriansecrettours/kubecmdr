import { PanelSizes } from "./ResizeHandle";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it } from "vitest";
import { cleanup, screen, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Routes } from "./Routes";
import { fixtureHost, routesFrame } from "./fixtureHost.test-support";
import { routeFixture } from "./routeFixture.test-support";
afterEach(cleanup);
function setup() {
  const snapshot = routeFixture();
  const host = fixtureHost();
  host.subscribe.mockImplementation(async function* (req) {
    if (req.type !== "routes") return;
    const generation = req.view.generation;
    yield {
      ...routesFrame,
      generation,
      payload: { type: "routes" as const, snapshot: structuredClone(snapshot) },
    };
    yield {
      ...routesFrame,
      generation,
      sequence: 2,
      payload: { type: "end" as const },
    };
  });
  const kinds = [
    {
      id: "http",
      kind: "HTTPRoute",
      version: "v1",
      namespaced: true,
      plural: "httproutes",
      group: "gateway.networking.k8s.io",
      section: "Discovered",
      watchable: true,
    },
  ];
  render(
    <PanelSizes>
      <Routes
        connection="demo"
        kinds={kinds}
        host={host}
        choose={() => {}}
        namespaces={[]}
        gke={false}
      >
        <h1>Routes</h1>
      </Routes>
    </PanelSizes>,
  );
  return snapshot;
}
it("routes detail lifetime", async () => {
  const user = userEvent.setup();
  const snapshot = setup();
  expect(await screen.findByText("2 hostnames")).toBeVisible();
  expect(screen.queryByText("Gateway → Host")).toBeNull();
  expect(screen.getAllByText("api.example.com")).toHaveLength(1);
  expect(screen.getAllByText("/orders")).toHaveLength(2);
  const row = screen.getAllByText("/orders")[0].closest("button")!;
  row.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByText("orders-canary:8080")).toBeVisible();
  expect(screen.queryByText("private-token")).toBeNull();
  expect(screen.getAllByText("Accepted")).toHaveLength(2);
  expect(screen.getByText(/edge-1\/public/)).toBeVisible();
  expect(screen.getByText(/edge-2\/public/)).toBeVisible();
  const open = screen.getByRole("button", { name: "Open source" });
  await user.click(open);
  await user.click(await screen.findByLabelText("Close details"));
  expect(open).toHaveFocus();
  const search = screen.getByLabelText("Search routes");
  await user.type(search, "api.");
  expect(screen.getByText("1 hostname")).toBeVisible();
  snapshot.sources[0].rules[0].matches[0].path = "/changed";
  await user.click(screen.getByLabelText("Refresh"));
  await screen.findAllByText("/changed");
  expect(screen.queryByText("orders-canary:8080")).toBeNull();
  await user.type(search, "missing");
  expect(screen.getByText("No matching routes.")).toBeVisible();
});
it("distinguishes partial and unavailable results", async () => {
  const s = setup();
  s.issues.push({ kind: "Gateway", namespace: "edge", reason: "forbidden" });
  await userEvent.click(screen.getByLabelText("Refresh"));
  expect(await screen.findByText(/forbidden/)).toBeVisible();
  s.sources = [];
  await userEvent.click(screen.getByLabelText("Refresh"));
  expect(await screen.findByText("Routes unavailable.")).toBeVisible();
});
it("keeps different methods on the same path under one hostname", async () => {
  const s = setup();
  const rule = s.sources[0].rules[0];
  rule.matches[1] = { ...rule.matches[0], method: "GET" };
  await userEvent.click(screen.getByLabelText("Refresh"));
  await screen.findByText("2 hostnames");
  expect(document.querySelectorAll("tbody tr")).toHaveLength(2);
  expect(screen.getAllByText("/orders")).toHaveLength(4);
  await userEvent.type(screen.getByLabelText("Search routes"), "GET");
  expect(screen.getAllByText("/orders")).toHaveLength(2);
});
it("batches complete hostname rows", async () => {
  const s = setup();
  s.sources[0].rules[0].hosts = Array.from(
    { length: 300 },
    (_, i) => "host-" + i,
  );
  await userEvent.click(screen.getByLabelText("Refresh"));
  await screen.findByText("300 hostnames");
  expect(document.querySelectorAll("tbody tr")).toHaveLength(250);
  expect(document.querySelectorAll("tbody button")).toHaveLength(500);
  await userEvent.click(screen.getByText(/Show more/));
  expect(document.querySelectorAll("tbody tr")).toHaveLength(300);
});
it("only shows listener evidence for the selected hostname", async () => {
  const s = setup();
  s.sources[0].parents[0].listeners = [
    { host: "api.example.com", description: "api only" },
    { host: "app.example.com", description: "app only" },
  ];
  await userEvent.click(screen.getByLabelText("Refresh"));
  await userEvent.click((await screen.findAllByText("/orders"))[0]);
  expect(screen.getByText("api only")).toBeVisible();
  expect(screen.queryByText("app only")).toBeNull();
});

it("sums distinct running pods per hostname across matched services and namespaces", async () => {
  const { readFile } = await import("node:fs/promises");
  const { loadModel } = await import("./wasm");
  const host = fixtureHost();
  host.evaluate.mockImplementation(
    await loadModel(await readFile("crates/wasm/pkg/kubecmdr_wasm_bg.wasm")),
  );
  const snapshot = routeFixture();
  const rule = snapshot.sources[0].rules[0];
  rule.backends[1].namespace = "preview";
  rule.backends.push({
    ...rule.backends[0],
    serviceName: "alias",
    label: "alias:80",
  });
  snapshot.sources[0].rules.push({
    ...rule,
    hosts: ["redirect.example.com"],
    filters: ["RequestRedirect"],
  });
  const services = ["orders", "orders-canary", "preview", "alias"].map(
    (name, i) => ({
      kind: "Service",
      apiVersion: "v1",
      metadata: { name, uid: name, namespace: i === 1 ? "preview" : "shop" },
      spec: { selector: { app: i === 3 ? "orders" : name } },
    }),
  );
  const pods = services.slice(0, 3).map(({ metadata }) => ({
    apiVersion: "v1",
    kind: "Pod",
    metadata: { ...metadata, labels: { app: metadata.name } },
    spec: {
      containers: [
        {
          name: "app",
          resources: { requests: { cpu: "250m" }, limits: { cpu: "1" } },
        },
      ],
    },
    status: {
      phase: "Running",
      containerStatuses: [{ name: "app", state: { running: {} } }],
    },
  }));
  host.subscribe.mockImplementation(async function* (req): AsyncGenerator<
    import("./host").Frame
  > {
    if (req.type !== "routes" && req.type !== "view" && req.type !== "podUsage")
      return;
    const generation = req.view.generation;
    const base = { generation, subscription: req.type, sequence: 1 };
    if (req.type === "routes")
      yield { ...base, payload: { type: "routes", snapshot } };
    else if (req.type === "podUsage")
      yield {
        ...base,
        payload: {
          type: "podUsage",
          samples: pods.map(({ metadata }, i) => ({
            ...metadata,
            timestamp: new Date().toISOString(),
            containers: [{ name: "app", cpu: (i + 1) / 10, memory: 0.125 }],
          })),
        },
      };
    else
      yield {
        ...base,
        payload: {
          type: "change",
          change: {
            generation,
            type: "snapshot",
            objects: req.view.resource === "Pod" ? pods : services,
            resourceVersion: "1",
          },
        },
      };
    yield { ...base, sequence: 2, payload: { type: "end" } };
  });
  const kinds = ["Pod", "Service"].map((kind) => ({
    id: kind,
    kind,
    plural: kind.toLowerCase() + "s",
    group: "",
    version: "v1",
    namespaced: true,
    watchable: true,
    section: "generic",
  }));
  render(
    <PanelSizes>
      <Routes
        host={host}
        connection="demo"
        kinds={kinds}
        namespaces={[]}
        choose={() => {}}
        gke={false}
      >
        <h1>Routes</h1>
      </Routes>
    </PanelSizes>,
  );
  await screen.findByText("3 hostnames");
  expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(
    ["URL", "Matchers", "CPU", "Memory"],
  );
  expect(await screen.findAllByText("300m")).toHaveLength(2);
  expect(screen.getAllByText("256 Mi")).toHaveLength(2);
  const api = screen.getByText("api.example.com").closest("tr")!;
  expect(api.querySelector(".allocation-track > span")).toHaveStyle({
    width: "15%",
  });
  expect(api.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(api.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  expect(
    screen.getByText("redirect.example.com").closest("tr"),
  ).toHaveTextContent("——");
  await userEvent.click(screen.getByRole("button", { name: "CPU" }));
  expect(screen.getByRole("columnheader", { name: "CPU" })).toHaveAttribute(
    "aria-sort",
    "ascending",
  );
  expect(screen.getAllByRole("row").at(-1)).toHaveTextContent(
    "redirect.example.com",
  );
  await userEvent.type(screen.getByLabelText("Search routes"), "api.");
  expect(screen.getAllByText("300m")).toHaveLength(1);
});
