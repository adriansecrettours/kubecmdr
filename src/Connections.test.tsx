import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Mode, ResultOf } from "./host";
import { readFileSync } from "node:fs";
import { App } from "./App";
import { fixtureHost } from "./fixtureHost.test-support";
afterEach(cleanup);

test.each([
  ["desktop", "Win32", "12px"],
  ["desktop", "MacIntel", "92px"],
  ["localWeb", "MacIntel", "12px"],
  ["hosted", "MacIntel", "12px"],
] as const)("reserves space for window controls in %s on %s", async (mode, platform, padding) => {
  const mock = vi.spyOn(Navigator.prototype, "platform", "get").mockReturnValue(platform);
  const style = document.createElement("style");
  // jsdom cannot resolve custom properties in shorthand padding.
  style.textContent = readFileSync("src/app.css", "utf8").replaceAll("var(--inset)", "12px");
  document.head.append(style);
  try {
    render(<App host={fixtureHost(mode)} />);
    await screen.findByRole("heading", { name: "Connections" });
    expect(getComputedStyle(screen.getByRole("banner")).paddingLeft).toBe(padding);
  } finally {
    style.remove();
    mock.mockRestore();
  }
});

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

describe("OIDC storage", () => {
  const name = "Save refreshed OIDC tokens to kubeconfig";
  function setup(mode: Mode = "desktop") {
    const host = fixtureHost(mode, false);
    const original = host.call.getMockImplementation()!;
    const info: ResultOf<"oidcInfo"> = {
      type: "oidcInfo",
      snapshot: "displayed",
      revoked: false,
      eligible: true,
      share: false,
      revision: 0,
      reason: null,
      issuer: "https://example.org",
      state: "ready",
    };
    host.call.mockImplementation(async (cmd) => {
      if (cmd.type === "sources") {
        const contexts = ["exec", "static", "team", "second"].map((name) => ({
          name,
          namespace: "dev",
        }));
        return {
          type: "sources",
          accounts: [],
          sources: [{ id: "file", label: "config", contexts }],
        };
      }
      if (cmd.type === "localChoices")
        return {
          type: "localChoices",
          adc: { id: "adc", label: "adc" },
          saved: [
            {
              label: "Team",
              selection: { type: "local", source: "file", context: "team" },
            },
          ],
        };
      if (cmd.type === "oidcInfo") {
        if (cmd.context === "exec") throw { code: "unsupported_auth" };
        if (cmd.context !== "static") return { ...info };
      }
      if (cmd.type === "oidcSet") {
        if (info.revision !== cmd.expected)
          throw { code: "oidcConsentChanged", message: "Consent changed." };
        info.share = cmd.share;
        info.revision++;
        return { type: "oidcDone" };
      }
      if (cmd.type === "removeConnection") return { type: "removed" };
      return original(cmd);
    });
    const user = userEvent.setup();
    render(<App host={host} />);
    return { user, host, info };
  }

  test("finds one default file control above mixed contexts and updates immediately", async () => {
    const { user, host } = setup();
    await user.click(await screen.findByText("Kubeconfig"));
    const box = await screen.findByRole("checkbox", { name });
    expect(box).not.toBeChecked();
    expect(
      box.compareDocumentPosition(screen.getByText("exec")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByText("Applies to all OIDC users in this file. Other tools can reuse the tokens."),
    ).toBeVisible();
    expect(
      screen.getByText("When off, new tokens stay private. Rotation may require kubectl sign-in."),
    ).toBeVisible();
    expect(host.call).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "oidcInfo", context: "second" }),
    );
    const original = host.call.getMockImplementation()!;
    let release!: () => void;
    host.call.mockImplementationOnce(async (cmd) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return original(cmd);
    });
    await user.click(box);
    expect(box).toBeDisabled();
    expect(host.call).toHaveBeenCalledWith({
      type: "oidcSet",
      source: "file",
      share: true,
      expected: 0,
    });
    await act(async () => release());
    expect(box).toBeChecked();
    await user.click(box);
    expect(host.call).toHaveBeenCalledWith({
      type: "oidcSet",
      source: "file",
      share: false,
      expected: 1,
    });
  });

  test("uses the host's read-only reason outside the folder even for a config label", async () => {
    const { user, info } = setup("localWeb");
    info.eligible = false;
    info.reason = "Outside ~/.kube";
    await user.click(await screen.findByText("Kubeconfig"));
    expect(await screen.findByText(info.reason)).toBeVisible();
    expect(screen.queryByRole("checkbox", { name })).toBeNull();
    expect(screen.getByText("OIDC storage · Private")).toBeVisible();
  });

  test("allows disabling sharing after an opted-in file becomes ineligible", async () => {
    const { user, info, host } = setup();
    info.eligible = false;
    info.share = true;
    info.reason = "Unsafe permissions.";
    await user.click(await screen.findByText("Kubeconfig"));
    const control = await screen.findByRole("checkbox", { name });
    expect(control).toBeChecked();
    expect(screen.getByText(/Unsafe permissions/)).toBeVisible();
    await user.click(control);
    expect(host.call).toHaveBeenCalledWith({
      type: "oidcSet",
      source: "file",
      expected: 0,
      share: false,
    });
    expect(await screen.findByText("OIDC storage · Private")).toBeVisible();
    expect(screen.queryByRole("checkbox", { name })).toBeNull();
  });

  test("reports unavailable storage safely when all OIDC status reads fail", async () => {
    const { user, host } = setup();
    const panel = await screen.findByText("Kubeconfig");
    const original = host.call.getMockImplementation()!;
    host.call.mockImplementation(async (cmd) => {
      if (cmd.type === "oidcInfo" && ["team", "second"].includes(cmd.context))
        throw { code: "keychain", message: "private diagnostic" };
      return original(cmd);
    });
    await user.click(panel);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not check OIDC token sharing");
    expect(screen.queryByText(/private diagnostic/)).toBeNull();
    expect(screen.queryByRole("checkbox", { name })).toBeNull();
    expect(screen.getByText("team").closest("button")).toBeEnabled();
  });

  test("skips unsupported authentication without warning for a non-OIDC file", async () => {
    const { user, host } = setup();
    const panel = await screen.findByText("Kubeconfig");
    const original = host.call.getMockImplementation()!;
    host.call.mockImplementation(async (cmd) => {
      if (cmd.type === "oidcInfo" && cmd.context !== "static")
        throw { code: "unsupported_auth" };
      return original(cmd);
    });
    await user.click(panel);
    expect(host.call).toHaveBeenCalledWith({ type: "oidcInfo", source: "file", context: "second" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("checkbox", { name })).toBeNull();
  });

  test("reloads consent after a conflict before another change", async () => {
    const { user, host, info } = setup();
    await user.click(await screen.findByText("Kubeconfig"));
    const box = await screen.findByRole("checkbox", { name });
    info.revision = 8;
    info.share = true;
    await user.click(box);
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(box).toBeChecked();
    await user.click(box);
    expect(host.call).toHaveBeenCalledWith({
      type: "oidcSet",
      source: "file",
      share: false,
      expected: 8,
    });
  });

  test("tracks saved entry context, ignores stale replies and preserves consent on shortcut removal", async () => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    const { user, host, info } = setup();
    info.share = true;
    await user.click(await screen.findByText("Team"));
    await user.click(await screen.findByRole("button", { name: /^Cluster / }));
    await user.click(screen.getByRole("menuitem", { name: /Manage clusters/ }));
    await user.click(screen.getByLabelText("Edit Team"));
    expect(await screen.findByRole("checkbox", { name })).toBeChecked();
    const select = screen.getByRole("combobox");
    let late!: () => void;
    host.call.mockReturnValueOnce(
      new Promise((resolve) => {
        late = () => resolve({ ...info });
      }),
    );
    await user.selectOptions(select, "second");
    await user.selectOptions(select, "static");
    await act(async () => late());
    expect(screen.queryByRole("checkbox", { name })).toBeNull();
    await user.click(screen.getByText("Cancel"));
    await user.click(screen.getByLabelText("Remove Team"));
    await user.click(screen.getByText("Remove cluster"));
    expect(host.call).toHaveBeenCalledWith(expect.objectContaining({ type: "removeConnection" }));
    expect(host.call).not.toHaveBeenCalledWith(expect.objectContaining({ type: "oidcSet" }));
  });

  test("is absent in hosted mode", async () => {
    const { host } = setup("hosted");
    await screen.findByText("Sign in with Google");
    expect(screen.queryByText(name)).toBeNull();
    expect(host.call).not.toHaveBeenCalledWith(expect.objectContaining({ type: "oidcInfo" }));
  });
});
