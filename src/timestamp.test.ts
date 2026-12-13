import { expect, test } from "vitest";
import { formatTimestamp } from "./timestamp";

test("local midnight rolls over and drops fractional seconds", () => {
  expect(
    formatTimestamp("2026-12-31T23:00:07.999999Z", "Europe/Amsterdam"),
  ).toBe("2027-01-01 00:00:07 CET");
});

test("repeated hours use the abbreviation for each instant", () => {
  expect(
    formatTimestamp(Date.parse("2026-10-25T00:30Z"), "Europe/Amsterdam"),
  ).toBe("2026-10-25 02:30:00 CEST");
  expect(formatTimestamp("2026-10-25T01:30Z", "Europe/Amsterdam")).toBe(
    "2026-10-25 02:30:00 CET",
  );
  expect(formatTimestamp("2026-12-13T14:35:07+01:00", "America/New_York")).toBe(
    "2026-12-13 08:35:07 EST",
  );
});

test("missing and malformed values cannot break rendering", () => {
  expect(formatTimestamp(null)).toBe("");
  expect(formatTimestamp("—")).toBe("—");
  expect(formatTimestamp(NaN)).toBe("");
});
