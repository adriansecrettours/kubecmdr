// Trusted construction only. Inputs come from reviewed configuration and the
// protected reader, never a PR, a dispatch parameter or a public artifact.
import { custodianSource } from "./cla-custodian.mjs";
import { approvedDocuments } from "./cla-intake.mjs";
import { githubAcceptance } from "./cla-github.mjs";
import { coverageResolver, issueCoverage } from "./cla-issuer.mjs";
import { loadSigner } from "./cla-signing.mjs";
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
    currentDigest,
    readObject,
    encodedKey,
    publicPin,
  },
) {
  try {
    const scope = revision(target);
    if (
      scope.repoId !== 1493706001 ||
      scope.headSha === scope.baseSha ||
      typeof store.lookup !== "function" ||
      Object.keys(store).length !== 1 ||
      typeof call !== "function" ||
      typeof currentDigest !== "function" ||
      typeof readObject !== "function"
    )
      throw Error();
    const start = now();
    const documents = approvedDocuments(policy, terms, notice, start);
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
          return await issueCoverage(query, options);
        } catch {
          throw Error("Private CLA coverage unavailable");
        }
      },
    });
  } catch {
    throw Error("Private CLA coverage unavailable");
  }
}
