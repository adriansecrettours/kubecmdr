import "@testing-library/jest-dom/vitest";
import { afterEach, test, expect, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { PodContainers } from "./PodContainers";
import { podContainers } from "./podDetails";
afterEach(cleanup);
function panel(value: string, open = vi.fn()) {
  const items = podContainers({
    spec: {
      containers: [
        {
          name: "api",
          env: [
            { name: "FIRST", value },
            { name: "SECOND", value: "second-value" },
            {
              name: "DB",
              valueFrom: { secretKeyRef: { name: "checkout-db", key: "url" } },
            },
          ],
          securityContext: { privileged: false },
          startupProbe: { initialDelaySeconds: 0 },
        },
      ],
      initContainers: [
        { name: "proxy", restartPolicy: "Always" },
        { name: "setup" },
      ],
      ephemeralContainers: [{ name: "debug", targetContainerName: "api" }],
    },
    status: {
      containerStatuses: [
        {
          name: "api",
          state: { waiting: { reason: "CrashLoopBackOff" } },
          lastState: { terminated: { exitCode: 137 } },
        },
      ],
      initContainerStatuses: [
        { name: "setup", state: { terminated: { exitCode: 0 } } },
      ],
    },
  });
  return (
    <PodContainers
      items={items}
      open={open}
      expanded={new Set(["api", "debug"])}
      toggle={vi.fn()}
    />
  );
}
test("opens failing api and routes previous logs", () => {
  const open = vi.fn();
  render(panel("test", open));
  fireEvent.click(screen.getByLabelText("Previous logs for api"));
  expect(open).toHaveBeenCalledWith("Logs", "api", true);
  expect(screen.getByText(/"privileged": false/)).toBeVisible();
  expect(screen.getByText(/"initialDelaySeconds": 0/)).toBeVisible();
  expect(screen.getByText("Target container")).toBeVisible();
  expect(screen.getAllByText(/Unknown/)[0]).toBeVisible();
});
test("masks refreshed literals", () => {
  const { rerender } = render(panel("first-value"));
  expect(screen.queryByText("first-value")).toBeNull();
  fireEvent.click(screen.getByLabelText("Reveal FIRST"));
  expect(screen.getByText("first-value")).toBeVisible();
  expect(screen.queryByText("second-value")).toBeNull();
  rerender(panel("replacement-value"));
  expect(screen.queryByText("replacement-value")).toBeNull();
  expect(screen.getByText(/checkout-db/)).toBeVisible();
});

test("shell_launch_and_navigate", () => {
  const onShell = vi.fn();
  const toggle = vi.fn();
  const state = {
    app: { running: {} },
    setup: { running: {} },
    proxy: { running: {} },
    debug: { running: {} },
    queued: { waiting: {} },
    finished: { terminated: { exitCode: 0 } },
  };
  const statuses = (names: (keyof typeof state)[]) =>
    names.map((name) => ({ name, state: state[name] }));
  const items = podContainers({
    spec: {
      containers: [{ name: "app" }, { name: "queued" }, { name: "finished" }],
      initContainers: [
        { name: "setup" },
        { name: "proxy", restartPolicy: "Always" },
      ],
      ephemeralContainers: [{ name: "debug" }],
    },
    status: {
      containerStatuses: statuses(["app", "queued", "finished"]),
      initContainerStatuses: statuses(["setup", "proxy"]),
      ephemeralContainerStatuses: statuses(["debug"]),
    },
  });
  const panel = (openShell?: (name: string) => void, limited = false) => (
    <PodContainers
      items={items}
      expanded={new Set()}
      toggle={toggle}
      open={vi.fn()}
      onShell={openShell}
      shellLimitReached={limited}
    />
  );
  const { rerender } = render(panel(onShell));
  for (const name of ["app", "setup", "proxy", "debug"]) {
    const row = within(
      screen.getByText(name, { selector: "strong" }).closest("section")!,
    );
    const summary = row.getByRole("button", { expanded: false });
    fireEvent.click(row.getByRole("button", { name: "Start Pod Shell" }));
    expect(onShell).toHaveBeenLastCalledWith(name);
    expect(summary).toHaveAttribute("aria-expanded", "false");
  }
  expect(toggle).not.toHaveBeenCalled();
  for (const name of ["queued", "finished"]) {
    const row = within(
      screen.getByText(name, { selector: "strong" }).closest("section")!,
    );
    const start = row.getByRole("button", { name: "Start Pod Shell" });
    expect(start).toBeDisabled();
    expect(start).toHaveAccessibleDescription(
      "The container must be running to start a shell.",
    );
  }
  rerender(panel(onShell, true));
  const app = within(
    screen.getByText("app", { selector: "strong" }).closest("section")!,
  );
  const launch = app.getByRole("button", { name: "Start Pod Shell" });
  expect(launch).toBeDisabled();
  expect(launch).toHaveAccessibleDescription(
    /Local browser limit of two shells/,
  );
  expect(app.getByText(/Close an active or connecting shell/)).toBeVisible();
  rerender(panel());
  expect(screen.queryByRole("button", { name: "Start Pod Shell" })).toBeNull();
});
