import { validateRelay } from "./cla-relay.mjs";
import { createHash } from "node:crypto";
import { revision } from "./github.mjs";
import { isDeepStrictEqual } from "node:util";
function requireCurrent(ok) {
  if (!ok) throw Error("Order unavailable");
}
// Offline protocol. A single repository-wide slot is provisioned out of band
// for one independently verified window. No automatic creation or reopening.
// replace(previous, next) must compare and swap atomically. Only an explicit
// conflict returns false. Unknown outcomes must throw, never retry a grant.
export function slot(row) {
  const relay = row && Object.hasOwn(row, "relay");
  if (relay) validateRelay(row);
  requireCurrent(
    row &&
      Object.keys(row).sort().join() ===
        (relay ? "binding,decision,relay,status" : "binding,decision,status") &&
      typeof row.binding === "string" &&
      /^[a-f0-9]{64}$/.test(row.binding) &&
      ["open", "consumed", "suspended"].includes(row.status) &&
      (row.decision === null
        ? row.status !== "consumed"
        : row.status !== "open" &&
          typeof row.decision === "string" &&
          /^[a-f0-9]{64}$/.test(row.decision)),
  );
  return structuredClone(row);
}

// The withdrawal writer must close the slot before marking the record. A
// competing authorization may have consumed it. Preserve its identity even
// then. Never acknowledge a withdrawal until both writes are verified.
export async function suspendAuthorizations(store) {
  try {
    // Four monotonic relay writes and consumption may each win one CAS.
    // Retry only confirmed conflicts. Never retry an unknown write.
    for (let i = 0; i < 6; i++) {
      const prior = slot(await store.read());
      if (prior.status === "suspended") return prior;
      const next = {
        binding: prior.binding,
        status: "suspended",
        decision: prior.decision,
      };
      const result = await store.replace(prior, next);
      if (result === false) continue;
      requireCurrent(
        result === true && isDeepStrictEqual(slot(await store.read()), next),
      );
      return next;
    }
    const final = slot(await store.read());
    requireCurrent(final.status === "suspended");
    return final;
  } catch {
    throw Error("Suspension unverified");
  }
}

// Keep the v1 byte order stable across the writer and independent recovery.
export function decisionDigest({ scope, agreement, tip, binding }) {
  const rev = revision(scope);
  const hex = (v, n) =>
    typeof v === "string" &&
    v.length === n &&
    /^[a-f0-9]+$/.test(v) &&
    !/^0+$/.test(v);
  requireCurrent(
    hex(agreement, 64) &&
      hex(binding, 64) &&
      hex(tip, 40) &&
      hex(rev.headSha, 40) &&
      hex(rev.baseSha, 40) &&
      rev.headSha !== rev.baseSha,
  );
  return createHash("sha256")
    .update(
      JSON.stringify(["kubecmdr/cla-order/v1", rev, agreement, tip, binding]),
    )
    .digest("hex");
}

// Preserve the original joint binding and source-first order for recovery.
export function integrationDecision({
  source,
  scope,
  agreement,
  tip,
  binding,
}) {
  const fork = revision(source),
    target = revision(scope);
  requireCurrent(
    fork.repoId === 1493706001 &&
      fork.sourceRepoId !== fork.repoId &&
      target.repoId === fork.repoId &&
      target.sourceRepoId === target.repoId &&
      fork.prNumber !== target.prNumber &&
      fork.baseSha === target.baseSha &&
      fork.headSha !== target.headSha,
  );
  const digest = (scope) => decisionDigest({ scope, agreement, tip, binding });
  return createHash("sha256")
    .update(
      JSON.stringify([
        "kubecmdr/cla-integration/v1",
        digest(fork),
        digest(target),
      ]),
    )
    .digest("hex");
}
