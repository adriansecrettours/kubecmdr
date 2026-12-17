import { createHash } from "node:crypto";
import { id, revision } from "./github.mjs";
import { all, requireEvidence as verify } from "./installation.mjs";

const botId = 199175422;
const login = "chatgpt-codex-connector";
const summary = "<!-- codex-pull-request-review-summary -->";
const receipt = "<!-- codex-review-receipt:v1 -->";
const bot = (actor) =>
  actor?.__typename === "Bot" && actor.id === "BOT_kgDOC98s_g";

// A receipt is an issue comment, not a commit review. Bind its node ID to
// the full head in GitHub's PR history, rejecting any ambiguous abbreviation.
function verifyHistory(pr, clean, report, head) {
  const cutoff = Date.parse(clean.created_at);
  const predates = (value) =>
    typeof value === "string" && Date.parse(value) < cutoff;
  const events = pr.history?.nodes;
  verify(Array.isArray(events) && pr.history.pageInfo?.hasNextPage === false);
  const commits = [];
  let atReceipt = null;
  for (const event of events) {
    if (event?.__typename === "PullRequestCommit") {
      const oid = event.commit?.oid;
      verify(typeof oid === "string" && /^[a-f0-9]{40}$/.test(oid));
      commits.push(oid);
    } else if (event?.__typename === "CommentDeletedEvent") {
      // Deleted bodies are unavailable. A missing command cannot be ruled
      // out unless both timeline order and timestamp predate the receipt.
      verify(atReceipt === null && predates(event.createdAt));
    } else {
      verify(event?.__typename === "IssueComment" && event.id);
      if (event.id === clean.node_id) {
        verify(event.lastEditedAt === null);
        verify(atReceipt === null && commits.length > 0);
        atReceipt = commits.at(-1);
      } else if (event.id !== report.node_id) {
        // An edit can remove the request from the current REST body.
        verify(event.lastEditedAt === null || predates(event.lastEditedAt));
      }
    }
  }
  verify(
    commits.length === pr.commits?.totalCount &&
      new Set(commits).size === commits.length &&
      commits.filter((oid) => oid.startsWith(head.slice(0, 10))).length === 1 &&
      atReceipt === head &&
      commits.at(-1) === head,
  );
}

export async function connectorEvidence(api, target, mergedAt) {
  const rev = revision(target);
  verify(rev.repoId === 1493706001 && rev.sourceRepoId === rev.repoId);
  const path = "issues/" + rev.prNumber;
  const rows = await all(api, path + "/comments");
  const authored = rows.filter((r) => r.user?.id === botId);
  const summaries = authored.filter((r) => r.body.startsWith(summary));
  const receipts = authored.filter(
    (r) =>
      r.body.startsWith(receipt) &&
      r.body.includes(
        "**Reviewed commit:** `" + rev.headSha.slice(0, 10) + "`",
      ),
  );
  verify(summaries.length === 1 && receipts.length === 1);
  const [report, clean] = [summaries[0], receipts[0]];
  verify(report.id !== clean.id && report.node_id !== clean.node_id);
  const pair = [report, clean];
  for (const row of pair)
    verify(
      id(row.id) &&
        row.node_id &&
        row.user.type === "Bot" &&
        row.user.login === login + "[bot]" &&
        row.performed_via_github_app?.id === 1144995 &&
        row.performed_via_github_app.slug === login &&
        row.issue_url ===
          "https://api.github.com/repos/dadasco/kubecmdr/" + path,
    );
  // Require the observed v1 wire format. Unknown versions and duplicate JSON keys fail closed.
  const line = report.body.split("\n")[1];
  verify(report.body.split("<!-- codex-review-state:").length === 2);
  const prefix = "<!-- codex-review-state:v1 ";
  verify(
    report.body.startsWith(summary + "\n") &&
      line.startsWith(prefix) &&
      line.endsWith(" -->"),
  );
  const raw = line.slice(prefix.length, -4);
  const state = JSON.parse(raw);
  const matchesReview = (review, unused = false) =>
    review != null &&
    Object.keys(review).length === 4 &&
    review.commit_sha === (unused ? null : rev.headSha) &&
    review.status === (unused ? null : "completed") &&
    review.has_any_findings === (unused ? null : false) &&
    review.has_unresolved_findings === (unused ? null : false);
  verify(
    JSON.stringify(state) === raw &&
      Object.keys(state).length === 2 &&
      matchesReview(state.code_review) &&
      (matchesReview(state.security_review) ||
        matchesReview(state.security_review, true)),
  );
  const lines = clean.body.split("\n");
  verify(
    lines[0] === receipt &&
      lines[2].startsWith("Codex Review: Didn't find any major issues.") &&
      lines[4] === "**Reviewed commit:** `" + rev.headSha.slice(0, 10) + "`" &&
      clean.created_at === clean.updated_at &&
      Date.parse(report.created_at) <= Date.parse(clean.created_at) &&
      Date.parse(clean.created_at) <= Date.parse(report.updated_at),
  );
  // Only the two authenticated comments may quote commands in their footer.
  // A request or edit can arrive before the connector refreshes the summary.
  for (const row of rows) {
    if (pair.includes(row)) continue;
    if (/@codex\s+(?:security\s+)?review\b/i.test(row.body))
      verify(
        Date.parse(row.created_at) < Date.parse(clean.created_at) &&
          Date.parse(row.updated_at) < Date.parse(clean.created_at),
      );
  }
  const { pr, comments } = await api.nativeInfo(
    rev.prNumber,
    pair.map((r) => r.node_id),
  );
  // Live review forbids all branch rewrites. A merged candidate may have
  // one deletion strictly after the independently verified merge time.
  const events = pr.timelineItems.nodes;
  if (mergedAt !== undefined) {
    verify(
      typeof mergedAt === "string" &&
        pr.mergedAt === mergedAt &&
        Date.parse(report.updated_at) < Date.parse(mergedAt),
    );
  }
  verify(
    pr.headRefOid === rev.headSha &&
      pr.baseRefOid === rev.baseSha &&
      pr.baseRefName === "main" &&
      (events.length === 0 ||
        (mergedAt !== undefined &&
          events.length === 1 &&
          events[0].__typename === "HeadRefDeletedEvent" &&
          Date.parse(events[0].createdAt) > Date.parse(mergedAt))) &&
      pr.timelineItems.pageInfo.hasNextPage === false &&
      comments.length === 2 &&
      comments.every(
        (c, i) =>
          c.id === pair[i].node_id &&
          c.body === pair[i].body &&
          bot(c.author) &&
          c.isMinimized === false,
      ) &&
      bot(comments[0].editor) &&
      comments[0].lastEditedAt === report.updated_at &&
      comments[1].editor === null &&
      comments[1].lastEditedAt === null,
  );
  verifyHistory(pr, clean, report, rev.headSha);
  return {
    ...rev,
    digest: createHash("sha256")
      .update(JSON.stringify(pair.map((r) => [r.id, r.updated_at, r.body])))
      .digest("hex"),
  };
}
