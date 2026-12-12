import { useMemo, useRef, useState, type ReactElement } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import type { ModelResult } from "./host";
import { projectWeek, shiftDate, type Hour } from "./cronWeek";
import "./CronCalendar.css";

function currentMonday(zone: string) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(
    new Date(),
  );
  return shiftDate(today, -((new Date(today).getUTCDay() + 6) % 7));
}
const dateLabel = (date: string, year = false) =>
  new Date(date).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: year ? "numeric" : undefined,
  });
const cadence = (n: number) =>
  n === 1 ? "Every minute" : "Every " + n + " minutes";
const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function HourList({
  hour,
  uncertain,
  end,
  zone,
  close,
}: {
  hour: Hour;
  uncertain: boolean;
  end: number;
  zone: string;
  close: () => void;
}) {
  const { starts, frequent } = hour;
  const total = starts.length + frequent.reduce((sum, j) => sum + j.count, 0);
  const jobs = new Set([...starts, ...frequent].map((j) => j.uid)).size;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
  });
  const date = new Date(hour.start).toLocaleDateString("en-GB", {
    timeZone: zone,
    dateStyle: "medium",
  });
  return (
    <div
      role="complementary"
      aria-label="Scheduled jobs"
      className="cron-panel"
    >
      <button className="plain" aria-label="Close list" onClick={close}>
        <X size={16} />
      </button>
      <strong>{date}</strong>
      <p>
        {hour.label} –{" "}
        {hour.label.includes("GMT")
          ? new Intl.DateTimeFormat("en-GB", {
              timeZone: zone,
              hour: "2-digit",
              minute: "2-digit",
              timeZoneName: "longOffset",
            }).format(end)
          : time.format(end)}{" "}
        · {zone}
      </p>
      {uncertain && (
        <div role="alert">
          Incomplete or stale schedule. Some starts may be missing.
        </div>
      )}
      <p>
        {total} {uncertain ? "known " : ""}start{total === 1 ? "" : "s"} across{" "}
        {jobs} CronJob
        {jobs === 1 ? "" : "s"}
      </p>
      <h3>Individual starts</h3>
      {!starts.length && (
        <p>
          {uncertain
            ? "No known individual starts."
            : "No individual starts this hour."}
        </p>
      )}
      <ul>
        {starts.map((j) => (
          <li key={j.uid + "-" + j.at}>
            <time>{time.format(j.at)}</time>
            <b>{j.name}</b>
            <small>{j.namespace}</small>
          </li>
        ))}
      </ul>
      <h3>Frequent jobs</h3>
      {!frequent.length && (
        <p>
          {uncertain
            ? "No known frequent jobs."
            : "No frequent jobs this hour."}
        </p>
      )}
      <ul>
        {frequent.map((j) => (
          <li key={j.uid}>
            <time>{j.count}×</time>
            <b>{j.name}</b>
            <small>
              {j.namespace} · {cadence(j.cadence)}
            </small>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function CronCalendar({
  model,
  stale,
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
}: {
  model: ModelResult;
  stale: boolean;
  zone?: string;
}): ReactElement {
  const [date, setDate] = useState<string>();
  const monday = date ?? currentMonday(zone);
  const week = useMemo(
    () => projectWeek(model, monday, zone),
    [model, monday, zone],
  );
  const [selected, select] = useState<number>();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const hours = week.days.flatMap((d) => d.hours);
  const index = hours.findIndex((h) => h.start === selected);
  const hour = hours[index];
  const uncertain = week.incomplete || stale;
  function close() {
    select(undefined);
    trigger.current?.focus();
  }
  function move(delta: number) {
    select(undefined);
    setDate(delta ? shiftDate(monday, delta) : undefined);
  }
  const rows = Array.from({ length: 24 }, (_, n) => {
    const label = String(n).padStart(2, "0");
    const columns = week.days.map((d) =>
      d.hours.filter((h) => h.label.startsWith(label)),
    );
    return Array.from(
      { length: Math.max(1, ...columns.map((c) => c.length)) },
      (_, repeat) => ({ label, repeat, columns }),
    );
  }).flat();
  return (
    <div
      className="cron"
      onKeyDown={(e) => {
        if (hour && e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className="cron-controls">
        <button aria-label="Previous week" onClick={() => move(-7)}>
          <ChevronLeft size={15} />
        </button>
        <strong>
          {dateLabel(monday)} – {dateLabel(week.days[6].date, true)}
        </strong>
        <button aria-label="Next week" onClick={() => move(7)}>
          <ChevronRight size={15} />
        </button>
        <button onClick={() => move(0)}>This week</button>
        <span>{zone}</span>
      </div>
      <p>Planned starts only. Earlier jobs may still be running.</p>
      {(stale || week.warnings.length > 0) && (
        <div role="alert">
          {stale && <p>Schedule data may be stale.</p>}
          {week.incomplete && <p>Incomplete schedule. Counts may be low.</p>}
          {week.warnings.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}
      {!model.rows.length ? (
        <p>No matching CronJobs in this scope.</p>
      ) : (
        <>
          {week.frequent.length > 0 && (
            <div className="cron-frequent">
              <b>Frequent jobs · excluded from heatmap</b>
              {week.frequent.map((j) => (
                <span key={j.uid}>
                  {j.namespace}/{j.name} · {cadence(j.cadence)}
                </span>
              ))}
            </div>
          )}
          <div className="cron-key">
            {!uncertain && <span>No additional starts</span>}
            <span>1</span>
            <span>2</span>
            <span>3+</span> individual starts · Select an hour for all jobs
          </div>
          <div className="cron-body">
            <div className="cron-grid">
              <div>
                <span />
                {days.map((d, i) => (
                  <b key={d}>
                    {d} {week.days[i].date.slice(-2)}
                  </b>
                ))}
              </div>
              {rows.map(({ label, repeat, columns }) => (
                <div key={label + repeat}>
                  <span>{label}:00</span>
                  {columns.map((col, i) => {
                    const h = col[repeat];
                    if (!h)
                      return repeat ? (
                        <span key={i} />
                      ) : (
                        <button
                          key={i}
                          disabled
                          aria-label={days[i] + " " + label + ":00 skipped"}
                        >
                          —
                        </button>
                      );
                    const count = h.starts.length;
                    return (
                      <button
                        key={i}
                        className={
                          count
                            ? "cron-level" + Math.min(3, count)
                            : uncertain
                              ? ""
                              : "cron-quiet"
                        }
                        aria-pressed={selected === h.start}
                        aria-label={
                          days[i] +
                          " " +
                          week.days[i].date +
                          " " +
                          h.label +
                          (uncertain ? ", incomplete or stale schedule" : "") +
                          ", " +
                          count +
                          " individual starts, " +
                          h.frequent.length +
                          " frequent jobs"
                        }
                        onClick={(e) => {
                          trigger.current = e.currentTarget;
                          select(h.start);
                        }}
                      >
                        {col.length > 1 || h.label.slice(3, 5) !== "00"
                          ? h.label + " · "
                          : ""}
                        {count || (uncertain ? "?" : "")}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            {hour && (
              <HourList
                key={hour.start}
                hour={hour}
                uncertain={uncertain}
                end={hours[index + 1]?.start ?? hour.start + 3600000}
                zone={zone}
                close={close}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
