import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  approved,
  opening,
  invitation,
  requireInvitation,
} from "./cla-activation.mjs";
import { approvedDocuments } from "./cla-intake.mjs";

const terms = readFileSync("CLA.md"),
  notice = readFileSync("docs/contributor-privacy.md"),
  record = readFileSync("docs/cla-activation.md");
const start = Date.UTC(2026, 11, 19, 23);
const pr = {
  prNumber: 190,
  repoId: 1493706001,
  sourceRepoId: 123,
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
  ready: true,
  base: "main",
  createdAt: start,
};
test("publication pins both documents, the activation record and the inclusive UTC boundary", () => {
  assert.equal(approved.effectiveAt, start);
  assert.equal(approved.collectionAt, start);
  assert.equal(opening("true", terms, notice, record, start), true);
  for (const args of [
    ["true", terms, notice, record, start - 1],
    ["false", terms, notice, record, start],
    ["true", terms, terms, record, start],
    ["true", terms, notice, terms, start],
  ])
    assert.equal(opening(...args), false);
  assert.throws(() =>
    approvedDocuments(
      { ...approved, collectionAt: start - 1000, effectiveAt: start - 1000 },
      terms,
      notice,
      start,
    ),
  );
  assert.throws(() => approvedDocuments(approved, terms, notice, start - 1));
  assert.equal(
    approvedDocuments(approved, terms, notice, start).revision,
    approved.revision,
  );
});
test("only new ready forks can receive a check invitation and the external block remains explicit", () => {
  const output = invitation(pr, true);
  assert.match(output.summary, /External merges remain blocked/);
  assert.ok(output.summary.includes(approved.revision));
  assert.doesNotMatch(invitation(pr, false).summary, /I agree/);
  for (const change of [
    { base: "dev" },
    { ready: false },
    { sourceRepoId: pr.repoId },
    { createdAt: start - 1 },
    { createdAt: undefined },
  ])
    assert.doesNotMatch(
      invitation({ ...pr, ...change }, true).summary,
      /I agree/,
    );
});
test("intake rejects stale, ambiguous, missing or substituted App evidence", async () => {
  const row = {
    completed_at: new Date(start).toISOString(),
    head_sha: pr.headSha,
    name: "kubecmdr-policy",
    app: { id: 6214250 },
    external_id: JSON.stringify({
      repoId: pr.repoId,
      sourceRepoId: pr.sourceRepoId,
      baseSha: pr.baseSha,
      headSha: pr.headSha,
      prNumber: pr.prNumber,
    }),
    status: "completed",
    conclusion: "failure",
    output: invitation(pr, true),
  };
  const check = (change = {}, count = 1) =>
    requireInvitation(
      async (path) => {
        assert.ok(path.includes(pr.headSha));
        return { total_count: count, check_runs: [{ ...row, ...change }] };
      },
      pr,
      start,
    );
  await check();
  for (const change of [
    { completed_at: new Date(start + 1000).toISOString() },
    { head_sha: pr.baseSha },
    { app: { id: 1 } },
    { output: invitation(pr, false) },
    { external_id: "{}" },
    { conclusion: "success" },
    { name: "other" },
  ])
    await assert.rejects(check(change));
  await assert.rejects(check({}, 2));
});
