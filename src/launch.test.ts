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
  const logout = vi.fn();
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.endsWith("mode")) return Response.json("localWeb");
    if (path.endsWith("launch"))
      return Response.json({ token: "t", csrf: "c" });
    switch (JSON.parse(String(init?.body)).type) {
      case "logout":
        logout(init?.keepalive);
        return Response.json({ type: "loggedOut" });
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

  await vi.advanceTimersByTimeAsync(5000);
  expect(logout.mock.calls).toEqual([[true]]);
  expect(host.session?.signal.aborted).toBe(true);
  await expect(host.call({ type: "sources" })).rejects.toThrow("Session ended");
});

test.each(["localWeb", "hosted"])(
  "cleans up %s server state after a failed idle check",
  async (mode) => {
    vi.useFakeTimers();
    history.replaceState(null, "", "/#" + "f".repeat(64));
    const close = vi.fn();
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.endsWith("mode")) return Response.json(mode);
      if (path.endsWith("launch"))
        return Response.json({ token: "t", csrf: "c" });
      if (path.endsWith("session"))
        return Response.json({ tab: "id", csrf: "c", remaining: 3600 });
      if (init?.keepalive) {
        close(path, init.body);
        return new Response(null, { status: 204 });
      }
      throw new Error("Offline");
    });
    const host = await createHost();
    await vi.advanceTimersByTimeAsync(20000);
    expect(host.session?.signal.aborted).toBe(true);
    expect(close.mock.calls).toEqual(
      mode === "hosted"
        ? [["/api/v1/close", undefined]]
        : [["/api/v1/call", JSON.stringify({ type: "logout" })]],
    );
  },
);


test.each([false, true])("posts only YAML reviews on the dedicated authenticated route (localOnly=%s)", async (localOnly) => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/#" + "c".repeat(64));
  const review = { type: "reviewYaml", edit: "edit", yaml: "x".repeat(64 * 1024) } as const;
  const apply = { type: "applyYaml", review: "review", ...(localOnly && { confirmLocal: true as const }) } as const;
  const preview = { type: "yamlReview", review: "review", rows: [], ...(localOnly && { localOnly }) };
  const applied = { type: "yamlResult", object: {}, yaml: "result", written: true, adjusted: false };
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith("mode")) return Response.json("localWeb");
    if (path.endsWith("launch")) return Response.json({ token: "t", csrf: "c" });
    return Response.json(JSON.parse(String(init?.body)).type === "reviewYaml" ? preview : applied);
  });
  vi.stubGlobal("fetch", fetchMock);
  const host = await createHost();
  await expect(host.call(review)).resolves.toEqual(preview);
  await expect(host.call(apply)).resolves.toEqual(applied);
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/v1/yaml/review",
    expect.objectContaining({ method: "POST", redirect: "error" }),
  );
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/v1/call",
    expect.objectContaining({ method: "POST", redirect: "error", body: JSON.stringify(apply) }),
  );
  const request = fetchMock.mock.calls.find(([path]) => path === "/api/v1/yaml/review")?.[1];
  expect(JSON.parse(String(request?.body))).toEqual(review);
  const headers = new Headers(request?.headers);
  expect(headers.get("authorization")).toBe("Bearer t");
  expect(headers.get("x-kubecmdr-csrf")).toBe("c");
});

test("uses the local profile for layout and sends only the changed preference", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/#" + "e".repeat(64));
  const layout = { open: false, sidebar: 310, overlay: 240, details: 720 };
  const writes: RequestInit[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.endsWith("mode")) return Response.json("localWeb");
    if (path.endsWith("launch")) return Response.json({ token: "secret", csrf: "nonce", layout });
    if (path.endsWith("layout")) writes.push(init!);
    return new Response(null, { status: 204 });
  });
  const host = await createHost();
  expect(host.layout?.values).toEqual(layout);
  host.layout!.save({ open: true });
  host.layout!.save({ details: null });
  await vi.advanceTimersByTimeAsync(0);
  expect(writes.map((w) => JSON.parse(String(w.body)))).toEqual([{ open: true }, { details: null }]);
  const headers = new Headers(writes[0].headers);
  expect(headers.get("authorization")).toBe("Bearer secret");
  expect(headers.get("x-kubecmdr-csrf")).toBe("nonce");
});
