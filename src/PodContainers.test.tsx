import "@testing-library/jest-dom/vitest";
import { afterEach, test, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
