import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { fixtureHost } from "./fixtureHost.test-support";
afterEach(cleanup);
// jsdom has no native dialog lifecycle.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

const picker = () => screen.getByRole("button", { name: /^Cluster / });
async function openSave(user: ReturnType<typeof userEvent.setup>) {
  await user.click(picker());
  await user.click(screen.getByRole("menuitem", { name: /Save current cluster/ }));
}
async function connectUnsaved(
  user: ReturnType<typeof userEvent.setup>,
  host: ReturnType<typeof fixtureHost>,
) {
  render(<App host={host} />);
  await user.click(await screen.findByText("Kubeconfig"));
  await user.click(await screen.findByText("context"));
  await screen.findByText("api");
}

test("keeps the active target and local actions in the app header", async () => {
  const user = userEvent.setup();
  render(<App host={fixtureHost("localWeb")} />);
  await user.click(await screen.findByText("old-cluster"));
  const header = within(screen.getByRole("banner"));
  expect(await header.findByTitle("old-cluster")).toBeVisible();
  expect(header.getByTitle("old@example.org · prod / us / old / DNS")).toBeVisible();
  expect(header.getByText("Local web")).toBeVisible();
  expect(header.getByText("Read-only")).toBeVisible();
  expect(header.getAllByRole("button")).toEqual([picker()]);
  await user.click(picker());
  expect(screen.getByRole("menuitemradio", { checked: true, name: /old-cluster/ })).toHaveFocus();
  expect(screen.queryByRole("menuitem", { name: /Save current/ })).toBeNull();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitemradio", { name: /new-cluster/ })).toHaveFocus();
  await user.keyboard("{End}");
  expect(screen.getByRole("menuitem", { name: "Disconnect" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(picker()).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  await user.click(screen.getByLabelText("Search by name"));
  expect(screen.queryByRole("menu")).toBeNull();
});

test("cancels the focused save popover on Escape or outside interaction", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await connectUnsaved(user, host);
  const save = picker();
  await openSave(user);
  const field = screen.getByLabelText("Display name");
  expect(field).toHaveFocus();
  await user.keyboard(" draft{Escape}");
  expect(save).toHaveFocus();
  expect(save).toHaveAttribute("aria-expanded", "false");
  await openSave(user);
  expect(screen.getByLabelText("Display name")).toHaveValue("context");
  await user.click(screen.getByLabelText("Search by name"));
  expect(screen.queryByLabelText("Display name")).toBeNull();
  expect(screen.getByLabelText("Search by name")).toHaveFocus();
  expect(host.call).not.toHaveBeenCalledWith(expect.objectContaining({ type: "saveConnection" }));
});

test("reports save errors in place and retries without restarting the current view", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await connectUnsaved(user, host);
  await screen.findByText("api");
  const signal = host.signals[0];
  await openSave(user);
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
    selection: { type: "local", source: "file", context: "context" },
  });
  expect(await screen.findByText("Saved")).toBeInTheDocument();
  expect(picker()).toHaveFocus();
  expect(picker()).toHaveTextContent("Finance");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(signal.aborted).toBe(false);
  expect(screen.getByText("api")).toBeVisible();
});

test("keeps a failed draft when the user leaves the popover before saving finishes", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await connectUnsaved(user, host);
  await screen.findByText("api");
  await openSave(user);
  let reject!: (error: Error) => void;
  host.call.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
  const field = screen.getByLabelText("Display name");
  await user.clear(field);
  await user.type(field, "Finance{Enter}");
  const search = screen.getByLabelText("Search by name");
  await user.click(search);
  expect(screen.queryByRole("dialog")).toBeNull();
  reject(new Error("Cannot write profile"));
  expect(await screen.findByText("Save failed")).toHaveAttribute("title", "Cannot write profile");
  expect(search).toHaveFocus();
  expect(screen.queryByRole("dialog")).toBeNull();
  await openSave(user);
  expect(screen.getByLabelText("Display name")).toHaveValue("Finance");
  expect(screen.getByRole("alert")).toHaveTextContent("Cannot write profile");
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.keyboard("{Enter}");
  expect(await screen.findByText("Saved")).toBeInTheDocument();
  expect(picker()).toHaveFocus();
  expect(picker()).toHaveTextContent("Finance");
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
  await user.click(picker());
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
    expect.objectContaining({
      query: expect.objectContaining({ sort: "status", descending: false }),
    }),
  );
  const names = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.firstElementChild?.textContent);
  expect(names()).toEqual(["worker", "api", "backend"]);
  await user.click(screen.getByText("Status"));
  expect(host.evaluate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      query: expect.objectContaining({ sort: "status", descending: true }),
    }),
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
  expect(host.subscribe.mock.calls.at(-1)?.[0]).toMatchObject({
    follow: true,
    container: "second",
  });
  await user.click(screen.getByText("Stop"));
  await waitFor(() => expect(host.signals.at(-1)?.aborted).toBe(true));
  expect(screen.getByText("second log")).toBeVisible();
});

test("caps the UTF-8 log tail at 2,000 lines and one MiB", () => {
  expect(tail("gone\n" + "line\n".repeat(2000))).toBe("line\n".repeat(2000));
  expect(tail("gone\n" + "line\n".repeat(1999) + "partial")).not.toContain("gone");
  expect(tail("🌱".repeat(262145) + "!")).toBe("🌱".repeat(262143) + "!");
});

test("failed direct switches dispose the previous resources and logs immediately", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  await user.click(screen.getByText("Logs"));
  await screen.findByText("old log");
  const signal = host.signals.at(-1)!;
  await user.click(picker());
  let fail!: (e: Error) => void;
  host.call.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  await user.click(screen.getByRole("menuitemradio", { name: /context/ }));
  expect(signal.aborted).toBe(true);
  expect(screen.queryByText("api")).toBeNull();
  expect(screen.queryByText("old log")).toBeNull();
  fail(new Error("Cannot connect"));
  expect(await screen.findByText("Cannot connect")).toBeVisible();
  expect(await screen.findByText("Connections")).toBeVisible();
  expect(screen.queryByText("old log")).toBeNull();
});

test("manages saved names and confirms removal without interrupting the selected pod", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await user.click(await screen.findByText("api"));
  await user.click(screen.getByText("Logs"));
  await screen.findByText("old log");
  const signal = host.signals.at(-1)!;
  await user.click(picker());
  await user.click(screen.getByRole("menuitem", { name: /Manage clusters/ }));
  const manager = within(screen.getByRole("dialog", { name: "Manage clusters" }));
  expect(manager.getByText("new-cluster")).toBeVisible();
  await user.click(manager.getByLabelText("Edit old-cluster"));
  const field = manager.getByLabelText("Display name");
  await user.clear(field);
  host.call.mockRejectedValueOnce(new Error("Profile locked"));
  await user.type(field, "Billing{Enter}");
  expect(await manager.findByRole("alert")).toHaveTextContent("Profile locked");
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.click(manager.getByText("Save changes"));
  expect(host.call).toHaveBeenLastCalledWith({
    type: "editConnection",
    selection: {
      type: "google",
      account: "old",
      project: "prod",
      location: "us",
      cluster: "old",
      endpoint: "dns",
    },
    label: "Billing",
  });
  expect(picker()).toHaveTextContent("Billing");
  await user.click(manager.getByLabelText("Remove Billing"));
  await user.click(manager.getByText("Cancel"));
  expect(host.call).not.toHaveBeenCalledWith(expect.objectContaining({ type: "removeConnection" }));
  await user.click(manager.getByLabelText("Remove Billing"));
  host.call.mockResolvedValueOnce({ type: "removed" });
  await user.click(manager.getByText("Remove cluster"));
  expect(host.call).toHaveBeenLastCalledWith({
    type: "removeConnection",
    selection: expect.objectContaining({ account: "old", cluster: "old" }),
  });
  expect(picker()).not.toHaveTextContent("Billing");
  await user.click(manager.getByText("Add cluster"));
  expect(await screen.findByText("Kubeconfig")).toBeVisible();
  expect(screen.queryByLabelText("Forget old@example.org")).toBeNull();
  await user.keyboard("{Escape}");
  expect(picker()).toHaveFocus();
  expect(signal.aborted).toBe(false);
  expect(screen.getByText("old log")).toBeVisible();
});

test("adds a trusted context through the picker and offers to save it after connecting", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  render(<App host={host} />);
  await user.click(await screen.findByText("old-cluster"));
  await screen.findByText("api");
  await user.click(picker());
  await user.click(screen.getByRole("menuitem", { name: /Add cluster/ }));
  await user.click(await screen.findByText("Kubeconfig"));
  await user.click(screen.getByText("context"));
  expect(await screen.findByLabelText("Display name")).toHaveValue("context");
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.keyboard("{Enter}");
  await user.click(picker());
  expect(screen.getAllByRole("menuitemradio", { name: /context/ })).toHaveLength(1);
  expect(screen.queryByRole("menuitem", { name: /Save current/ })).toBeNull();
});

test("saves the current entry from Manage and edits its trusted context without switching", async () => {
  const user = userEvent.setup();
  const host = fixtureHost("desktop", false);
  host.call
    .mockResolvedValueOnce({ type: "capabilities", mode: "desktop", providers: ["kubeconfig"] })
    .mockResolvedValueOnce({
      type: "sources",
      accounts: [],
      sources: [
        {
          id: "file",
          label: "trusted",
          contexts: [
            { name: "context", namespace: "dev" },
            { name: "stage", namespace: "prod" },
          ],
        },
      ],
    });
  await connectUnsaved(user, host);
  const signal = host.signals[0];
  await user.click(picker());
  await user.click(screen.getByRole("menuitem", { name: /Manage clusters/ }));
  await user.click(screen.getByRole("button", { name: "Save current cluster" }));
  const field = screen.getByLabelText("Display name");
  await user.clear(field);
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.type(field, "Billing{Enter}");
  await user.click(picker());
  await user.click(screen.getByRole("menuitem", { name: /Manage clusters/ }));
  await user.click(screen.getByLabelText("Edit Billing"));
  await user.selectOptions(screen.getByRole("combobox", { name: /Context/ }), "stage");
  host.call.mockResolvedValueOnce({ type: "saved" });
  await user.click(screen.getByText("Save changes"));
  expect(host.call).toHaveBeenLastCalledWith({
    type: "editConnection",
    selection: { type: "local", source: "file", context: "context" },
    label: "Billing",
    context: "stage",
  });
  await user.click(screen.getByLabelText("Close"));
  expect(picker()).toHaveFocus();
  expect(picker()).toHaveTextContent("context");
  expect(picker()).not.toHaveTextContent("Billing");
  expect(signal.aborted).toBe(false);
  await user.click(picker());
  await user.click(screen.getByRole("menuitemradio", { name: /Billing.*stage/ }));
  expect(host.call).toHaveBeenCalledWith({
    type: "connect",
    selection: { type: "local", source: "file", context: "stage" },
  });
});

test("waits for a pending save before switching or disconnecting", async () => {
  const user = userEvent.setup();
  const host = fixtureHost();
  await connectUnsaved(user, host);
  const signal = host.signals[0];
  await openSave(user);
  let finish!: () => void;
  host.call.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({ type: "saved" });
    }),
  );
  const field = screen.getByLabelText("Display name");
  await user.clear(field);
  await user.type(field, "Finance{Enter}{Escape}");
  await user.click(picker());
  const other = screen.getByRole("menuitemradio", { name: /new-cluster/ });
  const disconnect = screen.getByRole("menuitem", { name: "Disconnect" });
  await user.click(other);
  await user.click(disconnect);
  expect(signal.aborted).toBe(false);
  expect(other).toBeDisabled();
  expect(disconnect).toBeDisabled();
  finish();
  expect(await screen.findByText("Saved")).toBeVisible();
  expect(picker()).toHaveTextContent("Finance");
  expect(disconnect).toBeEnabled();
  await user.click(other);
  expect(picker()).toHaveTextContent("new-cluster");
  expect(signal.aborted).toBe(true);
});

test.each([true, false])(
  "renaming preserves repeated spaces in the context (listed: %s)",
  async (listed) => {
    const user = userEvent.setup();
    const host = fixtureHost();
    const selection = { type: "local", source: "file", context: "prod  team" } as const;
    const contexts = [{ name: "prod team", namespace: "dev" }];
    if (listed) contexts.push({ name: "prod  team", namespace: "prod" });
    host.call
      .mockResolvedValueOnce({ type: "capabilities", mode: "desktop", providers: ["kubeconfig"] })
      .mockResolvedValueOnce({
        type: "sources",
        accounts: [],
        sources: [{ id: "file", label: "trusted", contexts }],
      })
      .mockResolvedValueOnce({
        type: "localChoices",
        adc: { id: "adc", label: "sample" },
        saved: [{ label: "Billing", selection }],
      });
    render(<App host={host} />);
    await user.click(await screen.findByText("Billing"));
    await screen.findByText("api");
    await user.click(picker());
    await user.click(screen.getByRole("menuitem", { name: /Manage clusters/ }));
    await user.click(screen.getByLabelText("Edit Billing"));
    const field = screen.getByLabelText("Display name");
    await user.clear(field);
    host.call.mockResolvedValueOnce({ type: "saved" });
    await user.type(field, "Finance{Enter}");
    expect(host.call).toHaveBeenLastCalledWith({
      type: "editConnection",
      selection,
      label: "Finance",
    });
    expect(picker()).toHaveTextContent("Finance");
  },
);
