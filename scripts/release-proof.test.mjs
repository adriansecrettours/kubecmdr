import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyCandidate, verifyTag } from "./release-proof.mjs";
import { connectorFixture } from "./native-fixture.mjs";
import { templates } from "../governance/prepare.mjs";
const { config: c } = templates();
const main = "c".repeat(40),
  head = "a".repeat(40),
  base = "b".repeat(40),
  object = "d".repeat(40);
const tag = "v1.2.3",
  repo = { id: c.repoId },
  user = { id: c.maintainerId };
function fixture() {
  const commit = {
    message:
      "Review-OpenAI: allow\nReview-Impact: internal\nReview-Docs: Guide unchanged",
    verification: { verified: true },
    tree: { sha: "e".repeat(40) },
  };
  const checks = [
    "OpenAI review",
    "kubecmdr-policy",
    "laptop/unit-tests",
    "laptop/dependencies",
    "laptop/docs-release",
  ].map((name) => ({
    name,
    app: { id: c.appId },
    head_sha: head,
    external_id: JSON.stringify({
      repoId: c.repoId,
      sourceRepoId: c.repoId,
      prNumber: 17,
      headSha: head,
      baseSha: base,
    }),
    status: "completed",
    conclusion: "success",
    completed_at: "2026-01-01T10:00:00Z",
  }));
  const pr = {
    merged: true,
    merged_at: "2026-01-01T10:01:00Z",
    merge_commit_sha: main,
    number: 17,
    base: { ref: "main", repo, sha: base },
    head: { sha: head, repo },
    user,
  };
  const data = {
    "": { ...repo, owner: { id: c.organizationId }, default_branch: "main" },
    "branches/main": { protected: true, commit: { sha: main } },
    ["commits/" + main]: {
      sha: main,
      commit,
      parents: [{ sha: base }, { sha: head }],
    },
    ["commits/" + main + "/pulls?per_page=100"]: [{ number: 17 }],
    "pulls/17": pr,
    ["commits/" + head]: {
      sha: head,
      commit: structuredClone(commit),
      author: user,
      committer: user,
    },
    ["commits/" + head + "/check-runs?filter=latest&per_page=100"]: {
      total_count: checks.length,
      check_runs: checks,
    },
  };
  return { read: (path) => data[path], pr, checks };
}
test("candidate requires a protected signed merge of the reviewed tree", async () => {
  assert.deepEqual(await verifyCandidate(fixture().read, main), {
    candidate: main,
    head,
    pr: 17,
  });
  for (const change of [
    (x) => (x.read("branches/main").protected = false),
    (x) => (x.read("branches/main").commit.sha = head),
    (x) => (x.pr.head.repo = { id: 1 }),
    (x) => (x.pr.merged = false),
    (x) => (x.pr.base.sha = head),
    (x) => (x.checks[2].external_id = "{}"),
    (x) => (x.checks[3].app.id = c.issuer),
    (x) => (x.checks[1].external_id = "{}"),
    (x) => (x.read("commits/" + main).commit.verification.verified = false),
    (x) => (x.read("commits/" + head).commit.tree.sha = base),
    (x) => x.checks.pop(),
    (x) => (x.checks[0].app.id = c.issuer),
    (x) => (x.checks[1].conclusion = "failure"),
    (x) => (x.checks[2].head_sha = base),
    (x) => (x.checks[3].completed_at = "2026-01-01T10:02:00Z"),
    (x) => (x.checks[4].name = x.checks[1].name),
  ]) {
    const x = fixture();
    change(x);
    await assert.rejects(() => verifyCandidate(x.read, main), String(change));
  }
  let count = 0;
  const { read } = fixture();
  await assert.rejects(
    () =>
      verifyCandidate(
        (p) =>
          p === "branches/main" && ++count > 1
            ? { protected: true, commit: { sha: base } }
            : read(p),
        main,
      ),
    /protected main/,
  );
});
test("remote signed tag must directly bind the same name, object and commit", () => {
  const ref = { ref: "refs/tags/" + tag, object: { type: "tag", sha: object } };
  const signed = {
    tag,
    sha: object,
    object: { type: "commit", sha: main },
    verification: { verified: true },
  };
  const check = (r, t) =>
    verifyTag(
      (p) =>
        p === "git/ref/tags/" + tag ? r : p === "git/tags/" + object ? t : null,
      tag,
      object,
      main,
    );
  check(ref, signed);
  for (const patch of [
    { tag: "v2.0.0" },
    { sha: base },
    { verification: { verified: false } },
    { object: { type: "tag", sha: main } },
    { object: { type: "commit", sha: head } },
  ])
    assert.throws(() => check(ref, { ...signed, ...patch }));
  assert.throws(() =>
    check({ ...ref, object: { type: "commit", sha: main } }, signed),
  );
});

function nativeCandidate() {
  const x = fixture();
  const native = connectorFixture();
  x.pr.merged_at = "2026-12-16T12:01:00Z";
  native.meta.mergedAt = x.pr.merged_at;
  native.meta.timelineItems.nodes.push({
    __typename: "HeadRefDeletedEvent",
    createdAt: "2026-12-16T12:01:02Z",
  });
  const signed = x.read("commits/" + head).commit;
  signed.message = signed.message.replace("allow", "native");
  x.checks.shift();
  x.read("commits/" + head + "/check-runs?filter=latest&per_page=100")
    .total_count--;
  for (const check of x.checks) check.completed_at = "2026-12-16T11:59:30Z";
  return {
    ...x,
    native,
    signed,
    run: () => verifyCandidate(x.read, main, native.api),
  };
}

test("native release proof checks the receipt even after automatic branch deletion", async () => {
  const x = nativeCandidate();
  assert.equal((await x.run()).head, head);
  await assert.rejects(x.native.run());
  x.native.meta.timelineItems.nodes = [];
  assert.equal((await x.run()).head, head);
});

test("native evidence cannot replace other checks or cross the merge boundary", async () => {
  for (const change of [
    (x) => x.native.rows.pop(),
    (x) => (x.native.receipt.user.id = c.maintainerId),
    (x) => (x.native.summary.updated_at = x.pr.merged_at),
    (x) =>
      (x.native.meta.timelineItems.nodes[0].createdAt = "2026-12-16T11:00:00Z"),
    (x) =>
      (x.native.meta.timelineItems.nodes[0].__typename =
        "HeadRefRestoredEvent"),
    (x) =>
      (x.native.meta.timelineItems.nodes[0].__typename = "BaseRefChangedEvent"),
    (x) => (x.native.meta.history.pageInfo.hasNextPage = true),
    (x) => (x.signed.message = "no selector"),
    (x) => {
      x.native.verdict.has_any_findings = true;
      x.native.render();
    },
    (x) => x.native.rows.push(x.native.receipt),
    (x) => (x.native.meta.headRefOid = base),
    (x) => (x.native.meta.mergedAt = null),
    (x) => (x.native.meta.timelineItems.nodes[0].createdAt = x.pr.merged_at),
    (x) =>
      (x.native.meta.timelineItems.nodes[0].__typename =
        "HeadRefForcePushedEvent"),
    (x) => (x.native.meta.timelineItems.pageInfo.hasNextPage = true),
    (x) => (x.native.summary.updated_at = "2026-12-16T12:02:00Z"),
    (x) => (x.signed.message += "\nReview-OpenAI: allow"),
    (x) => (x.signed.message = x.signed.message.replace("native", "codex")),
    (x) => (x.signed.message = x.signed.message.replace("native", "allow")),
    (x) => (x.checks[0].app.id = c.issuer),
    (x) => (x.checks[1].conclusion = "failure"),
    (x) => (x.checks[2].external_id = "{}"),
    (x) => (x.checks[3].completed_at = "2026-12-16T12:02:00Z"),
  ]) {
    const x = nativeCandidate();
    change(x);
    await assert.rejects(x.run, String(change));
  }
});

test("a main update during native verification invalidates the candidate", async () => {
  const x = nativeCandidate();
  const info = x.native.api.nativeInfo;
  x.native.api.nativeInfo = (...args) => {
    x.read("branches/main").commit.sha = head;
    return info(...args);
  };
  await assert.rejects(x.run, /protected main/);
});
