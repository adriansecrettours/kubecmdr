import { AllocationTrack } from "./AllocationTrack";
import type { Allocation, WorkloadSnapshot } from "./host";
import { amount } from "./metrics";

const emptyAllocation: Allocation = {
  requested: 0,
  limit: null,
  missingLimits: 0,
  invalidLimit: false,
};

export function allocationFor(
  allocations: WorkloadSnapshot["allocations"] | undefined,
  name: string,
  field: "cpu" | "memory",
) {
  return allocations
    ? (allocations[name]?.[field] ?? emptyAllocation)
    : undefined;
}

export function NodeAllocation({
  usage,
  capacity,
  allocation,
  compact = false,
}: {
  usage: number | null;
  capacity: number | null;
  allocation?: Allocation;
  compact?: boolean;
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
  const limitLabel = unset
    ? "No limit"
    : label(limit) + (partial ? " partial" : "");

  const description = `Usage ${label(usage)} of ${amount(capacity)} allocatable, requests ${label(requested)}, limits ${limitLabel}`;
  const track = scale && (
    <AllocationTrack
      usage={usage}
      scale={scale}
      requested={requested}
      limit={limit}
    />
  );
  if (compact) {
    const details =
      description + (partial ? ` (${missing} missing limits)` : "");
    return (
      <span
        className="compact-usage node-usage"
        role="group"
        aria-label={details}
        title={details}
      >
        {track}
        {amount(usage)} / {amount(capacity)}
      </span>
    );
  }
  return (
    <div className="allocation" role="group" aria-label={description}>
      <div className="line">
        <b>
          {label(usage)} / {amount(capacity)}
        </b>
        <span className="allocation-request">Req {label(requested)}</span>
        <span className="allocation-limit">
          {unset ? limitLabel : "Lim " + limitLabel}
        </span>
      </div>
      {track}
      {partial && (
        <div>
          {missing} {missing === 1 ? "pod" : "pods"} missing some or all limits
        </div>
      )}
    </div>
  );
}
