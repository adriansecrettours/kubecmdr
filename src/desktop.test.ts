import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { desktopHost } from "./desktop";
import { app } from "../src-tauri/tauri.conf.json";
import capability from "../src-tauri/capabilities/default.json";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class {} }));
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
