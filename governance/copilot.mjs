import { id, revision } from "./github.mjs";
import { all, requireEvidence as verify } from "./installation.mjs";

// Numeric GitHub account ID, independent of the policy App and Actions issuer.
export const copilotId = 175728472;

// GitHub returns reviews in chronological order. A later comment, dismissal,
// change request or review for another commit must supersede a prior pass.
export function copilotDecision(target, rows, now = Date.now()) {
  const rev = revision(target);
  const reviews = rows.filter((r) => r.user?.id === copilotId);
  const last = reviews.at(-1);
  const success =
    !!last &&
    last.user.type === "Bot" &&
    id(last.id) &&
    last.state === "APPROVED" &&
    last.commit_id === rev.headSha &&
    Number.isFinite(Date.parse(last.submitted_at)) &&
    Date.parse(last.submitted_at) <= now &&
    reviews.every(
      (r, i) =>
        id(r.id) &&
        r.user.type === "Bot" &&
        Number.isFinite(Date.parse(r.submitted_at)) &&
        (!i ||
          Date.parse(r.submitted_at) >
            Date.parse(reviews[i - 1].submitted_at) ||
          (r.submitted_at === reviews[i - 1].submitted_at &&
            r.id > reviews[i - 1].id)),
    );
  return {
    ...rev,
    verified: true,
    conclusion: success ? "success" : "failure",
    expiresAt: now + 300000,
  };
}
export function copilotReview(api) {
  return async (target) => {
    const rev = revision(target);
    const reviews = await all(api, "pulls/" + rev.prNumber + "/reviews");
    return copilotDecision(rev, reviews);
  };
}

// The signature and maintainer identity of the exact head are checked first.
export function declaration(rev, maintainerId, message) {
  const field = (name, optional = false) => {
    const values = message
      .split(/\r?\n/)
      .filter((x) => x.startsWith(name + ":"))
      .map((x) => x.slice(name.length + 1).trim());
    if (optional && !values.length) return undefined;
    verify(values.length === 1 && values[0]);
    return values[0];
  };
  const impact = field("Review-Impact");
  verify(["visible", "internal"].includes(impact));
  return {
    ...revision(rev),
    maintainerId,
    visible: impact === "visible",
    documentation: field("Review-Docs"),
    correction: field("Review-Correction", true),
  };
}
