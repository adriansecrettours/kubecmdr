import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { appendReading } from "./metrics";
import { Trend } from "./Trend";
afterEach(cleanup);
const point = (checked: number, cpu: number | null = 1) => ({
  checked,
  cpu,
  ready: null,
  memory: null,
});
test("history is bounded by time and count, replacing a same-time reading", () => {
  const history = Array.from({ length: 240 }, (_, i) => point(i));
  expect(appendReading(history, point(240))).toHaveLength(240);
  expect(appendReading(history, point(3600239))).toEqual([point(239), point(3600239)]);
  expect(appendReading(history, point(239, 2)).at(-1)?.cpu).toBe(2);
  expect(appendReading(history, point(3600240))).toEqual([point(3600240)]);
});
test("preserves true zeros, isolates missing readings and never interpolates across long pauses", () => {
  const series = [
    point(0, 0),
    point(30000, 1),
    point(60000, null),
    point(90000, 2),
    point(120000, 3),
    point(300000, 1),
  ];
  const { container } = render(<Trend label="CPU" history={series} field="cpu" unit="cores" />);
  expect(container.querySelectorAll("circle")).toHaveLength(5);
  expect(container.querySelectorAll("path[stroke]")).toHaveLength(2);
  const chart = screen.getByRole("slider");
  fireEvent.keyDown(chart, { key: "Home" });
  expect(chart.getAttribute("aria-valuetext")).toContain("0 cores");
  fireEvent.keyDown(chart, { key: "ArrowRight" });
  expect(chart.getAttribute("aria-valuetext")).toMatch(/1 core$/);
});

test("a tapped reading persists until the graph loses focus", () => {
  render(<Trend label="CPU" history={[point(0), point(30000, 2)]} field="cpu" unit="cores" />);
  const chart = screen.getByRole("slider");
  chart.getBoundingClientRect = () => new DOMRect(0, 0, 200, 60);
  fireEvent.pointerDown(chart, { clientX: 5, pointerType: "touch" });
  fireEvent.pointerLeave(chart, { pointerType: "touch" });
  expect(chart.getAttribute("aria-valuenow")).toBe("0");
  fireEvent.blur(chart);
  expect(chart.getAttribute("aria-valuenow")).toBe("1");
});
