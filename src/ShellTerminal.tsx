import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useLayoutEffect, useRef, useState, type JSX } from "react";
import type { ShellSession } from "./shellSession";

type Status = { message: string; error?: true } | null;

interface TerminalView {
  session: ShellSession;
  attached: boolean;
  show(visible: boolean): void;
  dispose(): void;
}

const connecting = { message: "Connecting to the container…" };
const disconnected = {
  message: "Container shell disconnected.",
  error: true,
} as const;

export function ShellTerminal({
  session,
  visible,
}: {
  session: ShellSession;
  visible: boolean;
}): JSX.Element {
  const mount = useRef<HTMLDivElement>(null);
  const view = useRef<TerminalView>(null);
  const [status, setStatus] = useState<Status>(connecting);

  useLayoutEffect(() => {
    const element = mount.current!;
    const current =
      view.current?.session === session
        ? view.current
        : openTerminal(session, element, setStatus);
    view.current = current;
    current.attached = true;

    return () => {
      current.attached = false;
      // React's Strict Mode reattaches synchronously during effect replay.
      queueMicrotask(() => {
        if (current.attached) return;
        current.dispose();
        if (view.current === current) view.current = null;
      });
    };
  }, [session]);

  useLayoutEffect(() => {
    view.current?.show(visible);
  }, [session, visible]);

  return (
    <div className="shell-terminal" hidden={!visible} inert={!visible}>
      {status && (
        <p role={status.error ? "alert" : "status"}>{status.message}</p>
      )}
      <div className="shell-terminal-screen" ref={mount} />
    </div>
  );
}

function openTerminal(
  session: ShellSession,
  element: HTMLDivElement,
  setStatus: (status: Status) => void,
): TerminalView {
  const styles = getComputedStyle(element);
  const terminal = new Terminal({
    fontSize: parseFloat(styles.getPropertyValue("--terminal-font-size")) || 11,
    fontFamily:
      styles.getPropertyValue("--terminal-font-family").trim() ||
      "ui-monospace, SFMono-Regular, Menlo, monospace",
    theme: {
      background: styles.getPropertyValue("--terminal-bg").trim(),
      foreground: styles.getPropertyValue("--terminal-fg").trim(),
      cursor: styles.getPropertyValue("--peach").trim(),
    },
    scrollback: 2000,
    logLevel: "off",
    disableStdin: true,
  });
  const addon = new FitAddon();
  terminal.loadAddon(addon);
  const encode = new TextEncoder();
  const mac = navigator.platform.startsWith("Mac");
  let visible = false;
  let lastSize: { cols: number; rows: number } | undefined;
  let finishWrite: (() => void) | undefined;
  const removeStyles = openTerminalSurface(terminal, element);

  const observer = new ResizeObserver(fit);
  const current: TerminalView = {
    session,
    attached: true,
    show(next) {
      visible = next;
      if (visible) {
        fit();
        terminal.focus();
      } else terminal.blur();
    },
    dispose() {
      observer.disconnect();
      removeStyles();
      terminal.dispose();
      finishWrite?.();
    },
  };

  function fit() {
    if (
      !current.attached ||
      !visible ||
      !element.clientWidth ||
      !element.clientHeight
    )
      return;
    // A terminal created while hidden may not have measured its font yet.
    terminal.resize(terminal.cols, terminal.rows);
    const size = addon.proposeDimensions();
    if (!size || !Number.isFinite(size.cols) || !Number.isFinite(size.rows))
      return;
    addon.fit();
    const { cols, rows } = terminal;
    if (cols === lastSize?.cols && rows === lastSize.rows) return;
    lastSize = { cols, rows };
    session.resize(cols, rows);
  }

  function send(data: Uint8Array) {
    // Hidden terminals must still answer automatic queries such as CSI 6 n.
    if (current.attached && !terminal.options.disableStdin) session.input(data);
  }

  terminal.attachCustomKeyEventHandler((event) => {
    event.stopPropagation();
    if (!visible) return false;
    // Keep a route out of the focused terminal while allowing shell completion.
    if (
      event.key === "Tab" &&
      (event.shiftKey || terminal.options.disableStdin)
    )
      return false;
    const clipboardModifier = mac ? event.metaKey : event.ctrlKey;
    if (clipboardModifier && !event.altKey) {
      const key = event.key.toLowerCase();
      // Leave platform copy and paste to xterm's native clipboard events.
      if (key === "v" || (key === "c" && terminal.hasSelection())) return false;
    }
    return true;
  });
  terminal.parser.registerOscHandler(8, () => true);
  terminal.onData((data) => send(encode.encode(data)));
  terminal.onBinary((data) =>
    send(Uint8Array.from(data, (byte) => byte.charCodeAt(0))),
  );
  observer.observe(element);
  setStatus(connecting);

  async function read() {
    try {
      for await (const event of session.events) {
        if (!current.attached) return;
        switch (event.type) {
          case "output":
            await new Promise<void>((resolve) => {
              finishWrite = resolve;
              terminal.write(event.data, resolve);
            });
            finishWrite = undefined;
            break;
          case "ready":
            terminal.options.disableStdin = false;
            setStatus(null);
            break;
          case "exit":
            terminal.options.disableStdin = true;
            setStatus({
              message:
                event.code === null
                  ? "Shell exited."
                  : `Shell exited with code ${event.code}.`,
            });
            return;
          case "error":
            setStatus({ message: event.message, error: true });
            if (event.recoverable) break;
            terminal.options.disableStdin = true;
            return;
        }
      }
    } catch {
      // The session adapter produces safe errors. Unexpected failures use the
      // same generic status as a stream that ends without an exit frame.
    }
    if (current.attached) {
      terminal.options.disableStdin = true;
      setStatus(disconnected);
    }
  }

  void read();
  return current;
}

function openTerminalSurface(
  terminal: Terminal,
  parent: HTMLDivElement,
): () => void {
  // xterm's DOM renderer and viewport emit dynamic inline styles. Open
  // detached, then install those rules through the app stylesheet's CSSOM
  // so the production style-src policy can stay strict.
  const doc = parent.ownerDocument;
  terminal.open(doc.createElement("div"));
  const root = terminal.element!;
  const styles = Array.from(root.querySelectorAll(".xterm-screen > style"));
  styles.forEach((style) => style.remove());
  parent.append(root);

  const sheet = Array.from(doc.styleSheets).find((candidate) => {
    try {
      return Array.from(candidate.cssRules).some(
        (rule) =>
          rule instanceof CSSStyleRule &&
          rule.style.getPropertyValue("--terminal-font-size"),
      );
    } catch {
      return false;
    }
  });
  const owner = Array.from(root.classList).find((name) =>
    name.startsWith("xterm-dom-renderer-owner-"),
  );
  if (!sheet || !owner) return () => {};

  let rule: CSSRule | undefined;
  let applied = "";

  const removeRule = () => {
    if (!rule) return;
    const index = Array.from(sheet.cssRules).indexOf(rule);
    if (index >= 0) sheet.deleteRule(index);
  };

  const apply = () => {
    // xterm already scopes renderer rules. Scope viewport rules as well.
    const css = styles
      .map((style) => style.textContent)
      .join("\n")
      .replaceAll(
        ".xterm .xterm-scrollable-element",
        `.${owner} .xterm-scrollable-element`,
      );
    if (css === applied) return;
    removeRule();
    const index = sheet.insertRule(
      `@media all { ${css} }`,
      sheet.cssRules.length,
    );
    rule = sheet.cssRules[index];
    applied = css;
  };

  const observer = new MutationObserver(apply);
  styles.forEach((style) => observer.observe(style, { childList: true }));
  apply();
  return () => {
    observer.disconnect();
    removeRule();
  };
}
