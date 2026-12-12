import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { fixtureHost } from "./fixtureHost.test-support";
afterEach(cleanup);

test("keeps the active target and local actions in the app header", async () => {
  const user = userEvent.setup();
  render(<App host={fixtureHost("localWeb")} />);
  await user.click(await screen.findByText("old-cluster"));
  const header = within(screen.getByRole("banner"));
  expect(await header.findByTitle("old-cluster")).toBeVisible();
  expect(header.getByTitle("old@example.org · prod / us / old / DNS")).toBeVisible();
  expect(header.getByText("Local web")).toBeVisible();
  expect(header.getByText("Read-only")).toBeVisible();
  expect(header.getByRole("button", { name: "Switch cluster" })).toBeVisible();
  expect(header.getByRole("button", { name: "Save" })).toBeVisible();
});

test("cancels the focused save popover on Escape or outside interaction", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  const save = await screen.findByRole("button", { name: "Save" });
  await user.click(save);
  const field = screen.getByLabelText("Display name");
  expect(field).toHaveFocus();
  await user.keyboard(" draft{Escape}");
  expect(save).toHaveFocus();
  expect(save).toHaveAttribute("aria-expanded", "false");
  await user.keyboard("{Enter}");
  expect(screen.getByLabelText("Display name")).toHaveValue("old-cluster");
  await user.click(screen.getByLabelText("Search by name"));
  expect(screen.queryByLabelText("Display name")).toBeNull();
  expect(screen.getByLabelText("Search by name")).toHaveFocus();
  expect(host.call).not.toHaveBeenCalledWith(expect.objectContaining({ type: "saveConnection" }));
});

test("reports save errors in place and retries without restarting the current view", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await screen.findByText("api");
  const signal = host.signals[0];
  await user.click(screen.getByRole("button", { name: "Save" }));
  const dialog = within(screen.getByRole("dialog", { name: "Save connection" }));
  const field = dialog.getByLabelText("Display name");
  await user.clear(field);
  host.call.mockRejectedValueOnce(new Error("Cannot write profile"));
  await user.type(field, "  Finance {Enter}");
  expect(await dialog.findByRole("alert")).toHaveTextContent("Cannot write profile");
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.click(dialog.getByRole("button", { name: "Save connection" }));
  expect(host.call).toHaveBeenLastCalledWith({
    type: "saveConnection",
    label: "Finance",
    selection: {
      type: "google",
      account: "old",
      project: "prod",
      location: "us",
      cluster: "old",
      endpoint: "dns",
    },
  });
  expect(await screen.findByRole("button", { name: "Saved" })).toHaveFocus();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(signal.aborted).toBe(false);
  expect(screen.getByText("api")).toBeVisible();
});

test("keeps a failed draft when the user leaves the popover before saving finishes", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await screen.findByText("api");
  await user.click(screen.getByRole("button", { name: "Save" }));
  let reject!: (error: Error) => void;
  host.call.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
  const field = screen.getByLabelText("Display name");
  await user.clear(field);
  await user.type(field, "Finance{Enter}");
  const search = screen.getByLabelText("Search by name");
  await user.click(search);
  expect(screen.queryByRole("dialog")).toBeNull();
  reject(new Error("Cannot write profile"));
  const retry = await screen.findByRole("button", { name: "Save failed" });
  expect(retry).toHaveAttribute("title", "Cannot write profile");
  expect(search).toHaveFocus();
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(retry);
  expect(screen.getByLabelText("Display name")).toHaveValue("Finance");
  expect(screen.getByRole("alert")).toHaveTextContent("Cannot write profile");
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("button", { name: "Saved" })).toHaveFocus();
});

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
