import "@testing-library/jest-dom/vitest";
import { readFile } from "node:fs/promises";
import { loadModel } from "./wasm";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { readFileSync } from "node:fs";
import { configurationHeaders } from "./Explorer";
import configurationCases from "../fixtures/configuration.json";
import { fixtureHost, volumeFixture } from "./fixtureHost.test-support";
import type { Host, Reply } from "./host";
beforeEach(stubPanelStorage);
import { startShell } from "./shellSession";
vi.mock("./shellSession", () => ({ startShell: vi.fn() }));
vi.mock("./ShellTerminal", () => ({
  ShellTerminal: ({ visible }: { visible: boolean }) => <div hidden={!visible}>Fixture terminal</div>,
}));
afterEach(cleanup);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
// jsdom has no native dialog lifecycle.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

const picker = () => screen.getByRole("button", { name: /^Cluster / });
async function openSave(user: ReturnType<typeof userEvent.setup>) {
  await user.click(picker());
  await user.click(screen.getByRole("menuitem", { name: /Save current cluster/ }));
}
async function connectUnsaved(
  user: ReturnType<typeof userEvent.setup>,
  host: Host,
) {
  render(<App host={host} />);
  await user.click(await screen.findByText("Kubeconfig"));
  await user.click(await screen.findByText("context"));
  await screen.findByText("api");
}

test("shows only the cluster alias until the selector opens with full connection details", async () => {
  const user = userEvent.setup();
  render(<App host={fixtureHost("localWeb")} />);
  await user.click(await screen.findByText("old-cluster"));
  const header = within(screen.getByRole("banner"));
  const trigger = await header.findByRole("button", { name: /^Cluster / });
  expect(within(trigger).getByTitle("old-cluster")).toBeVisible();
  expect(trigger).toHaveTextContent(/^old-cluster$/);
  expect(trigger).toHaveAccessibleName("Cluster old-cluster");
  expect(header.queryByTitle(/example.org|prod|DNS/)).toBeNull();
  expect(header.getByText("Local web")).toBeVisible();
  expect(header.getByText("YAML editing available")).toBeVisible();
  expect(header.getAllByRole("button")).toEqual([
    header.getByRole("button", { name: "About kubecmdr" }),
    picker(),
  ]);
  await user.click(picker());
  const current = screen.getByRole("menuitemradio", { checked: true, name: /old-cluster/ });
  expect(current).toHaveFocus();
  expect(within(current).getByText("old@example.org · prod / us / old / DNS")).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: /Save current/ })).toBeNull();
  await user.keyboard("{ArrowDown}");
  const next = screen.getByRole("menuitemradio", { checked: false, name: /new-cluster/ });
  expect(next).toHaveFocus();
  expect(within(next).getByText("new@example.org · prod / us / new / DNS")).toBeVisible();
  await user.keyboard("{End}");
  expect(screen.getByRole("menuitem", { name: "Disconnect" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(picker()).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  await user.click(screen.getByLabelText("Search by name"));
  expect(screen.queryByRole("menu")).toBeNull();
});

test("cancels the focused save popover on Escape or outside interaction", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await connectUnsaved(user, host);
  const save = picker();
  await openSave(user);
  const field = screen.getByLabelText("Display name");
  expect(field).toHaveFocus();
  await user.keyboard(" draft{Escape}");
  expect(save).toHaveFocus();
  expect(save).toHaveAttribute("aria-expanded", "false");
  await openSave(user);
  expect(screen.getByLabelText("Display name")).toHaveValue("context");
  await user.click(screen.getByLabelText("Search by name"));
  expect(screen.queryByLabelText("Display name")).toBeNull();
  expect(screen.getByLabelText("Search by name")).toHaveFocus();
  expect(host.call).not.toHaveBeenCalledWith(expect.objectContaining({ type: "saveConnection" }));
});

test("reports save errors in place and retries without restarting the current view", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await connectUnsaved(user, host);
  await screen.findByText("api");
  const signal = host.signals[0];
  await openSave(user);
  const dialog = within(screen.getByRole("dialog", { name: "Save connection" }));
  const field = dialog.getByLabelText("Display name");
  await user.clear(field);
  host.call.mockRejectedValueOnce(new Error("Cannot write profile"));
  await user.type(field, "  Finance {Enter}");
  expect(await dialog.findByRole("alert")).toHaveTextContent("Cannot write profile");
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.click(dialog.getByRole("button", { name: "Save connection" }));
  expect(host.call).toHaveBeenLastCalledWith({
    type: "saveConnection",
    label: "Finance",
    selection: { type: "local", source: "file", context: "context" },
  });
  expect(await screen.findByText("Saved")).toBeInTheDocument();
  expect(picker()).toHaveFocus();
  expect(picker()).toHaveTextContent("Finance");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(signal.aborted).toBe(false);
  expect(screen.getByText("api")).toBeVisible();
});

test("keeps a failed draft when the user leaves the popover before saving finishes", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await connectUnsaved(user, host);
  await screen.findByText("api");
  await openSave(user);
  let reject!: (error: Error) => void;
  host.call.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
  const field = screen.getByLabelText("Display name");
  await user.clear(field);
  await user.type(field, "Finance{Enter}");
  const search = screen.getByLabelText("Search by name");
  await user.click(search);
  expect(screen.queryByRole("dialog")).toBeNull();
  reject(new Error("Cannot write profile"));
  expect(await screen.findByText("Save failed")).toHaveAttribute("title", "Cannot write profile");
  expect(picker()).toHaveAccessibleName("Cluster context · Save failed");
  expect(search).toHaveFocus();
  expect(screen.queryByRole("dialog")).toBeNull();
  await openSave(user);
  expect(screen.getByLabelText("Display name")).toHaveValue("Finance");
  expect(screen.getByRole("alert")).toHaveTextContent("Cannot write profile");
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.keyboard("{Enter}");
  expect(await screen.findByText("Saved")).toBeInTheDocument();
  expect(picker()).toHaveFocus();
  expect(picker()).toHaveTextContent("Finance");
});

test("drops late frames and clears logs on account switch", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  await user.click(await screen.findByText("Logs"));
  expect(await screen.findByText("old log")).toBeVisible();
  const previousSignal = host.signals.at(-1)!;
  await user.click(picker());
  await user.click(await screen.findByText("new-cluster"));
  host.release();
  expect(await screen.findByText("new-cluster")).toBeVisible();
  expect(await screen.findByText("api")).toBeVisible();
  expect(screen.queryByText("old log")).toBeNull();
  expect(screen.queryByText("late")).toBeNull();
  expect(previousSignal.aborted).toBe(true);
});

function shellFixture(mode: "desktop" | "hosted" = "desktop") {
  const host = fixtureHost(mode);
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async (command) => {
    const reply = await call(command);
    if (reply.type === "details") {
      reply.object = {
        metadata: reply.object.metadata,
        spec: { containers: [{ name: "proxy" }] },
        status: { containerStatuses: [{ name: "proxy", state: { running: {} } }] },
      };
    }
    return reply;
  });
  return host;
}

test("shell_dock_lifetime", async () => {
  const user = userEvent.setup();
  const close = vi.fn();
  const host = shellFixture();
  const start = vi.mocked(startShell);
  start.mockReset();
  start.mockReturnValue({
    signal: new AbortController().signal,
    events: { async *[Symbol.asyncIterator]() {} },
    input: vi.fn(),
    resize: vi.fn(),
    close,
  });
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  const inspector = within(await screen.findByRole("complementary"));
  await user.click(await inspector.findByRole("button", { name: "Containers" }));
  await user.click(await screen.findByRole("button", { name: "Start Pod Shell" }));
  const details = host.call.mock.calls.find(([cmd]) => cmd.type === "details")?.[0];
  expect(details?.type).toBe("details");
  if (details?.type === "details") expect(startShell).toHaveBeenCalledWith(host, details.object, "proxy");
  expect(screen.getByRole("tab", { name: /api.*proxy/ })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Collapse Pod shells" }));
  expect(screen.getByRole("button", { name: "Expand Pod shells" })).toHaveTextContent("1 shell");
  expect(screen.getByText("Fixture terminal")).not.toBeVisible();
  await user.click(screen.getByRole("button", { name: "Namespaces All namespaces" }));
  await user.type(screen.getByLabelText("Find namespace"), "default{Enter}{Escape}");
  await user.click(within(screen.getByRole("navigation")).getByRole("button", { name: "Nodes" }));
  await user.click(screen.getByRole("button", { name: "Expand Pod shells" }));
  expect(screen.getByText("Fixture terminal")).toBeVisible();
  expect(close).not.toHaveBeenCalled();
  expect(startShell).toHaveBeenCalledTimes(1);
  await user.click(picker());
  await user.click(await screen.findByText("new-cluster"));
  expect(await screen.findByText("api")).toBeVisible();
  expect(screen.queryByRole("tablist", { name: "Pod shells" })).toBeNull();
  expect(close).toHaveBeenCalledTimes(1);
});

test("hides Pod shell launch for an authenticated hosted session", async () => {
  const user = userEvent.setup();
  const host = shellFixture("hosted");
  render(<App host={{ ...host, session: { mode: "hosted", signal: new AbortController().signal } }} />);
  await user.click(await screen.findByText("old@example.org"));
  await user.type(await screen.findByLabelText("Project ID"), "prod");
  await user.type(screen.getByLabelText("Location"), "us");
  await user.type(screen.getByLabelText("Cluster name"), "finance");
  await user.click(screen.getByText("Connect"));
  await user.click(await screen.findByText("api"));
  const inspector = within(await screen.findByRole("complementary"));
  await user.click(await inspector.findByRole("button", { name: "Containers" }));
  expect(await screen.findByText("proxy", { selector: "strong" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Start Pod Shell" })).toBeNull();
});

const sidebarHandle = () => screen.getByRole("separator", { name: /sidebar/i });
const detailsHandle = () => screen.getByRole("separator", { name: /details/i });

test.each([true, false])("shows one Events entry with events.k8s.io available=%s", async (modern) => {
  const user = userEvent.setup();
  const host = fixtureHost();
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async (cmd) => {
    const reply = await call(cmd);
    if (reply.type === "kinds") {
      const event = { ...reply.kinds[0], section: "Cluster", kind: "Event", plural: "events" };
      reply.kinds.push({ ...event, id: "legacy" });
      if (modern) reply.kinds.push({ ...event, group: "events.k8s.io", id: "modern" });
    }
    return reply;
  });
  await connectUnsaved(user, host);
  const nav = within(screen.getByRole("navigation"));
  expect(nav.getAllByRole("button", { name: /^Events/ })).toHaveLength(1);
  await user.click(nav.getByRole("button", { name: "Events" }));
  await user.click(screen.getByLabelText("Hide sidebar"));
  await user.click(screen.getByLabelText("Resource kind"));
  expect(screen.getAllByRole("button", { name: /^Events/ })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Events", current: true })).toHaveValue(modern ? "modern" : "legacy");
});

function discoveryHost() {
  const host = fixtureHost();
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async (cmd) => {
    const reply = await call(cmd);
    if (reply.type === "kinds") {
      const base = reply.kinds.find((k) => k.id === "cr")!;
      reply.kinds.push(
        { ...base, id: "beta", version: "v2beta1" },
        { ...base, id: "other", group: "example.io" },
        { ...base, id: "core", group: "", kind: "Binding", plural: "bindings" },
        { ...base, id: "alert", kind: "Alert", plural: "alerts" },
      );
    }
    return reply;
  });
  return host;
}

test("groups discovered kinds by full API prefix and keeps versions distinct while filtering", async () => {
  const user = userEvent.setup();
  const host = discoveryHost();
  await connectUnsaved(user, host);
  const nav = within(screen.getByRole("navigation"));
  const prefixes = () => nav.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
  const labels = () => nav.getAllByRole("button").map((b) => b.textContent);
  expect(prefixes()).toEqual(["core", "example.io", "example.org"]);
  expect(labels()).toEqual([
    "Info",
    "Nodes",
    "Pods",
    "Port Forwards 0",
    "Secrets",
    "Binding",
    "Thing",
    "Alert",
    "Thing · v1",
    "Thing · v2beta1",
  ]);
  expect(nav.getByRole("button", { name: "Binding · core/v1" })).toHaveTextContent(/^Binding$/);
  const filter = nav.getByLabelText("Filter kinds");
  await user.type(filter, "Example.ORG");
  expect(prefixes()).toEqual(["example.org"]);
  expect(labels()).toEqual(["Alert", "Thing · v1", "Thing · v2beta1"]);
  await user.type(filter, "/v2");
  expect(labels()).toEqual(["Thing · v2beta1"]);
  const fullName = "Thing · example.org/v2beta1";
  const beta = nav.getByRole("button", { name: fullName });
  expect(beta).toHaveAttribute("title", fullName);
  await user.click(beta);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(fullName);
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({
    view: { resource: "beta" },
  });
  await user.clear(filter);
  await user.type(filter, "thinG");
  expect(prefixes()).toEqual(["example.io", "example.org"]);
  expect(nav.getByRole("button", { name: fullName, current: true })).toBeVisible();
});

test("keeps all API groups in the compact picker when the sidebar is filtered and hidden", async () => {
  const user = userEvent.setup();
  await connectUnsaved(user, discoveryHost());
  await user.type(screen.getByLabelText("Filter kinds"), "pod");
  await user.click(screen.getByLabelText("Hide sidebar"));
  const select = screen.getByLabelText("Resource kind");
  await user.click(select);
  const groups = screen.getAllByRole("group");
  expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual(["core", "example.io", "example.org"]);
  const fullName = "Thing · example.org/v1";
  const option = within(groups[2]).getByRole("button", { name: fullName });
  expect(option).toHaveTextContent(/^Thing · v1$/);
  expect(option).toHaveAttribute("title", fullName);
  await user.click(option);
  expect(screen.getByLabelText("Resource kind")).toHaveAttribute("title", fullName);
  expect(await screen.findByText("No resources in this scope.")).toBeVisible();
  await user.click(screen.getByLabelText("Show sidebar"));
  await user.clear(screen.getByLabelText("Filter kinds"));
  expect(screen.getByRole("button", { name: fullName, current: true })).toBeVisible();
});

test("resizing and collapsing keep filters, ordering and the running pod and log feeds", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await connectUnsaved(user, host);
  const nav = screen.getByRole("navigation", { name: "Resources" });
  const toggle = screen.getByRole("button", {
    name: "Hide sidebar",
    expanded: true,
  });
  expect(toggle).toHaveAttribute("aria-controls", nav.id);
  expect(toggle).toHaveAttribute("title", "Hide sidebar");
  await user.type(screen.getByLabelText("Filter kinds"), "pod");
  await user.click(screen.getByRole("button", { name: "Namespaces All namespaces" }));
  await user.type(screen.getByLabelText("Find namespace"), "default{Enter}{Escape}");
  await user.click(screen.getByText("Status"));
  await user.type(screen.getByLabelText("Search by name"), "api");
  await user.click(await screen.findByText("api"));
  await user.click(screen.getByText("Logs"));
  await user.selectOptions(await screen.findByLabelText("Container"), "second");
  await user.click(screen.getByText("Follow"));
  const count = host.signals.length;
  const streams = host.signals.filter((s) => !s.aborted);
  expect(streams).toHaveLength(3); // Pod watch, usage polling and logs.
  sidebarHandle().focus();
  await user.keyboard("{ArrowRight}");
  expect(nav).toHaveStyle({ width: "236px" });
  detailsHandle().focus();
  await user.keyboard("{ArrowUp}");
  const height = screen.getByRole("complementary").style.height;
  await user.click(toggle);
  expect(nav).not.toBeVisible();
  expect(screen.queryByRole("separator", { name: /sidebar/i })).toBeNull();
  expect(screen.getByLabelText("Resource kind")).toHaveTextContent("Pods");
  await user.keyboard("{Enter}");
  expect(nav).toBeVisible();
  expect(nav).toHaveStyle({ width: "236px" });
  expect(screen.getByRole("complementary")).toHaveStyle({ height });
  expect(screen.getByLabelText("Filter kinds")).toHaveValue("pod");
  expect(screen.getByLabelText("Namespaces default")).toBeVisible();
  expect(screen.getByLabelText("Search by name")).toHaveValue("api");
  expect(screen.getByRole("columnheader", { name: "Status" })).toHaveAttribute(
    "aria-sort",
    "ascending",
  );
  expect(screen.getByText("Stop")).toBeVisible();
  expect(screen.getByText("second log")).toBeVisible();
  expect(host.signals).toHaveLength(count);
  expect(streams.every((s) => !s.aborted)).toBe(true);
});

function resize(width: number) {
  vi.stubGlobal("innerWidth", width);
  fireEvent(window, new Event("resize"));
}

test("separators expose bounded sizes and adapt to the available space without losing user choices", async () => {
  const user = userEvent.setup();
  resize(1200);
  // jsdom has no layout. Simulate the workspace below the title bar.
  let height = 800;
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => height);
  await connectUnsaved(user, fixtureHost("localWeb"));
  const sidebar = sidebarHandle();
  expect(sidebar).toHaveAttribute("aria-orientation", "vertical");
  expect(sidebar).toHaveAttribute("aria-valuenow", "220");
  sidebar.focus();
  await user.keyboard("{End}{ArrowRight}");
  expect(sidebar).toHaveAttribute("aria-valuenow", sidebar.getAttribute("aria-valuemax"));
  const wide = Number(sidebar.getAttribute("aria-valuenow"));
  resize(920);
  expect(Number(sidebar.getAttribute("aria-valuenow"))).toBeLessThan(wide);
  resize(1200);
  expect(sidebar).toHaveAttribute("aria-valuenow", String(wide));
  await user.keyboard("{Home}{ArrowLeft}");
  expect(sidebar).toHaveAttribute("aria-valuenow", sidebar.getAttribute("aria-valuemin"));
  fireEvent.doubleClick(sidebar);
  expect(screen.getByRole("navigation")).toHaveStyle({ width: "220px" });

  await user.click(screen.getByText("api"));
  const details = detailsHandle();
  const panel = screen.getByRole("complementary");
  expect(details).toHaveAttribute("aria-orientation", "horizontal");
  expect(panel).toHaveStyle({ height: "344px" });
  details.focus();
  await user.keyboard("{ArrowUp}");
  expect(panel).toHaveStyle({ height: "360px" });
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(panel).toHaveStyle({ height: "328px" });
  await user.keyboard("{Home}{ArrowDown}");
  expect(details).toHaveAttribute("aria-valuenow", details.getAttribute("aria-valuemin"));
  await user.keyboard("{End}{ArrowUp}");
  expect(details).toHaveAttribute("aria-valuenow", details.getAttribute("aria-valuemax"));
  height = 400;
  resize(1200);
  expect(parseInt(panel.style.height)).toBeLessThanOrEqual(250);
  fireEvent.doubleClick(details);
  expect(panel).toHaveStyle({ height: "172px" });
  height = 600;
  resize(1200);
  expect(panel).toHaveStyle({ height: "258px" });
});

test("dragging captures just one pointer and stops on release, cancellation, lost capture or removal", async () => {
  const user = userEvent.setup();
  const { unmount } = render(<App host={fixtureHost("localWeb")} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  const sidebar = sidebarHandle();
  const panel = detailsHandle();
  // jsdom dispatches PointerEvents but doesn't implement pointer capture.
  for (const handle of [sidebar, panel]) {
    handle.setPointerCapture = vi.fn();
    handle.hasPointerCapture = vi.fn(() => true);
    handle.releasePointerCapture = vi.fn();
  }
  const down = { pointerId: 7, pointerType: "touch", isPrimary: true, clientX: 190, clientY: 400 };
  fireEvent.pointerDown(sidebar, { ...down, button: 2 });
  expect(sidebar.setPointerCapture).not.toHaveBeenCalled();
  fireEvent.pointerDown(sidebar, down);
  expect(sidebar.setPointerCapture).toHaveBeenCalledWith(7);
  fireEvent.pointerMove(sidebar, { ...down, pointerId: 8, clientX: 290 });
  expect(sidebar).toHaveAttribute("aria-valuenow", "220");
  fireEvent.pointerMove(sidebar, { ...down, clientX: 250 });
  expect(sidebar).toHaveAttribute("aria-valuenow", "280");
  fireEvent.pointerUp(sidebar, down);
  expect(sidebar.releasePointerCapture).toHaveBeenCalledWith(7);
  fireEvent.pointerMove(sidebar, down);
  expect(sidebar).toHaveAttribute("aria-valuenow", "280");
  panel.hasPointerCapture = () => false; // The browser may have already dropped capture.
  for (const stop of [fireEvent.pointerCancel, fireEvent.lostPointerCapture]) {
    const height = Number(panel.getAttribute("aria-valuenow"));
    fireEvent.pointerDown(panel, down);
    fireEvent.pointerMove(panel, { ...down, clientY: 380 });
    expect(panel).toHaveAttribute("aria-valuenow", String(height + 20));
    stop(panel, down);
    fireEvent.pointerMove(panel, { ...down, clientY: 120 });
    expect(panel).toHaveAttribute("aria-valuenow", String(height + 20));
  }
  expect(panel.releasePointerCapture).not.toHaveBeenCalled();
  fireEvent.pointerDown(sidebar, { ...down, pointerId: 12 });
  unmount();
  expect(sidebar.releasePointerCapture).toHaveBeenCalledWith(12);
});

test("remembers panel sizes across closing, changing kind and switching clusters", async () => {
  const user = userEvent.setup();
  render(<App host={fixtureHost()} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  sidebarHandle().focus();
  await user.keyboard("{ArrowRight}");
  detailsHandle().focus();
  await user.keyboard("{ArrowUp}");
  const height = detailsHandle().getAttribute("aria-valuenow");
  await user.click(screen.getByLabelText("Close details"));
  expect(screen.queryByRole("separator", { name: /details/i })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Nodes" }));
  await user.click(screen.getByRole("button", { name: "Pods" }));
  await user.click(await screen.findByText("api"));
  expect(detailsHandle()).toHaveAttribute("aria-valuenow", height);
  await user.click(picker());
  await user.click(await screen.findByText("new-cluster"));
  await user.click(await screen.findByText("api"));
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "236");
  expect(detailsHandle()).toHaveAttribute("aria-valuenow", height);
});

test("the overlay resizes independently, keeps focus and leaves room to dismiss it", async () => {
  const user = userEvent.setup();
  resize(390);
  await connectUnsaved(user, fixtureHost());
  const toggle = screen.getByLabelText("Show sidebar");
  await user.click(toggle);
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "220");
  sidebarHandle().focus();
  await user.keyboard("{End}");
  expect(Number(sidebarHandle().getAttribute("aria-valuenow"))).toBeLessThanOrEqual(331);
  expect(sidebarHandle()).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(toggle).toHaveFocus();
  await user.click(toggle);
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "331");
  fireEvent.doubleClick(sidebarHandle());
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "220");
  resize(1024);
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "220");
});

test("keeps the wide sidebar choice across kinds, screen sizes and cluster switches", async () => {
  const user = userEvent.setup();
  const host = fixtureHost("localWeb");
  resize(1440);
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByLabelText("Hide sidebar"));
  await user.click(screen.getByLabelText("Resource kind"));
  await user.click(screen.getByRole("button", { name: "Nodes" }));
  expect(await screen.findByText("Forbidden")).toBeVisible();
  expect(screen.getByLabelText("Resource kind")).toHaveTextContent("Nodes");
  resize(740);
  await user.click(screen.getByLabelText("Show sidebar"));
  resize(911);
  expect(screen.getByLabelText("Show sidebar")).toHaveFocus();
  await user.click(picker());
  await user.click(await screen.findByText("new-cluster"));
  expect(await screen.findByLabelText("Resource kind")).toHaveTextContent("Pods");
});

test("the narrow sidebar dismisses on Escape, outside interaction, or choice and restores focus", async () => {
  const user = userEvent.setup();
  resize(910);
  render(<App host={fixtureHost()} />);
  await user.click(await screen.findByText("old-cluster"));
  const toggle = await screen.findByRole("button", {
    name: "Show sidebar",
    expanded: false,
  });
  toggle.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByLabelText("Filter kinds")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(toggle).toHaveFocus();
  expect(screen.queryByRole("navigation")).toBeNull();
  await user.click(toggle);
  await user.click(screen.getByText("Workloads"));
  await user.keyboard("{Escape}");
  expect(toggle).toHaveFocus();
  expect(screen.queryByRole("navigation")).toBeNull();
  await user.click(toggle);
  await user.click(screen.getByLabelText("Search by name"));
  expect(screen.getByLabelText("Search by name")).toHaveFocus();
  expect(screen.queryByRole("navigation")).toBeNull();
  await user.click(toggle);
  await user.click(screen.getByRole("button", { name: "Nodes" }));
  expect(screen.getByLabelText("Show sidebar")).toHaveFocus();
  expect(screen.getByLabelText("Resource kind")).toHaveTextContent("Nodes");
  resize(1200);
  expect(screen.getByRole("navigation")).toBeVisible();
  resize(740);
  expect(screen.queryByRole("navigation")).toBeNull();
});

test("unmounting an open sidebar removes its window and document listeners", async () => {
  const user = userEvent.setup();
  resize(390);
  const added = vi.spyOn(window, "addEventListener");
  const removed = vi.spyOn(window, "removeEventListener");
  const { unmount } = render(<App host={fixtureHost()} />);
  await user.click(await screen.findByText("old-cluster"));
  const toggle = await screen.findByLabelText("Show sidebar");
  const listening = vi.spyOn(document, "addEventListener");
  const detached = vi.spyOn(document, "removeEventListener");
  await user.click(toggle);
  unmount();
  for (const [type, handler] of added.mock.calls) {
    if (type === "resize") expect(removed).toHaveBeenCalledWith(type, handler);
  }
  for (const [type, handler] of listening.mock.calls) {
    if (type === "pointerdown" || type === "focusin" || type === "keydown")
      expect(detached).toHaveBeenCalledWith(type, handler);
  }
});

import { tail } from "./Details";

test("filters and sorts via the portable model, marks stale, refreshes and supports manual namespaces", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  expect(await screen.findByText(/Data stale/)).toBeVisible();
  await user.click(screen.getByText("Status"));
  expect(host.evaluate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      query: expect.objectContaining({ sort: "status", descending: false }),
    }),
  );
  const names = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.firstElementChild?.textContent);
  expect(names()).toEqual(["worker", "api", "backend"]);
  await user.click(screen.getByText("Status"));
  expect(host.evaluate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      query: expect.objectContaining({ sort: "status", descending: true }),
    }),
  );
  expect(names()).toEqual(["api", "backend", "worker"]);
  await user.type(screen.getByLabelText("Search by name"), "api");
  expect(screen.queryByText("backend")).toBeNull();
  await user.click(screen.getByText("Refresh"));
  expect(host.signals[0].aborted).toBe(true);
  await user.click(screen.getByRole("button", { name: "Namespaces All namespaces" }));
  await user.type(screen.getByLabelText("Find namespace"), "finance{Enter}");
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({ view: { namespace: "finance" } });
  await user.click(screen.getByRole("checkbox", { name: "All namespaces" }));
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({ view: { namespace: null } });
  expect(screen.getByText("Secrets")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Nodes" }));
  expect(await screen.findByText("Forbidden")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /Thing/ }));
  expect(await screen.findByText("No resources in this scope.")).toBeVisible();
});

test("shows escaped YAML, UID-matched events and cancellable container logs", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  await user.click(screen.getByText("YAML"));
  expect(await screen.findByText("<img src=x>")).toBeVisible();
  await user.click(screen.getByText("Events"));
  expect(await screen.findByText("<script>alert(1)</script>")).toBeVisible();
  expect(screen.queryByText("stale event")).toBeNull();
  await user.click(screen.getByText("Logs"));
  await user.selectOptions(await screen.findByLabelText("Container"), "second");
  expect(await screen.findByText("second log")).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Container" })).toHaveAttribute("title", "second");
  expect(screen.queryByText("old log")).toBeNull();
  await user.click(screen.getByText("Follow"));
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({
    follow: true,
    container: "second",
  });
  await user.click(screen.getByText("Stop"));
  await waitFor(() => expect(host.signals.at(-1)?.aborted).toBe(true));
  expect(screen.getByText("second log")).toBeVisible();
});

test("caps the UTF-8 log tail at 2,000 lines and one MiB", () => {
  expect(tail("gone\n" + "line\n".repeat(2000))).toBe("line\n".repeat(2000));
  expect(tail("gone\n" + "line\n".repeat(1999) + "partial")).not.toContain("gone");
  expect(tail("🌱".repeat(262145) + "!")).toBe("🌱".repeat(262143) + "!");
});

test("failed direct switches dispose the previous resources and logs immediately", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  await user.click(screen.getByText("Logs"));
  await screen.findByText("old log");
  const signal = host.signals.at(-1)!;
  await user.click(picker());
  let fail!: (e: Error) => void;
  host.call.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  await user.click(screen.getByRole("menuitemradio", { name: /context/ }));
  expect(signal.aborted).toBe(true);
  expect(screen.queryByText("api")).toBeNull();
  expect(screen.queryByText("old log")).toBeNull();
  fail(new Error("Cannot connect"));
  expect(await screen.findByText("Cannot connect")).toBeVisible();
  expect(await screen.findByText("Connections")).toBeVisible();
  expect(screen.queryByText("old log")).toBeNull();
});

test("manages saved names and confirms removal without interrupting the selected pod", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  await user.click(screen.getByText("Logs"));
  await screen.findByText("old log");
  const signal = host.signals.at(-1)!;
  await user.click(picker());
  await user.click(screen.getByRole("menuitem", { name: /Manage clusters/ }));
  const manager = within(screen.getByRole("dialog", { name: "Manage clusters" }));
  expect(manager.getByText("new-cluster")).toBeVisible();
  await user.click(manager.getByLabelText("Edit old-cluster"));
  const field = manager.getByLabelText("Display name");
  await user.clear(field);
  host.call.mockRejectedValueOnce(new Error("Profile locked"));
  await user.type(field, "Billing{Enter}");
  expect(await manager.findByRole("alert")).toHaveTextContent("Profile locked");
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.click(manager.getByText("Save changes"));
  expect(host.call).toHaveBeenLastCalledWith({
    type: "editConnection",
    selection: {
      type: "google",
      account: "old",
      project: "prod",
      location: "us",
      cluster: "old",
      endpoint: "dns",
    },
    label: "Billing",
  });
  expect(picker()).toHaveTextContent("Billing");
  await user.click(manager.getByLabelText("Remove Billing"));
  await user.click(manager.getByText("Cancel"));
  expect(host.call).not.toHaveBeenCalledWith(expect.objectContaining({ type: "removeConnection" }));
  await user.click(manager.getByLabelText("Remove Billing"));
  host.call.mockResolvedValueOnce({ type: "removed" });
  await user.click(manager.getByText("Remove cluster"));
  expect(host.call).toHaveBeenLastCalledWith({
    type: "removeConnection",
    selection: expect.objectContaining({ account: "old", cluster: "old" }),
  });
  expect(picker()).not.toHaveTextContent("Billing");
  await user.click(manager.getByText("Add cluster"));
  expect(await screen.findByText("Kubeconfig")).toBeVisible();
  expect(screen.queryByLabelText("Forget old@example.org")).toBeNull();
  await user.keyboard("{Escape}");
  expect(picker()).toHaveFocus();
  expect(signal.aborted).toBe(false);
  expect(screen.getByText("old log")).toBeVisible();
});

test("adds a trusted context through the picker and offers to save it after connecting", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await screen.findByText("api");
  await user.click(picker());
  await user.click(screen.getByRole("menuitem", { name: /Add cluster/ }));
  await user.click(await screen.findByText("Kubeconfig"));
  await user.click(screen.getByText("context"));
  expect(await screen.findByLabelText("Display name")).toHaveValue("context");
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.keyboard("{Enter}");
  await user.click(picker());
  expect(screen.getAllByRole("menuitemradio", { name: /context/ })).toHaveLength(1);
  expect(screen.queryByRole("menuitem", { name: /Save current/ })).toBeNull();
});

test("saves the current entry from Manage and edits its trusted context without switching", async () => {
  const user = userEvent.setup();
  const host = fixtureHost("desktop", false);
  host.call
    .mockResolvedValueOnce({ type: "capabilities", mode: "desktop", providers: ["kubeconfig"], yamlEdits: true, portForwarding: true })
    .mockResolvedValueOnce({
      type: "sources",
      accounts: [],
      sources: [
        {
          id: "file",
          label: "trusted",
          contexts: [
            { name: "context", namespace: "dev" },
            { name: "stage", namespace: "prod" },
          ],
        },
      ],
    });
  await connectUnsaved(user, host);
  const signal = host.signals[0];
  await user.click(picker());
  await user.click(screen.getByRole("menuitem", { name: /Manage clusters/ }));
  await user.click(screen.getByRole("button", { name: "Save current cluster" }));
  const field = screen.getByLabelText("Display name");
  await user.clear(field);
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.type(field, "Billing{Enter}");
  await user.click(picker());
  await user.click(screen.getByRole("menuitem", { name: /Manage clusters/ }));
  await user.click(screen.getByLabelText("Edit Billing"));
  await user.selectOptions(screen.getByRole("combobox", { name: /Context/ }), "stage");
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.click(screen.getByText("Save changes"));
  expect(host.call).toHaveBeenLastCalledWith({
    type: "editConnection",
    selection: { type: "local", source: "file", context: "context" },
    label: "Billing",
    context: "stage",
  });
  await user.click(screen.getByLabelText("Close"));
  expect(picker()).toHaveFocus();
  expect(picker()).toHaveTextContent("context");
  expect(picker()).not.toHaveTextContent("Billing");
  expect(signal.aborted).toBe(false);
  await user.click(picker());
  await user.click(screen.getByRole("menuitemradio", { name: /Billing.*stage/ }));
  expect(host.call).toHaveBeenCalledWith({
    type: "connect",
    selection: { type: "local", source: "file", context: "stage" },
  });
});

test("waits for a pending save before switching or disconnecting", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await connectUnsaved(user, host);
  const signal = host.signals[0];
  await openSave(user);
  let finish!: () => void;
  host.call.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({ type: "saved" });
    }),
  );
  const field = screen.getByLabelText("Display name");
  await user.clear(field);
  await user.type(field, "Finance{Enter}{Escape}");
  expect(picker()).toHaveAccessibleName("Cluster context · Saving…");
  await user.click(picker());
  const other = screen.getByRole("menuitemradio", { name: /new-cluster/ });
  const disconnect = screen.getByRole("menuitem", { name: "Disconnect" });
  await user.click(other);
  await user.click(disconnect);
  expect(signal.aborted).toBe(false);
  expect(other).toBeDisabled();
  expect(disconnect).toBeDisabled();
  finish();
  expect(await screen.findByText("Saved")).toBeVisible();
  expect(picker()).toHaveTextContent("Finance");
  expect(picker()).toHaveAccessibleName("Cluster Finance · Saved");
  expect(disconnect).toBeEnabled();
  await user.click(other);
  expect(picker()).toHaveTextContent("new-cluster");
  expect(signal.aborted).toBe(true);
});

test.each([true, false])(
  "renaming preserves repeated spaces in the context (listed: %s)",
  async (listed) => {
    const user = userEvent.setup();
    const host = fixtureHost();
    const selection = { type: "local", source: "file", context: "prod  team" } as const;
    const contexts = [{ name: "prod team", namespace: "dev" }];
    if (listed) contexts.push({ name: "prod  team", namespace: "prod" });
    host.call
      .mockResolvedValueOnce({ type: "capabilities", mode: "desktop", providers: ["kubeconfig"], yamlEdits: true, portForwarding: true })
      .mockResolvedValueOnce({
        type: "sources",
        accounts: [],
        sources: [{ id: "file", label: "trusted", contexts }],
      })
      .mockResolvedValueOnce({
        type: "localChoices",
        adc: { id: "adc", label: "sample" },
        saved: [{ label: "Billing", selection }],
      });
    render(<App host={host} />);
    await user.click(await screen.findByText("Billing"));
    await screen.findByText("api");
    await user.click(picker());
    await user.click(screen.getByRole("menuitem", { name: /Manage clusters/ }));
    await user.click(screen.getByLabelText("Edit Billing"));
    const field = screen.getByLabelText("Display name");
    await user.clear(field);
    host.call.mockResolvedValueOnce({ type: "saved" });
    await user.type(field, "Finance{Enter}");
    expect(host.call).toHaveBeenLastCalledWith({
      type: "editConnection",
      selection,
      label: "Finance",
    });
    expect(picker()).toHaveTextContent("Finance");
  },
);

test.each(["localWeb", "hosted"] as const)(
  "opens the full license in About without losing the %s connection",
  async (mode) => {
    const user = userEvent.setup();
    const host = fixtureHost(mode);
    render(<App host={host} />);
    if (mode === "hosted") {
      await user.click(await screen.findByText("old@example.org"));
      await user.type(await screen.findByLabelText("Project ID"), "prod");
      await user.type(screen.getByLabelText("Location"), "us");
      await user.type(screen.getByLabelText("Cluster name"), "finance");
      await user.click(screen.getByText("Connect"));
    } else await user.click(await screen.findByText("old-cluster"));
    await screen.findByText("api");
    const calls = host.subscribe.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "About kubecmdr" }));
    const about = screen.getByRole("dialog", { name: "About kubecmdr" });
    expect(about).toHaveTextContent("Business Source License 1.1");
    expect(about).toHaveTextContent("Dadasco sp. z o.o.");
    expect(about).toHaveTextContent("Covenants of Licensor");
    await user.click(within(about).getByRole("button", { name: "Close" }));
    expect(about).not.toBeVisible();
    expect(screen.getByText("api")).toBeVisible();
    expect(host.subscribe).toHaveBeenCalledTimes(calls);
  },
);

async function openYaml(user: ReturnType<typeof userEvent.setup>, host: Host) {
  await connectUnsaved(user, host);
  await user.click(screen.getByRole("button", { name: "api" }));
  await user.click(screen.getByRole("button", { name: "YAML" }));
}

async function editYaml(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Edit YAML" }));
  return screen.findByRole("textbox", { name: "Pod YAML" });
}

test("keeps the original draft after a same-name recreation", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await openYaml(user, host);
  const input = await editYaml(user);
  const draft = (input as HTMLTextAreaElement).value + "# independent draft\n";
  fireEvent.change(input, { target: { value: draft } });
  host.change({
    type: "delete", uid: "uid", namespace: "default", name: "api", resourceVersion: "2",
  });
  host.change({
    type: "upsert",
    object: { metadata: { uid: "replacement", namespace: "default", name: "api" } },
    resourceVersion: "3",
  });

  expect(await screen.findByText(/You can still copy your draft/)).toBeVisible();
  expect(screen.getByRole("textbox",{name:"Pod YAML"})).toHaveValue(draft);
  expect(screen.getByRole("button",{name:"Review changes"})).toBeDisabled();
  expect(host.call.mock.calls.some(([cmd])=>cmd.type==="applyYaml")).toBe(false);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  expect(screen.getByRole("table", { name: "Pods" })).toHaveFocus();
  expect(screen.getByRole("button", { name: "api" }).closest("tr")).toHaveAttribute("aria-selected", "false");
});

test.each([
  { written: true, adjusted: false, notice: "Changes applied" },
  { written: true, adjusted: true, notice: "Changes applied. Kubernetes adjusted the result." },
  { written: false, adjusted: false, notice: "No changes needed" },
])("refreshes selection without a watch and reports $notice", async ({ written, adjusted, notice }) => {
  const user = userEvent.setup();
  const host = fixtureHost();
  host.endWatch();
  const call = host.call.getMockImplementation()!;
  let deliverDetails!: (reply: Reply) => void;
  host.call.mockImplementation((cmd) => cmd.type === "details"
    ? new Promise((resolve) => { deliverDetails = resolve; })
    : call(cmd));
  await openYaml(user, host);
  expect(await screen.findByText("Manual refresh")).toBeVisible();
  await user.type(screen.getByRole("searchbox", { name: "Search by name" }), "api");
  const input = await editYaml(user);
  fireEvent.change(input, { target: { value: (input as HTMLTextAreaElement).value + "# draft" } });

  host.call.mockResolvedValueOnce({
    type: "yamlReview", review: "preview",
    rows: [{ path: "/spec/containers", before: "old", after: "new", current: null, server: false }],
  });
  await user.click(screen.getByRole("button", { name: "Review changes" }));
  const apply = await screen.findByRole("button", { name: "Apply" });
  host.setPod({ metadata: { uid: "uid", name: "api", namespace: "default" }, status: { phase: "Succeeded" } });
  host.call.mockResolvedValueOnce({
    type: "yamlResult",
    yaml: "kind: Pod\nstatus: Succeeded\n",
    object: { spec: { containers: [{ name: "after-apply" }] } },
    written,
    adjusted,
  });
  await user.click(apply);

  expect(await screen.findByText(notice)).toBeVisible();
  expect(screen.getByRole("button",{name:"YAML"})).toHaveAttribute("aria-pressed","true");
  expect(await screen.findByText("Succeeded", { selector: "span.status-badge" })).toBeVisible();
  await act(async () => deliverDetails({
    type: "details",
    yaml: "stale snapshot",
    object: { spec: { containers: [{ name: "stale-container" }] } },
  }));
  expect(screen.queryByText("stale snapshot")).toBeNull();
  expect(screen.getByText("Succeeded", { selector: "pre.yaml .yaml-string" })).toBeVisible();
  const views = host.subscribe.mock.calls.flatMap(([req]) => req.type === "view" ? [req.view] : []);
  expect(views).toHaveLength(2);
  expect(views[1]).toEqual({ ...views[0], generation: views[0].generation + 1 });
  expect(screen.getByRole("searchbox", { name: "Search by name" })).toHaveValue("api");
  expect(screen.getByRole("button", { name: "api" }).closest("tr")).toHaveAttribute("aria-selected", "true");
  await user.click(screen.getByRole("button", { name: "Overview" }));
  expect(screen.getByText("after-apply")).toBeVisible();
});

test("blocks native close and resource navigation until the dirty draft is discarded", async () => {
  const user = userEvent.setup();
  const fixture = fixtureHost();
  let preventClose!: () => boolean;
  const unlisten = vi.fn();
  const host: Host = {
    ...fixture,
    onCloseRequest: async (prevent) => {
      preventClose = prevent;
      return unlisten;
    },
    closeWindow: vi.fn(async () => {}),
  };
  await openYaml(user, host);
  const input = await editYaml(user);
  const dialog = screen.getByRole("dialog", { name: "Edit YAML" });
  expect(within(dialog).getByText("context · trusted")).toBeVisible();
  expect(within(dialog).getByText("default", { selector: "b" })).toBeVisible();
  fireEvent.change(input, { target: { value: "dirty draft" } });

  fireEvent.click(screen.getByRole("button", { name: "Nodes" }));
  await user.click(await screen.findByRole("button", { name: "Keep editing" }));
  expect(input).toHaveValue("dirty draft");

  act(() => expect(preventClose()).toBe(true));
  await user.click(await screen.findByRole("button", { name: "Keep editing" }));
  expect(host.closeWindow).not.toHaveBeenCalled();
  expect(input).toHaveValue("dirty draft");

  act(() => expect(preventClose()).toBe(true));
  await user.click(await screen.findByRole("button", { name: "Discard changes" }));
  expect(host.closeWindow).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog", { name: "Edit YAML" })).toBeNull();
  cleanup();
  expect(unlisten).toHaveBeenCalledTimes(1);
});

test("clears a pending Begin after navigation and keeps a newer editor intact", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await openYaml(user, host);
  let deliver!: (reply: Reply) => void;
  host.call.mockReturnValueOnce(new Promise((resolve) => { deliver = resolve; }));
  await user.click(await screen.findByRole("button", { name: "Edit YAML" }));
  await user.click(screen.getByRole("button", { name: "Cancel" }));

  await user.click(screen.getByRole("button", { name: "backend" }));
  await user.click(screen.getByRole("button", { name: "YAML" }));
  const input = await editYaml(user);
  await act(async () => deliver({ type: "yamlDraft", edit: "abandoned", yaml: "stale", baseline: "stale" }));
  expect(host.call).toHaveBeenCalledWith({ type: "cancelYaml", edit: "abandoned" });
  expect(input).not.toHaveValue("stale");
  expect(within(screen.getByRole("dialog", { name: "Edit YAML" })).getByRole("heading", { name: "backend" })).toBeVisible();
});

test("removes the dirty draft immediately when the browser owner expires", async () => {
  const user = userEvent.setup();
  const host = fixtureHost("localWeb");
  const owner = new AbortController();
  await openYaml(user, { ...host, session: { signal: owner.signal, mode: "localWeb" } });
  const input = await editYaml(user);
  fireEvent.change(input, { target: { value: "uncommitted draft" } });
  act(() => owner.abort());
  expect(screen.getByText(/Session ended/)).toBeVisible();
  expect(input).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("retains a review while filtered out and disables Apply after deletion", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await openYaml(user, host);
  const input = await editYaml(user);
  fireEvent.change(input, { target: { value: "draft available for copying" } });
  host.call.mockResolvedValueOnce({
    type: "yamlReview", review: "preview",
    rows: [{ path: "/spec/containers", before: "old", after: "new", current: null, server: false }],
  });
  await user.click(screen.getByRole("button", { name: "Review changes" }));
  const apply = await screen.findByRole("button", { name: "Apply" });
  fireEvent.change(screen.getByRole("searchbox", { name: "Search by name" }), { target: { value: "worker" } });
  await waitFor(() => expect(screen.queryByRole("button", { name: "api" })).toBeNull());
  expect(apply).toBeEnabled();

  host.change({
    type: "delete", uid: "uid", namespace: "default", name: "api", resourceVersion: "2",
  });
  expect(await screen.findByText(/You can still copy your draft/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Pod YAML" });
  expect(draft).toHaveValue("draft available for copying");
  expect(screen.getByRole("button", { name: "Review changes" })).toBeDisabled();
  draft.select();
  expect((await user.copy())?.getData("text/plain")).toBe("draft available for copying");
  expect(host.call.mock.calls.some(([cmd]) => cmd.type === "applyYaml")).toBe(false);
});

test("keeps the viewer and copy fallback when Begin is denied", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await openYaml(user, host);
  host.call.mockRejectedValueOnce(new Error("Kubernetes denied YAML editing"));
  await user.click(screen.getByRole("button", { name: "Edit YAML" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Kubernetes denied YAML editing");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "Edit YAML" })).toHaveFocus();
  expect(screen.getByText("<img src=x>")).toBeVisible();

  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("Unavailable"));
  await user.click(screen.getByRole("button", { name: "Copy YAML" }));
  expect(await screen.findByText(/YAML selected/)).toBeVisible();
  expect(document.getSelection()?.toString()).toBe("<img src=x>");
});

test("ReplicaSets expose the Ready column", async () => {
  const host = fixtureHost();
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async (cmd) => {
    const reply = await call(cmd);
    if (reply.type === "kinds")
      reply.kinds.push({
        ...reply.kinds[0],
        id: "rs",
        group: "apps",
        kind: "ReplicaSet",
        plural: "replicasets",
      });
    return reply;
  });
  const user = userEvent.setup();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByRole("button", { name: "ReplicaSets" }));
  expect(screen.getByRole("columnheader", { name: "Ready" })).toBeVisible();
});

async function volumeMenu(user: ReturnType<typeof userEvent.setup>, claim = false) {
  await user.click(
    screen.getByRole("button", { name: claim ? "PersistentVolumeClaims" : "PersistentVolumes" }),
  );
  await user.click(
    await screen.findByRole("button", { name: claim ? "Actions for orders" : "Actions for disk" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Browse Files" }));
}

test.each([
  ["PersistentVolumes", "disk"],
  ["PersistentVolumeClaims", "orders"],
])("volume_browser keeps the %s action mounted through WebKit mouse activation", async (kind, name) => {
  const host = volumeFixture();
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  await user.click(screen.getByRole("button", { name: kind }));
  await user.click(await screen.findByRole("button", { name: "Actions for " + name }));
  const item = screen.getByRole("menuitem", { name: "Browse Files" });
  expect(item).toHaveFocus();
  // WebKit blurs the focused button on an uncancelled mouse press, before click.
  if (fireEvent.mouseDown(item, { button: 0 })) act(() => item.blur());
  expect(item).toBeInTheDocument();
  fireEvent.mouseUp(item);
  fireEvent.click(item);
  expect(await screen.findByRole("dialog")).toBeVisible();
  expect(host.call.mock.calls.filter(([cmd]) => cmd.type === "inspectVolume")).toHaveLength(1);
  expect(host.openVolumeWindow).not.toHaveBeenCalled();
});

test("volume_browser confirms once across PV and PVC menus and reports cleanup after disconnect", async () => {
  const host = volumeFixture();
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  expect(screen.queryByRole("button", { name: "Actions for api" })).toBeNull();
  await volumeMenu(user);
  const dialog = within(await screen.findByRole("dialog"));
  expect(await dialog.findByText("orders")).toBeVisible();
  for (const text of ["prod", "disk", "default", "ReadWriteOnce", "writer", host.offer.image]) {
    expect(dialog.getByText(text)).toBeVisible();
  }
  expect(dialog.getByRole("button", { name: "Open browser" })).toBeDisabled();
  await user.click(dialog.getByText("Cancel"));
  expect(host.openVolumeWindow).not.toHaveBeenCalled();
  await volumeMenu(user, true);
  await user.click(await screen.findByRole("checkbox", { name: /I trust/ }));
  await user.click(screen.getByText("Open browser"));
  expect(host.call).toHaveBeenCalledWith({
    type: "startVolume",
    offer: "single-use",
    trusted: true,
  });
  expect(host.launcher.deliver).toHaveBeenCalledWith("ticket", host.offer);
  await volumeMenu(user);
  expect(host.launcher.focus).toHaveBeenCalledOnce();
  expect(host.openVolumeWindow).toHaveBeenCalledOnce();
  await user.click(picker());
  await user.click(screen.getByRole("menuitem", { name: "Disconnect" }));
  host.finish({ type: "pending", namespace: "default", name: "job-1" });
  expect(await screen.findByText(/default\/job-1/)).toBeVisible();
});

test("volume_browser requires separate consent for a retained PV and identifies both cleanup targets", async () => {
  const host = volumeFixture();
  Object.assign(host.offer, {
    temporaryClaim: true,
    claim: "temp-1",
    consumers: [],
  });
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  await volumeMenu(user);
  const dialog = within(await screen.findByRole("dialog"));
  const rebind = await dialog.findByRole("checkbox", {
    name: /replacing.*claimRef/,
  });
  const trust = dialog.getByRole("checkbox", { name: /I trust/ });
  const open = dialog.getByRole("button", { name: "Open browser" });
  expect(dialog.getByText(/Only Released volumes with the Retain/)).toBeVisible();
  expect(dialog.getByText("temp-1")).toBeVisible();
  expect(rebind).not.toBeChecked();
  await user.click(trust);
  expect(open).toBeDisabled();
  await user.click(trust);
  await user.click(rebind);
  expect(open).toBeDisabled();
  await user.click(trust);
  await user.click(open);
  expect(host.call).toHaveBeenCalledWith({
    type: "startVolume",
    offer: "single-use",
    trusted: true,
    confirmRebind: true,
  });
  host.finish({ type: "pending", namespace: "default", name: "temp-1" });
  expect(await screen.findByText(/Job and PVC named prod · default\/temp-1/)).toBeVisible();
});

test("volume_browser flags unconfirmed cleanup after a retained session loses contact", async () => {
  const host = volumeFixture();
  Object.assign(host.offer, { temporaryClaim: true, claim: "temp-2", consumers: [] });
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  await volumeMenu(user);
  await user.click(await screen.findByRole("checkbox", { name: /replacing.*claimRef/ }));
  await user.click(screen.getByRole("checkbox", { name: /I trust/ }));
  await user.click(screen.getByText("Open browser"));
  host.finish(undefined);
  expect(await screen.findByText(/Cleanup could not be confirmed.*default\/temp-2/)).toBeVisible();
});

test.each(["pvUid", "claimUid"] as const)(
  "volume_browser inspects a replacement %s while the old window is still closing",
  async (field) => {
    const host = volumeFixture();
    const user = userEvent.setup();
    await connectUnsaved(user, host);
    await volumeMenu(user, field === "pvUid");
    await user.click(await screen.findByRole("checkbox", { name: /I trust/ }));
    await user.click(screen.getByText("Open browser"));
    expect(host.launcher.deliver).toHaveBeenCalledOnce();

    host.offer[field] = "replacement";
    await volumeMenu(user, field === "claimUid");
    expect(host.launcher.focus).not.toHaveBeenCalled();
    expect(host.call).toHaveBeenCalledWith({
      type: "inspectVolume",
      object: expect.objectContaining({ uid: "replacement" }),
    });
    expect(await screen.findByRole("button", { name: "Open browser" })).toBeDisabled();
  },
);

const missingPriority = { code: "volumePriorityMissing", message: "PriorityClass missing." };

const missingNamespace = {
  code: "volumeNamespaceMissing",
  message: "The former namespace old-app has been deleted.",
};

test.each([false, true])(
  "volume_browser checks an explicit recovery namespace and requests consent after priority setup %s",
  async (needsPriority) => {
    const host = volumeFixture();
    Object.assign(host.offer, { temporaryClaim: true, namespace: "trusted-recovery", consumers: [] });
    const user = userEvent.setup();
    await connectUnsaved(user, host);
    host.call.mockRejectedValueOnce(needsPriority ? missingPriority : missingNamespace);
    await volumeMenu(user);
    const dialog = within(await screen.findByRole("dialog"));
    if (needsPriority) {
      await user.click(await dialog.findByRole("checkbox", { name: /cluster-wide/ }));
      host.call.mockRejectedValueOnce(missingNamespace);
      await user.click(dialog.getByRole("button", { name: "Create PriorityClass" }));
    }
    const input = await dialog.findByRole("combobox", { name: "Target namespace" });
    await waitFor(() => expect(input).toHaveValue("default"));
    expect(within(input).getAllByRole("option").map(o => o.textContent)).toEqual([
      "alpha", "default", "trusted-recovery",
    ]);
    expect(dialog.getByText(/old-app/)).toBeVisible();
    expect(dialog.getByText(/who can create Pods/)).toBeVisible();
    const check = dialog.getByRole("button", { name: "Check namespace" });
    expect(check).toBeEnabled();
    host.call.mockRejectedValueOnce(new Error("Cannot use default."));
    await user.click(check);
    expect(host.call).toHaveBeenCalledWith(expect.objectContaining({
      type: "inspectReleasedVolume", namespace: "default",
    }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("Cannot use default.");
    await user.selectOptions(input, "trusted-recovery");
    host.call.mockResolvedValueOnce({ type: "volumeOffer", offer: host.offer });
    await user.click(check);
    const inspected = host.call.mock.calls.find(([cmd]) => cmd.type === "inspectVolume")![0];
    expect(host.call).toHaveBeenCalledWith({
      ...inspected,
      type: "inspectReleasedVolume",
      namespace: "trusted-recovery",
    });
    expect(await dialog.findByText("trusted-recovery")).toBeVisible();
    expect(dialog.getByText("Target namespace")).toBeVisible();
    const open = dialog.getByRole("button", { name: "Open browser" });
    await user.click(dialog.getByRole("checkbox", { name: /I trust/ }));
    expect(open).toBeDisabled();
    await user.click(dialog.getByRole("checkbox", { name: /replacing.*claimRef.*trusted-recovery/ }));
    expect(open).toBeEnabled();
    expect(host.openVolumeWindow).not.toHaveBeenCalled();
    await user.click(open);
    expect(host.call).toHaveBeenCalledWith({
      type: "startVolume",
      offer: "single-use",
      trusted: true,
      confirmRebind: true,
    });
  },
);

test("volume_browser never asks for a replacement namespace on hosted web", async () => {
  const host = volumeFixture();
  Object.assign(host, { session: { signal: new AbortController().signal, mode: "hosted" } });
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  host.call.mockRejectedValueOnce(missingNamespace);
  await volumeMenu(user);
  expect(await screen.findByText(missingNamespace.message)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Target namespace" })).toBeNull();
});

test("volume_browser creates a PriorityClass only after consent and still requires launch approval", async () => {
  const host = volumeFixture();
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  host.call.mockRejectedValueOnce(missingPriority);
  await volumeMenu(user, true);
  const dialog = within(await screen.findByRole("dialog"));
  const create = await dialog.findByRole("button", { name: "Create PriorityClass" });
  expect(create).toBeDisabled();
  expect(dialog.getByText(/context/)).toBeVisible();
  expect(dialog.getByText("kubecmdr-volume-browser")).toBeVisible();
  for (const setting of ["-1", "Never", "false"]) expect(dialog.getByText(setting)).toBeVisible();
  expect(host.call.mock.calls.some(([cmd]) => cmd.type === "createVolumePriority")).toBe(false);
  await user.click(dialog.getByRole("checkbox", { name: /cluster-wide/ }));
  host.call.mockResolvedValueOnce({ type: "volumeOffer", offer: host.offer });
  await user.click(create);
  const inspected = host.call.mock.calls.find(([cmd]) => cmd.type === "inspectVolume")![0];
  expect(host.call).toHaveBeenCalledWith({ ...inspected, type: "createVolumePriority" });
  expect(await dialog.findByRole("button", { name: "Open browser" })).toBeDisabled();
  expect(dialog.getByRole("checkbox", { name: /I trust/ })).not.toBeChecked();
  expect(host.openVolumeWindow).not.toHaveBeenCalled();
});

test("volume_browser stops if PriorityClass creation or the following checks fail", async () => {
  const host = volumeFixture();
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  host.call.mockRejectedValueOnce(missingPriority);
  await volumeMenu(user);
  await user.click(await screen.findByRole("checkbox", { name: /cluster-wide/ }));
  host.call.mockRejectedValueOnce(new Error("PriorityClass creation denied"));
  await user.click(screen.getByRole("button", { name: "Create PriorityClass" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("PriorityClass creation denied");
  expect(screen.queryByRole("button", { name: "Open browser" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Create PriorityClass" })).toBeNull();
  expect(host.openVolumeWindow).not.toHaveBeenCalled();
});

test("volume_browser never offers PriorityClass creation on hosted web", async () => {
  const host = volumeFixture();
  Object.assign(host, { session: { signal: new AbortController().signal, mode: "hosted" } });
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  host.call.mockRejectedValueOnce(missingPriority);
  await volumeMenu(user);
  expect(await screen.findByText(missingPriority.message)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Create PriorityClass" })).toBeNull();
});

test("volume_browser blocks start on denied inspection or blocked popup", async () => {
  const host = volumeFixture();
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  host.call.mockRejectedValueOnce(new Error("Missing pods/exec permission"));
  await volumeMenu(user);
  expect(await screen.findByText(/Missing pods\/exec/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Create PriorityClass" })).toBeNull();
  await user.click(screen.getByText("Close"));
  host.offer.hosted = true;
  host.openVolumeWindow.mockRejectedValueOnce(new Error("Allow pop-ups"));
  await volumeMenu(user, true);
  await user.click(await screen.findByText("Open browser"));
  expect(await screen.findByText(/Allow pop-ups/)).toBeVisible();
  expect(host.call.mock.calls.some(([cmd]) => cmd.type === "startVolume")).toBe(false);
});

test("volume_browser cancellation during confirmation discards a late ticket", async () => {
  const host = volumeFixture();
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  await volumeMenu(user, true);
  await user.click(await screen.findByRole("checkbox", { name: /I trust/ }));
  let confirm!: (reply: Reply) => void;
  host.call.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        confirm = resolve;
      }),
  );
  await user.click(screen.getByText("Open browser"));
  await user.click(screen.getByText("Cancel"));
  expect(host.launcher.closed.aborted).toBe(true);
  await act(async () => confirm({ type: "volumeStarted", ticket: "late" }));
  expect(host.launcher.deliver).not.toHaveBeenCalled();
});

test("volume_browser does not substitute a different namespace for a missing default", async () => {
  const host = volumeFixture(["alpha"]);
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  host.call.mockRejectedValueOnce(missingNamespace);
  await volumeMenu(user);
  await screen.findByRole("option", { name: "alpha" });
  expect(screen.getByRole("combobox", { name: "Target namespace" })).toHaveValue("");
  expect(screen.getByRole("button", { name: "Check namespace" })).toBeDisabled();
});

test("volume_browser allows manual entry if listing namespaces is denied", async () => {
  const host = volumeFixture(null);
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  host.call.mockRejectedValueOnce(missingNamespace);
  await volumeMenu(user);
  expect(await screen.findByText(/Cannot list namespaces/)).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: "Target namespace" }), "trusted-recovery");
  expect(screen.getByRole("button", { name: "Check namespace" })).toBeEnabled();
});

test("PV table displays the released claim reference without scoping the PV", async () => {
  const host = volumeFixture();
  host.evaluate.mockImplementation(await loadModel(await readFile("crates/wasm/pkg/kubecmdr_wasm_bg.wasm")));
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  await user.click(screen.getByRole("button", { name: "PersistentVolumes" }));
  const row = await screen.findByRole("row", { name: /disk.*old-app.*old-orders/ });
  expect(within(row).getByText("Released")).toBeVisible();
  for (const name of ["Claim namespace", "Claim name"]) {
    await user.click(screen.getByRole("button", { name }));
    expect(screen.getByRole("columnheader", { name })).toHaveAttribute("aria-sort", "ascending");
  }
  await user.click(screen.getByRole("button", { name: "PersistentVolumeClaims" }));
  expect(screen.queryByRole("columnheader", { name: "Claim name" })).toBeNull();
});

test("CronJobs calendar follows filters, replacement snapshots and disconnects", async () => {
  const user = userEvent.setup();
  const host = fixtureHost("desktop", false, true, true);
  await connectUnsaved(user, host);
  expect(screen.queryByRole("button", { name: "Calendar" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "CronJobs" }));
  await screen.findByText("heartbeat");
  expect(screen.getAllByText("Scheduled")[0]).toHaveClass("status-badge", "good");
  expect(screen.getByText("Suspended")).toHaveClass("status-badge", "warning");

  await user.click(screen.getByRole("button", { name: "Calendar" }));
  await user.click(screen.getByRole("button", { name: /Mon.*00:00/ }));
  expect(screen.getByText("72 starts across 2 CronJobs")).toBeVisible();
  const search = screen.getByLabelText("Search by name");
  fireEvent.change(search, { target: { value: "queue" } });
  await screen.findByText("12 starts across 1 CronJob");
  expect(screen.queryByText(/heartbeat/)).toBeNull();
  fireEvent.change(search, { target: { value: "" } });
  await screen.findByText("72 starts across 2 CronJobs");
  await user.click(screen.getByText("All namespaces"));
  await user.type(screen.getByLabelText("Find namespace"), "infra{Enter}{Escape}");
  await screen.findByText(/infra\/heartbeat/);
  expect(screen.queryByText(/workers\/queue/)).toBeNull();
  await user.click(screen.getByText("infra"));
  await user.click(screen.getByLabelText("All namespaces"));
  await user.keyboard("{Escape}");
  await screen.findByText(/workers\/queue/);
  await user.click(screen.getByRole("button", { name: /Mon.*00:00/ }));
  host.release();
  await screen.findByText("60 known starts across 1 CronJob");
  expect(screen.getByText(/Schedule data may be stale/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "List" }));
  expect(screen.getByRole("table")).toBeVisible();
});

test("CronJob calendar respects a suspended workload filter until cleared", async () => {
  const user = userEvent.setup();
  await connectUnsaved(user, fixtureHost("desktop", false, true, true));
  await user.click(screen.getByRole("button", {name:"Info"}));
  await user.click(await screen.findByRole("button", {name:"CronJobs, Suspended, 1"}));
  await screen.findByText("paused");
  await user.click(screen.getByRole("button", {name:"Calendar"}));
  await user.click(screen.getByRole("button", {name:/Mon.*00:00/}));
  expect(screen.getByText("0 starts across 0 CronJobs")).toBeVisible();
  expect(screen.queryByText(/heartbeat/)).toBeNull();
  await user.click(screen.getByRole("button", {name:"Clear Suspended filter"}));
  await screen.findByText(/infra\/heartbeat/);
  expect(screen.queryByText(/paused/)).toBeNull();
});

test("flux drill-down is absent without matching APIs", async () => {
  await connectUnsaved(userEvent.setup(), fixtureHost());
  expect(screen.queryByRole("button",{name:"FluxCD"})).toBeNull();
});

test("flux drill-down appears in both menus with only HelmRelease installed", async () => {
  const host = fixtureHost();
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async cmd => {
    const reply = await call(cmd);
    if (reply.type === "kinds") reply.kinds.push({
      ...reply.kinds[0], id:"hr", kind:"HelmRelease", group:"helm.toolkit.fluxcd.io",
      plural:"helmreleases", section:"Discovered",
    });
    return reply;
  });
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  await user.click(screen.getByRole("button", {name:"FluxCD"}));
  expect(await screen.findByText("No Flux objects found.")).toBeVisible();
  await user.click(screen.getByLabelText("Hide sidebar"));
  const menu = screen.getByLabelText("Resource kind");
  expect(menu).toHaveTextContent("FluxCD");
  await user.click(menu);
  await user.click(screen.getByRole("button", { name: "Pods" }));
  await user.click(screen.getByLabelText("Resource kind"));
  await user.click(screen.getByRole("button", { name: "FluxCD" }));
  expect(await screen.findByText("No Flux objects found.")).toBeVisible();
  await user.click(picker());
  await user.click(screen.getByRole("menuitemradio",{name:/new-cluster/}));
  expect(await screen.findByText("api")).toBeVisible();
});

test("Nodes shows sortable live conditions and cordon state", async () => {
  const host = fixtureHost();
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  const { readFile } = await import("node:fs/promises");
  const { loadModel } = await import("./wasm");
  host.evaluate.mockImplementation(await loadModel(await readFile("crates/wasm/pkg/kubecmdr_wasm_bg.wasm")));
  const original = host.subscribe.getMockImplementation()!;
  let clear!: () => void;
  const cleared = new Promise<void>((resolve) => { clear = resolve; });
  host.subscribe.mockImplementation(async function* (req, signal): AsyncGenerator<import("./host").Frame> {
    if (req.type === "clusterInfo" || req.type === "workloads") {
      const base = { generation: req.view.generation, subscription: req.type, sequence: 1 };
      if (req.type === "clusterInfo") {
        const nodes = ["beta", "alpha", "gamma"].map((name, i) => ({
          name, ready: true, cpu: [2, 10, 4][i], memory: [8, 2, 1][i],
          allocatableCpu: 20, allocatableMemory: 16,
          timestamp: new Date(Date.now() - (i === 2 ? 300000 : 0)).toISOString(),
        }));
        yield { ...base, payload: { type: "clusterInfo", nodes, nodesError: null, metricsError: null } };
      } else {
        const allocation = { requested: 5, limit: 15, invalidLimit: false, missingLimits: 1 };
        yield { ...base, payload: { type: "workloads", charts: [],
          allocations: { alpha: { cpu: allocation, memory: allocation } } } };
      }
      return;
    }
    if (req.type !== "view" || req.view.resource !== "n") return yield* original(req, signal);
    const generation = req.view.generation;
    const base = { generation, subscription: "nodes" };
    const objects = ["alpha", "beta", "gamma"].map((name, i) => ({
      apiVersion: "v1", kind: "Node", metadata: { name, uid: name, deletionTimestamp: i === 2 ? "2026-12-12T10:00:00Z" : null },
      spec: { unschedulable: i === 0 },
      status: i === 2 ? {} : {
        addresses: [{ type: "InternalIP", address: i ? "10.0.0.2" : "10.0.0.10" }],
        nodeInfo: { kubeletVersion: i ? "v1.9" : "v1.10" },
        conditions: [
          { type: "Ready", status: i ? "True" : "False" },
          { type: "DiskPressure", status: i ? "False" : "True" },
        ],
      },
    }));
    yield { ...base, sequence: 1, payload: { type: "change", change: {
      type: "snapshot", generation, resourceVersion: "1", objects,
    } } };
    await cleared;
    const object = structuredClone(objects[0]);
    object.status.conditions![1].status = "False";
    yield { ...base, sequence: 2, payload: { type: "change", change: {
      type: "upsert", generation, resourceVersion: "2", object,
    } } };
  });
  await user.click(screen.getByRole("button", { name: "Nodes" }));
  await screen.findByText("alpha");
  expect(screen.getAllByRole("columnheader").map(h => h.textContent)).toEqual([
    "Name", "IP Address", "Kube Version", "Schedulable", "Conditions", "CPU (cores)", "Memory (GiB)", "Age",
  ]);
  const row = (name: string) => screen.getByText(name).closest("tr")!;
  expect(row("alpha")).toHaveTextContent("10.0.0.10v1.10NoNotReadyDiskPressure");
  expect(row("beta")).toHaveTextContent("10.0.0.2v1.9YesReady");
  expect(row("gamma")).toHaveTextContent("——YesUnknownTerminating");
  const cpu = row("alpha").cells[5];
  await waitFor(() => expect(cpu).toHaveTextContent("10 / 20"));
  expect(cpu.querySelector(".allocation-track > span")).toHaveStyle({ width: "50%" });
  expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "75%" });
  expect(cpu.querySelector("[title]")?.getAttribute("title")).toContain("partial");
  expect(row("alpha").cells[6]).toHaveTextContent("2 / 16");
  expect(row("gamma").cells[5]).toHaveTextContent("— / 20");
  for (const [label, first] of [["CPU (cores)", "beta"], ["Memory (GiB)", "alpha"]]) {
    const button = screen.getByRole("button", { name: label });
    await user.click(button);
    expect(screen.getAllByRole("row")[1]).toBe(row(first));
    await user.click(button);
    expect(screen.getAllByRole("row")[2]).toBe(row(first));
    expect(screen.getAllByRole("row")[3]).toBe(row("gamma"));
  }
  for (const header of ["IP Address", "Kube Version", "Schedulable", "Conditions"]) {
    const button = screen.getByRole("button", { name: header });
    await user.click(button);
    const first = ["Schedulable", "Conditions"].includes(header) ? "alpha" : "beta";
    const order = () => screen.getAllByRole("row").filter(r => /alpha|beta/.test(r.textContent!));
    expect(order()[0]).toBe(row(first));
    await user.click(button);
    expect(order()[1]).toBe(row(first));
  }
  clear();
  await waitFor(() => expect(row("alpha")).not.toHaveTextContent("DiskPressure"));
  await user.click(screen.getByText("alpha"));
  expect(await screen.findByLabelText("Close details")).toBeVisible();
});

test("pod health inspection preserves selection and usage sorts numerically with unknown last", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  const evaluate = host.evaluate.getMockImplementation()!;
  const subscribe = host.subscribe.getMockImplementation()!;
  host.evaluate.mockImplementation(async (input) => {
    const model = await evaluate(input);
    for (const row of model.rows) {
      row.pod = {
        ports: ["8080/TCP"],
        portEntries: [{ port: 8080, protocol: "TCP", label: "8080/TCP", target: null }],
        controlledBy: "ReplicaSet/" + row.name,
        containers: [
          { name: "app", role: "app", running: true, reason: null, restarts: 0, state: "ready" },
        ],
      };
      if (row.name === "backend")
        row.pod.containers.push({
          name: "worker", role: "app", running: false, state: "failed",
          reason: "CrashLoopBackOff", restarts: 3,
        });
    }
    return model;
  });
  host.subscribe.mockImplementation(async function* (req, signal): AsyncGenerator<import("./host").Frame> {
    if (req.type !== "podUsage") return yield* subscribe(req, signal);
    const samples = ["api", "backend"].map((name, i) => ({
      name, namespace: "default", uid: i ? "other" : "uid", timestamp: new Date().toISOString(),
      containers: [{ name: "app", cpu: i ? 0.1 : 0.009, memory: 0.125 }],
    }));
    yield { generation: req.view.generation, sequence: 1, subscription: "s", payload: { type: "podUsage", samples } };
  });
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await screen.findByText("api");
  const table = within(screen.getByRole("table"));
  expect(table.getAllByRole("columnheader").map(h=>h.textContent)).toEqual([
    "Name", "Namespace", "Containers", "Status", "Restarts", "CPU", "Memory", "Ports", "Controlled by", "Age",
  ]);
  expect(table.getByText("ReplicaSet/api")).toBeVisible();
  expect(table.getAllByText("8080/TCP")).toHaveLength(3);
  expect(await table.findAllByText("128 Mi")).toHaveLength(2);
  expect(table.getByText("9m").querySelector(".allocation-track > span")).toHaveStyle({ width: "9%" });
  const cpu = () => table.getAllByRole("row").slice(1).map(r=>r.children[5].textContent);
  await user.click(table.getByText("CPU"));
  expect(cpu()).toEqual(["9m","100m","—"]);
  await user.click(table.getByText("CPU"));
  expect(cpu()).toEqual(["100m","9m","—"]);
  await user.click(table.getByText("api"));
  const failed = table.getByLabelText(/worker.*failed.*CrashLoopBackOff/i);
  await user.hover(failed);
  expect(screen.getByRole("tooltip")).toHaveTextContent(/3 restarts/i);
  await user.unhover(failed);
  fireEvent.focus(failed);
  expect(screen.getByRole("tooltip")).toHaveTextContent(/3 restarts/i);
  expect(table.getByText("api").closest("tr")).toHaveAttribute("aria-selected","true");
});

test("matches Configuration headers to the shared model fixtures", () => {
  for (const { object, cells } of configurationCases) {
    expect(configurationHeaders[object.kind]).toEqual(cells.map(([label]) => label));
  }
});

test("updates Configuration summaries live and keeps generic views and cluster scope distinct", async () => {
  const host = fixtureHost();
  const user = userEvent.setup();
  const base = { version: "v1", watchable: true, section: "Configuration", namespaced: false };
  host.extraKinds.push(
    { ...base, id: "pdb", group: "policy", kind: "PodDisruptionBudget", plural: "poddisruptionbudgets", namespaced: true },
    { ...base, id: "priority", group: "scheduling.k8s.io", kind: "PriorityClass", plural: "priorityclasses" },
    { ...base, id: "policy", group: "admissionregistration.k8s.io", kind: "ValidatingAdmissionPolicy", plural: "validatingadmissionpolicies" },
    { ...base, id: "custom", group: "example.org", kind: "Secret", plural: "secrets", section: "generic" },
  );
  await connectUnsaved(user, host);
  const nav = within(screen.getByRole("navigation"));
  expect(nav.getAllByText("PodDisruptionBudgets")).toHaveLength(1);
  expect(nav.queryByText("VerticalPodAutoscalers")).toBeNull();
  expect(nav.getByText("ValidatingAdmissionPolicies")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Status" }));
  await user.click(nav.getByText("PodDisruptionBudgets"));
  const headers = () => screen.getAllByRole("columnheader").map(h => h.textContent);
  expect(await screen.findByText("Disruptions allowed")).toBeVisible();
  expect(headers()).toEqual(["Name", "Namespace", "Current healthy", "Desired healthy", "Disruptions allowed", "CPU", "Memory", "Age"]);
  expect(screen.getByRole("columnheader", { name: "Name" })).toHaveAttribute("aria-sort", "ascending");
  expect(screen.getByText("1")).toBeVisible();
  host.release();
  expect(await screen.findByText("0")).toBeVisible();
  await user.type(screen.getByLabelText("Search by name"), "missing");
  expect(await screen.findByText("No matching resources.")).toBeVisible();
  expect(screen.getByText("Disruptions allowed")).toBeVisible();
  await user.click(nav.getByText("PriorityClasses"));
  expect(await screen.findByText("500")).toBeVisible();
  expect(headers()).toEqual(["Name", "Value", "Global default", "Age"]);
  await user.click(nav.getByText("ValidatingAdmissionPolicies"));
  expect(await screen.findByText("No resources in this scope.")).toBeVisible();
  expect(headers()).toEqual(["Name", "Validations", "Failure policy", "Age"]);
  await user.click(nav.getByText("Secret"));
  expect(await screen.findByText("backend")).toBeVisible();
  expect(headers()).toEqual(["Name", "Status", "Age"]);
  await user.click(screen.getByText("backend"));
  expect(await screen.findByText("YAML")).toBeVisible();
});

test("only lists canonical Secrets after selection, even with no other valid kinds", async () => {
  const host = fixtureHost();
  const user = userEvent.setup();
  const secret = {
    section: "Configuration", group: "", version: "v1", kind: "Secret", plural: "secrets",
    namespaced: true, watchable: true, id: "s",
  };
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async command => command.type === "kinds" ? {
    type: "kinds", kinds: [
      secret, { ...secret, id: "v2", version: "v2" }, { ...secret, id: "global", namespaced: false },
      { ...secret, id: "alias", kind: "Other" }, { ...secret, id: "wrong", plural: "other" },
      { ...secret, id: "sub", plural: "secrets/status" },
    ],
  } : call(command));
  render(<App host={host} />);
  await user.click(await screen.findByText("Kubeconfig"));
  await user.click(await screen.findByText("context"));
  const button = await screen.findByRole("button", { name: "Secrets" });
  expect(screen.queryByText("Others")).toBeNull();
  expect(host.subscribe.mock.calls.some(([req]) => req.type === "view")).toBe(false);
  await user.click(button);
  expect(await screen.findByText("Keys")).toBeVisible();
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({ type: "view", view: { resource: "s" } });
});

test("uses masked details without a generic request and closes them on stream loss", async () => {
  const host = fixtureHost();
  const user = userEvent.setup();
  await connectUnsaved(user, host);
  host.evaluate.mockImplementation(async ({ state }) => ({
    state, rows: [{
      name: "payment", namespace: "default", uid: "u", createdAt: null, ageSeconds: 30,
      ready: null, status: "", restarts: null,
      configuration: { cells: [], secret: { keys: ["token"], resourceVersion: "1" } },
    }],
  }));
  let disconnect!: () => void;
  const gate = new Promise<void>(resolve => { disconnect = resolve; });
  host.subscribe.mockImplementation(async function* (req) {
    if ("handle" in req) throw new Error("Unexpected volume subscription");
    const generation = ("object" in req ? req.object.view : req.view).generation;
    yield { generation, sequence: 1, subscription: "s", payload: {
      type: "change", change: { type: "snapshot", generation, resourceVersion: "1", objects: [] },
    } };
    await gate;
  });
  await user.click(screen.getByText("Secrets"));
  const button = await screen.findByRole("button", { name: "payment" });
  host.call.mockClear();
  await user.click(button);
  expect(screen.getByText("••••••")).toBeVisible();
  expect(detailsHandle()).toBeVisible();
  expect(host.call).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  expect(button).toHaveFocus();
  await user.click(button);
  host.call.mockResolvedValueOnce({ type: "secretValue", encoding: "utf8", value: "temporary" });
  await user.click(screen.getByText("Reveal"));
  expect(await screen.findByText("temporary")).toBeVisible();
  disconnect();
  await screen.findByText(/Disconnected · stale/);
  expect(screen.queryByText("temporary")).toBeNull();
  expect(screen.queryByLabelText("Secret details")).toBeNull();
});

test.each(["Ingress","HTTPRoute","GRPCRoute","Gateway"])("routes navigation with %s",async kind=>{
 const host=fixtureHost()
 const call=host.call.getMockImplementation()!
 host.call.mockImplementation(async cmd=>{
 const reply=await call(cmd)
 if(reply.type==="kinds"){
 reply.kinds.push({...reply.kinds[0],id:"http",namespaced:true,kind,group:kind==="Ingress"?"networking.k8s.io":"gateway.networking.k8s.io",plural:kind==="Ingress"?"ingresses":kind.toLowerCase()+"s",section:"Discovered"})
 reply.routeDiscoveryIncomplete=kind==="Gateway"
 }
 return reply
 })
 const user=userEvent.setup()
 await connectUnsaved(user,host)
 const entry=screen.queryByRole("button",{name:"Routes"})
 if(kind==="Gateway"){expect(entry).toBeNull();expect(screen.getByText(/Route discovery incomplete/)).toBeVisible();return}
 await user.click(entry!)
 expect(await screen.findByText("No routing rules found.")).toBeVisible()
 await user.click(screen.getByLabelText("Hide sidebar"))
 expect(screen.getByLabelText("Resource kind")).toHaveTextContent("Routes")
 await user.click(screen.getByLabelText("Resource kind"));
  await user.click(screen.getByRole("button", { name: "Pods" }))
 expect(await screen.findByText("api")).toBeVisible()
})

async function networkUsageFixture(gateways = false) {
  const host = fixtureHost();
  const user = userEvent.setup();
  const kind = { version: "v1", watchable: true, namespaced: true, kind: "Service", plural: "services" };
  host.extraKinds.push(
    { ...kind, group: "", section: "Network", id: "svc" },
    { ...kind, group: "policy", kind: "PodDisruptionBudget", plural: "poddisruptionbudgets",
      section: "Configuration", id: "budgets" },
    { ...kind, group: "networking.k8s.io", kind: "NetworkPolicy", plural: "networkpolicies",
      section: "Discovered", id: "policies" },
    { ...kind, group: "gateway.networking.k8s.io", kind: "GatewayClass", plural: "gatewayclasses",
      namespaced: false, section: "Network", id: "GatewayClass" },
    ...["HTTPRoute", "GRPCRoute", "Gateway"].map(name => ({
      ...kind, kind: name, plural: name.toLowerCase() + "s", group: "gateway.networking.k8s.io",
      section: "Network", id: name,
    })),
    { ...kind, group: "networking.k8s.io", kind: "IngressClass", plural: "ingressclasses",
      namespaced: false, section: "Network", id: "IngressClass" },
    { ...kind, kind: "Ingress", plural: "ingresses", group: "networking.k8s.io", section: "Network", id: "ing" },
    { ...kind, group: "example.org", section: "generic", id: "custom" },
  );
  await connectUnsaved(user, host);
  const { readFile } = await import("node:fs/promises");
  const { loadModel } = await import("./wasm");
  host.evaluate.mockImplementation(await loadModel(await readFile("crates/wasm/pkg/kubecmdr_wasm_bg.wasm")));
  const original = host.subscribe.getMockImplementation()!;
  let assign!: () => void;
  const assigned = new Promise<void>((resolve) => { assign = resolve; });
  host.subscribe.mockImplementation(async function* (req, signal): AsyncGenerator<import("./host").Frame> {
    if (req.type === "podUsage" || (req.type === "view" && req.view.resource === "p")) {
      const generation = req.view.generation;
      const base = { generation, sequence: 1, subscription: req.type };
      const pod = (name: string, app: string, tier: string, namespace = "prod", phase = "Running") => ({
        apiVersion: "v1", kind: "Pod",
        metadata: { name, namespace, uid: namespace + "-" + name, labels: { app, tier } },
        spec: { containers: [{ name: "app", resources: {
          requests: { cpu: "250m", memory: "128Mi" }, limits: { cpu: "1", memory: "1Gi" },
        } }] },
        status: { phase, containerStatuses: [{ name: "app", state: { running: {} } }] },
      });
      const objects = [
        pod("one", "shop", "frontend"), pod("two", "shop", "backend"),
        pod("one", "shop", "frontend", "other"), pod("three", "blog", "frontend"),
        pod("done", "shop", "frontend", "prod", "Succeeded"),
      ];
      if (req.type === "podUsage") {
        const samples = objects.map(({ metadata }, i) => ({
          ...metadata, timestamp: new Date().toISOString(),
          containers: [{ name: "app", cpu: metadata.namespace === "other" ? 0.15 : (i + 1) / 10, memory: 0.125 }],
        }));
        yield { ...base, payload: { type: "podUsage", samples } };
      } else {
        yield { ...base, payload: { type: "change", change: {
          type: "snapshot", generation, resourceVersion: "1", objects,
        } } };
        yield { ...base, sequence: 2, payload: { type: "end" } };
      }
      return;
    }
    if (req.type === "view" && req.view.resource === "budgets") {
      const generation = req.view.generation;
      const base = { generation, subscription: "budgets" };
      const budget = (name: string, selector?: Record<string, unknown>, namespace = "prod") => ({
        apiVersion: "policy/v1", kind: "PodDisruptionBudget", metadata: { name, uid: name, namespace },
        spec: { minAvailable: 1, selector }, status: { currentHealthy: 2, desiredHealthy: 1, disruptionsAllowed: 1 },
      });
      const objects = [
        budget("everything", {}),
        budget("unselected"),
        budget("store", { matchLabels: { app: "shop" } }),
        budget("frontend", {
          matchLabels: { app: "shop" },
          matchExpressions: [{ key: "tier", operator: "In", values: ["frontend"] }],
        }),
        budget("other-store", { matchLabels: { app: "shop" } }, "other"),
      ];
      yield { ...base, sequence: 1, payload: { type: "change", change: {
        type: "snapshot", generation, resourceVersion: "1", objects,
      } } };
      await assigned;
      yield { ...base, sequence: 2, payload: { type: "change", change: {
        type: "upsert", generation, resourceVersion: "2", object: budget("store", { matchLabels: { app: "blog" } }),
      } } };
      yield { ...base, sequence: 3, payload: { type: "end" } };
      return;
    }
    if (req.type === "view" && req.view.resource === "policies") {
      const generation = req.view.generation;
      const base = { generation, subscription: "policies" };
      const policy = (name: string, podSelector: Record<string, unknown>, namespace = "prod") => ({
        apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy", metadata: { name, uid: name, namespace },
        spec: { podSelector, ingress: [{ from: [{ podSelector: { matchLabels: { app: "blog" } } }] }] },
      });
      const objects = [
        policy("all-pods", {}),
        policy("shop-pods", { matchLabels: { app: "shop" } }),
        policy("front", { matchLabels: { app: "shop" }, matchExpressions: [
          { key: "tier", operator: "In", values: ["frontend", "proxy"] },
          { key: "app", operator: "Exists" },
          { key: "disabled", operator: "DoesNotExist" },
          { key: "env", operator: "NotIn", values: ["test"] },
        ] }),
        policy("other-pods", {}, "other"),
        policy("none", { matchExpressions: [{ key: "app", operator: "NotIn", values: ["shop", "blog"] }] }),
      ];
      yield { ...base, sequence: 1, payload: { type: "change", change: {
        type: "snapshot", generation, resourceVersion: "1", objects,
      } } };
      await assigned;
      yield { ...base, sequence: 2, payload: { type: "change", change: {
        type: "upsert", generation, resourceVersion: "2", object: policy("front", { matchLabels: { app: "blog" } }),
      } } };
      yield { ...base, sequence: 3, payload: { type: "end" } };
      return;
    }
    if (req.type === "view" && req.view.resource === "GatewayClass") {
      const generation = req.view.generation;
      const base = { generation, subscription: "gatewayclasses" };
      const objects = ["shared-class", "second-class", "idle-class"].map(name => ({
        apiVersion: "gateway.networking.k8s.io/v1", kind: "GatewayClass",
        metadata: { name, uid: name + "-uid" },
      }));
      yield { ...base, sequence: 1, payload: { type: "change", change: {
        type: "snapshot", generation, resourceVersion: "1", objects,
      } } };
      yield { ...base, sequence: 2, payload: { type: "end" } };
      return;
    }
    if (req.type === "view" && req.view.resource === "Gateway") {
      const generation = req.view.generation;
      const base = { generation, subscription: "gateways" };
      const objects = ["public", "local", "unused"].map(name => ({
        apiVersion: "gateway.networking.k8s.io/v1", kind: "Gateway",
        metadata: { name, uid: name + "-uid", namespace: name === "public" ? "edge" : "prod" },
        spec: { gatewayClassName: name === "unused" ? "idle-class" : "shared-class" },
      }));
      yield { ...base, sequence: 1, payload: { type: "change", change: {
        type: "snapshot", generation, resourceVersion: "1", objects,
      } } };
      await assigned;
      const object = { ...objects[1], spec: { gatewayClassName: "second-class" } };
      yield { ...base, sequence: 2, payload: { type: "change", change: {
        type: "upsert", generation, resourceVersion: "2", object,
      } } };
      yield { ...base, sequence: 3, payload: { type: "end" } };
      return;
    }
    if (req.type === "view" && ["HTTPRoute", "GRPCRoute"].includes(req.view.resource)) {
      const { generation, resource } = req.view;
      const base = { generation, subscription: resource };
      const route = (name: string, rules: Record<string, unknown>[]) => ({
        apiVersion: "gateway.networking.k8s.io/v1", kind: resource,
        metadata: { name, uid: name + "-uid", namespace: "prod", generation: 2 }, spec: { rules },
      });
      const publicGateway = { namespace: "edge", name: "public" };
      const objects = [
        route("store", [
          { backendRefs: [{ name: "web" }, { name: "shop-svc", weight: 20 }] },
          { backendRefs: [{ name: "shop-svc" }, { name: "remote", namespace: "other", kind: "Service", group: "" }] },
        ]),
        route("single", [{ backendRefs: [{ name: "web" }] }]),
        route("inactive", [
          { backendRefs: [{ name: "web", weight: 0 }, { name: "shop-svc", kind: "Bucket" }, { name: "web", group: "custom.io" }] },
          { filters: [{ type: "RequestRedirect" }], backendRefs: [{ name: "web" }] },
        ]),
      ];
      const attached = [
        { ...route("attached", []),
          spec: { parentRefs: [publicGateway, {...publicGateway, sectionName:"https"}],
            rules: [{backendRefs: resource === "HTTPRoute" ? [{name: "shop-svc"}] :
              [{name: "web"}, {name: "remote", namespace: "other"}]}] } },
        { ...route("nearby", []), spec: {
          parentRefs: [{name:"local"}, {name:"unused", kind:"Service", group:""}, {name:"public"}],
          rules: [{backendRefs: [{name:"web"}]}],
        }, status: { parents: [{ parentRef: { name: "local" }, conditions: [
          { type: "Accepted", status: "False", observedGeneration: 1 },
        ] }] } },
        { ...route("denied", []), spec: {
          parentRefs: [{name:"unused"}], rules: [{backendRefs: [{name:"web"}]}],
        }, status: {parents: [{parentRef: {name:"unused"}, conditions: [{type:"Accepted", status:"False", observedGeneration:2}]}]} },
      ];
      yield { ...base, sequence: 1, payload: { type: "change", change: {
        type: "snapshot", generation, resourceVersion: "1", objects: gateways ? [...objects, ...attached] : objects,
      } } };
      yield { ...base, sequence: 2, payload: { type: "end" } };
      return;
    }
    if (req.type === "view" && req.view.resource === "IngressClass") {
      const generation = req.view.generation;
      const base = { generation, subscription: "ingressclasses" };
      const objects = ["shared", "private", "idle"].map(name => ({
        apiVersion: "networking.k8s.io/v1", kind: "IngressClass", metadata: { name, uid: name + "-uid" },
      }));
      yield { ...base, sequence: 1, payload: { type: "change", change: {
        type: "snapshot", generation, resourceVersion: "1", objects,
      } } };
      yield { ...base, sequence: 2, payload: { type: "end" } };
      return;
    }
    if (req.type === "view" && req.view.resource === "ing") {
      const generation = req.view.generation;
      const base = { generation, subscription: "ingresses" };
      const ingress = (name: string, spec: Record<string, unknown>, namespace = "prod", legacy?: string) => ({
        apiVersion: "networking.k8s.io/v1", kind: "Ingress", metadata: { name, uid: name, namespace,
          annotations: legacy ? { "kubernetes.io/ingress.class": legacy } : {} }, spec,
      });
      const backend = (name: string) => ({ service: { name, port: { number: 443 } } });
      const paths = ["web", "web", "shop-svc"].map(name => ({ backend: backend(name) }));
      const objects = [
        ingress("store", { ingressClassName: "shared", rules: [{ http: { paths } }] }, "prod", "idle"),
        ingress("fallback", { defaultBackend: backend("web") }, "prod", "shared"),
        ingress("external", { defaultBackend: backend("empty") }),
        ingress("foreign", { defaultBackend: backend("web") }, "other"),
        ingress("remote-fallback", { defaultBackend: backend("remote") }, "other", "shared"),
      ];
      yield { ...base, sequence: 1, payload: { type: "change", change: {
        type: "snapshot", generation, resourceVersion: "1", objects,
      } } };
      await assigned;
      const object = ingress("remote-fallback", { defaultBackend: backend("remote"), ingressClassName: "private" }, "other");
      yield { ...base, sequence: 2, payload: { type: "change", change: {
        type: "upsert", generation, resourceVersion: "2", object,
      } } };
      yield { ...base, sequence: 3, payload: { type: "end" } };
      return;
    }
    if (req.type !== "view" || req.view.resource !== "svc") return yield* original(req, signal);
    const generation = req.view.generation;
    const base = { generation, subscription: "services" };
    const service = (name: string, spec: Record<string, unknown>) => ({
      apiVersion: "v1", kind: "Service", metadata: { name, uid: name, namespace: "prod" }, spec,
    });
    const web = service("web", { type: "LoadBalancer", selector: { app: "shop", tier: "frontend" }, ports: [{ port: 443 }] });
    const shop = service("shop-svc", { type: "NodePort", selector: { app: "shop" } });
    const remote = service("remote", { type: "NodePort", selector: { app: "shop" } });
    remote.metadata.namespace = "other";
    const empty = service("empty", { type: "NodePort", selector: {} });
    const redis = service("redis", {
      type: "NodePort", clusterIP: "10.96.0.34", ports: [{ port: 6379, nodePort: 30679 }],
    });
    yield { ...base, sequence: 1, payload: { type: "change", change: {
      type: "snapshot", generation, resourceVersion: "1", objects: [redis, web, shop, empty, remote],
    } } };
    await assigned;
    const object = { ...web, spec: { ...web.spec, selector: { tier: "backend" } }, status: { loadBalancer: { ingress: [{ hostname: "lb.example.org" }] } } };
    yield { ...base, sequence: 2, payload: { type: "change", change: {
      type: "upsert", generation, resourceVersion: "2", object,
    } } };
    yield { ...base, sequence: 3, payload: { type: "end" } };
  });
  return { user, assign };
}

test("PodDisruptionBudgets sum running pods by namespace and follow live selector changes", async () => {
  const { user, assign } = await networkUsageFixture();
  await user.click(screen.getByRole("button", { name: "PodDisruptionBudgets" }));
  const row = (name: string) => screen.getByText(name).closest("tr")!;
  await screen.findByText("everything");
  const cpu = await within(row("store")).findByText("300m");
  expect(row("store")).toHaveTextContent("300m256 Mi");
  expect(row("everything")).toHaveTextContent("700m384 Mi");
  expect(row("frontend")).toHaveTextContent("100m128 Mi");
  expect(row("other-store")).toHaveTextContent("150m128 Mi");
  expect(row("unselected")).toHaveTextContent("——");
  expect(cpu.querySelector(".allocation-track > span")).toHaveStyle({ width: "15%" });
  expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  const memory = within(row("store")).getByText("256 Mi");
  expect(memory.querySelector(".allocation-track > span")).toHaveStyle({ width: "12.5%" });
  await user.click(screen.getByRole("button", { name: "CPU" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("frontend"));
  await user.click(screen.getByRole("button", { name: "Memory" }));
  await user.click(screen.getByRole("button", { name: "Memory" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("everything"));
  expect(screen.getAllByRole("row")[5]).toBe(row("unselected"));
  assign();
  await waitFor(() => expect(row("store")).toHaveTextContent("400m128 Mi"));
});

test("NetworkPolicies sum only running subject pods in their own namespace", async () => {
  const { user, assign } = await networkUsageFixture();
  await user.click(screen.getByRole("button", { name: /^NetworkPolic/ }));
  const row = (name: string) => screen.getByText(name).closest("tr")!;
  await screen.findByText("all-pods");
  const cpu = await within(row("all-pods")).findByText("700m");
  expect(row("all-pods")).toHaveTextContent("700m384 Mi");
  expect(row("shop-pods")).toHaveTextContent("300m256 Mi");
  expect(row("front")).toHaveTextContent("100m128 Mi");
  expect(row("other-pods")).toHaveTextContent("150m128 Mi");
  expect(row("none")).toHaveTextContent("——");
  expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  await user.click(screen.getByRole("button", { name: "CPU" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("front"));
  await user.click(screen.getByRole("button", { name: "Memory" }));
  await user.click(screen.getByRole("button", { name: "Memory" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("all-pods"));
  expect(screen.getAllByRole("row")[5]).toBe(row("none"));
  assign();
  await waitFor(() => expect(row("front")).toHaveTextContent("400m128 Mi"));
});

test("IngressClasses combine unique pods across namespaces and follow class changes", async () => {
  const { user, assign } = await networkUsageFixture();
  await user.click(screen.getByRole("button", { name: "IngressClasses" }));
  const row = (name: string) => screen.getByText(name).closest("tr")!;
  await screen.findByText("shared");
  const cpu = await within(row("shared")).findByText("450m");
  expect(row("shared")).toHaveTextContent("450m384 Mi");
  expect(cpu.querySelector(".allocation-track > span")).toHaveStyle({ width: "15%" });
  expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  expect(row("idle")).toHaveTextContent("——");
  expect(row("private")).toHaveTextContent("——");
  assign();
  await waitFor(() => expect(row("private")).toHaveTextContent("150m128 Mi"));
  expect(row("shared")).toHaveTextContent("300m256 Mi");
  await user.click(screen.getByRole("button", { name: "CPU" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("private"));
  await user.click(screen.getByRole("button", { name: "Memory" }));
  await user.click(screen.getByRole("button", { name: "Memory" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("shared"));
  expect(screen.getAllByRole("row")[3]).toBe(row("idle"));
});

test("GatewayClasses deduplicate shared pods across gateways and track class changes", async () => {
  const { user, assign } = await networkUsageFixture(true);
  await user.click(screen.getByRole("button", { name: "GatewayClasses" }));
  const row = (name: string) => screen.getByText(name).closest("tr")!;
  await screen.findByText("shared-class");
  const cpu = await within(row("shared-class")).findByText("450m");
  expect(row("shared-class")).toHaveTextContent("450m384 Mi");
  expect(cpu.querySelector(".allocation-track > span")).toHaveStyle({ width: "15%" });
  expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  expect(row("second-class")).toHaveTextContent("——");
  expect(row("idle-class")).toHaveTextContent("——");
  assign();
  await waitFor(() => expect(row("second-class")).toHaveTextContent("200m128 Mi"));
  expect(row("shared-class")).toHaveTextContent("450m384 Mi");
  await user.click(screen.getByRole("button", { name: "CPU" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("second-class"));
  await user.click(screen.getByRole("button", { name: "Memory" }));
  await user.click(screen.getByRole("button", { name: "Memory" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("shared-class"));
  expect(screen.getAllByRole("row")[3]).toBe(row("idle-class"));
});

test("Gateways sum distinct running pods across HTTP and gRPC attachments", async () => {
  const { user, assign } = await networkUsageFixture(true);
  await user.click(screen.getByRole("button", { name: "Gateways" }));
  const row = (name: string) => screen.getByText(name).closest("tr")!;
  await screen.findByText("public");
  const cpu = await within(row("public")).findByText("450m");
  expect(row("public")).toHaveTextContent("450m384 Mi");
  expect(cpu.querySelector(".allocation-track > span")).toHaveStyle({ width: "15%" });
  expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  expect(row("local")).toHaveTextContent("100m128 Mi");
  expect(row("unused").querySelector(".allocation-track")).toBeNull();
  await user.click(screen.getByRole("button", { name: "CPU" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("local"));
  await user.click(screen.getByRole("button", { name: "Memory" }));
  await user.click(screen.getByRole("button", { name: "Memory" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("public"));
  expect(screen.getAllByRole("row")[3]).toBe(row("unused"));
  assign();
  await waitFor(() => expect(row("local")).toHaveTextContent("200m128 Mi"));
  expect(row("public")).toHaveTextContent("450m384 Mi");
});

test.each(["HTTPRoute", "GRPCRoute"])("%s usage combines distinct running pods across rules and backend namespaces", async kind => {
  const { user, assign } = await networkUsageFixture();
  await user.click(screen.getByRole("button", { name: kind + "s" }));
  const row = (name: string) => screen.getByText(name).closest("tr")!;
  await screen.findByText("store");
  const cpu = await within(row("store")).findByText("450m");
  expect(row("store")).toHaveTextContent("450m384 Mi");
  expect(cpu.querySelector(".allocation-track > span")).toHaveStyle({ width: "15%" });
  expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  expect(row("inactive").querySelector(".allocation-track")).toBeNull();
  expect(row("single")).toHaveTextContent("100m128 Mi");
  await user.click(screen.getByRole("button", { name: "Memory" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("single"));
  await user.click(screen.getByRole("button", { name: "CPU" }));
  await user.click(screen.getByRole("button", { name: "CPU" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("store"));
  assign();
  await waitFor(() => expect(row("single")).toHaveTextContent("200m128 Mi"));
  expect(row("store")).toHaveTextContent("450m384 Mi");
});

test("Ingresses count each selected running pod once across paths and Services", async () => {
  const { user, assign } = await networkUsageFixture();
  await user.click(screen.getByRole("button", { name: "Ingresses" }));
  const row = (name: string) => screen.getByText(name).closest("tr")!;
  await screen.findByText("store");
  const cpu = await within(row("store")).findByText("300m");
  expect(row("store")).toHaveTextContent("300m256 Mi");
  expect(cpu.querySelector(".allocation-track > span")).toHaveStyle({ width: "15%" });
  expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  expect(row("fallback")).toHaveTextContent("100m128 Mi");
  for (const name of ["foreign", "external"]) {
    expect(row(name).querySelector(".allocation-track")).toBeNull();
    expect(row(name)).toHaveTextContent("——");
  }
  await user.click(screen.getByRole("button", { name: "CPU" }));
  expect(screen.getAllByRole("row")[1]).toBe(row("fallback"));
  assign();
  await waitFor(() => expect(row("fallback")).toHaveTextContent("200m128 Mi"));
  expect(row("store")).toHaveTextContent("300m256 Mi");
});

test("Services shows network columns and updates assigned addresses", async () => {
  const { user, assign } = await networkUsageFixture();
  await user.click(screen.getByRole("button", { name: "Services" }));
  await screen.findByText("redis");
  expect(screen.getAllByRole("columnheader").map(h => h.textContent)).toEqual([
    "Name", "Namespace", "Status", "Cluster IP", "External IP", "Ports", "CPU", "Memory", "Age",
  ]);
  const cells = (name: string) => within(screen.getByText(name).closest("tr")!).getAllByRole("cell").map(c => c.textContent);
  expect(cells("redis").slice(0, 6)).toEqual(["redis", "prod", "NodePort", "10.96.0.34", "—", "6379:30679/TCP"]);
  expect(cells("web")[4]).toBe("Pending");
  await waitFor(() => expect(cells("web").slice(6, 8)).toEqual(["100m", "128 Mi"]));
  expect(cells("shop-svc").slice(6, 8)).toEqual(["300m", "256 Mi"]);
  for (const name of ["redis", "empty"]) expect(cells(name).slice(6, 8)).toEqual(["—", "—"]);
  const cpu = screen.getByText("300m");
  expect(cpu.querySelector(".allocation-track > span")).toHaveStyle({ width: "15%" });
  expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
  expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
  await user.click(screen.getByRole("button", { name: "CPU" }));
  expect(screen.getAllByRole("row")[1]).toHaveTextContent("web");
  await user.click(screen.getByRole("button", { name: "CPU" }));
  expect(screen.getAllByRole("row")[1]).toHaveTextContent("shop-svc");
  await user.click(screen.getByRole("button", { name: "Status" }));
  await waitFor(() => expect(screen.getAllByRole("row")[1]).toHaveTextContent("web"));
  assign();
  await screen.findByText("lb.example.org");
  expect(cells("web")[6]).toBe("200m");
  expect(cells("web").slice(2, 5)).toEqual(["LoadBalancer", "—", "lb.example.org"]);
  await user.click(screen.getByRole("button", { name: "Service · example.org/v1" }));
  expect(screen.queryByRole("columnheader", { name: "CPU" })).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Cluster IP" })).toBeNull();
});

async function openActionMenu(removeOnRelease = false, workload = "Deployment") {
  const host = fixtureHost();
  const user = userEvent.setup();
  const kind = { kind: workload, plural: workload.toLowerCase() + "s", version: "v1", namespaced: true, watchable: true };
  host.extraKinds.push(
    { ...kind, id: "deploy", group: "apps", section: "Workloads" },
    { ...kind, id: "custom", group: "example.org", section: "generic" },
  );
  const subscribe = host.subscribe.getMockImplementation()!;
  host.subscribe.mockImplementation(async function* (req, signal) {
    for await (const frame of subscribe(req, signal)) {
      if ("view" in req && "resource" in req.view && req.view.resource === "deploy" && frame.payload.type === "status") {
        if (removeOnRelease && frame.sequence === 3) {
          yield { ...frame, payload: { type: "change", change: {
            type: "snapshot", generation: frame.generation, resourceVersion: "2", objects: [],
          } } };
        } else yield { ...frame, payload: { type: "status" as const, message: "Live" } };
      } else yield frame;
    }
  });
  await connectUnsaved(user, host);
  await user.click(screen.getByRole("button", { name: workload + "s" }));
  const trigger = await screen.findByRole("button", { name: "Actions for api in default" });
  const calls = (type: string) => host.call.mock.calls.filter(([cmd]) => cmd.type === type);
  expect(calls("check" + workload + "Restart")).toHaveLength(0);
  return { host, user, trigger, calls };
}

test("Deployment actions check each opening, explain denials and ignore custom kinds", async () => {
  const { host, user, trigger, calls } = await openActionMenu();
  host.call.mockResolvedValueOnce({ type: "deploymentRestartAccess", allowed: false });
  await user.click(trigger);
  expect(await screen.findByText(/no permission/i)).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Restart" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  host.call.mockRejectedValueOnce(new Error());
  await user.click(trigger);
  expect(screen.getByRole("menuitem", { name: "Restart" }).parentElement).toHaveTextContent(/could not check/i);
  expect(calls("checkDeploymentRestart")).toHaveLength(2);
  expect(calls("details")).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: /Deployment · example.org/ }));
  expect(screen.queryByText("Actions")).toBeNull();
});

test.each(["accepted", "forbidden", "network", "invalidResponse"])("Deployment restart confirms once and reports %s", async outcome => {
  const { host, user, trigger, calls } = await openActionMenu();
  const open = async () => {
    host.call.mockResolvedValueOnce({ type: "deploymentRestartAccess", allowed: true });
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "Restart" }));
    const dialog = within(screen.getByRole("dialog", { name: "Restart deployment?" }));
    for (const value of ["context · trusted", "default", "api"]) expect(dialog.getByText(value)).toBeVisible();
    expect(dialog.getByText("Cancel")).toHaveFocus();
    return dialog;
  };
  await user.click((await open()).getByText("Cancel"));
  expect(calls("restartDeployment")).toHaveLength(0);
  const dialog = await open();
  let finish!: () => void;
  host.call.mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = () => outcome === "accepted" ? resolve({ type: "deploymentRestarted" }) : reject({ code: outcome });
  }));
  const submit = dialog.getByRole("button", { name: "Restart" });
  await user.dblClick(submit);
  expect(submit).toBeDisabled();
  finish();
  expect(calls("restartDeployment")).toHaveLength(1);
  expect(calls("restartDeployment")[0][0]).toMatchObject({ object: { uid: "uid", namespace: "default", name: "api" } });
  expect(await screen.findByText(outcome === "accepted" ? /restart requested/i :
    outcome === "forbidden" ? /access denied/i : /could not confirm/i)).toBeVisible();
  expect(trigger).toHaveFocus();
});

test("Deployment confirmation closes on Escape or live removal", async () => {
  const { host, user, trigger, calls } = await openActionMenu(true);
  for (const escape of [true, false]) {
    host.call.mockResolvedValueOnce({ type: "deploymentRestartAccess", allowed: true });
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "Restart" }));
    expect(screen.getByText("Restart deployment?")).toBeVisible();
    if (escape) await user.keyboard("{Escape}");
    else {
      host.release();
      await screen.findByText("No resources in this scope.");
    }
    expect(screen.queryByText("Restart deployment?")).toBeNull();
  }
  expect(calls("restartDeployment")).toHaveLength(0);
});

test("Deployment permission results cannot follow a cluster switch", async () => {
  const { host, user, trigger, calls } = await openActionMenu();
  let resolve!: () => void;
  host.call.mockImplementationOnce(() => new Promise(done => {
    resolve = () => done({ type: "deploymentRestartAccess", allowed: true });
  }));
  await user.click(trigger);
  expect(screen.getByRole("menuitem", { name: "Restart" })).toBeDisabled();
  await user.click(picker());
  await user.click(await screen.findByText("new-cluster"));
  await screen.findByRole("button", { name: "Cluster new-cluster" });
  resolve();
  await user.click(await screen.findByRole("button", { name: "Deployments" }));
  await screen.findByRole("button", { name: "Actions for api in default" });
  expect(screen.queryByRole("menuitem", { name: "Restart" })).toBeNull();
  expect(calls("restartDeployment")).toHaveLength(0);
});

test("resource status follows live results, semantic conditions and search", async () => {
  const user = userEvent.setup();
  const host = fixtureHost("desktop", false, true, true);
  const evaluate = host.evaluate.getMockImplementation()!;
  const cases = [
    ["Ready", "True", "good"], ["Ready", "False", "bad"],
    ["Custom", "True", "good"], ["Custom", "False", "bad"],
    ...["Degraded", "Failed", "Stalled"].flatMap(label => [
      [label, "True", "bad"], [label, "False", "good"],
    ]),
    ["Failed", "Unknown", ""], ["Failed", "", ""], ["Failed", "invalid", ""],
  ];
  host.evaluate.mockImplementation(async input => {
    const result = await evaluate(input);
    const seed = result.rows.find(r => r.name === "heartbeat");
    if (!seed) return result;
    // The fixture sends three jobs, then replaces them with one on release.
    const rows: typeof result.rows = [{ ...seed, listStatus: { label: "" } }];
    if (result.rows.length === 1 && !input.query.search) {
      cases.forEach(([label, conditionStatus], i) => {
        const name = "case-" + i;
        rows.push({ ...seed, name, uid: name, listStatus: { label, conditionStatus } });
      });
    }
    return { ...result, rows };
  });
  await connectUnsaved(user, host);
  await user.click(screen.getByRole("button", { name: "CronJobs" }));
  await screen.findByText("heartbeat");
  const header = () => screen.queryByRole("columnheader", { name: /Status/i });
  expect(header()).toBeNull();
  host.release();
  await screen.findByText("case-0");
  expect(header()).toBeVisible();
  expect(within(screen.getByText("heartbeat").closest("tr")!).getAllByText("—").length).toBeGreaterThan(0);
  cases.forEach(([label, value, tone], i) => {
    const cell = within(screen.getByText("case-" + i).closest("tr")!).getByText(label);
    expect(cell).toHaveAttribute("title", label + ": " + (value || "Unknown"));
    expect(cell).toHaveAccessibleName(label + ": " + (value || "Unknown"));
    expect(cell.classList.contains("good")).toBe(tone === "good");
    expect(cell.classList.contains("bad")).toBe(tone === "bad");
  });
  fireEvent.change(screen.getByLabelText("Search by name"), { target: { value: "heartbeat" } });
  await vi.waitFor(() => expect(header()).toBeNull());
});

async function openDeploymentAction(action: "Scale" | "Delete", remove = false) {
  const state = await openActionMenu(remove);
  const { host, user, trigger } = state;
  host.call.mockResolvedValueOnce({ type: "deploymentRestartAccess", allowed: false })
    .mockResolvedValueOnce({ type: "deploymentScaleAccess", allowed: action === "Scale" })
    .mockResolvedValueOnce({ type: "deploymentDeleteAccess", allowed: action === "Delete" });
  await user.click(trigger);
  expect(screen.getByRole("menuitem", { name: "Restart" })).toBeDisabled();
  expect(screen.getByRole("menuitem", { name: action === "Scale" ? "Delete" : "Scale" })).toBeDisabled();
  if (action === "Scale") host.call.mockResolvedValueOnce({ type: "deploymentScale", replicas: 3, resourceVersion: "42" });
  await user.click(screen.getByRole("menuitem", { name: action }));
  const dialog = within(await screen.findByRole("dialog"));
  const submit = dialog.getByRole("button", { name: action });
  return { ...state, dialog, submit };
}

test("Deployment Scale validates replica boundaries and submits the reviewed version once", async () => {
  const { dialog, submit, host, user, calls } = await openDeploymentAction("Scale");
  const input = dialog.getByRole("spinbutton");
  expect(input).toHaveValue(3);
  expect(submit).toBeDisabled();
  const plus = dialog.getByRole("button", { name: "Increase replicas" });
  const minus = dialog.getByRole("button", { name: "Decrease replicas" });
  await user.click(plus);
  expect(input).toHaveValue(4);
  await user.click(minus);
  expect(input).toHaveValue(3);
  for (const value of ["", "-1", "1.5", "2147483648"]) {
    fireEvent.change(input, { target: { value } });
    expect(submit).toBeDisabled();
  }
  fireEvent.change(input, { target: { value: "2147483647" } });
  expect(plus).toBeDisabled();
  expect(submit).toBeEnabled();
  fireEvent.change(input, { target: { value: "0" } });
  expect(minus).toBeDisabled();
  expect(dialog.getByText(/stop all replicas/i)).toBeVisible();
  let finish!: () => void;
  host.call.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ type: "deploymentScaled" });
  }));
  await user.dblClick(submit);
  expect(calls("scaleDeployment")).toHaveLength(1);
  expect(calls("scaleDeployment")[0][0]).toMatchObject({ replicas: 0, resourceVersion: "42", object: { uid: "uid" } });
  finish();
  expect(await screen.findByText(/scale requested/i)).toBeVisible();
});

test("Deployment Delete requires the exact untrimmed name", async () => {
  const { dialog, submit, host, user, calls } = await openDeploymentAction("Delete");
  const input = dialog.getByRole("textbox");
  expect(dialog.getByText(/ReplicaSets and Pods/)).toBeVisible();
  for (const value of ["", "API", "api ", " api", "ap"]) {
    fireEvent.change(input, { target: { value } });
    expect(submit).toBeDisabled();
  }
  fireEvent.change(input, { target: { value: "api" } });
  expect(calls("deleteDeployment")).toHaveLength(0);
  host.call.mockResolvedValueOnce({ type: "deploymentDeleted" });
  await user.click(submit);
  expect(calls("deleteDeployment")).toHaveLength(1);
  expect(await screen.findByText(/deletion requested/i)).toBeVisible();
});

test.each(["Scale", "Delete"] as const)("Deployment %s cancels safely", async action => {
  const { dialog, user, host, calls } = await openDeploymentAction(action, true);
  if (action === "Scale") await user.click(dialog.getByText("Cancel"));
  else { host.release(); await screen.findByText("No resources in this scope."); }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls("scaleDeployment")).toHaveLength(0);
  expect(calls("deleteDeployment")).toHaveLength(0);
});

test.each(["Restart", "Scale", "Delete"])("StatefulSet %s uses its own permissions and confirmation", async action => {
  const { host, user, trigger, calls } = await openActionMenu(false, "StatefulSet");
  host.call.mockResolvedValueOnce({ type: "statefulSetRestartAccess", allowed: action === "Restart" })
    .mockResolvedValueOnce({ type: "statefulSetScaleAccess", allowed: action === "Scale" })
    .mockResolvedValueOnce({ type: "statefulSetDeleteAccess", allowed: action === "Delete" });
  await user.click(trigger);
  const menu = within(screen.getByRole("menu", { name: "StatefulSet actions" }));
  for (const key of ["Restart", "Scale", "Delete"]) {
    expect(calls("checkStatefulSet" + key)).toHaveLength(1);
    if (key !== action) expect(menu.getByRole("menuitem", { name: key })).toBeDisabled();
  }
  if (action === "Scale") host.call.mockResolvedValueOnce({ type: "statefulSetScale", replicas: 2, resourceVersion: "7" });
  await user.click(menu.getByRole("menuitem", { name: action }));
  const dialog = within(screen.getByRole("dialog", { name: action + " StatefulSet?" }));
  const submit = dialog.getByRole("button", { name: action });
  expect(dialog.queryByText(/deployment|ReplicaSet/i)).toBeNull();
  if (action === "Restart") {
    expect(dialog.getByText(/OnDelete/)).toBeVisible();
    host.call.mockResolvedValueOnce({ type: "statefulSetRestarted" });
  } else if (action === "Scale") {
    expect(dialog.getByRole("spinbutton")).toHaveValue(2);
    expect(submit).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "Decrease replicas" }));
    expect(dialog.getByText(/volume claims/i)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Decrease replicas" }));
    expect(dialog.getByText(/stop all replicas/i)).toBeVisible();
    host.call.mockResolvedValueOnce({ type: "statefulSetScaled" });
  } else {
    expect(dialog.getByText(/volume claims/i)).toBeVisible();
    const input = dialog.getByRole("textbox");
    await user.type(input, "api ");
    expect(submit).toBeDisabled();
    await user.keyboard("{Backspace}");
    host.call.mockResolvedValueOnce({ type: "statefulSetDeleted" });
  }
  await user.click(submit);
  const writes = calls(action.toLowerCase() + "StatefulSet");
  expect(writes).toHaveLength(1);
  expect(writes[0][0]).toMatchObject({ object: { name: "api", namespace: "default", uid: "uid" },
    ...(action === "Scale" ? { replicas: 0, resourceVersion: "7" } : {}) });
  expect(await screen.findByText(/requested for default\/api/)).toBeVisible();
});

test("StatefulSet actions stay hidden for a custom kind with the same name", async () => {
  const { user, calls } = await openActionMenu(false, "StatefulSet");
  await user.click(screen.getByRole("button", { name: /StatefulSet · example.org/ }));
  expect(screen.queryByRole("columnheader", { name: "Actions" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Actions for api in default" })).toBeNull();
  expect(calls("checkStatefulSetRestart")).toHaveLength(0);
});

test("Deployment menu allows internal scrolling but closes when the page scrolls", async () => {
  const { user, trigger } = await openActionMenu();
  await user.click(trigger);
  const menu = screen.getByRole("menu", { name: "Deployment actions" });
  fireEvent.scroll(menu);
  expect(menu).toBeVisible();
  fireEvent.scroll(window);
  expect(menu).not.toBeInTheDocument();
});

test("Port Forwards stays available in the compact picker without Network discovery", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async (cmd) => cmd.type === "listForwards" ? {
    type: "forwards",
    items: [{ id: "one", kind: "Pod", namespace: "dev", name: "db", uid: "db1",
      remote: 5432, local: 51001, scheme: "tcp", status: "reconnecting" }],
    failures: [{ id: "two", message: "The target Pod was replaced." }],
  } : call(cmd));
  await connectUnsaved(user, host);
  expect(await screen.findByText("The target Pod was replaced.")).toBeVisible();
  await user.click(screen.getByLabelText("Dismiss forward failure"));
  await user.click(screen.getByLabelText("Hide sidebar"));
  await user.click(screen.getByLabelText("Resource kind"));
  await user.type(screen.getByLabelText("Find resource"), "port for");
  await user.click(screen.getByRole("button", { name: /Port Forwards 1/ }));
  expect(screen.getByText("Reconnecting")).toBeVisible();
  expect(screen.queryByText("The target Pod was replaced.")).toBeNull();
  expect(screen.queryByText("Open")).toBeNull();
  await user.click(screen.getByLabelText("Show sidebar"));
});

test("keeps Port Forwards reachable during a discovery failure", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async (cmd) => {
    if (cmd.type === "kinds") throw new Error("Discovery unavailable");
    return call(cmd);
  });
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await screen.findByText(/Discovery unavailable/);
  await user.click(screen.getByLabelText("Hide sidebar"));
  await user.click(screen.getByLabelText("Resource kind"));
  await user.click(screen.getByRole("button", { name: /Port Forwards 0/ }));
  await user.click(screen.getByLabelText("Show sidebar"));
  expect(screen.getByText(/Pods or Services/)).toBeVisible();
  expect(screen.getByText("Retry")).toBeVisible();
});

test("unsupported desktop omits forwarding commands and navigation", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  host.call.mockResolvedValueOnce({ type: "capabilities", mode: "desktop", portForwarding: false, yamlEdits: true, providers: ["kubeconfig"] });
  await connectUnsaved(user, host);
  expect(screen.queryByText(/Port Forwards/)).toBeNull();
  expect(host.call).not.toHaveBeenCalledWith(expect.objectContaining({ type: "listForwards" }));
});

test("keeps forward failures visible and dismissible in the expanded Pod inspector", async () => {
  // Vitest stubs ordinary CSS imports. Exercise the inspector's real visibility rules.
  render(<style>{readFileSync("src/PodInspector.css", "utf8")}</style>);
  const user = userEvent.setup();
  const host = fixtureHost();
  const call = host.call.getMockImplementation()!;
  host.call.mockImplementation(async (cmd) => cmd.type === "listForwards" ? {
    type: "forwards", items: [], failures: [{ id: "one", message: "Forward lost its target." }],
  } : call(cmd));
  await connectUnsaved(user, host);
  await user.click(screen.getByText("api"));
  await user.click(await screen.findByLabelText("Expand"));
  expect(screen.getByLabelText("Search by name")).not.toBeVisible();
  expect(screen.getByText("Forward lost its target.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Dismiss forward failure" }));
  expect(screen.queryByText("Forward lost its target.")).toBeNull();
  expect(screen.getByLabelText("Restore")).toBeVisible();
});

function stubPanelStorage() {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: values.get.bind(values),
    setItem: values.set.bind(values),
    removeItem: values.delete.bind(values),
  });
}

async function startExplorer(user: ReturnType<typeof userEvent.setup>) {
  const app = render(<App host={fixtureHost()} />);
  await user.click(await screen.findByText("old-cluster"));
  await screen.findByText("api");
  return app;
}

test("restores the desktop sidebar choice across restarts independently of the overlay", async () => {
  const user = userEvent.setup();
  const first = await startExplorer(user);
  await user.click(screen.getByLabelText("Hide sidebar"));
  resize(390);
  await user.click(screen.getByLabelText("Show sidebar"));
  first.unmount();

  resize(1024);
  const second = await startExplorer(user);
  expect(screen.queryByRole("navigation")).toBeNull();
  await user.click(screen.getByLabelText("Show sidebar"));
  second.unmount();

  await startExplorer(user);
  expect(screen.getByRole("navigation")).toBeVisible();
});

test("restores sidebar width across restarts and clears it on reset", async () => {
  const user = userEvent.setup();
  localStorage.setItem("kubecraft.sidebar.width", "invalid");
  const first = await startExplorer(user);
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "220");
  sidebarHandle().focus();
  await user.keyboard("{ArrowRight}");
  first.unmount();
  const second = await startExplorer(user);
  resize(390);
  await user.click(screen.getByLabelText("Show sidebar"));
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "220");
  sidebarHandle().focus();
  await user.keyboard("{End}");
  resize(1024);
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "236");
  fireEvent.doubleClick(sidebarHandle());
  second.unmount();
  await startExplorer(user);
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "220");
  resize(390);
  await user.click(screen.getByLabelText("Show sidebar"));
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "331");
});

test("compact resource search filters by full name and supports keyboard dismissal and choice", async () => {
  const user = userEvent.setup();
  await connectUnsaved(user, discoveryHost());
  await user.click(screen.getByLabelText("Hide sidebar"));
  const trigger = screen.getByLabelText("Resource kind");
  await user.click(trigger);
  expect(screen.getByLabelText("Find resource")).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("button", { name: "Info" })).toHaveFocus();
  await user.keyboard("{ArrowUp}zzz{Enter}");
  expect(screen.getByText("No matching resources.")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  await user.click(trigger);
  await user.keyboard("Thing · EXAMPLE.ORG/v1");
  expect(screen.getByRole("button", { name: "Thing · example.org/v1" })).toHaveTextContent("Thing · v1");
  await user.keyboard("{Enter}");
  expect(screen.getByLabelText("Resource kind")).toHaveAttribute("title", "Thing · example.org/v1");
  expect(screen.queryByLabelText("Find resource")).toBeNull();
});

test("keeps a reset for the session when storage refuses removal", async () => {
  vi.stubGlobal("localStorage", {
    getItem: () => "300",
    removeItem: () => { throw new Error("Storage blocked"); },
  });
  const user = userEvent.setup();
  await connectUnsaved(user, fixtureHost());
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "300");
  fireEvent.doubleClick(sidebarHandle());
  await user.click(screen.getByLabelText("Hide sidebar"));
  await user.click(screen.getByLabelText("Show sidebar"));
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "220");
});

test("restores details height across restarts, fits smaller windows and remembers reset", async () => {
  const user = userEvent.setup();
  async function openDetails(height: number) {
    vi.stubGlobal("innerHeight", height);
    const app = await startExplorer(user);
    await user.click(screen.getByText("api"));
    return app;
  }

  const first = await openDetails(900);
  detailsHandle().focus();
  await user.keyboard("{End}");
  expect(detailsHandle()).toHaveAttribute("aria-valuenow", "740");
  first.unmount();

  const smaller = await openDetails(600);
  expect(detailsHandle()).toHaveAttribute("aria-valuenow", "440");
  smaller.unmount();

  const restored = await openDetails(1000);
  expect(detailsHandle()).toHaveAttribute("aria-valuenow", "740");
  fireEvent.doubleClick(detailsHandle());
  restored.unmount();

  await openDetails(900);
  expect(detailsHandle()).toHaveAttribute("aria-valuenow", "387");
});

test("uses local server layout even with empty browser storage", async () => {
  const user = userEvent.setup();
  const layout = { values: { open: false, sidebar: 310, overlay: 240, details: 400 }, save: vi.fn() };
  render(<App host={{ ...fixtureHost("localWeb"), layout }} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByLabelText("Show sidebar"));
  const handle = sidebarHandle();
  expect(handle).toHaveAttribute("aria-valuenow", "310");
  handle.setPointerCapture = vi.fn();
  handle.hasPointerCapture = () => false;
  fireEvent.pointerDown(handle, { pointerId: 7, button: 0, clientX: 310 });
  fireEvent.pointerMove(handle, { pointerId: 7, clientX: 320 });
  fireEvent.pointerMove(handle, { pointerId: 7, clientX: 330 });
  expect(layout.save).toHaveBeenCalledTimes(1);
  fireEvent.pointerUp(handle, { pointerId: 7 });
  await user.click(await screen.findByText("api"));
  expect(detailsHandle()).toHaveAttribute("aria-valuenow", "400");
  fireEvent.doubleClick(detailsHandle());
  resize(390);
  await user.click(screen.getByLabelText("Show sidebar"));
  expect(sidebarHandle()).toHaveAttribute("aria-valuenow", "240");
  sidebarHandle().focus();
  await user.keyboard("{ArrowRight}");
  expect(layout.save.mock.calls).toEqual([
    [{ open: true }], [{ sidebar: 330 }], [{ details: null }], [{ overlay: 256 }],
  ]);
});

test("Lease renewals render as local table timestamps", async () => {
  const host = fixtureHost();
  const user = userEvent.setup();
  host.extraKinds.push({
    version: "v1", watchable: true, section: "Configuration", namespaced: true,
    id: "lease", group: "coordination.k8s.io", kind: "Lease", plural: "leases",
  });
  await connectUnsaved(user, host);
  const renewal = "2026-12-13T13:35:07.123456Z";
  host.evaluate.mockImplementation(async ({ state }) => ({
    state, rows: [{
      name: "leader", namespace: "default", uid: "u", createdAt: null, ageSeconds: 30,
      ready: null, status: "", restarts: null,
      configuration: { cells: [
        { label: "Holder", value: "controller" },
        { label: "Duration", value: "30" },
        { label: "Last renewal", value: renewal },
      ] },
    }],
  }));
  await user.click(screen.getByText("Leases"));
  const cell = await screen.findByRole("cell", { name: /2026-12-\d\d \d\d:\d\d:07 [A-Z]+/ });
  expect(cell.querySelector("time")).toHaveAttribute("datetime", renewal);
});

async function workloadUsageFixture(autoscaler?: "HorizontalPodAutoscaler" | "VerticalPodAutoscaler") {
  const host = fixtureHost();
  const user = userEvent.setup();
  const { readFile } = await import("node:fs/promises");
  const { loadModel } = await import("./wasm");
  host.evaluate.mockImplementation(await loadModel(await readFile("crates/wasm/pkg/kubecmdr_wasm_bg.wasm")));
  const kinds = ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob"];
  const group = (kind: string) => kind.endsWith("Job") ? "batch" : "apps";
  for (const kind of kinds) host.extraKinds.push({
    id: kind, group: group(kind), version: "v1", namespaced: true, watchable: true,
    section: "Workloads", kind, plural: kind.toLowerCase() + "s",
  });
  const owner = (kind: string, uid: string) => ({
    kind, name: uid, uid, controller: true, apiVersion: group(kind) + "/v1",
  });
  const object = (kind: string, uid: string, parent?: ReturnType<typeof owner>, namespace = "default") => ({
    apiVersion: kind === "Pod" ? "v1" : group(kind) + "/v1", kind,
    metadata: { namespace, name: uid, uid, ownerReferences: parent ? [parent] : [] },
    spec: { containers: [{ name: "app", resources: { requests: { cpu: "250m" }, limits: { cpu: "1" } } }] },
    status: { phase: "Running", containerStatuses: [{ name: "app", state: { running: {} } }] },
  });
  const pods = [
    object("Pod", "a", owner("ReplicaSet", "old")),
    object("Pod", "b", owner("ReplicaSet", "new")),
    object("Pod", "c", owner("ReplicaSet", "new")),
    object("Pod", "d", owner("DaemonSet", "agent")),
    object("Pod", "e", owner("StatefulSet", "db")),
    object("Pod", "f", owner("StatefulSet", "db")),
    object("Pod", "g", owner("ReplicaSet", "new"), "other"),
    object("Pod", "h", { ...owner("ReplicaSet", "deleted"), name: "new" }),
    object("Pod", "i", { ...owner("DaemonSet", "agent"), controller: false }),
    object("Pod", "j", owner("Job", "run-1")),
    object("Pod", "k", owner("Job", "run-1")),
    object("Pod", "l", owner("Job", "run-2")),
    object("Pod", "m", owner("Job", "run-1")),
    object("Pod", "n", owner("Job", "run-2")),
    object("Pod", "o", owner("Job", "standalone")),
    object("Pod", "p", owner("Job", "run-1"), "other"),
    object("Pod", "q", { ...owner("Job", "run-1"), apiVersion: "example.org/v1" }),
  ];
  pods[12].status.phase = "Succeeded";
  pods[13].status.phase = "Failed";
  const inventory: Record<string, typeof pods> = {
    Job: [
      object("Job", "run-1", owner("CronJob", "nightly")),
      object("Job", "run-2", owner("CronJob", "nightly")),
      object("Job", "standalone"),
    ],
    CronJob: [object("CronJob", "nightly"), object("CronJob", "idle")],
    p: pods, Deployment: [object("Deployment", "web")],
    ReplicaSet: ["old", "new"].map(uid => object("ReplicaSet", uid, owner("Deployment", "web"))),
    DaemonSet: [object("DaemonSet", "agent")], StatefulSet: [object("StatefulSet", "db")],
  };
  const horizontal = autoscaler === "HorizontalPodAutoscaler";
  const apiGroup = horizontal ? "autoscaling" : "autoscaling.k8s.io";
  const version = horizontal ? "v2" : "v1";
  if (autoscaler) {
    host.extraKinds.push({
      id: "autoscalers", group: apiGroup, version, kind: autoscaler, plural: autoscaler.toLowerCase() + "s",
      section: "Configuration", namespaced: true, watchable: true,
    });
    const pending = object("Pod", "pending", owner("ReplicaSet", "new"));
    pending.status.phase = "Pending";
    const standalone = object("Pod", "selected");
    Object.assign(standalone.metadata, { labels: { app: "search" } });
    const search = object("Deployment", "search");
    Object.assign(search.spec, { selector: { matchLabels: { app: "search" } } });
    inventory.Deployment.push(search);
    const worker = object("Pod", "worker", { ...owner("WorkerPool", "queue"), apiVersion: "custom.example/v1" });
    pods.push(pending, standalone, worker);
  }
  const example = configurationCases.find(({ object }) => object.kind === autoscaler)?.object;
  const scaler = (name: string, kind: string, target: string, apiVersion = group(kind) + "/v1") => ({
    ...example, apiVersion: apiGroup + "/" + version, kind: autoscaler!,
    metadata: { namespace: "default", name, uid: name },
    spec: { ...example?.spec, [horizontal ? "scaleTargetRef" : "targetRef"]: { apiVersion, kind, name: target } },
  });
  let retarget!: () => void;
  const changed = new Promise<void>(resolve => { retarget = resolve; });
  const original = host.subscribe.getMockImplementation()!;
  host.subscribe.mockImplementation(async function* (req, signal): AsyncGenerator<import("./host").Frame> {
    if (req.type !== "view" && req.type !== "podUsage") return yield* original(req, signal);
    const { generation, resource } = req.view;
    const base = { generation, subscription: resource, sequence: 1 };
    if (req.type === "podUsage") {
      const samples = pods.map(({ metadata }, i) => ({
        ...metadata, timestamp: new Date().toISOString(),
        containers: [{ name: "app", cpu: i === 5 ? null : (i + 1) / 100, memory: 0.125 }],
      }));
      yield { ...base, payload: { type: "podUsage", samples } };
      return;
    }
    if (resource === "autoscalers") {
      const objects = [
        scaler("rollout", "Deployment", "web"), scaler("second", "Deployment", "web"),
        scaler("revision", "ReplicaSet", "new"), scaler("database", "StatefulSet", "db"),
        scaler("custom", "Deployment", "web", "custom.example/v1"),
        scaler("unresolved", "Deployment", "gone"),
        scaler("label-target", "Deployment", "search"),
        scaler("batch", "CronJob", "nightly"),
        scaler("pool", "WorkerPool", "queue", "custom.example/v1"),
      ];
      yield { ...base, payload: { type: "change", change: {
        type: "snapshot", generation, resourceVersion: "1", objects,
      } } };
      await changed;
      yield { ...base, sequence: 2, payload: { type: "change", change: {
        type: "upsert", generation, resourceVersion: "2", object: scaler("rollout", "ReplicaSet", "old"),
      } } };
      return;
    }
    yield { ...base, payload: { type: "change", change: {
      type: "snapshot", generation, resourceVersion: "1", objects: inventory[resource] ?? [],
    } } };
    yield { ...base, sequence: 2, payload: { type: "end" } };
  });
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await screen.findByText("a");
  return { user, retarget };
}

test.each(["HorizontalPodAutoscaler", "VerticalPodAutoscaler"] as const)(
  "%s shows live usage separately from configuration, scoped by target and namespace",
  async kind => {
    const { user, retarget } = await workloadUsageFixture(kind);
    await user.click(screen.getByRole("button", { name: kind + "s" }));
    const row = (name: string) => screen.getByText(name).closest("tr")!;
    await screen.findByText("rollout");
    const cpu = await within(row("rollout")).findByText("60m");
    expect(screen.getAllByRole("columnheader").map(h => h.textContent)).toEqual([
      "Name", "Namespace", ...configurationHeaders[kind]!, "CPU", "Memory", "Age",
    ]);
    expect(cpu.querySelector(".allocation-track > span")).toHaveStyle({ width: "2%" });
    expect(cpu.querySelector(".allocation-request")).toHaveStyle({ left: "25%" });
    expect(cpu.querySelector(".allocation-limit")).toHaveStyle({ left: "100%" });
    expect(row("rollout")).toHaveTextContent("60m384 Mi");
    expect(row("second")).toHaveTextContent("60m384 Mi");
    expect(row("revision")).toHaveTextContent("50m256 Mi");
    expect(row("database")).toHaveTextContent("—256 Mi");
    expect(row("custom")).toHaveTextContent("——");
    expect(row("unresolved")).toHaveTextContent("——");
    expect(row("label-target")).toHaveTextContent("190m128 Mi");
    expect(row("batch")).toHaveTextContent("330m384 Mi");
    expect(row("pool")).toHaveTextContent("200m128 Mi");
    if (kind === "VerticalPodAutoscaler") expect(row("rollout")).toHaveTextContent("api 100m");
    await user.click(screen.getByRole("button", { name: "CPU" }));
    expect(screen.getAllByRole("row")[1]).toBe(row("revision"));
    await user.click(screen.getByRole("button", { name: "Memory" }));
    retarget();
    await waitFor(() => expect(row("rollout")).toHaveTextContent("10m128 Mi"));
    expect(screen.getAllByRole("row").slice(1, 4)).toEqual(expect.arrayContaining([row("label-target"), row("pool"), row("rollout")]));
    expect(row("second")).toHaveTextContent("60m384 Mi");
  },
);

test("workload tables sum running pods by controller UID, across rollout revisions and concurrent CronJob runs", async () => {
  const { user } = await workloadUsageFixture();
  for (const [kind, name, cpu, memory] of [
    ["Deployment", "web", "60m", "384 Mi"],
    ["StatefulSet", "db", "—", "256 Mi"],
    ["DaemonSet", "agent", "40m", "128 Mi"],
    ["Job", "run-1", "210m", "256 Mi"],
    ["CronJob", "nightly", "330m", "384 Mi"],
    ["ReplicaSet", "new", "50m", "256 Mi"],
  ]) {
    await user.click(screen.getByRole("button", { name: kind + "s" }));
    const row = (await screen.findByText(name)).closest("tr")!;
    const cells = within(row);
    expect(await cells.findByText(memory)).toBeVisible();
    const index = screen.getAllByRole("columnheader").findIndex(h => h.textContent === "CPU");
    expect(row.cells[index].textContent).toBe(cpu);
    expect(row.querySelector(".allocation-track")).toBeTruthy();
    if (kind === "CronJob") {
      const idle = screen.getByText("idle").closest("tr")!;
      expect(idle.cells[index].textContent).toBe("—");
      expect(idle.cells[index + 1].textContent).toBe("—");
    }
    if (kind === "Deployment" || kind === "Job" || kind === "CronJob") {
      expect(row.querySelector(".allocation-request")).toBeTruthy();
      expect(row.querySelector(".allocation-limit")).toBeTruthy();
    }
  }
  const sort = screen.getByRole("button", { name: "CPU" });
  await user.click(sort);
  expect(screen.getAllByRole("row")[1]).toHaveTextContent("old");
  await user.click(sort);
  expect(screen.getAllByRole("row")[1]).toHaveTextContent("new");
});
