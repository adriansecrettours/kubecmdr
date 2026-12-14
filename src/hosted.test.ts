import { routesFrame,routesRequest } from "./fixtureHost.test-support";
import { createElement } from "react";
import { fixtureHost, fluxRequest, fluxFrame, graphRequest, graphFrame } from "./fixtureHost.test-support";
import {
  render,
  screen,
  cleanup,
  act,
  fireEvent,
} from "@testing-library/react";
import { App } from "./App";
import { test, vi, expect, afterEach } from "vitest";
import { createHost, webHost } from "./web";
vi.mock("./wasm", () => ({ loadModel: async () => vi.fn() }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
test("hosted tabs clear displayed data and stop requests on sibling logout", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/#" + "b".repeat(64));
  const close = vi.fn();
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.endsWith("mode")) return Response.json("hosted");
    if (path.endsWith("session")) {
      expect(location.hash).toBe("");
      expect(init?.body).toBeUndefined();
      return Response.json({ tab: "tab", csrf: "nonce", remaining: 28800 });
    }
    const h = new Headers(init?.headers);
    expect(h.get("authorization")).toBeNull();
    expect(h.get("x-kubecmdr-tab")).toBe("tab");
    expect(h.get("x-kubecmdr-csrf")).toBe("nonce");
    if (path.endsWith("close")) close(init?.keepalive);
    return new Response(null, { status: 401 });
  });
  const host = await createHost();
  expect(host.openForward).toBeUndefined();
  const fixture = fixtureHost();
  await act(async () => {
    render(createElement(App, { host: { ...host, ...fixture } }));
  });
  await act(async () => {
    fireEvent.click(screen.getByText("old-cluster"));
  });
  expect(screen.getByText("api")).toBeTruthy();
  expect(fixture.evaluate).toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(screen.queryByText("api")).toBeNull();
  const calls = fixture.evaluate.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120000);
  });
  expect(fixture.evaluate).toHaveBeenCalledTimes(calls);
  expect(fixture.signals.every((s) => s.aborted)).toBe(true);
  fixture.release();
  expect(screen.getByText("Reopen kubecmdr")).toBeTruthy();
  expect(close.mock.calls).toEqual([[true]]);
  await expect(host.call({ type: "sources" })).rejects.toThrow("Session ended");
});
test("signed-out hosted bootstrap exposes only delegated Google sign-in", async () => {
  const fetch = vi.fn(async (path: string) => {
    if (path.endsWith("mode")) return Response.json("hosted");
    if (path.endsWith("session")) return new Response(null, { status: 401 });
    return Response.json({
      url: "https://accounts.google.com/o/oauth2/v2/auth?state=synthetic",
    });
  });
  vi.stubGlobal("fetch", fetch);
  const host = await createHost();
  render(createElement(App, { host }));
  await screen.findByText("Sign in with Google");
  expect(screen.queryByText("Sign out")).toBeNull();
  expect(await host.call({ type: "capabilities" })).toEqual({
    type: "capabilities",
    mode: "hosted",
    portForwarding: false,
    providers: ["google"],
    yamlEdits: false,
  });
  await expect(host.call({ type: "localChoices" })).rejects.toThrow();
  await expect(host.call({ type: "reviewYaml", edit: "edit", yaml: "synthetic" })).rejects.toThrow("Sign in first");
  const reply = await host.call({ type: "signInStart" });
  expect(reply.type).toBe("signInStart");
  expect(fetch.mock.calls.map(([p]) => p)).toEqual([
    "/api/v1/mode",
    "/api/v1/session",
    "/oauth/start",
  ]);
  await expect(
    host.openSignIn!({ id: "redirect", url: "https://example.org" }),
  ).rejects.toThrow();
});

test("volume_window reserves synchronously and never starts on popup denial", async () => {
  const host = await webHost();
  const open = vi.fn(() => null);
  vi.stubGlobal("open", open);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const result = host.openVolumeWindow!();
  expect(open).toHaveBeenCalledWith("/?volume", "_blank");
  await expect(result).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

test("volume_window rejects wrong origin, wrong source, replay and stale connection", async () => {
  const session = new AbortController();
  const host = await webHost({
    headers: {},
    signal: session.signal,
    expired() {},
  });
  const child = { closed: false, close: vi.fn(), postMessage: vi.fn() };
  vi.stubGlobal("open", () => child);
  const api = vi.fn(async (_: string, init: RequestInit) => {
    const cmd = JSON.parse(String(init.body));
    return Response.json(
      cmd.type === "claimVolume"
        ? { type: "volumeClaimed", handle: "bound" }
        : {
            type: "volumeEnded",
            cleanup: { type: "pending", namespace: "orders", name: "job" },
          },
    );
  });
  vi.stubGlobal("fetch", api);
  const opening = host.openVolumeWindow!();
  const hello = (source: unknown, origin: string) => {
    const event = new MessageEvent("message", { origin, data: "volume-ready" });
    Object.defineProperty(event, "source", { value: source });
    window.dispatchEvent(event);
  };
  hello(child, "https://wrong.test");
  hello(window, location.origin);
  expect(child.postMessage).not.toHaveBeenCalled();
  hello(child, location.origin);
  hello(child, location.origin);
  expect(child.postMessage).toHaveBeenCalledTimes(1);
  const [message, origin, [port]] = child.postMessage.mock.calls[0];
  expect(origin).toBe(location.origin);
  port.postMessage({ ready: message.nonce });
  const launch = await opening;
  await launch.deliver("private-ticket");
  await expect(launch.deliver("private-ticket")).rejects.toThrow();
  expect(
    [
      location.href,
      JSON.stringify(window.localStorage),
      JSON.stringify(window.sessionStorage),
    ].join(),
  ).not.toContain("private-ticket");
  port.postMessage({
    id: 1,
    command: { type: "claimVolume", ticket: "private-ticket" },
  });
  await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1));
  port.postMessage({
    id: 2,
    command: { type: "claimVolume", ticket: "private-ticket" },
  });
  port.postMessage({ ping: true });
  await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String(api.mock.calls[1][1].body))).toEqual({
    type: "ackVolume",
    handle: "bound",
  });
  port.postMessage({ id: 3, command: { type: "sources" } });
  port.postMessage({
    id: 4,
    command: { type: "extendVolume", handle: "wrong" },
  });
  port.postMessage({ close: true });
  await expect(launch.cleanup).resolves.toEqual({
    type: "pending",
    namespace: "orders",
    name: "job",
  });
  expect(launch.closed.aborted).toBe(true);
  session.abort();
  port.postMessage({
    id: 5,
    command: { type: "extendVolume", handle: "bound" },
  });
  expect(
    api.mock.calls.map(([, init]) => JSON.parse(String(init.body)).type),
  ).toEqual(["claimVolume", "ackVolume", "endVolume"]);
  port.close();
});

test("volume_window child accepts only its opener and scrubs access on lost channel", async () => {
  history.replaceState(null, "", "/?volume");
  const opener = { closed: false, postMessage: vi.fn() };
  vi.stubGlobal("opener", opener);
  const api = vi.fn();
  vi.stubGlobal("fetch", api);
  const { receiveVolume } = await import("./web");
  const child = receiveVolume();
  const { port1, port2 } = new MessageChannel();
  const handshake = (source: unknown, origin: string) => {
    const event = new MessageEvent("message", {
      origin,
      data: { nonce: "nonce" },
    });
    Object.defineProperties(event, {
      source: { value: source },
      ports: { value: [port1] },
    });
    window.dispatchEvent(event);
  };
  handshake(window, location.origin);
  handshake(opener, "https://wrong.test");
  expect(port1.onmessage).toBeNull();
  handshake(opener, location.origin);
  port2.postMessage({ ticket: "bound" });
  const { host, ticket } = await child;
  expect(ticket).toBe("bound");
  expect(window.opener).toBeNull();
  const call = host.call({ type: "claimVolume", ticket });
  port2.postMessage({ close: true });
  await expect(call).rejects.toThrow("disconnected");
  expect(host.volumeClosed?.aborted).toBe(true);
  expect(api).not.toHaveBeenCalled();
  port2.close();
  history.replaceState(null, "", "/");
});

test("volume_window reconnect revokes the old handoff before any request", async () => {
  const host = await webHost();
  const child = { closed: false, postMessage: vi.fn(), close: vi.fn() };
  vi.stubGlobal("open", () => child);
  const api = vi.fn(async () =>
    Response.json({
      type: "connected",
      connection: "new",
      namespace: "default",
    }),
  );
  vi.stubGlobal("fetch", api);
  const opening = host.openVolumeWindow!();
  const event = new MessageEvent("message", {
    origin: location.origin,
    data: "volume-ready",
  });
  Object.defineProperty(event, "source", { value: child });
  window.dispatchEvent(event);
  const [{ nonce }, , [port]] = child.postMessage.mock.calls[0];
  port.postMessage({ ready: nonce });
  const launch = await opening;
  await launch.deliver("old");
  await host.call({
    type: "connect",
    selection: { type: "local", source: "new", context: "demo" },
  });
  expect(launch.closed.aborted).toBe(true);
  port.postMessage({ id: 1, command: { type: "claimVolume", ticket: "old" } });
  await launch.cleanup;
  expect(api).toHaveBeenCalledTimes(1);
  port.close();
});
async function launchVolume(host: Awaited<ReturnType<typeof webHost>>) {
  const child = { closed: false, postMessage: vi.fn(), close: vi.fn() };
  vi.stubGlobal("open", () => child);
  const opening = host.openVolumeWindow!();
  const event = new MessageEvent("message", {
    origin: location.origin,
    data: "volume-ready",
  });
  Object.defineProperty(event, "source", { value: child });
  window.dispatchEvent(event);
  const [{ nonce }, , [port]] = child.postMessage.mock.calls[0];
  port.postMessage({ ready: nonce });
  const launch = await opening;
  await launch.deliver("ticket");
  const reply = new Promise((resolve) => {
    port.onmessage = ({ data }: MessageEvent) => {
      if (data.id === 1) resolve(data);
    };
  });
  port.postMessage({
    id: 1,
    command: { type: "claimVolume", ticket: "ticket" },
  });
  return { launch, port, result: await reply, child };
}

test("volume_window failed claim settles before the error window closes", async () => {
  const host = await webHost();
  vi.stubGlobal("fetch", async () =>
    Response.json({ code: "volumeExpired" }, { status: 403 }),
  );
  const failed = await launchVolume(host);
  expect(failed.result).toMatchObject({ error: { code: "volumeExpired" } });
  await expect(failed.launch.cleanup).resolves.toBeUndefined();
  expect(failed.child.close).not.toHaveBeenCalled();
  vi.stubGlobal("fetch", async () =>
    Response.json({ type: "volumeClaimed", handle: "new" }),
  );
  const next = await launchVolume(host);
  expect(next.result).toMatchObject({ reply: { handle: "new" } });
  for (const child of [failed, next]) {
    child.launch.close();
    child.port.close();
  }
});

test("volume_window disconnect reports cleanup of a revoked handle", async () => {
  const host = await webHost();
  const cleanup = { type: "pending", namespace: "ns", name: "owned-job" };
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    const cmd = JSON.parse(String(init.body));
    if (cmd.type === "claimVolume")
      return Response.json({ type: "volumeClaimed", handle: "old" });
    if (cmd.type === "disconnect")
      return Response.json({ type: "disconnected" });
    if (cmd.type === "endVolume" && cmd.handle === "old")
      return Response.json({ type: "volumeEnded", cleanup });
    throw new Error();
  });
  const { launch, port } = await launchVolume(host);
  await host.call({ type: "disconnect", connection: "gone" });
  expect(launch.closed.aborted).toBe(true);
  await expect(launch.cleanup).resolves.toEqual(cleanup);
  port.close();
});

test.each([
  { name: "flux lifecycle", request: fluxRequest, snapshot: fluxFrame },
  { name: "graph transport", request: graphRequest, snapshot: graphFrame },
])("$name forwards the request and snapshot over hosted NDJSON", async ({ request, snapshot }) => {
  const end = { ...snapshot, sequence: 2, payload: { type: "end" } };
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(
        JSON.stringify(snapshot) + "\n" + JSON.stringify(end) + "\n",
      ),
  );
  vi.stubGlobal("fetch", fetch);
  const host = await webHost({
    headers: { "x-kubecmdr-tab": "tab" },
    expired: vi.fn(),
  });
  const frames = [];
  for await (const frame of host.subscribe(
    request,
    new AbortController().signal,
  ))
    frames.push(frame);
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual(request);
  expect(frames).toEqual([snapshot, end]);
});

test("hosted Secret reveals use fresh uncached authenticated calls", async () => {
  const command = {
    type: "revealSecret",
    object: {
      view: { connection: "c", resource: "s", namespace: null, generation: 1 },
      namespace: "prod",
      name: "api",
      uid: "old",
    },
    resourceVersion: "7",
    key: "binary",
  } as const;
  const reply = { type: "secretValue", value: "/w==", encoding: "base64" };
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/v1/call");
    expect(init.cache).toBe("no-store");
    expect(new Headers(init.headers).get("x-kubecmdr-tab")).toBe("tab");
    expect(JSON.parse(String(init.body))).toEqual(command);
    return Response.json(reply);
  });
  vi.stubGlobal("fetch", fetch);
  const host = await webHost({
    headers: { "x-kubecmdr-tab": "tab" },
    expired: vi.fn(),
  });
  await expect(host.call(command)).resolves.toEqual(reply);
  await expect(host.call(command)).resolves.toEqual(reply);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("routes lifecycle sends exact scope and reads hosted NDJSON", async () => {
  const end = { ...routesFrame, sequence: 2, payload: { type: "end" } };
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(
        JSON.stringify(routesFrame) + "\n" + JSON.stringify(end) + "\n",
      ),
  );
  vi.stubGlobal("fetch", fetch);
  const host = await webHost({
    headers: { "x-kubecmdr-tab": "tab" },
    expired: vi.fn(),
  });
  const frames = [];
  for await (const frame of host.subscribe(
    routesRequest,
    new AbortController().signal,
  ))
    frames.push(frame);
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual(routesRequest);
  expect(frames).toEqual([routesFrame, end]);
});

test("forwards a deployment restart once", async () => {
  const command = { type: "restartDeployment", object: {
    view: { connection: "c", resource: "deploy", namespace: null, generation: 1 },
    name: "api", namespace: "prod", uid: "old",
  } } as const;
  const reply = { type: "deploymentRestarted" };
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/v1/call");
    expect(init.cache).toBe("no-store");
    expect(new Headers(init.headers).get("x-kubecmdr-tab")).toBe("tab");
    expect(JSON.parse(String(init.body))).toEqual(command);
    return Response.json(reply);
  });
  vi.stubGlobal("fetch", fetch);
  const host = await webHost({
    headers: { "x-kubecmdr-tab": "tab" },
    expired: vi.fn(),
  });
  await expect(host.call(command)).resolves.toEqual(reply);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("graph transport preserves checkout relationships and independent health", async () => {
  const frames = [];
  for await (const frame of fixtureHost().subscribe(graphRequest, new AbortController().signal))
    frames.push(frame);
  expect(frames.map((frame) => frame.payload.type)).toEqual(["fluxGraph", "end"]);
  const payload = frames[0].payload;
  if (payload.type !== "fluxGraph") throw new Error("Missing graph");
  const { root, nodes, edges } = payload.snapshot;
  expect(root.row).toMatchObject({ name: "checkout", status: "Ready" });
  expect(nodes).toHaveLength(7);
  expect(nodes.filter(({ node }) => node.resource === "Pod").map(({ node }) => node.row.status))
    .toEqual(["Ready", "CrashLoopBackOff"]);
  expect(nodes.filter(({ scope }) => scope === "external")).toMatchObject([
    { node: { resource: "ConfigMap", row: { uid: "checkout-config" } } },
  ]);
  expect(edges).toEqual(expect.arrayContaining([
    { from: "checkout-ingress", to: "checkout-service", relation: "routesTo" },
    { from: "checkout-api", to: "checkout-api-76bf", relation: "owner" },
    { from: "checkout-api-76bf", to: "checkout-api-76bf-ready", relation: "owner" },
    { from: "checkout-api-76bf", to: "checkout-api-76bf-crash", relation: "owner" },
    { from: "checkout-service", to: "checkout-api-76bf-ready", relation: "selects" },
    { from: "checkout-service", to: "checkout-api-76bf-crash", relation: "selects" },
    { from: "checkout-api-76bf-crash", to: "checkout-config", relation: "reads" },
  ]));
});

test("local web detaches the opener before navigating an issued web port and reports blocked tabs", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/#" + "a".repeat(64));
  const forward = {
    id: "issued", kind: "Pod", name: "api", namespace: "dev", uid: "uid",
    local: 51001, remote: 443, scheme: "https", status: "active",
  };
  vi.stubGlobal("fetch", async (path: string) => {
    if (path.endsWith("mode")) return Response.json("localWeb");
    if (path.endsWith("launch")) return Response.json({ token: "t", csrf: "c" });
    return Response.json({
      type: "forwards", failures: [],
      items: [forward, ...[0, 65536, 1.1, "80/path"].map((local) => ({ ...forward, local })),
        { ...forward, scheme: "tcp" }, { ...forward, scheme: "file" }],
    });
  });
  const tab = { opener: window as Window | null, location: { replace: vi.fn(() => {
    expect(tab.opener).toBeNull();
  }) } };
  const open = vi.fn().mockReturnValueOnce(tab).mockReturnValue(null);
  vi.stubGlobal("open", open);
  const host = await createHost();
  const reply = await host.call({ type: "listForwards", connection: "c" });
  if (reply.type !== "forwards") throw new Error();
  const [issued, ...invalid] = reply.items;
  for (const item of invalid) await expect(host.openForward!("c", item)).rejects.toThrow();
  await expect(host.openForward!("c", { ...issued, local: 1 })).rejects.toThrow();
  await expect(host.openForward!("other", issued)).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
  await host.openForward!("c", issued);
  expect(open).toHaveBeenCalledWith("about:blank", "_blank");
  expect(tab.location.replace).toHaveBeenCalledWith("https://127.0.0.1:51001");
  await expect(host.openForward!("c", issued)).rejects.toThrow(/blocked/i);
});

test.each(["connect", "disconnect"] as const)(
  "lost %s ends local session even with a healthy sources heartbeat",
  async (type) => {
    vi.useFakeTimers();
    history.replaceState(null, "", "/#" + "a".repeat(64));
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      if (path.endsWith("mode")) return Response.json("localWeb");
      if (path.endsWith("launch"))
        return Response.json({ token: "t", csrf: "c" });
      const command = JSON.parse(String(init.body));
      calls.push(command.type);
      if (command.type === "sources")
        return Response.json({ type: "sources", accounts: [], sources: [] });
      if (command.type === "logout")
        return Response.json({ type: "loggedOut" });
      if (calls.length === 1)
        return Response.json({ type: "connected", connection: "c" });
      throw new TypeError("Network error");
    });
    const host = await createHost();
    const selection = { type: "local", source: "s", context: "a" } as const;
    await host.call({ type: "connect", selection });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual(["connect", "sources"]);
    await expect(
      host.call(
        type === "connect"
          ? { type, selection: { ...selection, context: "b" } }
          : { type, connection: "c" },
      ),
    ).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10000);
    expect(host.session?.signal.aborted).toBe(true);
    expect(calls).toEqual(["connect", "sources", type, "logout"]);
  },
);

test.each(["stopForward", "disconnect"] as const)(
  "local host revokes issued objects on %s including late lists",
  async (type) => {
    vi.useFakeTimers();
    history.replaceState(null, "", "/#" + "a".repeat(64));
    const snapshot = {
      type: "forwards",
      items: [{ id: "f", scheme: "http", local: 51001, status: "active" }],
      failures: [],
    };
    let lists = 0;
    let release!: () => void;
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      if (path.endsWith("mode")) return Response.json("localWeb");
      if (path.endsWith("launch"))
        return Response.json({ token: "t", csrf: "c" });
      const command = JSON.parse(String(init.body));
      if (command.type === "listForwards") {
        if (++lists > 1)
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        return Response.json(snapshot);
      }
      return Response.json(
        type === "disconnect"
          ? { type: "disconnected" }
          : { ...snapshot, items: [] },
      );
    });
    const open = vi.fn();
    vi.stubGlobal("open", open);
    const host = await createHost();
    const list = async () => {
      const reply = await host.call({ type: "listForwards", connection: "c" });
      if (reply.type !== "forwards") throw new Error();
      return reply.items[0];
    };
    const old = await list();
    const late = list();
    await host.call(
      type === "disconnect"
        ? { type, connection: "c" }
        : { type, connection: "c", id: "f" },
    );
    release();
    for (const item of [old, await late])
      await expect(host.openForward!("c", item)).rejects.toThrow(/no longer/);
    expect(open).not.toHaveBeenCalled();
  },
);

test.each(["a", "b", "disconnect"])(
  "local web only revokes a pending start for its own stop or a session change (%s)",
  async (action) => {
    vi.useFakeTimers();
    history.replaceState(null, "", "/#" + "a".repeat(64));
    let release!: () => void;
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      if (path.endsWith("mode")) return Response.json("localWeb");
      if (path.endsWith("launch"))
        return Response.json({ token: "t", csrf: "c" });
      const { type } = JSON.parse(String(init.body));
      if (type === "startForward") {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return Response.json({
          type: "forwardStarted",
          forward: { id: "b", scheme: "http", local: 51002, status: "active" },
        });
      }
      return Response.json(
        type === "disconnect"
          ? { type: "disconnected" }
          : { type: "forwards", items: [], failures: [] },
      );
    });
    const replace = vi.fn();
    vi.stubGlobal("open", () => ({ location: { replace } }));
    const host = await createHost();
    const stopping = host.call(
      action === "disconnect"
        ? { type: "disconnect", connection: "c" }
        : { type: "stopForward", connection: "c", id: action },
    );
    const starting = host.call({
      type: "startForward",
      local: null, remote: 80, scheme: "http",
      object: {
        name: "api", uid: "u", namespace: "dev",
        view: { connection: "c", resource: "p", namespace: null, generation: 1 },
      },
    });
    await stopping;
    release();
    const reply = await starting;
    if (reply.type !== "forwardStarted") throw new Error();
    const opening = host.openForward!("c", reply.forward);
    if (action === "a") {
      await opening;
      expect(replace).toHaveBeenCalledWith("http://127.0.0.1:51002");
    } else {
      await expect(opening).rejects.toThrow(/no longer/);
      expect(replace).not.toHaveBeenCalled();
    }
  },
);
