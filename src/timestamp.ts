// Short zone names depend on the formatter locale. Prefer a regional
// abbreviation over the GMT offset that other locales often return.
const formats = new Map<string | undefined, Intl.DateTimeFormat>();

function formatter(zone?: string) {
  let fmt = formats.get(zone);
  if (!fmt) {
    const region = zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const locale = region.startsWith("America/")
      ? "en-US"
      : region.startsWith("Australia/")
        ? "en-AU"
        : region === "Asia/Calcutta" || region === "Asia/Kolkata"
          ? "en-IN"
          : region === "Pacific/Auckland"
            ? "en-NZ"
            : "en-GB";
    fmt = new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    });
    formats.set(zone, fmt);
  }
  return fmt;
}

export function formatTimestamp(
  value: string | number | null,
  zone?: string,
): string {
  if (value === null || value === "") return "";
  const time = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(time)) return typeof value === "string" ? value : "";
  const p = Object.fromEntries(
    formatter(zone)
      .formatToParts(time)
      .map(({ type, value }) => [type, value]),
  );
  return `${p.year.padStart(4, "0")}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} ${p.timeZoneName}`;
}
