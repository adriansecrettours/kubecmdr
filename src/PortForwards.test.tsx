import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { fixtureHost } from "./fixtureHost.test-support";

afterEach(cleanup);
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

async function setup(mode: "desktop" | "localWeb" | "hosted" = "localWeb") {
  const host = fixtureHost(mode);
  host.extraKinds.push({
    section: "Network",
    group: "",
    version: "v1",
    namespaced: true,
    watchable: true,
    id: "svc",
    kind: "Service",
    plural: "services",
  });
  const evaluate = host.evaluate.getMockImplementation()!;
  host.evaluate.mockImplementation(async (input) => {
    const result = await evaluate(input);
    const row = result.rows.find((r) => r.name === "api");
    if (row) {
      const portEntries = [80, 443, 5432, 8080, 9090].map((port) => ({
        port,
        label: port + "/TCP",
        protocol: "TCP",
        target: null,
      }));
      row.pod = {
        ports: portEntries.map((p) => p.label),
        containers: [],
        controlledBy: null,
        portEntries,
      };
      row.service = {
        clusterIp: "None",
        externalIp: "—",
        ports: "80:30080/TCP, 80/UDP",
        portEntries: [
          { port: 80, protocol: "TCP", label: "80:30080/TCP", target: "web" },
          { port: 80, protocol: "UDP", label: "80/UDP", target: null },
        ],
      };
    }
    return result;
  });
  const user = userEvent.setup();
  render(<App host={host} />);
  if (mode === "hosted") {
    await user.click(await screen.findByText("old@example.org"));
    await user.type(await screen.findByLabelText("Project ID"), "prod");
    await user.type(screen.getByLabelText("Location"), "us");
    await user.type(screen.getByLabelText("Cluster name"), "finance");
    await user.click(screen.getByText("Connect"));
  } else await user.click(await screen.findByText("old-cluster"));
  await screen.findByText("api");
  return { user, host };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
test("forwards_a_service_without_selecting_its_row", async () => {
  const { user, host } = await setup();
  await user.click(button("Services"));
  const port = await screen.findByRole("button", { name: "80:30080/TCP" });
  expect(port).toHaveClass("forward-port");
  expect(port).not.toHaveClass("active");
  expect(screen.getByText("80/UDP").closest("button")).toBeNull();
  await user.click(port);
  const dialog = within(screen.getByRole("dialog", { name: "Forward port" }));
  expect(dialog.getByText(/Service .*api/)).toBeVisible();
  expect(dialog.getByText(/prod .*us .*old .*default/)).toBeVisible();
  expect(dialog.getByText(/web/)).toBeVisible();
  expect(dialog.getByLabelText("Open in browser")).not.toBeChecked();
  await user.click(button("Start forwarding"));
  expect(host.call).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "startForward",
      remote: 80,
      local: null,
      scheme: "http",
    }),
  );
  expect(port.textContent).toBe("80:30080/TCP → :51001");
  expect(port).toHaveClass("active");
  expect(port.childElementCount).toBe(0);
  expect(host.openForward).not.toHaveBeenCalled();
  await user.click(button("Close"));
  expect(port).toHaveFocus();
  await user.keyboard("{Enter}");
  await user.click(button("Copy"));
  expect(await navigator.clipboard.readText()).toBe("127.0.0.1:51001");
  await user.keyboard("{Escape} ");
  await user.click(button("Open"));
  expect(host.openForward).toHaveBeenCalledOnce();
  await user.click(button("Close"));
  expect(port.closest("tr")).toHaveAttribute("aria-selected", "false");
  expect(host.call).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "details" }),
  );
  await user.click(button("Pods"));
  expect(await screen.findByRole("button", { name: "80/TCP" })).not.toHaveClass(
    "active",
  );
  await user.click(screen.getByLabelText(/^Namespaces /));
  await user.type(
    screen.getByLabelText("Find namespace"),
    "other{Enter}{Escape}",
  );
  expect(screen.getByLabelText("Namespaces other")).toBeVisible();
  await user.click(button(/Port Forwards 1/));
  expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(
    [
      "Resource",
      "Namespace",
      "Remote port",
      "Local address",
      "Status",
      "Actions",
    ],
  );
  for (const name of [
    "Service / api",
    "default",
    "80/TCP",
    "127.0.0.1:51001",
    "Active",
  ])
    expect(screen.getByText(name)).toBeVisible();
  await user.click(button("Stop"));
  expect(screen.getByText(/Pods or Services/)).toBeVisible();
  await user.click(button("Services"));
  expect(
    await screen.findByRole("button", { name: "80:30080/TCP" }),
  ).not.toHaveClass("active");
});

test("validates decimal ports, locks pending starts and retains a forward when opening fails", async () => {
  const { user, host } = await setup("desktop");
  const port = button("443/TCP");
  await user.click(port);
  expect(screen.getByLabelText("Browser protocol")).toHaveValue("https");
  const field = screen.getByLabelText("Local port");
  for (const value of ["0", "65536", "1e3", "1.5", "-1"]) {
    await user.clear(field);
    await user.type(field, value + "{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent(/65535/);
  }
  expect(host.call).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "startForward" }),
  );
  await user.clear(field);
  await user.type(field, "65535");
  let reject!: (e: Error) => void;
  host.call.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
  await user.dblClick(button("Start forwarding"));
  expect(button("Start forwarding")).toBeDisabled();
  expect(
    host.call.mock.calls.filter(([cmd]) => cmd.type === "startForward"),
  ).toHaveLength(1);
  reject(new Error("Port in use"));
  expect(await screen.findByText("Port in use")).toBeVisible();
  host.openForward.mockRejectedValueOnce(new Error("Blocked"));
  await user.click(screen.getByLabelText("Open in browser"));
  await user.click(button("Start forwarding"));
  expect(await screen.findByText(/blocked/i)).toBeVisible();
  expect(button("Open")).toBeEnabled();
  await user.click(button("Open"));
  expect(screen.queryByText(/blocked/i)).toBeNull();
  expect(port).toHaveTextContent("443/TCP → :65535");
  await user.click(button("Stop"));
  expect(port).toHaveFocus();
  await user.click(port);
  await user.type(screen.getByLabelText("Local port"), "65535{Enter}");
  expect(port).toHaveTextContent("443/TCP → :65535");
});

test("defaults by remote port and cancels before submission", async () => {
  const { user, host } = await setup();
  for (const remote of [8080, 9090]) {
    const port = button(remote + "/TCP");
    await user.click(port);
    expect(screen.getByLabelText("Browser protocol")).toHaveValue("http");
    await user.keyboard("{Escape}");
    expect(port).toHaveFocus();
  }
  await user.click(button("5432/TCP"));
  expect(screen.getByLabelText("Browser protocol")).toHaveValue("tcp");
  expect(screen.getByLabelText("Open in browser")).toBeDisabled();
  await user.click(button("Cancel"));
  expect(host.call).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "startForward" }),
  );
  await user.click(button("5432/TCP"));
  await user.click(button("Start forwarding"));
  expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
});

test("hosted sessions keep port labels plain", async () => {
  const { host } = await setup("hosted");
  expect(screen.getByText(/80\/TCP,/).closest("button")).toBeNull();
  expect(screen.queryByText(/Port Forwards/)).toBeNull();
  expect(host.call).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "listForwards" }),
  );
});
