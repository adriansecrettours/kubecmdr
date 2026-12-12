import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { desktopHost } from "./desktop";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class {} }));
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
