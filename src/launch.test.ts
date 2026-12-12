import { test, vi, expect, afterEach } from "vitest";
import { createHost } from "./web";
vi.mock("./wasm", () => ({ loadModel: async () => vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
test("strips link before exchange and requires another on reload", async () => {
  vi.useFakeTimers();
  const link = "a".repeat(64);
  history.replaceState(null, "", "/#" + link);
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    expect(location.hash).toBe("");
    if (path === "/api/v1/mode") return Response.json("localWeb");
    if (path === "/api/v1/launch") {
      expect(JSON.parse(String(init?.body))).toEqual({ link });
      return Response.json({ token: "secret", csrf: "nonce" });
    }
    const h = new Headers(init?.headers);
    expect(h.get("authorization")).toBe("Bearer secret");
    expect(h.get("x-kubecmdr-csrf")).toBe("nonce");
    return Response.json({ type: "capabilities" });
  });
  vi.stubGlobal("fetch", fetch);
  const host = await createHost();
  await host.call({ type: "capabilities" });
  await expect(createHost()).rejects.toThrow();
  expect(fetch.mock.calls.filter(([p]) => p.endsWith("/launch"))).toHaveLength(
    1,
  );
});
test("reserves Google tab on click and clears disconnected data after forget", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/#" + "b".repeat(64));
  const popup = {
    opener: window,
    location: { replace: vi.fn() },
    close: vi.fn(),
  };
  const open = vi
    .spyOn(window, "open")
    .mockReturnValue(popup as unknown as Window);
  const attempt = {
    id: "login",
    url: "https://accounts.google.com/o/oauth2/v2/auth",
  };
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.endsWith("mode")) return Response.json("localWeb");
    if (path.endsWith("launch"))
      return Response.json({ token: "t", csrf: "c" });
    switch (JSON.parse(String(init?.body)).type) {
      case "signInStart":
        return Response.json({ type: "signInStart", attempt });
      case "connect":
        return Response.json({ type: "connected", connection: "conn" });
      default:
        return Response.json({ type: "sources", accounts: [], sources: [] });
    }
  });
  const host = await createHost();
  const start = host.call({ type: "signInStart" });
  expect(open).toHaveBeenCalledWith("about:blank", "_blank");
  expect(popup.opener).toBeNull();
  await start;
  await host.openSignIn!(attempt);
  expect(popup.location.replace).toHaveBeenCalledWith(attempt.url);
  await host.call({
    type: "connect",
    selection: {
      type: "google",
      account: "gone",
      cluster: "c",
      project: "p",
      location: "zone",
      endpoint: "dns",
    },
  });
  document.body.textContent = "private data";
  await vi.advanceTimersByTimeAsync(5000);
  expect(document.body.textContent).toContain("Session ended");
  expect(document.body.textContent).not.toContain("private data");
  await expect(host.call({ type: "sources" })).rejects.toThrow("Session ended");
});
