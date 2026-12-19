import { routesFrame,routesRequest } from "./fixtureHost.test-support";
import { fluxRequest, fluxFrame, graphRequest, graphFrame } from "./fixtureHost.test-support";
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { desktopHost } from "./desktop";
import { startShell } from "./shellSession";

import { app } from "../src-tauri/tauri.conf.json";
import capability from "../src-tauri/capabilities/default.json";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class {} }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: vi.fn() }));
it("keeps the native window controls and limits title bar actions to main", () => {
  const [window] = app.windows;
  expect(window).toMatchObject({
    label: "main",
    title: "kubecmdr",
    titleBarStyle: "Overlay",
    hiddenTitle: true,
    trafficLightPosition: { x: expect.any(Number), y: expect.any(Number) },
  });
  expect(window).not.toHaveProperty("decorations", false);
  expect(capability.windows).toEqual(["main"]);
  expect(
    capability.permissions.filter((p) => p.startsWith("core:")).sort(),
  ).toEqual([
    "core:event:allow-listen",
    "core:event:allow-unlisten",
    "core:window:allow-destroy",
    "core:window:allow-internal-toggle-maximize",
    "core:window:allow-start-dragging",
  ]);
});

it("launches offline and never forwards a sign-in URL", async () => {
  const host = desktopHost();
  expect(invoke).not.toHaveBeenCalled();
  await host.openSignIn!({ id: "issued", url: "file:///untrusted" });
  expect(invoke).toHaveBeenCalledWith("open_sign_in", { attempt: "issued" });
});
it("aborts pending reads and ignores late frames", async () => {
  vi.mocked(invoke).mockResolvedValue("ticket");
  const signal = new AbortController();
  const stream = desktopHost()
    .subscribe(
      {
        type: "view",
        view: {
          generation: 1,
          connection: "a",
          resource: "b",
          namespace: null,
        },
      },
      signal.signal,
    )
    [Symbol.asyncIterator]();
  const next = stream.next();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("advance", { id: "ticket" }),
  );
  const { channel } = vi
    .mocked(invoke)
    .mock.calls.find(([cmd]) => cmd === "subscribe")![1] as {
    channel: { onmessage: (value: unknown) => void };
  };
  signal.abort();
  channel.onmessage({
    frame: {
      generation: 1,
      sequence: 1,
      payload: { type: "log", chunk: "late" },
    },
  });
  expect((await next).done).toBe(true);
  expect(invoke).toHaveBeenCalledWith("cancel", { id: "ticket" });
});


it.each([false, true])("uses the same native call for YAML review and apply (localOnly=%s)", async (localOnly) => {
  const host = desktopHost();
  const reviewCommand = { type: "reviewYaml", edit: "edit", yaml: "synthetic" } as const;
  const applyCommand = { type: "applyYaml", review: "review", ...(localOnly && { confirmLocal: true as const }) } as const;
  const preview = { type: "yamlReview", review: "review", rows: [], ...(localOnly && { localOnly }) };
  const applied = { type: "yamlResult", object: {}, yaml: "result", written: true, adjusted: false };
  vi.mocked(invoke).mockResolvedValueOnce(preview).mockResolvedValueOnce(applied);
  await expect(host.call(reviewCommand)).resolves.toEqual(preview);
  await expect(host.call(applyCommand)).resolves.toEqual(applied);
  expect(invoke).toHaveBeenCalledWith("call", { command: reviewCommand });
  expect(invoke).toHaveBeenCalledWith("call", { command: applyCommand });
});

it("intercepts close requests synchronously and only on the main window", async () => {
  const preventDefault = vi.fn();
  const unlisten = vi.fn();
  const destroy = vi.fn();
  const onCloseRequested = vi.fn(async (_handler: (event: { preventDefault: () => void }) => void) => unlisten);
  const current = { label: "main", onCloseRequested, destroy };
  vi.mocked(getCurrentWindow).mockReturnValue(current as unknown as ReturnType<typeof getCurrentWindow>);
  const host = desktopHost();
  const prevent = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  const stop = await host.onCloseRequest!(prevent);
  const [handler] = onCloseRequested.mock.calls[0];
  handler({ preventDefault });
  expect(preventDefault).not.toHaveBeenCalled();
  handler({ preventDefault });
  expect(preventDefault).toHaveBeenCalledTimes(1);
  stop();
  expect(unlisten).toHaveBeenCalledTimes(1);
  await host.closeWindow!();
  expect(destroy).toHaveBeenCalledTimes(1);

  current.label = "signin";
  await host.onCloseRequest!(prevent);
  await host.closeWindow!();
  expect(onCloseRequested).toHaveBeenCalledTimes(1);
  expect(destroy).toHaveBeenCalledTimes(1);
});

it("forwards the workloads view and aggregate snapshot through IPC", async () => {
  const request = {
    type: "workloads",
    view: { connection: "a", generation: 5 },
  } as const;
  const frame = {
    sequence: 1,
    generation: 5,
    subscription: "nodes",
    payload: { type: "workloads", charts: [], allocations: {} },
  };
  vi.mocked(invoke).mockResolvedValue("nodes");
  const stream = desktopHost()
    .subscribe(request, new AbortController().signal)
    [Symbol.asyncIterator]();
  const next = stream.next();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("advance", { id: "nodes" }),
  );
  const args = vi
    .mocked(invoke)
    .mock.calls.slice()
    .reverse()
    .find(([cmd]) => cmd === "subscribe")![1] as {
    subscription: unknown;
    channel: { onmessage: (value: unknown) => void };
  };
  expect(args.subscription).toEqual(request);
  args.channel.onmessage({ frame });
  expect((await next).value).toEqual(frame);
  await stream.return!();
  expect(invoke).toHaveBeenCalledWith("cancel", { id: "nodes" });
});
it("volume_window closes a cancelled native launch and refuses late delivery", async () => {
  vi.mocked(invoke).mockResolvedValueOnce("volume-abc");
  const child = await desktopHost().openVolumeWindow!();
  child.close();
  expect(child.closed.aborted).toBe(true);
  await expect(child.deliver("stale")).rejects.toThrow();
  expect(invoke).toHaveBeenCalledWith("control_volume", {
    label: "volume-abc",
    action: "close",
  });
});

it.each([
  { name: "flux lifecycle", request: fluxRequest, snapshot: fluxFrame },
  { name: "graph transport", request: graphRequest, snapshot: graphFrame },
])("$name forwards the request and snapshot over IPC", async ({ request, snapshot }) => {
  vi.mocked(invoke).mockResolvedValue("flux");
  const stream = desktopHost()
    .subscribe(request, new AbortController().signal)
    [Symbol.asyncIterator]();
  const next = stream.next();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("advance", { id: "flux" }),
  );
  const args = vi
    .mocked(invoke)
    .mock.calls.filter(([cmd]) => cmd === "subscribe")
    .at(-1)![1] as {
    subscription: unknown;
    channel: { onmessage: (value: unknown) => void };
  };
  expect(args.subscription).toEqual(request);
  args.channel.onmessage({ frame: snapshot });
  expect((await next).value).toEqual(snapshot);
  const end = { ...snapshot, sequence: 2, payload: { type: "end" } };
  const last = stream.next();
  args.channel.onmessage({ frame: end });
  expect((await last).value).toEqual(end);
  await stream.return!();
});

it("forwards a single Secret key request through IPC", async () => {
  const command = {
    type: "revealSecret",
    object: {
      view: { connection: "c", resource: "s", namespace: null, generation: 1 },
      namespace: "prod",
      name: "api",
      uid: "old",
    },
    resourceVersion: "7",
    key: "token",
  } as const;
  const reply = { type: "secretValue", encoding: "utf8", value: "test" };
  vi.mocked(invoke).mockResolvedValueOnce(reply);
  await expect(desktopHost().call(command)).resolves.toEqual(reply);
  expect(invoke).toHaveBeenLastCalledWith("call", { command });
});

it("routes lifecycle forwards exact scope and snapshot over IPC", async () => {
  vi.mocked(invoke).mockResolvedValue("routes");
  const stream = desktopHost()
    .subscribe(routesRequest, new AbortController().signal)
    [Symbol.asyncIterator]();
  const next = stream.next();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("advance", { id: "routes" }),
  );
  const args = vi
    .mocked(invoke)
    .mock.calls.filter(([cmd]) => cmd === "subscribe")
    .at(-1)![1] as {
    subscription: unknown;
    channel: { onmessage: (value: unknown) => void };
  };
  expect(args.subscription).toEqual(routesRequest);
  args.channel.onmessage({ frame: routesFrame });
  expect((await next).value).toEqual(routesFrame);
  await stream.return!();
});

it("requests client status and reset without passing credentials", async () => {
  const host = desktopHost();
  await host.oauthStatus!();
  expect(invoke).toHaveBeenLastCalledWith("oauth_status");
  await host.resetOAuthClient!();
  expect(invoke).toHaveBeenLastCalledWith("reset_oauth_client");
});

it("forwards a deployment restart once", async () => {
  const command = { type: "restartDeployment", object: {
    view: { connection: "c", resource: "deploy", namespace: null, generation: 1 },
    name: "api", namespace: "prod", uid: "old",
  } } as const;
  const reply = { type: "deploymentRestarted" };
  vi.mocked(invoke).mockResolvedValueOnce(reply);
  await expect(desktopHost().call(command)).resolves.toEqual(reply);
  expect(invoke).toHaveBeenLastCalledWith("call", { command });
});

it("only sends the connection and opaque ID to open a forward", async () => {
  await desktopHost().openForward!("c", {
    id: "issued", kind: "Pod", name: "api", namespace: "dev", uid: "uid",
    local: 51001, remote: 80, scheme: "http", status: "active",
  });
  expect(invoke).toHaveBeenLastCalledWith("open_forward", { connection: "c", id: "issued" });
});

it("shell_order_and_cancel releases a desktop subscription ID that arrives after close", async () => {
  let resolveID!: (id: string) => void;
  vi.mocked(invoke).mockClear();
  vi.mocked(invoke).mockImplementation((cmd) => {
    if (cmd === "subscribe") return new Promise((resolve) => { resolveID = resolve; });
    return Promise.resolve(undefined);
  });
  const session = startShell(desktopHost(), {
    view: { generation: 1, connection: "c", resource: "pods", namespace: "dev" },
    name: "api", uid: "old", namespace: "dev",
  }, "main");
  const next = session.events[Symbol.asyncIterator]().next();
  session.close();
  expect((await next).done).toBe(true);
  resolveID("late-shell");
  const unsubscribe = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "cancel");
  await vi.waitFor(() => expect(unsubscribe()).toEqual([["cancel", { id: "late-shell" }]]));
  expect(invoke).toHaveBeenCalledTimes(2);
});
