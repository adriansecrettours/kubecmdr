import type { Resource } from "./host";
import { record, text } from "./resourceValues";
export function list(v: unknown): Resource[] {
  return Array.isArray(v) ? v.map(record) : [];
}
export type PodContainer = {
  group: "app" | "init" | "ephemeral";
  name: string;
  spec: Resource;
  status?: Resource;
  failing: boolean;
};
const groups = [
  ["app", "containers", "containerStatuses"],
  ["init", "initContainers", "initContainerStatuses"],
  ["ephemeral", "ephemeralContainers", "ephemeralContainerStatuses"],
] as const;
export function podContainers(pod: Resource): PodContainer[] {
  return groups.flatMap(([group, key, statusKey]) => {
    const statuses = new Map(
      list(record(pod.status)[statusKey]).map((s) => [s.name, s]),
    );
    return list(record(pod.spec)[key]).flatMap((spec) => {
      const name = text(spec.name);
      if (!name) return [];
      const status = statuses.get(name);
      const state = record(status?.state);
      const reason = text(record(state.waiting).reason);
      const exit = record(state.terminated);
      const failing = Boolean(
        (reason &&
          !["ContainerCreating", "PodInitializing"].includes(reason)) ||
        (typeof exit.exitCode === "number" && exit.exitCode !== 0) ||
        (state.running &&
          status?.ready === false &&
          (group === "app" || spec.restartPolicy === "Always")),
      );
      return [{ group, spec, status, name, failing }];
    });
  });
}
export function stateLabel(value: unknown) {
  const state = record(value);
  const exit = record(state.terminated);
  if (state.terminated)
    return [
      text(exit.reason) || "Terminated",
      exit.exitCode != null ? "exit " + exit.exitCode : "",
    ]
      .filter(Boolean)
      .join(" · ");
  if (state.waiting) return text(record(state.waiting).reason) || "Waiting";
  return state.running ? "Running" : "Unknown";
}
