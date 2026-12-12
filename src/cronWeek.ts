import type { ModelResult } from "./host";

export type Job = { uid: string; name: string; namespace: string };
export type Frequent = Job & { cadence: number; count: number };
export type Hour = {
  start: number;
  label: string;
  starts: (Job & { at: number })[];
  frequent: Frequent[];
};
export type Week = {
  days: { date: string; hours: Hour[] }[];
  frequent: Frequent[];
  warnings: string[];
  incomplete: boolean;
};

const aliases = new Map(
  Object.entries({
    "@yearly": "0 0 1 1 *",
    "@annually": "0 0 1 1 *",
    "@monthly": "0 0 1 * *",
    "@weekly": "0 0 * * 0",
    "@daily": "0 0 * * *",
    "@midnight": "0 0 * * *",
    "@hourly": "0 * * * *",
  }),
);

function field(input: string, min: number, max: number, names: string[] = []) {
  const values = new Set<number>();
  let wildcard = false;
  function parse(s: string) {
    const n = /^\d+$/.test(s)
      ? Number(s)
      : names.indexOf(s.toUpperCase()) + min;
    if (n < min || n > max) throw Error("Invalid value");
    return n;
  }
  for (const part of input.split(",")) {
    const match = /^([^/]+)(?:\/(\d+))?$/.exec(part);
    if (!match) throw Error("Invalid field");
    const step = Number(match[2] ?? 1);
    if (!Number.isSafeInteger(step) || step < 1) throw Error("Invalid step");
    const range = match[1].split("-");
    const star = match[1] === "*" || match[1] === "?";
    wildcard ||= star && step === 1;
    const first = star ? min : parse(range[0]);
    const last = star
      ? max
      : range.length === 2
        ? parse(range[1])
        : match[2]
          ? max
          : first;
    if (range.length > 2 || first > last) throw Error("Invalid range");
    for (let n = first; n <= last; n += step) values.add(n);
  }
  return { values, wildcard };
}

function compile(schedule: string) {
  const fields = (aliases.get(schedule) ?? schedule).split(/\s+/);
  if (fields.length !== 5) throw Error("Unsupported schedule");
  const minutes = field(fields[0], 0, 59).values;
  const hours = field(fields[1], 0, 23).values;
  const dom = field(fields[2], 1, 31);
  const months = field(
    fields[3],
    1,
    12,
    "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" "),
  ).values;
  const dow = field(fields[4], 0, 6, "SUN MON TUE WED THU FRI SAT".split(" "));
  const step = 60 / minutes.size;
  const cadence =
    Number.isInteger(step) &&
    step <= 15 &&
    [...minutes].every((n) => minutes.has((n + step) % 60))
      ? step
      : 0;
  return {
    cadence,
    matches(date: Date) {
      const a = dom.values.has(date.getUTCDate()),
        b = dow.values.has(date.getUTCDay());
      return (
        minutes.has(date.getUTCMinutes()) &&
        hours.has(date.getUTCHours()) &&
        months.has(date.getUTCMonth() + 1) &&
        (dom.wildcard || dow.wildcard ? a && b : a || b)
      );
    },
  };
}

const minute = 60000,
  day = 1440 * minute;
export function shiftDate(date: string, days: number) {
  return new Date(Date.parse(date) + days * day).toISOString().slice(0, 10);
}

// Use real instants for iteration. A UTC date shifted by the offset exposes
// local calendar fields without making the browser's own zone part of parsing.
function clock(zone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "longOffset",
    hour: "numeric",
  });
  function offset(at: number) {
    const label = formatter
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName")!.value;
    if (label === "GMT") return 0;
    const match = /^GMT([+-])(\d+):(\d+)$/.exec(label);
    if (!match) throw Error("Unknown offset");
    return (
      (match[1] === "-" ? -1 : 1) *
      (Number(match[2]) * 60 + Number(match[3])) *
      minute
    );
  }
  let previous = NaN,
    current = 0,
    next = 0;
  return (at: number) => {
    // Recheck each minute only in a UTC hour containing a transition.
    const hour = Math.floor(at / (60 * minute)) * 60 * minute;
    if (previous !== hour) {
      previous = hour;
      current = offset(hour);
      next = offset(hour + 60 * minute);
    }
    return new Date(at + (current === next ? current : offset(at)));
  };
}

export function projectWeek(
  model: ModelResult,
  monday: string,
  zone: string,
): Week {
  const week: Week = {
    days: Array.from({ length: 7 }, (_, i) => ({
      date: shiftDate(monday, i),
      hours: [],
    })),
    frequent: [],
    warnings: [],
    incomplete: false,
  };
  const local = clock(zone);
  const start = Date.parse(monday);
  const slots: Hour[] = [];
  const times: number[] = [];
  let lastKey = "";
  for (let at = start - day; at < start + 8 * day; at += minute) {
    const wall = local(at);
    const index = Math.floor((wall.getTime() - start) / day);
    if (index < 0 || index >= 7) continue;
    const label = wall.toISOString().slice(11, 16);
    const key = [index, wall.getUTCHours(), wall.getTime() - at].join("/");
    const hours = week.days[index].hours;
    if (lastKey !== key) {
      hours.push({ start: at, label, starts: [], frequent: [] });
      lastKey = key;
    }
    slots.push(hours[hours.length - 1]);
    times.push(at);
  }
  const offsetLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "longOffset",
    hour: "numeric",
  });
  for (const { hours } of week.days) {
    for (const hour of hours) {
      if (
        hours.some(
          (other) =>
            other !== hour &&
            other.label.slice(0, 2) === hour.label.slice(0, 2),
        )
      ) {
        hour.label +=
          " " +
          offsetLabel
            .formatToParts(hour.start)
            .find((p) => p.type === "timeZoneName")!.value;
      }
    }
  }
  const specs = new Map(
    Object.values(model.state.objects).map((o) => [
      (o.metadata as { uid?: string })?.uid,
      o.spec as { schedule?: string; timeZone?: string; suspend?: boolean },
    ]),
  );
  const zones = new Map<string, Date[]>();
  const projections = new Map<
    string,
    { cadence: number; hits: Map<Hour, number[]> }
  >();
  for (const { uid, name, namespace: ns, status } of model.rows) {
    const spec = specs.get(uid);
    if (spec?.suspend === true || status === "Suspended") continue;
    const job = { uid, name, namespace: ns ?? "" };
    try {
      const schedule = spec?.schedule?.trim();
      if (!spec || !schedule) throw Error("Missing schedule");
      const tz = spec.timeZone ?? "UTC";
      const key = JSON.stringify([tz, schedule]);
      let projection = projections.get(key);
      if (!projection) {
        const rule = compile(schedule);
        let dates = zones.get(tz);
        if (!dates) {
          dates = times.map(clock(tz));
          zones.set(tz, dates);
        }
        const hits = new Map<Hour, number[]>();
        dates.forEach((date, i) => {
          if (!rule.matches(date)) return;
          const hour = slots[i];
          if (!hits.has(hour)) hits.set(hour, []);
          hits.get(hour)!.push(times[i]);
        });
        projection = { hits, cadence: rule.cadence };
        projections.set(key, projection);
      }
      if (!spec.timeZone)
        week.warnings.push(
          job.namespace +
            "/" +
            name +
            " assumes UTC (controller zone unknown).",
        );
      const { hits, cadence } = projection;
      let count = 0;
      for (const [hour, starts] of hits) {
        count += starts.length;
        if (cadence)
          hour.frequent.push({ ...job, cadence, count: starts.length });
        else for (const at of starts) hour.starts.push({ ...job, at });
      }
      if (cadence && count) week.frequent.push({ ...job, cadence, count });
    } catch {
      week.incomplete = true;
      week.warnings.push(
        "Cannot project " +
          job.namespace +
          "/" +
          name +
          " — check schedule and time zone.",
      );
    }
  }
  for (const hour of new Set(slots)) hour.starts.sort((a, b) => a.at - b.at);
  return week;
}
