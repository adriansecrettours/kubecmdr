import { test, expect } from "vitest";
import { podContainers } from "./podDetails";
test("matches status within each group", () => {
  const items = podContainers({
    spec: {
      containers: [{ name: "api" }, { name: "worker" }, { name: "missing" }],
      initContainers: [
        { name: "setup" },
        { name: "proxy", restartPolicy: "Always" },
      ],
      ephemeralContainers: [{ name: "debug" }],
    },
    status: {
      containerStatuses: [
        {
          name: "worker",
          ready: true,
          state: { running: {} },
          lastState: { terminated: { exitCode: 137 } },
        },
        { name: "api", state: { waiting: { reason: "CrashLoopBackOff" } } },
      ],
      initContainerStatuses: [
        { name: "setup", state: { terminated: { exitCode: 0 } } },
        { name: "proxy", state: { running: {} }, ready: true },
      ],
      ephemeralContainerStatuses: [
        { name: "debug", state: { running: {} }, ready: false },
      ],
    },
  });
  expect(items.filter((c) => c.failing).map((c) => c.name)).toEqual(["api"]);
  expect(items[2].status).toBeUndefined();
  expect(items[4].status?.ready).toBe(true);
  expect(items[5].group).toBe("ephemeral");
});
