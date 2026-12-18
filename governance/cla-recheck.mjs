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
export async function recheckExternal(
  expected,
  { provider, read, appId, maintainerId },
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
    const before = await current();
    const first = await readCoverage(scope, provider);
    const afterFirst = provider.now();
    requireCurrent(id(afterFirst) && afterFirst >= start);
    before.cla.receipts = first;
    requireCurrent(decide({ ...before, now: afterFirst }).length === 0);
    const second = await readCoverage(scope, provider);
    const after = await current();
    after.cla.receipts = second;
    const end = provider.now();
    requireCurrent(
      id(end) &&
        end >= afterFirst &&
        end - start < 60000 &&
        isDeepStrictEqual(before, after) &&
        decide({ ...after, now: end }).length === 0,
    );
  } catch {
    throw Error("External recheck unavailable");
  }
}
