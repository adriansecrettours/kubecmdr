// Offline only. A trusted reader must independently authenticate both open,
// non-draft PRs to main, the complete source participants, the Git trees,
// the maintainer's pinned signature and the latest review. Never use PR
// descriptions or contributor-supplied flags as evidence.
import { isDeepStrictEqual } from "node:util";
import { readCoverage } from "./cla-coverage.mjs";
import { declaration } from "./declaration.mjs";
import { id, matches, revision } from "./github.mjs";

const owner = 152498;
const repository = 1493706001;
function requireEvidence(value) {
  if (!value) throw Error("Unverified integration provenance");
}
export function integrationProvenance(data, now) {
  const source = revision(data.source),
    target = revision(data.target);
  const { contributors, request, wrapper, approval, sourceComparison } = data;
  requireEvidence(
    data.targetAuthor === owner &&
      data.sourceOpen === true &&
      data.targetOpen === true &&
      source.repoId === repository &&
      source.sourceRepoId !== repository &&
      target.repoId === repository &&
      target.sourceRepoId === repository &&
      source.prNumber !== target.prNumber &&
      source.baseSha === data.main &&
      target.baseSha === data.main &&
      new Set([data.main, source.headSha, target.headSha]).size === 3 &&
      sourceComparison.status === "ahead" &&
      sourceComparison.mergeBase === data.main,
  );
  requireEvidence(
    contributors instanceof Set &&
      contributors.has(data.sourceAuthor) &&
      [...contributors].every(id) &&
      !contributors.has(owner) &&
      id(now) &&
      matches(source, approval) &&
      approval.reviewerId === owner &&
      approval.state === "APPROVED" &&
      approval.dismissed === false &&
      id(approval.expiresAt) &&
      approval.expiresAt > now,
  );
  for (const commit of [request, wrapper]) {
    requireEvidence(
      commit.verified === true &&
        commit.signerId === owner &&
        commit.authorId === owner &&
        commit.committerId === owner &&
        commit.tree === data.sourceTree &&
        Array.isArray(commit.parents),
    );
  }
  // The PR number only becomes available after opening a draft.
  // Bind the new, empty consent commit to the original signed merge.
  const requests = request.message
    .split(/\r?\n/)
    .filter((line) => /^\s*Review-Request\s*:/i.test(line));
  requireEvidence(
    request.sha === target.headSha &&
      request.parents.length === 1 &&
      request.parents[0] === wrapper.sha &&
      requests.length === 1 &&
      requests[0] === "Review-Request: " + target.prNumber &&
      !/co-authored-by\s*:/i.test(request.message) &&
      declaration(target, owner, request.message).engine === "native",
  );
  // Only a signed two-parent merge whose full tree equals the reviewed tip.
  // Authorship stays in the original DAG. No conflict edits or extra commits.
  requireEvidence(
    typeof wrapper.sha === "string" &&
      /^[a-f0-9]{40}$/.test(wrapper.sha) &&
      ![data.main, source.headSha, target.headSha].includes(wrapper.sha) &&
      wrapper.parents.length === 2 &&
      wrapper.parents[0] === data.main &&
      wrapper.parents[1] === source.headSha &&
      typeof data.sourceTree === "string" &&
      /^[a-f0-9]{40}$/.test(data.sourceTree) &&
      wrapper.message ===
        "Integrate external PR #" +
          source.prNumber +
          " from repository " +
          source.sourceRepoId +
          " at " +
          source.headSha,
  );
  return {
    source,
    target,
    contributors: [...contributors].sort((a, b) => a - b),
  };
}

// No merge capability. A final authorization must still order withdrawals
// against the joint source and target, with an independent live window.
export async function integrationCoverage({ read, provider }) {
  try {
    const start = provider.now();
    const original = structuredClone(await read());
    const bound = integrationProvenance(original, start);
    const owners = original.owners;
    requireEvidence(
      owners instanceof Map &&
        owners.size === bound.contributors.length &&
        bound.contributors.every(
          (key) =>
            owners.has(key) &&
            (owners.get(key) === null || id(owners.get(key))),
        ),
    );
    const agreement = provider.agreement;
    let last = start;
    let prior;
    for (let i = 0; i < 2; i++) {
      const receipts = await readCoverage(bound.source, provider);
      requireEvidence(
        receipts.length === bound.contributors.length &&
          receipts.every(
            (r) => owners.has(r.id) && owners.get(r.id) === r.organizationId,
          ),
      );
      if (prior) requireEvidence(isDeepStrictEqual(prior, receipts));
      prior = receipts;
      const current = await read();
      const end = provider.now();
      requireEvidence(
        id(end) &&
          end >= last &&
          end - start < 60000 &&
          provider.agreement === agreement &&
          isDeepStrictEqual(current, original) &&
          isDeepStrictEqual(integrationProvenance(current, end), bound) &&
          prior.every(
            (r) => r.expiresAt > end && (!r.grant || r.grant.expiresAt > end),
          ),
      );
      last = end;
    }
    return bound;
  } catch {
    throw Error("Integration coverage unavailable");
  }
}
