// Trusted construction only. Inputs come from reviewed configuration and the
// protected reader, never a PR, a dispatch parameter or a public artifact.
import { custodianSource } from "./cla-custodian.mjs";
import { approvedDocuments } from "./cla-intake.mjs";
import { githubAcceptance } from "./cla-github.mjs";
import { coverageResolver, issueCoverage } from "./cla-issuer.mjs";
import { approved, opening } from "./cla-activation.mjs";
import { coveragePin, loadSigner } from "./cla-signing.mjs";
import { id, matches, revision } from "./github.mjs";

// No production entry point. The caller must authenticate and independently
// pin the target before creating this single-evaluation capability.
export function privateReader(
  target,
  {
    store,
    policy,
    terms,
    notice,
    now,
    call,
    currentCommit,
    requireOpen,
    currentDigest,
    readObject,
    encodedKey,
    publicPin,
    activationRecord,
    collectionEnabled,
  },
) {
  try {
    const scope = revision(target);
    if (
      scope.repoId !== 1493706001 ||
      scope.sourceRepoId === scope.repoId ||
      scope.headSha === scope.baseSha ||
      typeof store.lookup !== "function" ||
      Object.keys(store).length !== 1 ||
      typeof call !== "function" ||
      typeof currentCommit !== "function" ||
      typeof currentCommit.binding !== "function" ||
      typeof requireOpen !== "function" ||
      typeof currentDigest !== "function" ||
      typeof readObject !== "function"
    )
      throw Error();
    const start = now();
    const documents = approvedDocuments(policy, terms, notice, start);
    // Never use the production signer with test documents, or vice versa.
    if (
      policy.revision === approved.revision ||
      (publicPin ?? coveragePin) === coveragePin
    ) {
      if (
        policy.revision !== approved.revision ||
        (publicPin !== undefined && publicPin !== coveragePin) ||
        !opening(collectionEnabled, terms, notice, activationRecord, start)
      )
        throw Error();
    }
    const privateKey = loadSigner(encodedKey, publicPin);
    const { readComment } = githubAcceptance({
      ...documents,
      now,
      call,
      lookup: store.lookup,
    });
    // Bound every challenge to the original evaluation window. Never extend
    // an earlier deadline supplied by the private custodian.
    const deadline = start + 60000;
    const readSnapshot = custodianSource({
      policy,
      now,
      currentDigest,
      readObject,
    });
    const resolve = coverageResolver({
      call,
      now,
      async readDecisions(target) {
        const current = await readSnapshot(target);
        if (!id(current.validUntil)) throw Error();
        return {
          ...current,
          validUntil: Math.min(deadline, current.validUntil),
        };
      },
    });
    const options = {
      privateKey,
      agreement: documents.revision,
      effectiveAt: policy.effectiveAt,
      collectionAt: policy.collectionAt,
      now,
      readComment,
      resolve,
    };
    // Use the same live approvalWindow instance as the custodian.
    // Pin it across both challenges. A cached environment value is insufficient.
    let pinned, tip;
    async function guard(lower) {
      const current = await currentCommit();
      const binding = currentCommit.binding();
      if (
        typeof current !== "string" ||
        !/^[0-9a-f]{40}$/.test(current) ||
        /^0+$/.test(current) ||
        typeof binding !== "string" ||
        !/^[0-9a-f]{64}$/.test(binding) ||
        /^0+$/.test(binding)
      )
        throw Error();
      pinned ??= binding;
      tip ??= current;
      if (
        current !== tip ||
        pinned !== binding ||
        (await requireOpen(binding)) !== true ||
        currentCommit.binding() !== pinned
      )
        throw Error();
      const time = now();
      if (!id(time) || time < lower || time >= deadline) throw Error();
      return time;
    }
    return Object.freeze({
      async request(challenge) {
        try {
          const query = structuredClone(challenge);
          const time = now();
          if (
            !id(time) ||
            time < start ||
            time >= deadline ||
            !matches(scope, query)
          )
            throw Error();
          const before = await guard(time);
          const result = await issueCoverage(query, options);
          await guard(before);
          return result;
        } catch {
          throw Error("Private CLA coverage unavailable");
        }
      },
    });
  } catch {
    throw Error("Private CLA coverage unavailable");
  }
}
