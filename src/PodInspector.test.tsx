import "@testing-library/jest-dom/vitest";
import { afterEach, test, expect, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  act,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Details } from "./Details";
import { PanelSizes } from "./ResizeHandle";
import { fixtureHost } from "./fixtureHost.test-support";
import type { Reply, Resource } from "./host";
afterEach(cleanup);
const view = {
  connection: "c",
  generation: 1,
  namespace: "prod",
  resource: "pods",
};
const row = {
  name: "checkout",
  namespace: "prod",
  uid: "a",
  createdAt: null,
  ageSeconds: null,
  ready: "1/2",
  status: "Pending",
  restarts: 0,
};
const kind = {
  id: "pods",
  plural: "pods",
  group: "",
  version: "v1",
  kind: "Pod",
  namespaced: true,
  watchable: true,
  section: "generic",
};
function setup() {
  const host = fixtureHost(),
    close = vi.fn();
  return {
    host,
    close,
    ui: (uid = "a", status = "Pending", resource = kind) => (
      <PanelSizes>
        <Details
          {...{
            host,
            close,
            view,
            kind: resource,
            row: { ...row, uid, status },
            gke: false,
          }}
        />
      </PanelSizes>
    ),
  };
}
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const snapshot = (object: Resource): Reply => ({
  type: "details",
  object,
  yaml: "sample",
});
test("resets on replacement", async () => {
  const { host, ui } = setup();
  const { rerender } = render(ui());
  await screen.findByText(/Snapshot/i);
  let release!: (r: Reply) => void;
  host.call.mockImplementationOnce(() => new Promise((r) => (release = r)));
  click("Refresh Pod");
  click("YAML");
  rerender(ui("new", "Running"));
  await screen.findByText("Running");
  await act(async () =>
    release(snapshot({ metadata: { annotations: { owner: "old-owner" } } })),
  );
  expect(button("Overview")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByText("old-owner")).toBeNull();
});
test("preserves split and selection", async () => {
  const { host, ui, close } = setup();
  const { rerender } = render(ui());
  await screen.findByText(/Snapshot/i);
  const panel = screen.getByRole("complementary");
  const height = panel.style.height;
  click("Expand");
  click("YAML");
  host.call.mockRejectedValueOnce(new Error("offline"));
  click("Refresh Pod");
  expect(await screen.findByRole("alert")).toHaveTextContent(/stale/i);
  click("Retry");
  await screen.findByText("<img src=x>");
  click("Restore");
  expect(panel.style.height).toBe(height);
  expect(button("YAML")).toHaveAttribute("aria-pressed", "true");
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(close).toHaveBeenCalled();
  rerender(
    ui("b", "Ready", { ...kind, plural: "jobs", kind: "Job", group: "batch" }),
  );
  expect(screen.queryByText("Networking")).toBeNull();
});
test("distinguishes last exit and links each failing container", async () => {
  const { host, ui } = setup();
  host.call.mockResolvedValueOnce(
    snapshot({
      spec: { containers: [{ name: "api" }, { name: "proxy" }] },
      status: {
        containerStatuses: [
          {
            name: "api",
            state: { waiting: { reason: "CrashLoopBackOff" } },
            lastState: { terminated: { reason: "OOMKilled", exitCode: 137 } },
          },
          { name: "proxy", state: { running: {} }, ready: false },
        ],
      },
    }),
  );
  render(ui());
  expect(await screen.findByText(/OOMKilled/)).toHaveTextContent("137");
  expect(button("Inspect api")).toBeVisible();
  click("Inspect proxy");
  expect(button("Containers")).toHaveAttribute("aria-pressed", "true");
});
test("links unscheduled pods to Events", async () => {
  const { host, ui } = setup();
  host.call.mockResolvedValueOnce(
    snapshot({
      status: {
        conditions: [
          { type: "PodScheduled", status: "False", reason: "Unschedulable" },
        ],
      },
    }),
  );
  render(ui());
  fireEvent.click(await screen.findByText("View events"));
  expect(button("Events")).toHaveAttribute("aria-pressed", "true");
});
test("remembers wrapping across pods without interrupting Follow", async () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  try {
    const { host, ui } = setup();
    const { rerender } = render(ui());
    await screen.findByText(/Snapshot/);
    click("Logs");
    await screen.findByText("old log");
    expect(button("Wrap lines")).toHaveAttribute("aria-pressed", "true");
    click("Follow");
    const output = await screen.findByText("old log");
    const signal = host.signals.at(-1);
    const user = userEvent.setup();
    button("Stop").focus();
    await user.tab();
    expect(button("Wrap lines")).toHaveFocus();
    await user.keyboard(" ");
    expect(output.closest(".log")).toHaveAttribute("data-wrap", "false");
    expect(host.signals.at(-1)).toBe(signal);
    expect(signal?.aborted).toBe(false);
    await act(async () => host.release());
    expect(output).toHaveTextContent("old loglate");

    rerender(ui("b"));
    await screen.findByText(/Snapshot/);
    click("Logs");
    expect(button("Wrap lines")).toHaveAttribute("aria-pressed", "false");
    click("Previous instance");
    const pane = (await screen.findByText("previous log")).closest(".log");
    expect(pane).toHaveAttribute("data-wrap", "false");
    click("Wrap lines");
    expect(pane).toHaveAttribute("data-wrap", "true");
    expect(values.get("kubecraft.logs.wrap")).toBe("true");
  } finally {
    vi.unstubAllGlobals();
  }
});
test("allows wrapping changes when storage is blocked", async () => {
  const blocked = () => {
    throw new Error("storage blocked");
  };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
  try {
    render(setup().ui());
    await screen.findByText(/Snapshot/);
    click("Logs");
    await screen.findByText("old log");
    click("Wrap lines");
    expect(button("Wrap lines")).toHaveAttribute("aria-pressed", "false");
  } finally {
    vi.unstubAllGlobals();
  }
});
test("switching to Previous aborts follow and ignores late output", async () => {
  const { host, ui } = setup();
  render(ui());
  await screen.findByText(/Snapshot/);
  expect(host.subscribe).not.toHaveBeenCalled();
  click("Logs");
  await screen.findByText("old log");
  click("Follow");
  const signal = host.signals.at(-1);
  click("Previous instance");
  expect(signal?.aborted).toBe(true);
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({
    container: "first",
    previous: true,
    follow: false,
  });
  expect(button("Follow")).toBeDisabled();
  await act(async () => host.release());
  expect(screen.queryByText(/late/)).toBeNull();
  expect(await screen.findByText("previous log")).toBeVisible();
});
test("links previous logs without falling back when unavailable", async () => {
  const { host, ui } = setup();
  host.subscribe.mockImplementationOnce(async function* () {
    throw new Error("No previous instance");
  });
  render(ui());
  await screen.findByText(/Snapshot/);
  click("Containers");
  fireEvent.click(screen.getByLabelText("Previous logs for first"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "No previous instance",
  );
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "missing" },
  });
  click("Filter");
  expect(screen.getByRole("alert")).toBeVisible();
  expect(host.subscribe).toHaveBeenCalledTimes(1);
  expect(host.subscribe.mock.calls[0][0]).toMatchObject({
    previous: true,
    container: "first",
  });
});
test("filters and orders events", async () => {
  const { host, ui } = setup();
  render(ui());
  await screen.findByText(/Snapshot/);
  const regarding = { uid: "a" };
  host.call.mockResolvedValueOnce({
    type: "events",
    events: [
      { regarding, reason: "Unknown" },
      { regarding, reason: "Older", eventTime: "2026-01-01T10:00:00Z" },
      {
        involvedObject: regarding,
        reason: "New",
        series: { lastObservedTime: "2026-01-01T11:00:00Z", count: 3 },
      },
      { regarding: { uid: "b" }, reason: "Unrelated" },
    ],
  });
  click("Events");
  await screen.findByText("Older");
  expect(
    [...document.querySelectorAll(".event strong")].map((s) => s.textContent),
  ).toEqual(["New", "Older", "Unknown"]);
  expect(screen.getByText(/×3/)).toBeVisible();
});
test("opens first container after initial details retry", async () => {
  const { host, ui } = setup();
  host.call.mockRejectedValueOnce(new Error("offline"));
  render(ui());
  await screen.findByText("Retry");
  click("Retry");
  await screen.findByText(/Snapshot/);
  click("Containers");
  expect(screen.getByLabelText("Previous logs for first")).toBeVisible();
});
test("a successful refresh resets all exposed environment values", async () => {
  const { host, ui } = setup();
  host.call.mockResolvedValue(
    snapshot({
      spec: {
        containers: [
          { name: "api", env: [{ name: "MODE", value: "sensitive" }] },
        ],
      },
    }),
  );
  render(ui());
  await screen.findByText(/Snapshot/);
  click("Containers");
  click("Reveal MODE");
  expect(screen.getByText("sensitive")).toBeVisible();
  await act(async () => click("Refresh Pod"));
  expect(screen.queryByText("sensitive")).toBeNull();
});
test("keeps keyboard focus for log links, mode switches and Escape", async () => {
  const { host, ui, close } = setup();
  render(ui());
  await screen.findByText(/Snapshot/);
  click("Containers");
  const previous = screen.getByLabelText("Previous logs for first");
  previous.focus();
  fireEvent.click(previous);
  expect(button("Logs")).toHaveFocus();
  button("Current").focus();
  click("Current");
  expect(button("Current")).toHaveFocus();
  const select = screen.getByLabelText("Container");
  select.focus();
  fireEvent.change(select, { target: { value: "second" } });
  expect(select).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(close).toHaveBeenCalled();
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({
    container: "second",
  });
});
test("direct Logs navigation never replays an old Previous link", async () => {
  const { ui } = setup();
  render(ui());
  await screen.findByText(/Snapshot/);
  click("Containers");
  fireEvent.click(screen.getByLabelText("Previous logs for first"));
  click("Current");
  click("Overview");
  click("Logs");
  expect(button("Current")).toHaveAttribute("aria-pressed", "true");
});

test("keeps Files opt-in alongside the diagnostic tabs", async () => {
  const { host, ui } = setup();
  render(ui());
  await screen.findByText(/Snapshot/);
  expect(host.call.mock.calls.map(([cmd]) => cmd.type)).toEqual(["details"]);
  click("Files");
  expect(await screen.findByText("Enable Files")).toBeVisible();
  expect(host.call.mock.calls.at(-1)?.[0]).toMatchObject({
    type: "fileAccess",
    connection: "c",
    enable: false,
  });
  expect(host.subscribe).not.toHaveBeenCalled();
  click("YAML");
  expect(button("Copy YAML")).toBeVisible();
});
test("Escape clears before closing", async () => {
  const { ui, close } = setup();
  render(ui());
  await screen.findByText(/Snapshot/i);
  click("YAML");
  fireEvent.keyDown(button("YAML"), { key: "f", metaKey: true });
  const field = screen.getByRole("searchbox");
  expect(field).toHaveFocus();
  fireEvent.change(field, { target: { value: "sample" } });
  fireEvent.keyDown(field, { key: "Escape" });
  expect(field).toHaveValue("");
  expect(close).not.toHaveBeenCalled();
});
import { renderHook } from "@testing-library/react";
import { useLogSearch } from "./PodLogs";
test("selected duplicate survives eviction and then advances", () => {
  const { result } = renderHook(useLogSearch);
  act(() => result.current.append("x\n".repeat(2000)));
  act(() => result.current.search.setQuery("x"));
  act(() => result.current.search.move(1));
  act(() => result.current.append("x\n"));
  expect(result.current.search.active?.start).toBe(0);
  act(() => result.current.append("x\n"));
  expect(result.current.search.active?.start).toBe(0);
  act(() => result.current.append("b\n".repeat(2000)));
  expect(result.current.search.active).toBeNull();
});
test("partial line completes once", () => {
  const { result } = renderHook(useLogSearch);
  act(() => result.current.search.setQuery("error"));
  act(() => result.current.append("err"));
  expect(result.current.search.hits).toHaveLength(0);
  act(() => result.current.append("or\n"));
  expect(result.current.search.hits).toHaveLength(1);
});
test("filtering does not reconnect", async () => {
  const { host, ui } = setup();
  render(ui());
  await screen.findByText(/Snapshot/i);
  click("Logs");
  await screen.findByText("old log");
  const calls = host.subscribe.mock.calls.length;
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "missing" },
  });
  click("Filter");
  expect(screen.queryByText("old log")).toBeNull();
  expect(screen.getByText("No matches")).toBeVisible();
  click("Clear search");
  expect(screen.getByText("old log")).toBeVisible();
  expect(host.subscribe).toHaveBeenCalledTimes(calls);
});
test("fast initial stream opens at the latest output", async () => {
  const original = Object.getOwnPropertyDescriptor(
    HTMLPreElement.prototype,
    "scrollHeight",
  );
  Object.defineProperty(HTMLPreElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      return this.textContent === "previous log" ? 5000 : 20;
    },
  });
  try {
    render(setup().ui());
    await screen.findByText(/Snapshot/);
    click("Logs");
    click("Previous instance");
    expect((await screen.findByText("previous log")).scrollTop).toBe(5000);
  } finally {
    if (original)
      Object.defineProperty(HTMLPreElement.prototype, "scrollHeight", original);
    else Reflect.deleteProperty(HTMLPreElement.prototype, "scrollHeight");
  }
});
