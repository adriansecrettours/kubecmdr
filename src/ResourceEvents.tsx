import { formatTimestamp } from "./timestamp";
import { useEffect, useState } from "react";
import type { Host, ObjectRef, Resource } from "./host";
import { message, request } from "./transport";
import { record, text } from "./resourceValues";
function eventTime(e: Resource) {
  return (
    [
      record(e.series).lastObservedTime,
      e.lastTimestamp,
      e.deprecatedLastTimestamp,
      e.eventTime,
      e.firstTimestamp,
      record(e.metadata).creationTimestamp,
    ]
      .map(text)
      .find((v) => Number.isFinite(Date.parse(v))) ?? ""
  );
}
function order(e: Resource) {
  return Date.parse(eventTime(e)) || 0;
}
export function Events({
  host,
  object,
  pod,
}: {
  pod?: boolean;
  host: Host;
  object: ObjectRef;
}) {
  const [events, setEvents] = useState<Resource[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    request(host, { type: "events", object }, "events").then(
      (r) => {
        if (!active) return;
        const matched = r.events.filter(
          (e) => record(e.involvedObject ?? e.regarding).uid === object.uid,
        );
        setEvents(pod ? matched.sort((a, b) => order(b) - order(a)) : matched);
      },
      (e) => {
        if (active) setError(message(e));
      },
    );
    return () => {
      active = false;
    };
  }, [host, object, pod]);
  return error ? (
    <p role="alert">{error}</p>
  ) : !events ? (
    "Loading…"
  ) : !events.length ? (
    "No related events."
  ) : (
    events.map((e, i) => (
      <div className="event" key={i}>
        <strong>{text(e.reason)}</strong>{" "}
        {pod ? (
          <small>
            {[
              formatTimestamp(eventTime(e)),
              text(e.type),
              text(
                e.reportingController ||
                  record(e.source ?? e.deprecatedSource).component,
              ),
              "×" +
                String(
                  record(e.series).count ?? e.count ?? e.deprecatedCount ?? 1,
                ),
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
        ) : (
          formatTimestamp(eventTime(e))
        )}
        <p>{text(e.message ?? e.note)}</p>
      </div>
    ))
  );
}
