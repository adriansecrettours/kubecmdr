import assert from "node:assert/strict";
import { connectorEvidence } from "../governance/connector.mjs";
const rev = {
  repoId: 1493706001,
  sourceRepoId: 1493706001,
  prNumber: 17,
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
};
const bot = { id: "BOT_kgDOC98s_g", __typename: "Bot" };
export function connectorFixture(requested = rev.prNumber) {
  const verdict = {
    commit_sha: rev.headSha,
    has_any_findings: false,
    has_unresolved_findings: false,
    status: "completed",
  };
  const security = {
    commit_sha: null,
    has_any_findings: null,
    has_unresolved_findings: null,
    status: null,
  };
  const row = (id, body) => ({
    id,
    node_id: "node" + id,
    body,
    user: { type: "Bot", id: 199175422, login: "chatgpt-codex-connector[bot]" },
    performed_via_github_app: { id: 1144995, slug: "chatgpt-codex-connector" },
    issue_url: "https://api.github.com/repos/dadasco/kubecmdr/issues/17",
    created_at: "2026-12-16T12:00:00Z",
    updated_at: "2026-12-16T12:00:00Z",
  });
  const summary = row(1, "");
  const receipt = row(
    2,
    "<!-- codex-review-receipt:v1 -->\n\nCodex Review: Didn't find any major issues.\n\n**Reviewed commit:** `aaaaaaaaaa`\n\n<details>",
  );
  const rows = [summary, receipt];
  const meta = {
    baseRefName: "main",
    commits: { totalCount: 1 },
    history: {
      nodes: [
        { __typename: "PullRequestCommit", commit: { oid: rev.headSha } },
        {
          __typename: "IssueComment",
          id: summary.node_id,
          lastEditedAt: summary.updated_at,
        },
        { __typename: "IssueComment", id: receipt.node_id, lastEditedAt: null },
      ],
      pageInfo: { hasNextPage: false },
    },
    timelineItems: { nodes: [], pageInfo: { hasNextPage: false } },
    headRefOid: rev.headSha,
    baseRefOid: rev.baseSha,
  };
  const api = async (path) => {
    assert.ok(path.startsWith("issues/" + requested + "/comments?"));
    return path.endsWith("page=1") ? rows.slice(0, 100) : rows.slice(100);
  };
  api.nativeInfo = async () => ({
    pr: meta,
    comments: [summary, receipt].map((r, i) => ({
      id: r.node_id,
      body: r.body,
      author: bot,
      editor: i ? null : bot,
      isMinimized: false,
      lastEditedAt: i ? null : r.updated_at,
    })),
  });
  const render = () => {
    summary.body =
      "<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 " +
      JSON.stringify({ code_review: verdict, security_review: security }) +
      " -->\n\n<details>";
  };
  render();
  return {
    render,
    verdict,
    security,
    summary,
    receipt,
    rows,
    meta,
    api,
    run: async () => {
      render();
      return connectorEvidence(api, rev);
    },
  };
}
