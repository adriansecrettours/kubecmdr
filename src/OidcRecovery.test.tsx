import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App } from "./App";
import { oidcFixture } from "./fixtureHost.test-support";
import { OidcRecovery } from "./OidcRecovery";
import type { Reply } from "./host";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const click = async (label: string) => {
  await act(async () => {
    fireEvent.click(screen.getByText(label));
  });
};
const advance = async (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const signIn = "Sign in with browser";
async function open(flow = oidcFixture()) {
  await act(async () => {
    render(<App host={flow.host} />);
  });
  await click("Production");
  return flow;
}
function ready(flow: ReturnType<typeof oidcFixture>) {
  flow.failure = "";
  flow.info.state = "ready";
  return flow;
}

describe("OIDC recovery", () => {
  test("initial failure waits for explicit login and reconnects only the initiating context", async () => {
    const flow = oidcFixture();
    render(<App host={flow.host} />);
    fireEvent.click(await screen.findByText("Kubeconfig"));
    fireEvent.click(await screen.findByText("context"));
    expect(await screen.findByText("Sign-in required for context")).toBeVisible();
    expect(screen.getByText(/issuer.example/)).toBeVisible();
    expect(flow.commands("oidcBegin")).toHaveLength(0);
    vi.useFakeTimers();
    await click(signIn);
    expect(flow.commands("oidcBegin")).toEqual([
      [
        {
          type: "oidcBegin",
          snapshot: "displayed",
          source: "file",
          context: "context",
        },
      ],
    ]);
    ready(flow);
    flow.info.state = "noRefresh";
    flow.progress.mockResolvedValue({ type: "oidcProgress", complete: true });
    await advance(2000);
    expect(screen.getByText("api")).toBeVisible();
    expect(screen.getByText(/sign in again when/i)).toBeVisible();
    expect(flow.commands("connect")).toEqual(
      Array(2).fill([{ type: "connect", selection: flow.selection }]),
    );
    const count = flow.progress.mock.calls.length;
    await advance(4000);
    expect(flow.progress).toHaveBeenCalledTimes(count);
  });

  test("saved switch and provider rejection preserve external replacement", async () => {
    const flow = oidcFixture();
    render(<App host={flow.host} />);
    fireEvent.click(await screen.findByText("old-cluster"));
    await screen.findByText("api");
    fireEvent.click(screen.getByRole("button", { name: /^Cluster / }));
    fireEvent.click(screen.getByText("Production"));
    await screen.findByText(signIn);
    expect(screen.queryByText("api")).toBeNull();
    flow.progress.mockRejectedValue({ code: "oidcLogin", message: "raw detail" });
    vi.useFakeTimers();
    await click(signIn);
    await advance(4000);
    expect(screen.getByRole("alert")).toHaveTextContent(/declined/i);
    expect(screen.queryByText(/raw detail/)).toBeNull();
    expect(flow.progress).toHaveBeenCalledTimes(1);
    ready(flow);
    await click("Reload kubeconfig");
    expect(screen.getByText("api")).toBeVisible();
    expect(flow.commands("oidcBegin")).toHaveLength(1);
  });

  test.each(["login", "unsaved"] as const)(
    "passive %s keeps streams until explicit recovery",
    async (state) => {
      vi.useFakeTimers();
      const flow = await open(ready(oidcFixture()));
      flow.info.state = state;
      await advance(4000);
      expect(screen.getByText("api")).toBeVisible();
      expect(flow.host.signals[0].aborted).toBe(false);
      expect(flow.commands("disconnect")).toHaveLength(0);
      await act(async () => {
        fireEvent.click(screen.getByText(/Disconnect to/));
      });
      expect(flow.host.signals[0].aborted).toBe(true);
      expect(flow.commands("disconnect")).toHaveLength(1);
      expect(screen.getByText(state === "login" ? signIn : "Retry save")).toBeVisible();
    },
  );

  test("revocation overrides an advisory login state", async () => {
    vi.useFakeTimers();
    const flow = await open(ready(oidcFixture()));
    flow.info.state = "login";
    flow.info.revoked = true;
    await advance(2000);
    expect(flow.host.signals[0].aborted).toBe(true);
    expect(screen.getByText(signIn)).toBeVisible();
  });

  test("active revocation clears old data with nonoverlapping, passive status checks", async () => {
    vi.useFakeTimers();
    const flow = await open(ready(oidcFixture()));
    expect(screen.getByText("api")).toBeVisible();
    let release!: () => void;
    flow.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ...flow.info, state: "reconnect" });
        }),
    );
    flow.host.call.mockClear();
    await advance(1999);
    expect(flow.commands("oidcInfo")).toHaveLength(0);
    await advance(5000);
    expect(flow.host.call.mock.calls.map(([cmd]) => cmd.type)).toEqual(["oidcInfo"]);
    await act(async () => release());
    expect(screen.queryByText("api")).toBeNull();
    expect(flow.host.signals[0].aborted).toBe(true);
    expect(screen.getByText("Reload kubeconfig")).toBeVisible();
    await advance(5000);
    expect(flow.commands("oidcBegin")).toHaveLength(0);
    expect(flow.commands("connect")).toHaveLength(0);
  });

  test("temporary failure offers a retry without starting login", async () => {
    const flow = ready(oidcFixture());
    flow.failure = "oidcTemporary";
    await open(flow);
    expect(screen.getByRole("alert")).toHaveTextContent(/temporarily/i);
    ready(flow);
    await click("Retry");
    expect(screen.getByText("api")).toBeVisible();
    expect(flow.commands("oidcBegin")).toHaveLength(0);
  });

  test("pending save warns of loss and retries without another grant", async () => {
    const flow = oidcFixture();
    flow.failure = "oidcUnsaved";
    flow.info.state = "unsaved";
    await open(flow);
    expect(screen.getByRole("alert")).toHaveTextContent(/quit/i);
    flow.host.call.mockRejectedValueOnce({ code: "oidcStorage" });
    await click("Retry save");
    expect(screen.getByText(/Check secure storage and kubeconfig access/)).toBeVisible();
    expect(flow.commands("connect")).toHaveLength(1);
    ready(flow);
    await click("Retry save");
    expect(flow.commands("oidcRetrySave")).toHaveLength(2);
    expect(flow.commands("oidcBegin")).toHaveLength(0);
    expect(screen.getByText("api")).toBeVisible();
  });

  test("cancel ignores late completion after choosing another context", async () => {
    vi.useFakeTimers();
    const flow = await open();
    let complete!: () => void;
    flow.progress.mockImplementation(
      () =>
        new Promise<Reply>((resolve) => {
          complete = () => resolve({ type: "oidcProgress", complete: true });
        }),
    );
    await click(signIn);
    await advance(2000);
    await click("Cancel");
    await click("old-cluster");
    await act(async () => complete());
    await advance(4000);
    expect(flow.commands("oidcCancel")).toHaveLength(1);
    expect(flow.commands("connect")).toHaveLength(2);
    expect(flow.progress).toHaveBeenCalledTimes(1);
  });

  test("unmount cancels an attempt even when begin returns late", async () => {
    const { host, selection, commands } = oidcFixture();
    const reconnect = vi.fn(async () => {});
    const view = render(
      <OidcRecovery host={host} selection={selection} reconnect={reconnect} cancel={vi.fn()} />,
    );
    await screen.findByText(signIn);
    let release!: () => void;
    host.call.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ type: "oidcStarted", attempt: "late" });
        }),
    );
    await click(signIn);
    view.unmount();
    await act(async () => release());
    expect(commands("oidcCancel")).toEqual([[{ type: "oidcCancel", attempt: "late" }]]);
    expect(reconnect).not.toHaveBeenCalled();
  });

  test("ignores an old status read after a context switch", async () => {
    vi.useFakeTimers();
    const flow = await open(ready(oidcFixture()));
    let release!: () => void;
    flow.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ...flow.info, state: "login" });
        }),
    );
    await advance(2000);
    fireEvent.click(screen.getByRole("button", { name: /^Cluster / }));
    await click("old-cluster");
    await act(async () => release());
    await advance(4000);
    expect(screen.getByText("api")).toBeVisible();
    expect(flow.commands("disconnect")).toHaveLength(0);
    expect(flow.read).toHaveBeenCalledTimes(2);
  });

  test("unmount stops active status polling", async () => {
    vi.useFakeTimers();
    const flow = await open(ready(oidcFixture()));
    cleanup();
    await advance(6000);
    expect(flow.read).toHaveBeenCalledTimes(1);
  });

  test("a login with an unsaved grant offers retry even after a failed status read", async () => {
    const flow = await open();
    flow.progress.mockRejectedValue({ code: "oidcUnsaved" });
    flow.read.mockRejectedValue({ code: "oidcStorage" });
    await click(signIn);
    expect(screen.getByText("Retry save")).toBeVisible();
    expect(screen.queryByText(signIn)).toBeNull();
  });

  test("requires reconnect if a previously active OIDC binding disappears", async () => {
    vi.useFakeTimers();
    const flow = await open(ready(oidcFixture()));
    flow.info.state = "none";
    flow.info.issuer = null;
    await advance(2000);
    expect(screen.queryByText("api")).toBeNull();
    expect(screen.queryByText(signIn)).toBeNull();
    expect(screen.getByText("Reconnect to context")).toBeVisible();
  });

  test("changing recovery context cancels an outstanding browser attempt", async () => {
    vi.useFakeTimers();
    const { host, selection, commands, progress } = oidcFixture();
    const reconnect = vi.fn(async () => {});
    const props = { host, selection, reconnect, cancel: vi.fn() };
    const view = await act(async () => render(<OidcRecovery {...props} />));
    await click(signIn);
    await act(async () =>
      view.rerender(<OidcRecovery {...props} selection={{ ...selection, context: "another" }} />),
    );
    await advance(6000);
    expect(commands("oidcCancel")).toEqual([[{ type: "oidcCancel", attempt: "attempt" }]]);
    expect(progress).toHaveBeenCalledTimes(1);
    expect(reconnect).not.toHaveBeenCalled();
    expect(screen.getByText("Sign-in required for another")).toBeVisible();
  });

  test("keeps checking after an initial none until the host reports revocation", async () => {
    vi.useFakeTimers();
    const flow = ready(oidcFixture());
    flow.read.mockResolvedValueOnce({ ...flow.info, state: "none", issuer: null });
    flow.info.state = "reconnect";
    await open(flow);
    expect(screen.getByText("api")).toBeVisible();
    await advance(2000);
    expect(flow.read).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("api")).toBeNull();
    expect(screen.getByText("Reconnect to context")).toBeVisible();
  });

  test("uses the original auth type when the first status already lacks a binding", async () => {
    vi.useFakeTimers();
    const flow = ready(oidcFixture());
    flow.oidc = true;
    flow.info.state = "none";
    flow.info.issuer = null;
    await open(flow);
    expect(screen.queryByText("api")).toBeNull();
    expect(screen.getByText("Reconnect to context")).toBeVisible();
  });

  test("does not monitor a known static connection", async () => {
    vi.useFakeTimers();
    const flow = ready(oidcFixture());
    flow.oidc = false;
    await open(flow);
    await advance(6000);
    expect(screen.getByText("api")).toBeVisible();
    expect(flow.read).not.toHaveBeenCalled();
  });
});
