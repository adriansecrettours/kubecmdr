import { branchErrors } from "../scripts/branch.mjs";
import { checkRelease } from "../scripts/release.mjs";

const required = [
  "docs-release",
  "frontend",
  "rust-desktop",
  "windows-tests",
  "windows-desktop",
  "hosted-image",
  "dependencies",
];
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

function verifiedBootstrap(s) {
  const base = s.release?.base;
  const proof = base?.changelogAbsence;
  return (
    s.repoId === 1493706001 &&
    s.sourceRepoId === s.repoId &&
    s.prNumber === 19 &&
    base?.changelog === "" &&
    proof?.verified === true &&
    proof.source === "git-tree" &&
    proof.path === "CHANGELOG.md" &&
    proof.baseSha === s.baseSha
  );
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
    if (
      (!text(s.release?.base?.changelog) && !verifiedBootstrap(s)) ||
      !text(s.release?.head?.changelog)
    )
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
      const cla = s.cla;
      const receipt =
        Array.isArray(cla?.receipts) &&
        unique(cla.receipts, (r) => r.id === id && r.revision === cla.revision);
      if (
        cla?.enabled !== true ||
        !text(cla.revision) ||
        receipt?.verified !== true ||
        receipt.revoked !== false ||
        receipt.authorized !== true
      )
        errors.push(
          "Current authorized CLA receipt required for account " + id,
        );
    }
  }
  return errors;
}
