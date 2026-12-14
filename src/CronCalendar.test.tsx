import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, test, expect, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  within,
  fireEvent,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CronCalendar } from "./CronCalendar";
import type { ModelResult } from "./host";

function sample(...schedules: string[]): ModelResult {
  const rows = schedules.map((_, i) => ({
    uid: String(i),
    name: "job" + i,
    namespace: "ns" + i,
    createdAt: null,
    ageSeconds: null,
    ready: null,
    restarts: null,
    status: "Scheduled",
  }));
  return {
    rows,
    state: {
      generation: 1,
      resourceVersion: "1",
      objects: Object.fromEntries(
        rows.map((metadata, i) => [
          i,
          {
            metadata,
            spec: { schedule: schedules[i], timeZone: "Europe/Amsterdam" },
          },
        ]),
      ),
    },
  };
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T12:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
test("keyboard and pointer open grouped and mixed hours", async () => {
  const user = userEvent.setup();
  render(
    <CronCalendar
      model={sample("* * * * *", "*/5 * * * *", "40 1 * * *", "10 1 * * *")}
      stale={false}
      zone="Europe/Amsterdam"
    />,
  );
  expect(screen.getByText("No additional starts")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /Mon.*00:00/ }));
  const panel = () =>
    within(screen.getByRole("complementary", { name: /Scheduled jobs/ }));
  expect(panel().getByText("72 starts across 2 CronJobs")).toBeVisible();
  expect(panel().getByText("60×")).toBeVisible();
  expect(panel().getByText("12×")).toBeVisible();
  expect(panel().getByText(/Every 5 minutes/)).toBeVisible();
  const next = screen.getByRole("button", { name: /Mon.*01:00/ });
  next.focus();
  await user.keyboard("{Enter}");
  expect(panel().getByText("74 starts across 4 CronJobs")).toBeVisible();
  expect(panel().getAllByRole("listitem")[0]).toHaveTextContent(
    /2026-12-14 01:10:00 CET.*job3.*ns3/,
  );
  await user.keyboard("{Escape}");
  expect(next).toHaveFocus();
  expect(screen.queryByRole("complementary")).toBeNull();
});
test("week controls, warnings and empty scope", () => {
  const model = sample("@daily");
  const view = render(<CronCalendar model={model} stale={true} />);
  expect(screen.getByRole("alert")).toBeVisible();
  expect(document.querySelector(".cron-quiet")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Mon.*00:00/ }));
  for (const [name, date] of [
    ["Previous week", "2026-12-07"],
    ["This week", "2026-12-14"],
    ["Next week", "2026-12-21"],
  ]) {
    fireEvent.click(screen.getByRole("button", { name }));
    expect(screen.getByText(new RegExp("^" + date + " –"))).toBeVisible();
    expect(screen.queryByRole("complementary")).toBeNull();
  }
  view.rerender(<CronCalendar model={sample("invalid")} stale={false} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Cannot project");
  expect(document.querySelector(".cron-quiet")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Mon.*00:00/ }));
  const panel = screen.getByRole("complementary");
  expect(panel).toHaveTextContent("Incomplete or stale schedule");
  expect(panel).toHaveTextContent("0 known starts");
  expect(panel).not.toHaveTextContent("No individual starts");
  expect(
    screen.getByRole("button", { name: /Mon.*00:00/ }),
  ).toHaveAccessibleName(/incomplete or stale/);
  view.rerender(<CronCalendar model={sample()} stale={false} />);
  expect(screen.getByText(/No matching CronJobs/)).toBeVisible();
});
test("local transition cells", () => {
  vi.setSystemTime(new Date("2026-03-23T12:00Z"));
  const view = render(
    <CronCalendar
      model={sample("@hourly")}
      stale={false}
      zone="Europe/Amsterdam"
    />,
  );
  expect(
    screen.getByRole("button", { name: /Sun.*02:00.*skipped/ }),
  ).toBeDisabled();
  view.unmount();
  vi.setSystemTime(new Date("2026-10-19T12:00Z"));
  render(
    <CronCalendar
      model={sample("@hourly")}
      stale={false}
      zone="Europe/Amsterdam"
    />,
  );
  const cells = screen.getAllByRole("button", { name: /Sun.*02:00/ });
  expect(cells).toHaveLength(2);
  for (const [i, cell] of cells.entries()) {
    fireEvent.click(cell);
    const panel = screen.getByRole("complementary");
    expect(panel.querySelector("strong")).toHaveTextContent(
      "2026-10-25 02:00:00 " + (i ? "CET" : "CEST"),
    );
    if (!i) expect(panel).toHaveTextContent("Until 2026-10-25 02:00:00 CET");
  }
});
