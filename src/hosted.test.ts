import { createElement } from "react";
import { render, screen, cleanup } from "@testing-library/react";
import { App } from "./App";
import { test, vi, expect, afterEach } from "vitest";
import { createHost } from "./web";
vi.mock("./wasm", () => ({ loadModel: async () => vi.fn() }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
test("hosted tabs clear displayed data and stop requests on sibling logout", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/#" + "b".repeat(64));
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
    return new Response(null, { status: 401 });
  });
  const host = await createHost();
  document.body.textContent = "private data";
  await vi.advanceTimersByTimeAsync(5000);
  expect(document.body.textContent).not.toContain("private data");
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
  });
  await expect(host.call({ type: "localChoices" })).rejects.toThrow();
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
