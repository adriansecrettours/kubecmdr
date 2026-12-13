type Tone = "good" | "warning" | "bad" | "unknown";

export function statusTone(label: string): Tone {
  if (
    /^(Running|Ready|Active|Bound|Available|Succeeded|Complete|Completed|Scheduled|Accepted)$/i.test(
      label,
    )
  )
    return "good";
  if (/^Warning(:|$)/i.test(label)) return "warning";
  if (
    /ErrImagePull|Failed|BackOff|Error|Not.?Ready|Lost|Unhealthy|Evicted|Rejected|Degraded|Stalled|OOMKilled/i.test(
      label,
    )
  )
    return "bad";
  if (
    /^(Pending|PodInitializing|Init:ContainerCreating|Progressing|Suspended|Reconciling|Terminating|Mixed|Unresolved|Waiting|ContainerCreating)(:|$)/i.test(
      label,
    )
  )
    return "warning";
  return "unknown";
}

export function StatusBadge({
  label,
  tone = statusTone(label),
  description,
  count,
}: {
  label: string;
  tone?: Tone;
  description?: string;
  count?: number;
}) {
  return (
    <span
      className={"status-badge " + tone}
      data-state={label}
      role={description ? "img" : undefined}
      aria-label={description}
      title={description}
    >
      {label}
      {count !== undefined && (
        <>
          {" "}
          <b>{count}</b>
        </>
      )}
    </span>
  );
}
