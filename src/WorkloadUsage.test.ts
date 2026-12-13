import { expect, it } from "vitest";
import { allocation } from "./WorkloadUsage";

it("includes sidecars and pod overhead when comparing startup and steady requests", () => {
  const spec = {
    initContainers: [
      { restartPolicy: "Always", resources: { requests: { cpu: "250m" } } },
      { resources: { requests: { cpu: "1" } } },
    ],
    containers: [{ resources: { requests: { cpu: "500m" } } }],
    overhead: { cpu: "50m" },
  };
  expect(allocation(spec, "cpu", "requests")).toBeCloseTo(1300);
  expect(
    allocation(
      { ...spec, initContainers: spec.initContainers.slice(0, 1) },
      "cpu",
      "requests",
    ),
  ).toBeCloseTo(800);
});

it("omits incomplete limits and respects a pod-level override", () => {
  const spec = {
    containers: [{ resources: { limits: { memory: "512Mi" } } }, {}],
    overhead: { memory: "128Mi" },
  };
  expect(allocation(spec, "memory", "limits")).toBeNull();
  expect(
    allocation(
      { ...spec, resources: { limits: { memory: "1Gi" } } },
      "memory",
      "limits",
    ),
  ).toBe(1152);
});
