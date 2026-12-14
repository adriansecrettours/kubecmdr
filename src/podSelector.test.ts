import { expect, test } from "vitest";
import { compilePodSelector } from "./podSelector";

test("empty selectors include unlabeled pods and empty label values still count as present", () => {
  expect(compilePodSelector({})({})).toBe(true);
  const empty = compilePodSelector({ matchLabels: { feature: "" } });
  expect(empty({})).toBe(false);
  expect(empty({ feature: "" })).toBe(true);
  for (const operator of ["Exists", "DoesNotExist"]) {
    const matches = compilePodSelector({
      matchExpressions: [{ key: "feature", operator }],
    });
    expect(matches({})).toBe(operator === "DoesNotExist");
    expect(matches({ feature: "" })).toBe(operator === "Exists");
  }
});

test("incomplete or unsupported selectors do not select every pod", () => {
  for (const selector of [
    undefined,
    { matchLabels: [] },
    { matchExpressions: [{ key: "app", operator: "NotIn", values: [] }] },
    { matchExpressions: [{ key: "app", operator: "Unknown" }] },
  ]) {
    expect(compilePodSelector(selector)({})).toBe(false);
  }
});
