import type { Resource } from "./host";
export function record(value: unknown): Resource {
  return value && typeof value === "object" ? (value as Resource) : {};
}
export function text(value: unknown) {
  return typeof value === "string" ? value : "";
}
