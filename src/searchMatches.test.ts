import { test, expect } from "vitest";
import { findHits, filterLines } from "./searchMatches";
test("literal UTF-16 bounds", () => {
  expect(findHits("İ🙂[A].", "[a].")).toEqual([{ start: 3, end: 7 }]);
  expect(findHits("AA", "a", true)).toEqual([]);
  expect(findHits("aaa", "aa")).toEqual([{ start: 0, end: 2 }]);
  expect(findHits("x", "")).toEqual([]);
});
test("one result per matching line", () => {
  const s = "a a\r\nb\na";
  expect(filterLines(s, findHits(s, "a"))).toEqual({
    text: "a a\r\na",
    count: 2,
  });
});
