import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { fixtureHost } from "./fixtureHost.test-support";
afterEach(cleanup);

test.each(["desktop", "localWeb", "hosted"] as const)(
  "opens the kubecmdr license from the %s Connections footer",
  async (mode) => {
    const user = userEvent.setup();
    render(<App host={fixtureHost(mode)} />);
    await screen.findByRole("heading", { name: "Connections" });
    const home = within(screen.getByRole("main"));
    const notice = home.getByText(/Business Source License 1.1/, { selector: "summary" });
    expect(notice.closest("footer")).toHaveTextContent("© 2026 Dadasco sp. z o.o.");
    notice.focus();
    expect(notice).toHaveFocus();
    await user.click(notice);
    const terms = home.getByText(/Covenants of Licensor/, { selector: "pre" });
    expect(terms).toBeVisible();
    expect(terms).toHaveTextContent("Licensor: Dadasco sp. z o.o.");
    expect(terms).toHaveTextContent("Licensed Work: kubecmdr");
    expect(terms).toHaveTextContent("2029-12-10");
  },
);

test.each(["desktop", "localWeb", "hosted"] as const)(
  "uses the correct title bar in %s while opening and after a startup error",
  async (mode) => {
    const host = fixtureHost(mode);
    const session = mode === "desktop" ? undefined : { signal: new AbortController().signal, mode };
    host.call.mockRejectedValueOnce(new Error("Cannot open profile"));
    render(<App host={{ ...host, session }} />);
    const header = screen.getByRole("banner");
    expect(header.getAttribute("data-tauri-drag-region")).toBe(mode === "desktop" ? "" : null);
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot open profile");
    expect(header).toBeVisible();
    expect(header.querySelector(".guard")).toBeNull();
  },
);

test.each(["desktop", "localWeb", "hosted"] as const)(
  "limits providers in %s and cancels sign-in",
  async (mode) => {
    const host = fixtureHost(mode, false);
    const user = userEvent.setup();
    render(<App host={host} />);
    await screen.findByText("old@example.org");
    const header = screen.getByRole("banner");
    expect(header.hasAttribute("data-tauri-drag-region")).toBe(mode === "desktop");
    expect(header).not.toHaveTextContent("Desktop");
    expect(host.call).not.toHaveBeenCalledWith(expect.objectContaining({ type: "connect" }));
    if (mode === "hosted") {
      expect(screen.queryByText("Kubeconfig")).toBeNull();
      expect(screen.queryByText(/Default Credentials/)).toBeNull();
      expect(host.call).not.toHaveBeenCalledWith({ type: "localChoices" });
    } else {
      await user.click(screen.getByText(/Default Credentials/));
      expect(screen.getByText("/sample/adc.json")).toBeVisible();
      expect(!!screen.queryByText("Choose ADC file")).toBe(mode === "desktop");
      await user.click(screen.getByText("Kubeconfig"));
      expect(screen.getByText("context")).toBeVisible();
      await user.click(screen.getByText("Google Sign-In"));
    }
    await user.click(screen.getByText("Sign in with Google"));
    expect(host.openSignIn).toHaveBeenCalledWith(expect.objectContaining({ id: "login" }));
    await user.click(await screen.findByText("Cancel sign-in"));
    await waitFor(() =>
      expect(host.call).toHaveBeenCalledWith({ type: "signInCancel", attempt: "login" }),
    );
  },
);

test("handles permission errors, manual project, partial results and endpoint choice", async () => {
  const host = fixtureHost();
  const user = userEvent.setup();
  render(<App host={host} />);
  await user.click(await screen.findByText("old@example.org"));
  expect(await screen.findByText(/Project access denied/)).toBeVisible();
  await user.type(screen.getByLabelText("Project ID"), "custom");
  await user.click(screen.getByText("Find clusters"));
  expect(await screen.findByText(/Partial results.*eu/)).toBeVisible();
  await user.click(screen.getByText("found"));
  expect(screen.getByLabelText("Endpoint")).toHaveValue("dns");
  await user.selectOptions(screen.getByLabelText("Endpoint"), "ip");
  await user.click(screen.getByText("Connect"));
  expect(host.call).toHaveBeenCalledWith({
    type: "connect",
    selection: {
      type: "google",
      account: "old",
      project: "custom",
      cluster: "found",
      location: "us",
      endpoint: "ip",
    },
  });
});

test("warns before removing a local account and its saved targets", async () => {
  const host = fixtureHost("localWeb");
  const user = userEvent.setup();
  render(<App host={host} />);
  await user.click(await screen.findByLabelText("Forget old@example.org"));
  expect(screen.getByText(/disconnects all sessions/)).toBeVisible();
  await user.click(screen.getByText("Forget account"));
  await waitFor(() => expect(screen.queryByText("old-cluster")).toBeNull());
  expect(screen.getByText("new-cluster")).toBeVisible();
});

test("opens only an explicitly selected kubeconfig context", async () => {
  const host = fixtureHost("desktop", false);
  const user = userEvent.setup();
  render(<App host={host} />);
  await screen.findByText("old@example.org");
  await user.click(screen.getByText("Kubeconfig"));
  await user.click(screen.getByText("Choose kubeconfig"));
  expect(host.pickFile).toHaveBeenCalledWith("kubeconfig");
  await user.click(screen.getByText("context"));
  expect(host.call).toHaveBeenCalledWith({
    type: "connect",
    selection: { type: "local", source: "file", context: "context" },
  });
  const header = screen.getByRole("banner");
  const trigger = await within(header).findByRole("button", { name: /^Cluster / });
  expect(within(trigger).getByTitle("context")).toBeVisible();
  expect(trigger).toHaveTextContent(/^context$/);
  expect(trigger).toHaveAccessibleName("Cluster context");
  expect(within(header).queryByTitle(/trusted/)).toBeNull();
  await user.click(trigger);
  const current = screen.getByRole("menuitemradio", { checked: true, name: /context/ });
  expect(within(current).getByText("trusted")).toBeVisible();
  expect(screen.getByRole("menuitem", { name: /Manage clusters/ })).toBeVisible();
  expect(header).toHaveAttribute("data-tauri-drag-region", "");
  expect(header.querySelector("[data-tauri-drag-region]")).toBeNull();
});

test("keeps hosted clusters in the tab and clears them on sign out", async () => {
  const user = userEvent.setup();
  const host = { ...fixtureHost("hosted"), openSignIn: undefined };
  render(<App host={host} />);
  await user.click(await screen.findByText("old@example.org"));
  await user.type(await screen.findByLabelText("Project ID"), "prod");
  await user.type(screen.getByLabelText("Location"), "us");
  await user.type(screen.getByLabelText("Cluster name"), "finance");
  await user.click(screen.getByText("Connect"));
  const header = within(screen.getByRole("banner"));
  const trigger = await header.findByRole("button", { name: /^Cluster / });
  expect(within(trigger).getByTitle("finance")).toBeVisible();
  expect(trigger).toHaveTextContent(/^finance$/);
  expect(trigger).toHaveAccessibleName("Cluster finance");
  expect(header.queryByTitle(/old@example.org|prod|DNS/)).toBeNull();
  expect(header.getByRole("button", { name: "Sign out" })).toBeVisible();
  await user.click(trigger);
  const current = screen.getByRole("menuitemradio", { checked: true });
  expect(within(current).getByText("old@example.org · prod / us / DNS")).toBeVisible();
  expect(screen.queryByText("context")).toBeNull();
  await user.click(screen.getByRole("menuitem", { name: /Save current cluster/ }));
  await user.click(screen.getByRole("button", { name: "Save connection" }));
  await user.click(header.getByRole("button", { name: /^Cluster / }));
  await user.click(screen.getByRole("menuitem", { name: "Disconnect" }));
  await user.click(await screen.findByText("finance"));
  await screen.findByText("api");
  expect(host.call).not.toHaveBeenCalledWith(
    expect.objectContaining({
      type: expect.stringMatching(/localChoices|saveConnection|editConnection|removeConnection/),
    }),
  );
  await user.click(header.getByRole("button", { name: /^Cluster / }));
  await user.click(screen.getByRole("menuitem", { name: "Disconnect" }));
  await screen.findByText("finance");
  let complete!: () => void;
  host.call.mockReturnValueOnce(
    new Promise((resolve) => {
      complete = () => resolve({ type: "connected", connection: "late", namespace: "default" });
    }),
  );
  await user.click(screen.getByText("finance"));
  host.call.mockResolvedValueOnce({ type: "loggedOut" });
  await user.click(screen.getByLabelText("Sign out"));
  expect(await screen.findByText(/signed out/)).toBeVisible();
  await act(async () => complete());
  expect(screen.queryByText("finance")).toBeNull();
});

test("activates only the displayed ADC and accepts a known GKE target", async () => {
  const host = fixtureHost("desktop", false);
  const user = userEvent.setup();
  render(<App host={host} />);
  await screen.findByText("old@example.org");
  await user.click(screen.getByText(/Default Credentials/));
  await user.click(screen.getByText("Use ADC"));
  expect(host.call).toHaveBeenCalledWith({ type: "activateAdc", source: "adc" });
  await user.type(await screen.findByLabelText("Project ID"), "manual");
  await user.type(screen.getByLabelText("Location"), "us");
  await user.type(screen.getByLabelText("Cluster name"), "target");
  await user.click(screen.getByText("Connect"));
  expect(host.call).toHaveBeenCalledWith({
    type: "connect",
    selection: {
      type: "google",
      account: "old",
      project: "manual",
      cluster: "target",
      location: "us",
      endpoint: "dns",
    },
  });
});

test("keeps the YAML viewer available when the hosted operator disables editing", async () => {
  const user = userEvent.setup();
  const host = fixtureHost("hosted");
  render(<App host={host} />);
  await user.click(await screen.findByText("old@example.org"));
  await user.type(await screen.findByLabelText("Project ID"), "custom");
  await user.click(screen.getByText("Find clusters"));
  await user.click(await screen.findByText("found"));
  await user.click(screen.getByText("Connect"));
  await user.click(await screen.findByRole("button", { name: "api" }));
  await user.click(screen.getByRole("button", { name: "YAML" }));
  expect(await screen.findByText("YAML editing is unavailable in this session.")).toBeVisible();
  expect(screen.getByRole("banner")).toHaveTextContent("YAML editing disabled");
  expect(screen.getByRole("button", { name: "Copy YAML" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Edit YAML" })).toBeNull();
  expect(host.call).not.toHaveBeenCalledWith(expect.objectContaining({ type: "beginYaml" }));
});

test("Mac sign-in opens the browser once and reaches the project picker without import", async () => {
  const host = fixtureHost("desktop", false);
  const user = userEvent.setup();
  render(<App host={{ ...host, oauthStatus: async () => [false, true, true] }} />);
  await user.click(await screen.findByText("Google Sign-In"));
  expect(screen.getByText("Advanced")).toBeVisible();
  expect(screen.getByText("Import client")).not.toBeVisible();
  host.call
    .mockResolvedValueOnce({ type: "signInStart", attempt: { id: "issued", url: "" } })
    .mockResolvedValueOnce({
      type: "signInStatus",
      account: { id: "new", label: "new@example.org", provider: "google" },
    });
  await user.click(screen.getByText("Sign in with Google"));
  expect(host.openSignIn).toHaveBeenCalledOnce();
  expect(await screen.findByText("Project ID")).toBeVisible();
});

test("Mac import cancellation keeps a broken override until explicitly reset", async () => {
  const host = fixtureHost("desktop", false);
  let custom = true;
  const user = userEvent.setup();
  render(
    <App
      host={{
        ...host,
        oauthStatus: async () => [custom, !custom, true],
        resetOAuthClient: async () => {
          custom = false;
        },
      }}
    />,
  );
  await user.click(await screen.findByText("Google Sign-In"));
  expect(screen.getByText(/Custom client unavailable/)).toBeVisible();
  expect(screen.getByText("Sign in with Google")).toBeDisabled();
  await user.click(screen.getByText("Advanced"));
  await user.click(screen.getByText("Import client"));
  expect(host.pickFile).toHaveBeenCalledWith("oauth");
  expect(screen.getByText(/Custom client unavailable/)).toBeVisible();
  await user.click(screen.getByText("Use built-in client"));
  expect(await screen.findByText("Using the built-in client.")).toBeVisible();
  expect(screen.getByText("Sign in with Google")).toBeEnabled();
});

test("unconfigured Mac builds explain how to enable sign-in", async () => {
  const user = userEvent.setup();
  render(<App host={{ ...fixtureHost(), oauthStatus: async () => [false, false, false] }} />);
  await user.click(await screen.findByText("Google Sign-In"));
  expect(screen.getByText(/No built-in client/)).toBeVisible();
  expect(screen.getByText("Sign in with Google")).toBeDisabled();
});

test("Mac sign-in refreshes recovery instructions when the custom file disappears", async () => {
  const host = fixtureHost("desktop", false);
  let available = true;
  const user = userEvent.setup();
  render(<App host={{ ...host, oauthStatus: async () => [true, available, true] }} />);
  await user.click(await screen.findByText("Google Sign-In"));
  available = false;
  host.call.mockRejectedValueOnce(new Error("Missing file"));
  await user.click(screen.getByText("Sign in with Google"));
  expect(await screen.findByText(/Custom client unavailable/)).toBeVisible();
  expect(screen.getByText("Sign in with Google")).toBeDisabled();
  expect(host.openSignIn).not.toHaveBeenCalled();
});
