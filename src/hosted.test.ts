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
