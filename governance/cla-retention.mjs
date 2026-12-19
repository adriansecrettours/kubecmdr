// Offline maintenance only. A trusted custodian must freeze writers and restores,
// bind the decision to one record and supply conditional deletion separately.
// Neither the intake nor the reader job receives this capability.
const day = 86400000;
function check(value) {
  if (!value) throw Error("CLA retention review required");
}
function version(value) {
  check(typeof value === "string" && /^[a-zA-Z0-9._-]{1,128}$/.test(value));
  return value;
}
function plan(decision, now) {
  const { digest, kind, since, hold, reliedOn } = decision;
  check(typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest));
  check(hold === false && reliedOn === false);
  check(
    Number.isSafeInteger(now) &&
      Number.isSafeInteger(since) &&
      since > 0 &&
      since <= now,
  );
  const scoped = [
    "decision-unused",
    "decision-reliance-ended",
    "decision-marker",
  ].includes(kind);
  const record = (scoped ? "v1/decisions/" : "v1/acceptance/") + digest;
  const marker = (scoped ? "v1/withdrawn/" : "v1/blocked/") + digest;
  const blockVersion = version(decision.blockVersion);
  if (kind === "marker" || kind === "decision-marker") {
    check(
      now - since >= day &&
        decision.replayClosed === true &&
        decision.backupsCleared === true,
    );
    return {
      target: marker,
      expected: blockVersion,
      guard: record,
      required: null,
    };
  }
  check(scoped || kind === "unused" || kind === "reliance-ended");
  return {
    target: record,
    expected: version(decision.recordVersion),
    guard: marker,
    required: blockVersion,
    overdue: now - since > 30 * day,
  };
}

// Require stable observations under the custodian's freeze. An absent target
// alone is insufficient if its companion was restored, replaced or lost.
async function observe(store, { target, expected, guard, required }) {
  check((await store.head(guard)) === required);
  const observed = await store.head(target);
  check(observed === null || observed === expected);
  check((await store.head(target)) === observed);
  check((await store.head(guard)) === required);
  return observed === null ? "removed" : "unchanged";
}

export async function reconcileRemoval(store, decision, now) {
  try {
    return await observe(store, plan(decision, now));
  } catch {
    throw Error("CLA retention review required");
  }
}

export async function retireEvidence(store, decision, now) {
  try {
    const operation = plan(decision, now);
    check((await observe(store, operation)) === "unchanged");
    await store.removeIfMatch(operation.target, operation.expected);
    check((await observe(store, operation)) === "removed");
    if (operation.overdue !== undefined) return { overdue: operation.overdue };
  } catch {
    throw Error("CLA retention review required");
  }
}
