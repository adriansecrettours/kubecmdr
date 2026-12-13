import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fixtureHost } from "./fixtureHost.test-support";
import { FilePreview } from "./FilePreview";
import { PodFiles } from "./PodFiles";

afterEach(cleanup);
const object = {
  view: {
    connection: "cluster",
    generation: 1,
    resource: "pods",
    namespace: "default",
  },
  uid: "uid",
  name: "api",
  namespace: "default",
};
const selectedPath = () =>
  screen.getByLabelText("Path").querySelector("[aria-current]")?.getAttribute("title");
const button = (name: string) => screen.getByRole("button", { name });
const row = (name: string) => within(screen.getByRole("table")).getByRole("button", { name });
async function start(mode: "desktop" | "hosted" = "desktop", enable = true) {
  const host = fixtureHost(mode);
  const user = userEvent.setup();
  render(<PodFiles host={host} object={object} names={["first", "second"]} />);
  if (enable) {
    await user.click(await screen.findByText("Enable Files"));
    await screen.findByRole("table");
  }
  return { host, user, execCalls: host.subscribe.mock.calls };
}
it("requires consent", async () => {
  const { execCalls } = await start("desktop", false);
  await screen.findByText("Enable Files");
  expect(screen.getByText(/service account tokens/i)).toBeVisible();
  expect(execCalls).toHaveLength(0);
});
it("respects operator policy", async () => {
  const { execCalls } = await start("hosted", false);
  await screen.findByText(/disabled.*operator/i);
  expect(execCalls).toHaveLength(0);
});
it("expands without selecting", async () => {
  const { user } = await start();
  await user.click(button("Expand etc"));
  expect(button("Expand nginx")).toBeVisible();
  expect(selectedPath()).toBe("/");
  expect(row("data.bin")).toBeVisible();
});
it("keeps tree and summary aligned", async () => {
  const { user, execCalls } = await start();
  await user.click(row("etc"));
  await user.click(
    within(screen.getByLabelText("File tree")).getByRole("button", {
      name: "nginx",
    }),
  );
  expect(selectedPath()).toBe("/etc/nginx");
  expect(screen.getByText(/1 folder · 1 file · 2 KiB/)).toBeVisible();
  expect(execCalls.map(([r]) => r.type === "podFiles" && r.action)).toEqual([
    "list",
    "list",
    "list",
  ]);
  await user.click(row("conf.d"));
  expect(screen.getByText(/empty/i)).toBeVisible();
  await user.click(within(screen.getByLabelText("Path")).getByRole("button", { name: "etc" }));
  expect(selectedPath()).toBe("/etc");
  await user.click(row("socket"));
  expect(execCalls).toHaveLength(4);
});
it("ignores late totals", async () => {
  const { user, host } = await start();
  let resolve!: () => void;
  const wait = new Promise<void>((r) => (resolve = r));
  const original = host.subscribe.getMockImplementation()!;
  host.subscribe.mockImplementationOnce(async function* () {
    await wait;
    yield {
      sequence: 1,
      generation: 1,
      subscription: "m",
      payload: { type: "podFiles", result: { type: "usage", kib: 999 } },
    };
  });
  await user.click(button("Calculate total size"));
  const signal = host.subscribe.mock.calls[1][1];
  await user.click(row("etc"));
  expect(signal.aborted).toBe(true);
  await act(async () => resolve());
  expect(screen.queryByText("999 KiB")).toBeNull();
  host.subscribe.mockImplementation(original);
});
it("retries a timed out usage request", async () => {
  const { user, host } = await start();
  host.subscribe.mockImplementationOnce(async function* () {
    throw { code: "filesTimeout" };
  });
  await user.click(button("Calculate total size"));
  expect(screen.getByRole("alert")).toBeVisible();
  await user.click(button("Retry"));
  await screen.findByText("999 KiB");
  await user.click(button("Refresh"));
  expect(screen.queryByText("999 KiB")).toBeNull();
});
it("counts visible bytes and isolates containers", async () => {
  const { user, execCalls } = await start();
  expect(screen.getByText(/8 B in files/)).toBeVisible();
  await user.click(screen.getByLabelText("Show hidden"));
  expect(row(".hidden")).toBeVisible();
  expect(screen.getByText(/18 B in files/)).toBeVisible();
  await user.click(row("etc"));
  await user.selectOptions(screen.getByLabelText("Container"), "second");
  expect(selectedPath()).toBe("/");
  expect(execCalls[2][0]).toMatchObject({ path: "/", container: "second" });
});
it("refreshes only the current folder and keeps ancestors navigable", async () => {
  const { user, execCalls } = await start();
  await user.click(row("etc"));
  await user.click(row("nginx"));
  await user.click(button("Refresh"));
  expect(execCalls).toHaveLength(4);
  expect(execCalls.at(-1)?.[0]).toMatchObject({
    action: "list",
    path: "/etc/nginx",
  });
  expect(
    within(screen.getByLabelText("File tree")).getByRole("button", {
      name: "nginx",
    }),
  ).toHaveAttribute("aria-current", "true");
  await user.click(within(screen.getByLabelText("Path")).getByRole("button", { name: "etc" }));
  expect(row("nginx")).toBeVisible();
});
it("cancels a pending expansion and explicit total", async () => {
  const { host, user, execCalls } = await start();
  host.subscribe.mockImplementation(async function* (_, signal) {
    await new Promise((resolve) => signal.addEventListener("abort", resolve));
  });
  await user.click(button("Expand etc"));
  await user.click(button("Collapse etc"));
  expect(execCalls[1][1].aborted).toBe(true);
  await user.click(button("Calculate total size"));
  await user.click(button("Cancel"));
  expect(execCalls[2][1].aborted).toBe(true);
  expect(button("Calculate total size")).toBeVisible();
});
it("distinguishes partial and hidden-only folders from empty ones", async () => {
  const { host, user } = await start();
  host.subscribe.mockImplementationOnce(async function* () {
    yield {
      sequence: 1,
      generation: 1,
      subscription: "m",
      payload: {
        type: "podFiles",
        result: {
          type: "listing",
          entries: [{ name: ".private", kind: "regular", bytes: 1, modified: 0 }],
          partial: true,
        },
      },
    };
  });
  await user.click(row("etc"));
  expect(screen.getByText("Only hidden entries.")).toBeVisible();
  expect(screen.getAllByText("Partial listing").length).toBeGreaterThan(0);
  await user.click(screen.getByLabelText("Show hidden"));
  expect(row(".private")).toBeVisible();
  const modified = row(".private").closest("tr")?.querySelector("time");
  expect(modified).toHaveAttribute("datetime", "1970-01-01T00:00:00.000Z");
  expect(modified).toHaveTextContent(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:00 [A-Z]+/);
});
it.each([
  ["current", "link"],
  ["socket", "special"],
  ["data.bin", "regular"],
] as const)("refreshes metadata while retaining %s", async (name, kind) => {
  const { host, user, execCalls } = await start();
  const parent = kind === "regular" ? "/" : "/etc";
  if (parent !== "/") await user.click(row("etc"));
  await user.click(row(name));
  const path = selectedPath();
  host.subscribe.mockImplementationOnce(async function* () {
    yield {
      sequence: 1,
      generation: 1,
      subscription: "m",
      payload: {
        type: "podFiles",
        result: {
          type: "listing",
          entries: [{ name, kind, bytes: 539, modified: 0 }],
          partial: false,
        },
      },
    };
  });
  const index = execCalls.length;
  await user.click(button("Refresh"));
  expect(selectedPath()).toBe(path);
  expect(execCalls[index][0]).toMatchObject({ action: "list", path: parent });
  expect(execCalls).toHaveLength(index + (kind === "regular" ? 2 : 1));
  if (kind === "regular") expect(execCalls.at(-1)?.[0]).toMatchObject({ action: "preview", path });
  expect(screen.getByText(/539 B/)).toBeVisible();
});
it("reports a missing entry after refresh without reading it", async () => {
  const { host, user, execCalls } = await start();
  await user.click(row("data.bin"));
  host.subscribe.mockImplementationOnce(async function* () {
    yield {
      sequence: 1,
      generation: 1,
      subscription: "m",
      payload: { type: "podFiles", result: { type: "listing", entries: [], partial: false } },
    };
  });
  await user.click(button("Refresh"));
  expect(selectedPath()).toBe("/data.bin");
  expect(screen.getByRole("alert")).toHaveTextContent(/no longer|not found|missing/i);
  expect(execCalls.at(-1)?.[0]).toMatchObject({ action: "list", path: "/" });
});

it("renders text safely", async () => {
  const { user } = await start();
  await user.click(row("etc"));
  await user.click(row("nginx"));
  await user.click(row("nginx.conf"));
  const container = screen.getByRole("region", { name: "File preview" });
  expect(container.querySelector("script")).toBeNull();
  expect(container).toHaveTextContent("<script>alert(1)</script>");
  expect(container).toHaveTextContent("/etc/nginx/nginx.conf");
  expect(container).toHaveTextContent("2 KiB");
  expect(container.querySelector("[aria-hidden]")?.textContent).toBe("1\n2");
});
it("shows binary metadata without a text preview", async () => {
  const { user } = await start();
  await user.click(row("data.bin"));
  const pane = screen.getByRole("region", { name: "File preview" });
  expect(pane).toHaveTextContent(/binary/i);
  expect(pane).toHaveTextContent("8 B");
  expect(pane.querySelector("pre")).toBeNull();
});
it.each([
  ["missing shell", "filesNoShell", /shell unavailable/i],
  ["exec denial", "filesExecDenied", /pods\/exec/i],
  ["missing tools", "filesNoTools", /tools/i],
  ["path denial", "filesPathDenied", /permission/i],
])("explains %s", async (_, code, message) => {
  const { host, user } = await start();
  host.subscribe.mockImplementationOnce(async function* () {
    throw { code, message: "private diagnostic" };
  });
  await user.click(row("etc"));
  expect(screen.getByText(message)).toBeVisible();
  expect(screen.getByRole("alert")).not.toHaveTextContent("private");
  await user.click(button("Retry"));
  expect(row("nginx")).toBeVisible();
});
it("pages truncated YAML locally with continuous line numbers", async () => {
  const user = userEvent.setup();
  const text = "key: true\n".repeat(500) + "last: <script>";
  const { container } = render(
    <FilePreview path="/config.yaml" result={{ type: "text", text, truncated: true }} />,
  );
  expect(screen.getByText(/truncated/i)).toBeVisible();
  expect(container.querySelector(".yaml-key")).toHaveTextContent("key");
  expect(container).not.toHaveTextContent("last");
  await user.click(button("Next"));
  expect(container.querySelector(".yaml-key")).toHaveTextContent("last");
  expect(container).toHaveTextContent("501");
  expect(container.querySelector("script")).toBeNull();
  await user.click(button("Previous"));
  expect(container).not.toHaveTextContent("last");
});
