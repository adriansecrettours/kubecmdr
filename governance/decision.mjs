import { branchErrors } from "../scripts/branch.mjs";
import { checkRelease } from "../scripts/release.mjs";

const required = ["docs-release", "unit-tests", "dependencies"];
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const sha = (value) =>
  typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const text = (value) => typeof value === "string" && value.trim().length > 0;
const revision = ["repoId", "sourceRepoId", "prNumber", "baseSha", "headSha"];
function validReview(review) {
  return (
    positive(review?.reviewerId) &&
    typeof review.dismissed === "boolean" &&
    ["CHANGES_REQUESTED", "APPROVED", "COMMENTED", "DISMISSED"].includes(
      review.state,
    ) &&
    (review.state !== "DISMISSED" || review.dismissed)
  );
}
function matches(s, item) {
  return (
    item?.verified === true && revision.every((key) => s[key] === item[key])
  );
}
function unique(items, predicate) {
  const found = items.filter(predicate);
  return found.length === 1 ? found[0] : undefined;
}

// Only the trusted adapter may assemble this snapshot. It resolves astachowiak's
// ID, authenticates attestations, verifies ancestry and exhausts pagination.
// Reviews and receipts are current effective records, never event history.
export function preflight(s) {
  try {
    if (
      s?.complete !== true ||
      ![s.repoId, s.sourceRepoId, s.prNumber, s.maintainerId, s.now].every(
        positive,
      ) ||
      !sha(s.baseSha) ||
      !sha(s.headSha) ||
      s.baseSha === s.headSha ||
      ![
        s.competing,
        s.identities,
        s.commits,
        s.externalCoauthors,
        s.approvedBots,
        s.checks,
        s.objections,
        s.reviews,
      ].every(Array.isArray)
    )
      return ["Incomplete policy snapshot."];
    if (!s.reviews.every(validReview))
      return ["Missing or invalid effective review evidence."];
    const errors = branchErrors({ ...s, repoId: s.sourceRepoId });
    if (s.competing.length) errors.push("Another open PR shares this head.");
    if (
      s.objections.length ||
      s.reviews.some(
        (r) => r.state === "CHANGES_REQUESTED" && r.dismissed !== true,
      )
    )
      errors.push("Resolve outstanding objections.");
    for (const name of required) {
      const job = unique(s.checks, (c) => c.name === name);
      if (!matches(s, job) || job.conclusion !== "success")
        errors.push("Missing trusted success for " + name);
    }
    const impact = s.impact;
    if (
      !matches(s, impact) ||
      impact.maintainerId !== s.maintainerId ||
      !text(impact.documentation) ||
      typeof impact.visible !== "boolean"
    )
      errors.push("Verified maintainer impact declaration required.");
    if (!text(s.release?.base?.changelog) || !text(s.release?.head?.changelog))
      errors.push("Missing changelog.");
    else
      errors.push(
        ...checkRelease(s.release.base, s.release.head, {
          visible: impact?.visible,
          correction: impact?.correction,
        }),
      );
    errors.push(...contributionErrors(s));
    return errors;
  } catch {
    return ["Malformed policy evidence."];
  }
}

export function decide(s) {
  const errors = preflight(s);
  try {
    if (
      !matches(s, s.automated) ||
      s.automated.conclusion !== "success" ||
      !positive(s.automated.expiresAt) ||
      s.automated.expiresAt <= s.now
    )
      errors.push("Current automated approval required.");
    return errors;
  } catch {
    return ["Malformed policy evidence."];
  }
}

function contributionErrors(s) {
  const errors = [];
  const contributors = new Set([s.authorId, ...s.externalCoauthors]);
  const seen = new Set();
  for (const commit of s.commits) {
    if (
      !sha(commit.sha) ||
      seen.has(commit.sha) ||
      typeof commit.inherited !== "boolean"
    )
      return ["Invalid commit history."];
    seen.add(commit.sha);
    if (commit.inherited && commit.sha !== s.headSha) continue;
    if (
      commit.inherited ||
      commit.sha === s.baseSha ||
      commit.verified !== true ||
      !Array.isArray(commit.coauthors)
    )
      return ["Verify every incoming commit and its authorship."];
    contributors.add(commit.authorId);
    for (const id of commit.coauthors) contributors.add(id);
  }
  if (!seen.has(s.headSha)) errors.push("Missing head commit.");
  const identity = (id) =>
    unique(s.identities, (i) => i.id === id && positive(id));
  const maintainer = identity(s.maintainerId);
  if (maintainer?.verified !== true || maintainer.type !== "human")
    return ["Verify maintainer identity."];
  const external = [...contributors].filter((id) => id !== s.maintainerId);
  if (!external.length) return errors;
  const approval = unique(s.reviews, (r) => r.reviewerId === s.maintainerId);
  if (
    contributors.has(s.maintainerId) ||
    !matches(s, approval) ||
    approval.dismissed !== false ||
    !positive(approval.expiresAt) ||
    approval.expiresAt <= s.now ||
    approval.state !== "APPROVED"
  )
    errors.push("Independent current maintainer approval required.");
  for (const id of external) {
    const person = identity(id);
    if (person?.verified !== true || !["human", "bot"].includes(person.type)) {
      errors.push("Unverified contributor.");
    } else if (person.type === "bot") {
      if (!s.approvedBots.includes(id)) errors.push("No approved bot policy.");
    } else {
      if (!covered(s, person))
        errors.push(
          "Current authorized CLA receipt required for account " + id,
        );
    }
  }
  return errors;
}

// Offline policy only. The trusted adapter must verify the underlying grants
// and issue fresh coverage for this PR. Never accept contributor-supplied flags.
function covered(s, person) {
  const cla = s.cla;
  if (
    cla?.enabled !== true ||
    typeof cla.revision !== "string" ||
    !/^[a-f0-9]{64}$/.test(cla.revision) ||
    !Array.isArray(cla.receipts)
  )
    return false;
  const receipt = unique(cla.receipts, (r) => r.id === person.id);
  const current = (record) =>
    matches(s, record) &&
    record.id === person.id &&
    record.organizationId === person.organizationId &&
    record.revision === cla.revision &&
    record.authorized === true &&
    record.revoked === false &&
    record.disputed === false &&
    positive(record.acceptedAt) &&
    record.acceptedAt <= s.now &&
    positive(record.expiresAt) &&
    record.expiresAt > s.now;
  if (!current(receipt)) return false;
  if (person.organizationId === null) return receipt.grant === undefined;
  return (
    positive(person.organizationId) &&
    current(receipt.grant) &&
    positive(receipt.grant.representativeId) &&
    receipt.grant.authorityVerified === true
  );
}
