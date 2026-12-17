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
export async function retireEvidence(store, decision, now) {
  const { digest, kind, since, hold, reliedOn } = decision;
  check(typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest));
  check(hold === false && reliedOn === false);
  check(
    Number.isSafeInteger(now) &&
      Number.isSafeInteger(since) &&
      since > 0 &&
      since <= now,
  );
  const record = "v1/acceptance/" + digest;
  const marker = "v1/blocked/" + digest;
  const blockVersion = version(await store.head(marker));
  check(blockVersion === decision.blockVersion);
  if (kind === "marker") {
    check(
      now - since >= day &&
        decision.replayClosed === true &&
        decision.backupsCleared === true,
    );
    check((await store.head(record)) === null);
    await store.removeIfMatch(marker, blockVersion);
    check((await store.head(marker)) === null);
  } else {
    check(kind === "unused" || kind === "reliance-ended");
    // The 30-day limit is a deadline, not a minimum retention period.
    const recordVersion = version(await store.head(record));
    check(recordVersion === decision.recordVersion);
    await store.removeIfMatch(record, recordVersion);
    check(
      (await store.head(record)) === null &&
        (await store.head(marker)) === blockVersion,
    );
    return { overdue: now - since > 30 * day };
  }
}
