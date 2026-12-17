import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eligible, requestOnce } from "../governance/native-request.mjs";

const key = "1234567890ABCDEF";
const head = "a".repeat(40);
const base = "b".repeat(40);
const user = { databaseId: 152498 };
const message =
  "Docs\n\nReview-OpenAI: native\nReview-Impact: internal\nReview-Docs: Guide updated\nReview-Request: 17";
function fixture() {
  const page = (nodes) => ({ nodes, pageInfo: { hasNextPage: false } });
  const commit = {
    oid: head,
    message,
    author: { user },
    committer: { user },
    signature: {
      __typename: "GpgSignature",
      keyId: key,
      state: "VALID",
      isValid: true,
      signer: user,
    },
  };
  return {
    viewer: user,
    repository: {
      databaseId: 1493706001,
      defaultBranchRef: { name: "main", target: { oid: base } },
      pullRequest: {
        id: "PR_test",
        number: 17,
        state: "OPEN",
        isDraft: false,
        baseRefName: "main",
        baseRefOid: base,
        headRefOid: head,
        mergeable: "MERGEABLE",
        author: user,
        headRepository: { databaseId: 1493706001 },
        commits: { ...page([{ commit }]), totalCount: 1 },
        timelineItems: page([
          { __typename: "PullRequestCommit", commit: { oid: head } },
        ]),
      },
    },
  };
}

test("only explicit signed native requests for the exact ready PR qualify", () => {
  assert.equal(eligible(fixture(), 17, key).headSha, head);
  for (const change of [
    (p) => p.number++,
    (p) => (p.isDraft = true),
    (p) => (p.state = "CLOSED"),
    (p) => (p.mergeable = "CONFLICTING"),
    (p) => p.headRepository.databaseId++,
    (p) => (p.author = { databaseId: 99 }),
    (p) => (p.baseRefOid = head),
    (p) => (p.headRefOid = base),
    (p) => p.commits.totalCount++,
    (p) => (p.commits.pageInfo.hasNextPage = true),
    (p) => (p.timelineItems.pageInfo.hasNextPage = true),
    (p) =>
      p.timelineItems.nodes.push({
        __typename: "IssueComment",
        body: "@codex review",
      }),
    (p) => p.timelineItems.nodes.unshift({ __typename: "CommentDeletedEvent" }),
    (p) =>
      p.timelineItems.nodes.unshift({ __typename: "HeadRefForcePushedEvent" }),
    (_, c) => (c.signature.keyId = "BAD"),
    (_, c) => (c.signature.isValid = false),
    (_, c) => (c.committer.user = { databaseId: 3 }),
    (_, c) => (c.author.user = null),
    (_, c) => (c.message += "\nCo-authored-by: Other"),
    (_, c) => (c.message += "\nReview-Request: 17"),
    (_, c) => (c.message = message.replace("17", "18")),
    (_, c) => (c.message = message.replace("native", "allow")),
    (_, c) => (c.message = message.split("Review-Request")[0]),
    (_, c, s) => (s.viewer = { databaseId: 5 }),
    (_, c, s) => s.repository.databaseId++,
  ]) {
    const s = fixture(),
      p = s.repository.pullRequest;
    change(p, p.commits.nodes[0].commit, s);
    assert.throws(() => eligible(s, 17, key), String(change));
  }
});

test("a failed send or concurrent tick cannot spend a second request", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const run = () =>
    requestOnce(dir, 17, key, {
      read: fixture,
      check: async () => {},
      post: () => {
        calls++;
        throw Error("uncertain");
      },
    });
  await Promise.allSettled([run(), run()]);
  assert.equal(calls, 1);
  await run();
  assert.equal(calls, 1);
});

test("recheck the live head after laptop verification and skip missing results", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const s = fixture();
  const io = {
    read: () => s,
    check: () => {
      throw Error("pending");
    },
    post: () => calls++,
  };
  await assert.rejects(requestOnce(dir, 17, key, io), /pending/);
  io.check = () => {
    s.repository.pullRequest.isDraft = true;
  };
  await assert.rejects(requestOnce(dir, 17, key, io));
  assert.equal(calls, 0);
});

function completedSummary(oid) {
  return {
    __typename: "IssueComment",
    author: { id: "BOT_kgDOC98s_g" },
    editor: { id: "BOT_kgDOC98s_g" },
    lastEditedAt: "2026-01-01T10:00:00Z",
    body:
      "<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 " +
      JSON.stringify({
        code_review: { status: "completed", commit_sha: oid },
        security_review: { status: null },
      }) +
      " -->",
  };
}

test("a previous completed connector summary permits a new signed head only", () => {
  const data = fixture();
  const p = data.repository.pullRequest;
  const old = "c".repeat(40);
  p.commits.nodes.unshift({
    commit: { ...p.commits.nodes[0].commit, oid: old },
  });
  p.commits.totalCount++;
  const summary = completedSummary(old);
  p.timelineItems.nodes.unshift(
    { __typename: "PullRequestCommit", commit: { oid: old } },
    summary,
  );
  assert.equal(eligible(data, 17, key).headSha, head);
  const original = structuredClone(data);
  Object.assign(original.repository.pullRequest.timelineItems.nodes[1], {
    lastEditedAt: null,
    editor: null,
  });
  assert.equal(eligible(original, 17, key).headSha, head);
  const body = summary.body;
  for (const invalid of [
    body.replace(old, head),
    body.replace("completed", "running"),
    "edited",
  ]) {
    summary.body = invalid;
    assert.throws(() => eligible(data, 17, key));
  }
});

test("an edited summary can name a later signed commit before the current head", () => {
  const data = fixture();
  const p = data.repository.pullRequest;
  const first = "c".repeat(40);
  const reviewed = "d".repeat(40);
  const prior = [first, reviewed].map((oid) => ({
    commit: { ...p.commits.nodes[0].commit, oid },
  }));
  p.commits.nodes.unshift(...prior);
  p.commits.totalCount += prior.length;
  const summary = completedSummary(reviewed);
  p.timelineItems.nodes.unshift(
    { __typename: "PullRequestCommit", commit: { oid: first } },
    summary,
    { __typename: "PullRequestCommit", commit: { oid: reviewed } },
  );
  assert.equal(eligible(data, 17, key).headSha, head);
  for (const change of [
    { author: null },
    { editor: null },
    { editor: { id: "other" } },
    { lastEditedAt: null, editor: null },
    { body: summary.body.replace(reviewed, head) },
    { body: summary.body.replace(reviewed, base) },
    { body: summary.body.replace("completed", "running") },
    { body: summary.body.replace("null", '"running"') },
  ]) {
    const invalid = structuredClone(data);
    Object.assign(
      invalid.repository.pullRequest.timelineItems.nodes[1],
      change,
    );
    assert.throws(() => eligible(invalid, 17, key), JSON.stringify(change));
  }
});
