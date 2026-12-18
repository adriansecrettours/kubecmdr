// Offline rehearsal only. No merge capability, reusable grant or live caller.
import { isDeepStrictEqual } from "node:util";
import { readCoverage } from "./cla-coverage.mjs";
import { decide } from "./decision.mjs";
import { id, matches, revision } from "./github.mjs";

function requireCurrent(ok) {
  if (!ok) throw Error("External recheck unavailable");
}

// read() must independently rebuild trusted policy evidence, including the
// current App check and any outstanding revocation, on every call.
export async function recheckExternal(expected, deps) {
  await evaluate(expected, deps);
}

async function evaluate(
  expected,
  { provider, read, appId, maintainerId, currentCommit },
) {
  try {
    const scope = revision(expected);
    const start = provider.now();
    const agreement = provider.agreement;
    requireCurrent(id(start) && id(appId) && id(maintainerId));
    async function current() {
      const evidence = structuredClone(await read({ ...scope }));
      const { state } = evidence;
      requireCurrent(
        evidence.open === true &&
          evidence.draft === false &&
          matches(scope, evidence.policy) &&
          evidence.policy.name === "kubecmdr-policy" &&
          evidence.policy.appId === appId &&
          evidence.policy.verified === true &&
          evidence.policy.conclusion === "success" &&
          state.maintainerId === maintainerId &&
          evidence.invalidationPending === false &&
          matches(scope, state) &&
          state.authorId !== state.maintainerId &&
          state.cla.enabled === true &&
          state.cla.revision === agreement,
      );
      // Ignore previously cached coverage and the snapshot's clock.
      state.cla.receipts = [];
      delete state.now;
      return state;
    }
    // Share the same independent window with the custodian lookup. A
    // previously green App result cannot substitute for a fresh observation.
    const tip = await currentCommit();
    requireCurrent(typeof tip === "string" && /^[a-f0-9]{40}$/.test(tip));
    const before = await current();
    const first = await readCoverage(scope, provider);
    const afterFirst = provider.now();
    requireCurrent(id(afterFirst) && afterFirst >= start);
    before.cla.receipts = first;
    requireCurrent(decide({ ...before, now: afterFirst }).length === 0);
    requireCurrent((await currentCommit()) === tip);
    const second = await readCoverage(scope, provider);
    const after = await current();
    after.cla.receipts = second;
    requireCurrent((await currentCommit()) === tip);
    const end = provider.now();
    requireCurrent(
      id(end) &&
        end >= afterFirst &&
        end - start < 60000 &&
        isDeepStrictEqual(before, after) &&
        decide({ ...after, now: end }).length === 0,
    );
    return { after, start, end, tip };
  } catch {
    throw Error("External recheck unavailable");
  }
}

// Model a single authoritative transaction locally. No callback can publish
// a ref, and a successful rehearsal produces no transferable merge grant.
// All invalidations (including branch movement) must enter through withdraw.
export function rehearseMerge(expected, deps) {
  const scope = revision(expected);
  let state = "pending",
    snapshot;
  return {
    state: () => state,
    withdraw() {
      requireCurrent(state !== "merged");
      state = "withdrawn";
      snapshot = undefined;
    },
    async verify() {
      requireCurrent(state === "pending");
      state = "checking";
      try {
        const result = await evaluate(scope, deps);
        requireCurrent(state === "checking");
        const binding = deps.currentCommit.binding();
        requireCurrent(
          state === "checking" &&
            typeof binding === "string" &&
            /^[a-f0-9]{64}$/.test(binding),
        );
        snapshot = { ...result, binding };
        state = "checked";
      } finally {
        if (state === "checking") state = "failed";
      }
    },
    async commit() {
      requireCurrent(state === "checked");
      const { after, start, end, binding, tip } = snapshot;
      snapshot = undefined;
      state = "committing";
      try {
        requireCurrent(deps.currentCommit.binding() === binding);
        // Repeat the independent reads after the wait for commit. A missed
        // signal must not turn a previously valid snapshot into authority.
        requireCurrent(state === "committing");
        const fresh = await evaluate(scope, deps);
        requireCurrent(
          state === "committing" &&
            fresh.start >= end &&
            fresh.tip === tip &&
            isDeepStrictEqual(fresh.after, after) &&
            deps.currentCommit.binding() === binding,
        );
        const now = deps.provider.now();
        requireCurrent(
          id(now) &&
            now >= fresh.end &&
            now - start < 60000 &&
            decide({ ...after, now }).length === 0,
        );
        // No asynchronous gap or external I/O between the guard and state change.
        requireCurrent(state === "committing");
        state = "merged";
      } catch {
        if (state === "committing") state = "failed";
        throw Error("External recheck unavailable");
      }
    },
  };
}
