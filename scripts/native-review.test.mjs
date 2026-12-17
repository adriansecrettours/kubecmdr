import { nativeInfo } from "../governance/installation.mjs";
import { connectorEvidence } from "../governance/connector.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { connectorFixture as fixture } from "./native-fixture.mjs";

const rejected = { message: "Unverified review evidence" };
const rev = {
  repoId: 1493706001,
  sourceRepoId: 1493706001,
  prNumber: 17,
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
};
test("the production GitHub query bounds the count separately from the commit timeline", async () => {
  const ids = ["summary", "receipt"];
  const pullRequest = { commits: { totalCount: 10 } };
  const result = await nativeInfo(
    async (path, method, { query, variables }) => {
      assert.equal(path, "/graphql");
      assert.equal(method, "POST");
      assert.deepEqual(variables, { number: rev.prNumber, ids });
      const text = query.replace(/\s+/g, "");
      assert.ok(text.includes("commits(first:1){totalCount}"));
      assert.ok(text.includes("mergedAt"));
      assert.ok(text.includes("...onHeadRefDeletedEvent{createdAt}"));
      assert.ok(
        text.includes(
          "history:timelineItems(first:100,itemTypes:[PULL_REQUEST_COMMIT,ISSUE_COMMENT,COMMENT_DELETED_EVENT])",
        ),
      );
      assert.ok(text.includes("...onCommentDeletedEvent{createdAt}"));
      assert.ok(text.includes("...onIssueComment{idlastEditedAt}"));
      assert.ok(text.includes("pageInfo{hasNextPage}"));
      return {
        data: {
          repository: { databaseId: rev.repoId, pullRequest },
          nodes: [],
        },
      };
    },
    rev.prNumber,
    ids,
  );
  assert.equal(result.pr.commits.totalCount, 10);
});

test("native evidence requires a full head match and a clean independent receipt across pages", async () => {
  const s = fixture();
  s.rows.unshift(
    ...Array.from({ length: 100 }, (_, i) => ({
      id: i + 100,
      user: { id: 12 },
      body: "hello",
    })),
  );
  assert.equal((await s.run()).headSha, rev.headSha);
});
test("missing, stale, malformed, conflicting or unauthenticated evidence never passes", async () => {
  for (const change of [
    (s) => s.rows.pop(),
    (s) => s.rows.shift(),
    (s) => s.rows.push(s.summary),
    (s) => s.rows.push({ ...s.receipt }),
    (s) => (s.verdict.status = "running"),
    (s) => (s.verdict.status = "failed"),
    (s) => (s.verdict.has_any_findings = true),
    (s) => (s.verdict.has_unresolved_findings = true),
    (s) => delete s.verdict.has_any_findings,
    (s) => (s.verdict.commit_sha = "a".repeat(39) + "b"),
    (s) => (s.verdict.unknown = true),
    (s) => (s.summary.user.id = 1),
    (s) => (s.summary.user.type = "User"),
    (s) => (s.receipt.performed_via_github_app.id = 3),
    (s) => (s.receipt.issue_url += "3"),
    (s) =>
      (s.receipt.body = s.receipt.body.replace("aaaaaaaaaa", "bbbbbbbbbb")),
    (s) => (s.meta.headRefOid = rev.baseSha),
    (s) => (s.meta.baseRefOid = rev.headSha),
    (s) => s.meta.timelineItems.nodes.push({}),
    (s) => (s.receipt.updated_at = "2026-12-16T12:01:00Z"),
    (s) =>
      s.rows.push({
        id: 9,
        user: { id: 152498 },
        body: "@codex review",
        created_at: "2026-12-16T12:02:00Z",
      }),
  ]) {
    const s = fixture();
    change(s);
    await assert.rejects(s.run(), rejected, String(change));
  }
});
test("GitHub readback rejects edits, minimization, inconsistent bodies and missing comments", async () => {
  for (const invalidate of [
    (a) => (a[0].editor = { id: "other" }),
    (a) => (a[0].lastEditedAt = "2026-12-16T11:59:59Z"),
    (a) => (a[1].editor = a[1].author),
    (a) => (a[1].isMinimized = true),
    (a) => (a[0].body += "x"),
    (a) => a.pop(),
  ]) {
    const s = fixture(),
      read = s.api.nativeInfo;
    s.api.nativeInfo = async () => {
      const result = await read();
      invalidate(result.comments);
      return result;
    };
    await assert.rejects(s.run(), rejected);
  }
});

test("GitHub readback fails closed on an outage", async () => {
  const s = fixture();
  const outage = new Error("offline");
  s.api.nativeInfo = async () => {
    throw outage;
  };
  await assert.rejects(s.run(), (error) => error === outage);
});

test("reject ambiguous metadata, a fork, and a copied bot comment", async () => {
  const s = fixture();
  for (const target of [
    { ...rev, repoId: 7 },
    { ...rev, sourceRepoId: 7 },
  ]) {
    await assert.rejects(connectorEvidence(s.api, target), rejected);
  }
  // Return PR 17's bot comments when the client requests PR 18.
  const copied = fixture(18);
  await assert.rejects(
    connectorEvidence(copied.api, { ...rev, prNumber: 18 }),
    rejected,
  );
  const body = s.summary.body;
  for (const invalid of [
    body.replace("state:v1", "state:v2"),
    body.replace(
      '"status":"completed"',
      '"status":"failed","status":"completed"',
    ),
    body + "<!-- codex-review-state:v1 {} -->",
    body.replace('"code_review"', '"copy"'),
    body.replace('"security_review"', '"copy"'),
    body.replace(/"security_review":\{[^}]*\}/, '"security_review":{}'),
    body.replace(/"security_review":\{[^}]*\}/, '"security_review":null'),
  ]) {
    s.summary.body = invalid;
    await assert.rejects(connectorEvidence(s.api, rev), rejected);
  }
  s.summary.body = body;
  s.receipt.user = {
    type: "User",
    id: 152498,
    login: "chatgpt-codex-connector[bot]",
  };
  await assert.rejects(connectorEvidence(s.api, rev), rejected);
});

test("security evidence must be unused or clean for this exact head", async () => {
  const clean = fixture();
  Object.assign(clean.security, clean.verdict);
  assert.equal((await clean.run()).headSha, rev.headSha);
  for (const patch of [
    { has_any_findings: true },
    { has_unresolved_findings: true },
    { commit_sha: rev.baseSha },
    { status: "running" },
    { status: "failed" },
    { status: undefined },
    { unknown: null },
  ]) {
    for (const active of [true, false]) {
      const s = fixture();
      if (active) Object.assign(s.security, s.verdict);
      Object.assign(s.security, patch);
      await assert.rejects(s.run(), rejected, JSON.stringify(patch));
    }
  }
});

test("later requests from any commenter invalidate the receipt, including edits", async () => {
  const prior = "2026-12-16T11:59:00Z";
  const later = "2026-12-16T12:01:00Z";
  const s = fixture();
  s.receipt.body += '\n- Comment "@codex review".';
  const request = {
    id: 8,
    user: { id: 42 },
    body: "@codex review",
    created_at: prior,
    updated_at: prior,
  };
  s.rows.push(request);
  assert.equal((await s.run()).headSha, rev.headSha);
  for (const body of ["@codex review", "@CODEX  security review"]) {
    for (const created_at of [later, prior, s.receipt.created_at]) {
      Object.assign(request, {
        body,
        created_at,
        updated_at: created_at === prior ? later : created_at,
      });
      await assert.rejects(s.run(), rejected);
    }
  }
});

test("bind a short receipt to a unique full PR head preceding it", async () => {
  const prior = {
    __typename: "PullRequestCommit",
    commit: { oid: rev.baseSha },
  };
  const clean = fixture();
  clean.meta.history.nodes.unshift(prior);
  clean.meta.commits.totalCount++;
  assert.equal((await clean.run()).headSha, rev.headSha);
  for (const change of [
    (h) => h.nodes.reverse(),
    (h) => h.nodes.pop(),
    (h) => h.nodes.push(h.nodes[2]),
    (h) => (h.pageInfo.hasNextPage = true),
    (h) => (h.nodes[0].commit.oid = "a".repeat(39) + "b"),
    (h, m) => m.commits.totalCount++,
    (h, m) => {
      h.nodes.unshift({
        __typename: "PullRequestCommit",
        commit: { oid: "a".repeat(10) + "b".repeat(30) },
      });
      m.commits.totalCount++;
    },
  ]) {
    const s = fixture();
    change(s.meta.history, s.meta);
    await assert.rejects(s.run(), rejected, String(change));
  }
});

test("a request deleted or edited away after the receipt still blocks native approval", async () => {
  for (const time of [
    "2026-12-16T12:01:00Z",
    "2026-12-16T12:00:00Z",
    "invalid",
    undefined,
  ]) {
    const s = fixture();
    // REST has no remaining command. Only the deletion event survives.
    s.meta.history.nodes.push({
      __typename: "CommentDeletedEvent",
      createdAt: time,
    });
    await assert.rejects(s.run(), rejected);
    const edited = fixture();
    edited.meta.history.nodes.push({
      __typename: "IssueComment",
      id: "edited",
      lastEditedAt: time,
    });
    await assert.rejects(edited.run(), rejected);
  }
  const clean = fixture();
  clean.meta.history.nodes.unshift({
    __typename: "CommentDeletedEvent",
    createdAt: "2026-12-16T11:59:59Z",
  });
  assert.equal((await clean.run()).headSha, rev.headSha);
  const late = fixture();
  late.meta.history.nodes.push({
    __typename: "CommentDeletedEvent",
    createdAt: "2026-12-16T11:59:59Z",
  });
  await assert.rejects(late.run(), rejected);
});
