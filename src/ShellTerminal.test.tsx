import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Terminal, ITerminalOptions } from "@xterm/xterm";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ShellTerminal } from "./ShellTerminal";
import type { ShellEvent, ShellSession } from "./shellSession";

const { terminalCreated, fit } = vi.hoisted(() => ({
  terminalCreated:
    vi.fn<(terminal: Terminal, options: ITerminalOptions) => void>(),
  fit: vi.fn(),
}));

vi.mock("@xterm/xterm", async (importOriginal) => {
  const canvas = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(null);
  const xterm = await importOriginal<typeof import("@xterm/xterm")>();
  canvas.mockRestore();
  return {
    ...xterm,
    Terminal: class extends xterm.Terminal {
      constructor(options: ITerminalOptions) {
        super(options);
        terminalCreated(this, options);
      }
    },
  };
});

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    terminal?: Terminal;

    activate(terminal: Terminal) {
      this.terminal = terminal;
    }

    proposeDimensions() {
      return { cols: 112, rows: 33 };
    }

    fit() {
      fit();
      this.terminal?.resize(112, 33);
    }

    dispose() {}
  },
}));

function makeSession(): ShellSession & {
  emit(event: ShellEvent): void;
  subscribe: ReturnType<typeof vi.fn>;
} {
  const pending: IteratorResult<ShellEvent>[] = [];
  let receive: ((event: IteratorResult<ShellEvent>) => void) | undefined;
  const subscribe = vi.fn(() => ({
    next() {
      const queued = pending.shift();
      return queued
        ? Promise.resolve(queued)
        : new Promise<IteratorResult<ShellEvent>>((resolve) => {
            receive = resolve;
          });
    },
  }));
  function deliver(event: IteratorResult<ShellEvent>) {
    if (!receive) {
      pending.push(event);
      return;
    }
    const resolve = receive;
    receive = undefined;
    resolve(event);
  }

  return {
    signal: new AbortController().signal,
    events: { [Symbol.asyncIterator]: subscribe },
    emit: (value) => deliver({ value, done: false }),
    subscribe,
    input: vi.fn(),
    resize: vi.fn(),
    close: vi.fn(() => deliver({ value: undefined, done: true })),
  };
}

let width = 640;
let notifyResize: ResizeObserverCallback;
let styles: HTMLStyleElement;

beforeEach(() => {
  width = 640;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        notifyResize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => width,
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(320);
  vi.stubGlobal("matchMedia", () => ({
    addListener() {},
    removeListener() {},
  }));
  styles = document.createElement("style");
  styles.textContent =
    ":root { --terminal-font-size: 11px; --terminal-font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }";
  document.head.append(styles);
});

afterEach(async () => {
  cleanup();
  await Promise.resolve();
  styles.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const encode = (value: string) => new TextEncoder().encode(value);

it("terminal_split_bytes", async () => {
  const session = makeSession();
  render(<ShellTerminal session={session} visible />);
  const [[terminal, options]] = terminalCreated.mock.calls;
  expect(screen.getByRole("status").textContent).toBe(
    "Connecting to the container…",
  );
  session.emit({ type: "ready" });
  session.emit({ type: "output", data: encode("\x1b[3") });
  session.emit({
    type: "output",
    data: Uint8Array.of(...encode("1mcaf"), 0xc3),
  });
  session.emit({
    type: "output",
    data: Uint8Array.of(0xa9, ...encode("\x1b[0m")),
  });
  session.emit({ type: "exit", code: 0 });

  await screen.findByText("Shell exited with code 0.");
  const line = terminal.buffer.active.getLine(0)!;
  expect(line.translateToString(true)).toBe("café");
  expect(line.getCell(0)?.getFgColor()).toBe(1);
  expect(options.fontSize).toBe(11);
});

it("terminal_restored", async () => {
  width = 0;
  const session = makeSession();
  const view = (visible: boolean) => (
    <StrictMode>
      <ShellTerminal session={session} visible={visible} />
    </StrictMode>
  );
  const { rerender, unmount } = render(view(false));
  const [[terminal]] = terminalCreated.mock.calls;
  const { resize } = session;
  const dispose = vi.spyOn(terminal, "dispose");
  session.emit({ type: "ready" });
  session.emit({ type: "output", data: encode("prior line\r\n") });

  await waitFor(() => {
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe(
      "prior line",
    );
  });
  fireEvent.keyDown(terminal.textarea!, {
    key: "Tab",
    code: "Tab",
    keyCode: 9,
  });
  expect(session.input).not.toHaveBeenCalled();
  session.emit({ type: "output", data: encode("\x1b[6n") });
  await waitFor(() =>
    expect(session.input).toHaveBeenCalledWith(encode("\x1b[2;1R")),
  );
  const resizeObserver = {} as ResizeObserver;
  act(() => notifyResize([], resizeObserver));
  expect(fit).not.toHaveBeenCalled();
  expect(resize).not.toHaveBeenCalled();
  rerender(view(true));
  expect(document.activeElement).toBe(terminal.textarea);
  expect(fit).not.toHaveBeenCalled();

  width = 800;
  act(() => notifyResize([], resizeObserver));
  expect(resize).not.toHaveBeenCalledWith(0, 0);
  expect(resize).toHaveBeenLastCalledWith(112, 33);
  const bufferAfterRestore = terminal.buffer.active
    .getLine(0)
    ?.translateToString(true);
  expect(bufferAfterRestore).toContain("prior line");
  expect(session.subscribe).toHaveBeenCalledTimes(1);
  expect(terminalCreated).toHaveBeenCalledTimes(1);
  expect(dispose).not.toHaveBeenCalled();

  unmount();
  await waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
});

it("terminal_input", async () => {
  vi.spyOn(Navigator.prototype, "platform", "get").mockReturnValue("Win32");
  const session = makeSession();
  render(<ShellTerminal session={session} visible />);
  const [[terminal]] = terminalCreated.mock.calls;
  const input = vi.mocked(session.input);
  const textarea = terminal.textarea!;
  const pressTab = (shiftKey = false) =>
    fireEvent.keyDown(textarea, {
      key: "Tab",
      code: "Tab",
      keyCode: 9,
      shiftKey,
    });
  const shortcut = vi.fn();
  document.addEventListener("keydown", shortcut);
  try {
    expect(pressTab()).toBe(true);
    expect(pressTab(true)).toBe(true);
    expect(input).not.toHaveBeenCalled();

    session.emit({ type: "ready" });
    await waitFor(() => expect(terminal.options.disableStdin).toBe(false));
    textarea.focus();
    expect(pressTab(true)).toBe(true);
    expect(input).not.toHaveBeenCalled();
    expect(pressTab()).toBe(false);
    expect(Array.from(input.mock.calls[0][0])).toEqual([9]);
    input.mockClear();

    fireEvent.keyDown(textarea, {
      key: "c",
      code: "KeyC",
      keyCode: 67,
      ctrlKey: true,
    });
    const bytes = Array.from(input.mock.calls[0][0]);
    expect(bytes).toEqual([3]);
    expect(shortcut).not.toHaveBeenCalled();
    const pasteShortcut = fireEvent.keyDown(textarea, {
      key: "v",
      code: "KeyV",
      keyCode: 86,
      ctrlKey: true,
    });
    expect(pasteShortcut).toBe(true);
    fireEvent.paste(textarea, { clipboardData: { getData: () => "café" } });
    expect(input).toHaveBeenLastCalledWith(encode("café"));

    session.emit({ type: "output", data: encode("hello") });
    await waitFor(() => {
      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe(
        "hello",
      );
    });
    terminal.select(0, 0, 5);
    input.mockClear();
    const copyShortcut = fireEvent.keyDown(textarea, {
      key: "c",
      code: "KeyC",
      keyCode: 67,
      ctrlKey: true,
    });
    expect(copyShortcut).toBe(true);
    expect(input).not.toHaveBeenCalled();

    session.emit({
      type: "error",
      message: "Input was discarded.",
      recoverable: true,
    });
    await screen.findByText("Input was discarded.");
    terminal.paste("again");
    expect(input).toHaveBeenLastCalledWith(encode("again"));
    input.mockClear();
    session.emit({ type: "exit", code: null });
    await screen.findByText("Shell exited.");
    expect(pressTab()).toBe(true);
    expect(pressTab(true)).toBe(true);
    fireEvent.keyDown(textarea, {
      key: "c",
      code: "KeyC",
      keyCode: 67,
      ctrlKey: true,
    });
    terminal.paste("after exit");
    expect(input).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener("keydown", shortcut);
  }
});

it("terminal_styles_follow_the_renderer_under_the_app_stylesheet", async () => {
  const session = makeSession();
  const sibling = makeSession();
  const pair = (first: boolean) => (
    <>
      {first && <ShellTerminal key="first" session={session} visible />}
      <ShellTerminal key="sibling" session={sibling} visible={false} />
    </>
  );
  const { container, rerender } = render(pair(true));
  const [[terminal], [otherTerminal]] = terminalCreated.mock.calls;
  const owner = (entry: Terminal) =>
    [...entry.element!.classList].find((name) =>
      name.startsWith("xterm-dom-renderer-owner-"),
    )!;
  const css = () =>
    [...styles.sheet!.cssRules].map((rule) => rule.cssText).join("\n");

  expect(container.querySelector(".xterm-screen > style")).toBeNull();
  expect(css()).toContain(`.${owner(terminal)} .xterm-rows`);
  expect(css()).toContain(`.${owner(otherTerminal)} .xterm-scrollable-element`);

  session.emit({ type: "output", data: encode("\x1b]10;#112233\x07") });
  await waitFor(() =>
    expect(css().includes("color: rgb(17, 34, 51)")).toBe(true),
  );

  const closedOwner = owner(terminal);
  rerender(pair(false));
  await waitFor(() => expect(css()).not.toContain(closedOwner));
  expect(css()).toContain(`.${owner(otherTerminal)} .xterm-rows`);
});
