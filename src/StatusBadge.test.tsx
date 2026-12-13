import { expect, it } from "vitest";
import { statusTone } from "./StatusBadge";

it.each([
  ["Warning: FailedScheduling", "warning"],
  ["Warning: BackOff", "warning"],
  ["PodInitializing", "warning"],
  ["Init:ContainerCreating", "warning"],
  ["ErrImagePull", "bad"],
  ["Pending", "warning"],
  ["Progressing", "warning"],
  ["Unknown", "unknown"],
])("classifies %s as %s", (status, tone) => {
  expect(statusTone(status)).toBe(tone);
});
