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
  expect(await screen.findByText("8 matches")).toBeVisible();
  const row = screen.getAllByText("/orders")[0].closest("tr")!;
  row.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByText("orders-canary:8080")).toBeVisible();
  expect(screen.queryByText("private-token")).toBeNull();
  await user.click(screen.getByText("Gateway → Host"));
  const open = screen.getByRole("button", { name: "Open source" });
  await user.click(open);
  await user.click(await screen.findByLabelText("Close details"));
  expect(open).toHaveFocus();
  const search = screen.getByLabelText("Search routes");
  await user.type(search, "api.");
  expect(screen.getByText("4 matches")).toBeVisible();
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
it("reveals collapsed hosts during search", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByText("8 matches");
  await user.click(screen.getByText("Gateway → Host"));
  const hosts = screen.getAllByRole("button", { name: /api.example.com/ });
  await user.click(hosts[0]);
  expect(hosts[0]).toHaveAttribute("aria-expanded", "false");
  await user.type(screen.getByLabelText("Search routes"), "canary");
  expect(hosts[0]).toHaveAttribute("aria-expanded", "true");
});
it("bounds initial rendering and keeps the full inventory searchable", async () => {
  const s = setup();
  s.sources[0].rules[0].hosts = Array.from(
    { length: 100 },
    (_, i) => "host-" + i,
  );
  await userEvent.click(screen.getByLabelText("Refresh"));
  await screen.findByText("400 matches");
  expect(document.querySelectorAll("tbody tr")).toHaveLength(250);
  await userEvent.click(screen.getByText(/Show more/));
  expect(document.querySelectorAll("tbody tr")).toHaveLength(400);
});
it("counts grouped matches across rendering batches", async () => {
  const s = setup();
  s.sources[0].rules[0].hosts = Array.from(
    { length: 100 },
    (_, i) => "host-" + i,
  );
  await userEvent.click(screen.getByLabelText("Refresh"));
  await screen.findByText("400 matches");
  await userEvent.click(screen.getByText("Gateway → Host"));
  expect(screen.getAllByText("200")).toHaveLength(2);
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
it("limits host headings as well as match rows", async () => {
  const s = setup();
  s.sources[0].rules[0].hosts = Array.from(
    { length: 300 },
    (_, i) => "host-" + i,
  );
  await userEvent.click(screen.getByLabelText("Refresh"));
  await screen.findByText("1200 matches");
  await userEvent.click(screen.getByText("Gateway → Host"));
  expect(document.querySelectorAll(".route-host").length).toBeLessThanOrEqual(
    250,
  );
});
