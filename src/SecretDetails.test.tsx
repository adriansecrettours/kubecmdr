import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PanelSizes } from "./ResizeHandle";
import { SecretDetails } from "./SecretDetails";
import { fixtureHost } from "./fixtureHost.test-support";
import type { Reply } from "./host";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const view = { connection: "c", generation: 1, namespace: null, resource: "s" };
const object = { uid: "u", namespace: "ns", name: "payment" };
const reply = { type: "secretValue", encoding: "utf8", value: "line one\n" } as const;

function setup() {
  const host = fixtureHost();
  host.call.mockResolvedValue(reply);
  const close = vi.fn();
  const logout = new AbortController();
  const session = { signal: logout.signal, mode: "hosted" as const };
  const panel = (resourceVersion = "1", uid = object.uid, current = view) => (
    <PanelSizes>
      <input type="search" aria-label="Search by name" />
      <SecretDetails host={{ ...host, session }} view={current} close={close} row={{
        ...object, uid, status: "", ready: null, restarts: null, createdAt: null, ageSeconds: null,
        configuration: {
          cells: [{ label: "Type", value: "Opaque" }],
          secret: { resourceVersion, keys: ["username", "password"] },
        },
      }} />
    </PanelSizes>
  );
  return { ...render(panel()), host, close, logout, panel };
}
const click = async (label: string, index = 0) => {
  await act(async () => { fireEvent.click(screen.getAllByText(label)[index]); });
};

test("reveals only on request, copies exact text, hides manually and expires after 30 seconds", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const { host, close } = setup();
  expect(screen.getAllByText("••••••")).toHaveLength(2);
  expect(screen.queryByText("YAML")).toBeNull();
  expect(screen.queryByText("Events")).toBeNull();
  expect(host.call).not.toHaveBeenCalled();
  await click("Reveal");
  expect(host.call).toHaveBeenCalledWith({
    type: "revealSecret", object: { ...object, view }, resourceVersion: "1", key: "username",
  });
  expect(screen.getByText("line one").textContent).toBe(reply.value);
  expect(writeText).not.toHaveBeenCalled();
  await click("Copy");
  expect(writeText).toHaveBeenCalledWith(reply.value);
  await click("Hide");
  expect(screen.queryByText("line one")).toBeNull();
  await click("Reveal");
  act(() => vi.advanceTimersByTime(30_000));
  expect(screen.queryByText("line one")).toBeNull();
  expect(writeText).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(screen.getByLabelText("Close details"), { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
});

test("replaces text with labeled binary and never displays exception details", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(Error("sentinel")) } });
  const { host } = setup();
  await click("Reveal");
  host.call.mockResolvedValueOnce({ type: "secretValue", encoding: "base64", value: "/w==" });
  await click("Reveal");
  expect(screen.queryByText("line one")).toBeNull();
  expect(screen.getByText(/base64/i)).toBeVisible();
  expect(screen.getByText("/w==")).toBeVisible();
  await click("Copy");
  expect(screen.getByRole("alert")).toHaveTextContent(/copy/i);
  host.call.mockRejectedValueOnce(Error("sentinel"));
  await click("Reveal");
  expect(screen.getByRole("alert")).toHaveTextContent(/reveal/i);
  expect(document.body).not.toHaveTextContent("sentinel");
  expect(screen.queryByText("/w==")).toBeNull();
});

test.each(["blur", "hidden", "close", "logout", "version", "replacement", "generation", "connection", "timeout"])(
  "invalidates a pending reveal on %s", async reason => {
    const { host, panel, rerender, logout } = setup();
    let resolve!: (value: Reply) => void;
    host.call.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    await click("Reveal");
    act(() => {
      switch (reason) {
        case "blur": fireEvent(window, new Event("blur")); break;
        case "hidden":
          vi.spyOn(document, "hidden", "get").mockReturnValue(true);
          fireEvent(document, new Event("visibilitychange"));
          break;
        case "close": fireEvent.click(screen.getByLabelText("Close details")); break;
        case "logout": logout.abort(); break;
        case "version": rerender(panel("2")); break;
        case "replacement": rerender(panel("1", "other")); break;
        case "generation": rerender(panel("1", "u", { ...view, generation: 2 })); break;
        case "connection": rerender(panel("1", "u", { ...view, connection: "new" })); break;
        case "timeout": vi.advanceTimersByTime(30_000); break;
      }
    });
    await act(async () => { resolve(reply); });
    expect(screen.queryByText("line one")).toBeNull();
  },
);

test("keeps the namespaced identity visible in the compact panel", () => {
  vi.stubGlobal("innerWidth", 375);
  setup();
  const identity = screen.getByText("ns/payment");
  expect(identity).toBeVisible();
  expect(identity.closest(".tabs strong")).toBeNull();
});

test("a live version update remasks without taking focus back from search", async () => {
  const { panel, rerender } = setup();
  expect(screen.getByLabelText("Close details")).toHaveFocus();
  await click("Reveal");
  const search = screen.getByRole("searchbox");
  search.focus();
  rerender(panel("2"));
  expect(screen.queryByText("line one")).toBeNull();
  expect(search).toHaveFocus();
});

test("rotation keeps keyboard focus in details so Escape still closes the panel", async () => {
  const { panel, rerender, close } = setup();
  await click("Reveal");
  screen.getByRole("button", { name: "Copy" }).focus();
  rerender(panel("2"));
  expect(screen.queryByText("line one")).toBeNull();
  expect(screen.getByLabelText("Close details")).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
});
