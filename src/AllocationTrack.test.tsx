import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { CompactUsage, recommendationCells } from "./AllocationTrack";

afterEach(cleanup);

it("compares visible usage without mistaking missing or all-zero samples for full bars", () => {
  const { container } = render(
    <>
      <CompactUsage value={25} scale={100}>
        25m
      </CompactUsage>
      <CompactUsage value={0} scale={0}>
        0m
      </CompactUsage>
      <CompactUsage value={null} scale={100}>
        —
      </CompactUsage>
    </>,
  );
  expect(
    [
      ...container.querySelectorAll<HTMLElement>(".allocation-track > span"),
    ].map((s) => s.style.width),
  ).toEqual(["25%", "0%"]);
  expect(container.textContent).toBe("25m0m—");
});

it("compares mixed recommendation units and preserves unknown quantities", () => {
  const values = ["app 256Mi, proxy —", "worker 1Gi, sidecar invalid"];
  const cells = recommendationCells(values);
  const { container } = render(
    <>
      {values.map((v) => (
        <div key={v}>{cells.get(v)}</div>
      ))}
    </>,
  );
  expect(container.textContent).toBe(values.join(""));
  expect(
    [
      ...container.querySelectorAll<HTMLElement>(".allocation-track > span"),
    ].map((s) => s.style.width),
  ).toEqual(["25%", "100%"]);
});
