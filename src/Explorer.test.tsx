import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { fixtureHost } from "./fixtureHost.test-support";
afterEach(cleanup);
test("drops late frames and clears logs on account switch", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  await user.click(await screen.findByText("Logs"));
  expect(await screen.findByText("old log")).toBeVisible();
  const previousSignal = host.signals.at(-1)!;
  await user.click(screen.getByText("Switch cluster"));
  await user.click(await screen.findByText("new-cluster"));
  host.release();
  expect(await screen.findByText("new-cluster")).toBeVisible();
  expect(await screen.findByText("api")).toBeVisible();
  expect(screen.queryByText("old log")).toBeNull();
  expect(screen.queryByText("late")).toBeNull();
  expect(previousSignal.aborted).toBe(true);
});

import { tail } from "./Details";
import { waitFor } from "@testing-library/react";

test("filters and sorts via the portable model, marks stale, refreshes and supports manual namespaces", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  expect(await screen.findByText(/Data stale/)).toBeVisible();
  await user.click(screen.getByText("Status"));
  expect(host.evaluate).toHaveBeenLastCalledWith(
    expect.objectContaining({ query: expect.objectContaining({ sort: "status", descending: false }) }),
  );
  const names = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.firstElementChild?.textContent);
  expect(names()).toEqual(["worker", "api", "backend"]);
  await user.click(screen.getByText("Status"));
  expect(host.evaluate).toHaveBeenLastCalledWith(
    expect.objectContaining({ query: expect.objectContaining({ sort: "status", descending: true }) }),
  );
  expect(names()).toEqual(["api", "backend", "worker"]);
  await user.type(screen.getByLabelText("Search by name"), "api");
  expect(screen.queryByText("backend")).toBeNull();
  await user.click(screen.getByText("Refresh"));
  expect(host.signals[0].aborted).toBe(true);
  await user.clear(screen.getByLabelText("Namespace"));
  await user.type(screen.getByLabelText("Namespace"), "finance{Enter}");
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({ view: { namespace: "finance" } });
  await user.click(screen.getByText("All namespaces"));
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({ view: { namespace: null } });
  expect(screen.queryByText("Secrets")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Nodes" }));
  expect(await screen.findByText("Forbidden")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /Thing/ }));
  expect(await screen.findByText("No resources in this scope.")).toBeVisible();
});

test("shows escaped YAML, UID-matched events and cancellable container logs", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  await user.click(screen.getByText("YAML"));
  expect(await screen.findByText("<img src=x>")).toBeVisible();
  await user.click(screen.getByText("Events"));
  expect(await screen.findByText("<script>alert(1)</script>")).toBeVisible();
  expect(screen.queryByText("stale event")).toBeNull();
  await user.click(screen.getByText("Logs"));
  await user.selectOptions(await screen.findByLabelText("Container"), "second");
  expect(await screen.findByText("second log")).toBeVisible();
  expect(screen.queryByText("old log")).toBeNull();
  await user.click(screen.getByText("Follow"));
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({ follow: true, container: "second" });
  await user.click(screen.getByText("Stop"));
  await waitFor(() => expect(host.signals.at(-1)?.aborted).toBe(true));
  expect(screen.getByText("second log")).toBeVisible();
});

test("caps the UTF-8 log tail at 2,000 lines and one MiB", () => {
  expect(tail("gone\n" + "line\n".repeat(2000))).toBe("line\n".repeat(2000));
  expect(tail("gone\n" + "line\n".repeat(1999) + "partial")).not.toContain("gone");
  expect(tail("🌱".repeat(262145) + "!")).toBe("🌱".repeat(262143) + "!");
});
