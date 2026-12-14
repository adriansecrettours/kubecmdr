import "@testing-library/jest-dom/vitest";
import { act, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { clearMocks, mockWindows } from "@tauri-apps/api/mocks";
import { createHost } from "#adapter";
import { version } from "../package.json";
import license from "../LICENSE?raw";

vi.mock("#adapter", () => ({
  createHost: vi.fn(() => {
    throw new Error("The About window must not access the host");
  }),
}));

afterEach(() => {
  clearMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test("the native About window loads the full license without creating a host", async () => {
  vi.stubEnv("MODE", "desktop");
  vi.stubGlobal("isTauri", true);
  mockWindows("about");
  document.body.appendChild(document.createElement("div")).id = "root";
  await act(async () => {
    await import("./main");
  });
  expect(createHost).not.toHaveBeenCalled();
  expect(screen.getByRole("heading", { name: "kubecmdr" })).toBeVisible();
  expect(screen.getByText(`Version ${version}`)).toBeVisible();
  expect(screen.getByText("© 2026 Dadasco sp. z o.o.")).toBeVisible();
  const terms = screen.getByText(/Covenants of Licensor/);
  expect(terms.textContent).toContain(license);
  expect(terms.textContent).toContain("@xterm/xterm 6.0.0");
  expect(terms.textContent).toContain("@xterm/addon-fit 0.11.0");
  expect(terms.tabIndex).toBe(0);
});
