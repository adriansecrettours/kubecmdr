import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Host, ObjectRef } from "./host";
import { ShellProvider, useOpenShell } from "./ShellDock";
import { startShell } from "./shellSession";

vi.mock("./shellSession", () => ({ startShell: vi.fn() }));
vi.mock("./ShellTerminal", () => ({
  ShellTerminal: ({ visible }: { visible: boolean }) => (
    <textarea
      aria-label="Shell terminal"
      hidden={!visible}
      autoFocus={visible}
    />
  ),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const object: ObjectRef = {
  view: { connection: "old", generation: 1, resource: "p", namespace: null },
  namespace: "default",
  name: "api",
  uid: "uid",
};

function Launcher() {
  const launcher = useOpenShell();
  return (
    launcher && (
      <button
        aria-disabled={launcher.limitReached}
        onClick={() => launcher.open(object, "proxy")}
      >
        Launch proxy
      </button>
    )
  );
}

const host: Host = { call: vi.fn(), subscribe: vi.fn(), evaluate: vi.fn() };
function session() {
  const controller = new AbortController();
  const value = {
    controller,
    signal: controller.signal,
    events: { async *[Symbol.asyncIterator]() {} },
    input: vi.fn(),
    resize: vi.fn(),
    close: vi.fn(),
  };
  vi.mocked(startShell).mockReturnValueOnce(value);
  return value;
}

test("dock_keyboard", () => {
  const first = session();
  const second = session();
  render(
    <ShellProvider host={host} cluster="Context">
      <Launcher />
    </ShellProvider>,
  );
  const launch = screen.getByRole("button", { name: "Launch proxy" });
  fireEvent.click(launch);
  expect(startShell).toHaveBeenCalledWith(host, object, "proxy");
  expect(screen.getByRole("textbox", { name: "Shell terminal" })).toHaveFocus();
  fireEvent.click(launch);
  expect(screen.getByRole("tab", { name: /proxy.*2/ })).toBeVisible();
  expect(screen.getAllByRole("textbox", { hidden: true })).toHaveLength(2);
  const panel = within(screen.getByRole("tabpanel"));
  expect(panel.getByText("Context")).toBeVisible();
  expect(panel.getByText("default")).toBeVisible();
  expect(panel.getByText(/bash -i/)).toBeVisible();

  const separator = screen.getByRole("separator", {
    name: "Resize Pod shells",
  });
  const initialHeight = Number(separator.getAttribute("aria-valuenow"));
  fireEvent.keyDown(separator, { key: "ArrowUp" });
  const heightAfterArrowUp = Number(separator.getAttribute("aria-valuenow"));
  expect(heightAfterArrowUp).toBeGreaterThan(initialHeight);
  fireEvent.click(screen.getByRole("button", { name: "Maximize Pod shells" }));
  expect(screen.queryByRole("separator")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Restore Pod shells size" }),
  );
  expect(screen.getByRole("separator")).toHaveAttribute(
    "aria-valuenow",
    String(heightAfterArrowUp),
  );

  const duplicate = screen.getByRole("tab", { name: /proxy.*2/ });
  duplicate.focus();
  fireEvent.keyDown(duplicate, { key: "ArrowLeft" });
  const original = screen.getByRole("tab", { name: "api / proxy" });
  expect(original).toHaveFocus();
  fireEvent.click(original);
  expect(original).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(original, { key: "Delete" });
  expect(first.close).toHaveBeenCalledTimes(1);
  expect(duplicate).toHaveAttribute("aria-selected", "true");
  fireEvent.click(
    screen.getByRole("button", { name: /close api \/ proxy.*2/i }),
  );
  expect(second.close).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("tablist", { name: "Pod shells" })).toBeNull();
});

test("ends all sessions on owner loss", () => {
  const owner = new AbortController();
  const localHost: Host = {
    ...host,
    session: { signal: owner.signal, mode: "localWeb" },
  };
  const first = session();
  const second = session();
  const { unmount } = render(
    <ShellProvider host={localHost} cluster="Context">
      <Launcher />
    </ShellProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Launch proxy" }));
  fireEvent.click(screen.getByRole("button", { name: "Launch proxy" }));
  act(() => owner.abort());
  expect(screen.queryByRole("tablist", { name: "Pod shells" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Launch proxy" })).toBeNull();
  unmount();
  expect(first.close).toHaveBeenCalledTimes(1);
  expect(second.close).toHaveBeenCalledTimes(1);
});

test("keeps the compact workspace minimum at the separator maximum", () => {
  session();
  render(
    <ShellProvider host={host} cluster="Context">
      <div className="workspace">
        <Launcher />
      </div>
    </ShellProvider>,
  );
  const launch = screen.getByRole("button", { name: "Launch proxy" });
  const explorer = launch.closest<HTMLElement>(".shell-explorer")!;
  explorer.style.setProperty("--workspace-min-height", "550px");
  vi.spyOn(explorer, "clientHeight", "get").mockReturnValue(720);
  fireEvent.click(launch);

  const separator = screen.getByRole("separator", {
    name: "Resize Pod shells",
  });
  fireEvent.keyDown(separator, { key: "End" });
  expect(separator).toHaveAttribute("aria-valuemax", "170");
  expect(separator).toHaveAttribute("aria-valuenow", "170");
  expect(screen.getByRole("region", { name: "Pod shell dock" })).toHaveStyle({
    height: "170px",
  });
});

test("local browser counts connecting shells and frees slots on termination and close", () => {
  const local: Host = {
    ...host,
    session: { mode: "localWeb", signal: new AbortController().signal },
  };
  const first = session();
  session();
  session();
  session();
  render(
    <ShellProvider host={local} cluster="Context">
      <Launcher />
    </ShellProvider>,
  );
  const launch = screen.getByRole("button", { name: "Launch proxy" });
  fireEvent.click(launch);
  fireEvent.click(launch);
  expect(launch).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(launch);
  expect(startShell).toHaveBeenCalledTimes(2);
  act(() => first.controller.abort());
  expect(launch).toHaveAttribute("aria-disabled", "false");
  fireEvent.click(launch);
  expect(screen.getAllByRole("tab")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: /Close .*proxy.*3/ }));
  fireEvent.click(launch);
  expect(startShell).toHaveBeenCalledTimes(4);
});

test("desktop permits more than two active shells", () => {
  render(
    <ShellProvider host={host} cluster="Context">
      <Launcher />
    </ShellProvider>,
  );
  for (let i = 0; i < 3; i++) {
    session();
    fireEvent.click(screen.getByRole("button", { name: "Launch proxy" }));
  }
  expect(startShell).toHaveBeenCalledTimes(3);
});
