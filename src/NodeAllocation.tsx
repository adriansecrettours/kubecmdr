import type { Allocation } from "./host";
import { amount } from "./metrics";

export function NodeAllocation({
  usage,
  capacity,
  allocation,
}: {
  usage: number | null;
  capacity: number | null;
  allocation?: Allocation;
}) {
  const requested = allocation?.requested ?? null;
  const limit = allocation?.invalidLimit ? null : (allocation?.limit ?? null);
  const missing = allocation?.missingLimits ?? 0;
  const partial = limit !== null && missing > 0;
  const unset = allocation && !allocation.invalidLimit && limit === null;
  const scale = capacity !== null && capacity > 0 ? capacity : null;
  function label(value: number | null) {
    return value !== null && scale && value > scale
      ? amount(value) + " (" + amount((value / scale) * 100) + "%)"
      : amount(value);
  }
  function position(value: number | null) {
    if (value === null || !scale) return null;
    return Math.max(0, Math.min(100, (value / scale) * 100));
  }
  const fill = position(usage);
  const requestTick = position(requested);
  const limitTick = position(limit);
  const split =
    requestTick !== null &&
    limitTick !== null &&
    Math.abs(requestTick - limitTick) <= 2;
  const limitLabel = unset
    ? "No limit"
    : label(limit) + (partial ? " partial" : "");

  return (
    <div
      className="allocation"
      role="group"
      aria-label={`Usage ${label(usage)} of ${amount(capacity)} allocatable, requests ${label(requested)}, limits ${limitLabel}`}
    >
      <div className="line">
        <b>
          {label(usage)} / {amount(capacity)}
        </b>
        <span className="allocation-request">Req {label(requested)}</span>
        <span className="allocation-limit">
          {unset ? limitLabel : "Lim " + limitLabel}
        </span>
      </div>
      {scale && (
        <div
          aria-hidden="true"
          className={"allocation-track" + (split ? " split" : "")}
        >
          {fill !== null && <div style={{ width: fill + "%" }} />}
          {requestTick !== null && (
            <i
              className="allocation-request"
              style={{ left: requestTick + "%" }}
            />
          )}
          {limitTick !== null && (
            <i className="allocation-limit" style={{ left: limitTick + "%" }} />
          )}
        </div>
      )}
      {partial && (
        <div>
          {missing} {missing === 1 ? "pod" : "pods"} missing some or all limits
        </div>
      )}
    </div>
  );
}
