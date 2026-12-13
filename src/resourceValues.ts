import type { Resource } from "./host";
export function record(value: unknown): Resource {
  return value && typeof value === "object" ? (value as Resource) : {};
}
export function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

export function quantity(input: unknown) {
  if (typeof input !== "string") return null;
  const match =
    /^((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)([KMGTPE]i|[numkMGTPE]?)$/.exec(
      input,
    );
  if (!match) return null;
  const suffix = match[2];
  const factor = suffix.endsWith("i")
    ? 1024 ** ("KMGTPE".indexOf(suffix[0]) + 1)
    : suffix
      ? 1000 ** ("num kMGTPE".indexOf(suffix) - 3)
      : 1;
  const value = Number(match[1]) * factor;
  return Number.isFinite(value) ? value : null;
}
