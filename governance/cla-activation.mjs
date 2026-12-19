import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { id, revision } from "./github.mjs";

const start = Date.parse("2026-12-19T23:00:00Z");
export const approved = Object.freeze({
  revision: "8b0cb1dc5e8f7586646bf37f4ebf79cd8dd79331abeae9883249a1f41cc5987c",
  privacy: "dbdbabd0067239cd49bde9688d5f403434a6492c3f23e0809eae41891fa5d4bc",
  effectiveAt: start,
  collectionAt: start,
});
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function opening(flag, terms, notice, record, now) {
  return (
    flag === "true" &&
    id(now) &&
    now >= start &&
    hash(terms) === approved.revision &&
    hash(notice) === approved.privacy &&
    hash(record) ===
      "36d4f12c9d1e1d34b91bbc415c7728b5de50784945bf68587257663c927d5d98"
  );
}
const root = "https://github.com/dadasco/kubecmdr/blob/";
const docs = root + "895e0dc4fcc577ce41e878223789c4c032de5acf/";
export const eligible = (pr) =>
  pr.ready === true &&
  pr.base === "main" &&
  pr.repoId === 1493706001 &&
  id(pr.prNumber) &&
  id(pr.sourceRepoId) &&
  pr.sourceRepoId !== pr.repoId &&
  id(pr.createdAt) &&
  pr.createdAt >= start;
export function invitation(pr, enabled) {
  if (!enabled || !eligible(pr))
    return {
      title: "External merges remain blocked",
      summary: "Do not post a CLA confirmation for this revision.",
    };
  return {
    title: "CLA collection is open for PR #" + pr.prNumber,
    summary: [
      "External merges remain blocked. Confirmation does not authorize a merge.",
      "Read the [agreement](" +
        docs +
        "CLA.md), [privacy notice](" +
        docs +
        "docs/contributor-privacy.md) and [activation record](" +
        root +
        "main/docs/cla-activation.md).",
      "Only identified contributors who have not confirmed this version should post the following sentence as a new standalone PR conversation comment. Your account, time and comment will be public. Never post personal or employer documents.",
      "`I agree to the kubecmdr CLA (SHA-256 " + approved.revision + ").`",
    ].join("\n\n"),
  };
}
export async function requireInvitation(call, pr, acceptedAt) {
  const rev = revision(pr);
  if (eligible(pr)) {
    const response = await call(
      "/repos/dadasco/kubecmdr/commits/" +
        rev.headSha +
        "/check-runs?filter=all&app_id=6214250&check_name=kubecmdr-policy&per_page=100",
    );
    const [row] = response.check_runs;
    const expected = invitation(pr, true);
    const issued = Date.parse(row?.completed_at);
    if (
      id(acceptedAt) &&
      issued >= pr.createdAt &&
      issued <= acceptedAt &&
      response.total_count === 1 &&
      response.check_runs.length === 1 &&
      row.app.id === 6214250 &&
      row.name === "kubecmdr-policy" &&
      row.head_sha === rev.headSha &&
      row.status === "completed" &&
      row.conclusion === "failure" &&
      isDeepStrictEqual(JSON.parse(row.external_id), rev) &&
      row.output.title === expected.title &&
      row.output.summary === expected.summary
    )
      return;
  }
  throw Error("Current CLA invitation unavailable");
}
