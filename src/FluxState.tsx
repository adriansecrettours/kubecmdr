export function statusTone(status: string) {
  return /^(Ready|Running|Succeeded|Complete|Available|Bound|Active)$/.test(status)
    ? "good"
    : /Failed|BackOff|Error|Not.?Ready|Warning|Lost|Unhealthy|Pending|Evicted/i.test(status)
      ? "bad"
      : "unknown";
}

export function FluxState({ status, count }: { status: string; count?: number }) {
  const tone = statusTone(status);
  return (
    <span className={"health " + tone} data-state={status}>
      {status} {count !== undefined && <b>{count}</b>}
    </span>
  );
}
