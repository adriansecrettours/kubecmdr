import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { solo } from "../governance/fixtures.mjs";
import { reconcile } from "../governance/app.mjs";

import assert from "node:assert/strict";
import { declaration } from "../governance/declaration.mjs";
import { codexReview } from "../governance/codex.mjs";

test("release the prompt only after unchanged evidence, and keep the App check blocked until a pass", async () => {
  for (const mode of ["pending", "drift", "wrong head", "pass"]) {
    const state = structuredClone(solo);
    state.impact.engine = "codex";
    const run = (file, runId) => {
      const path = ".github/workflows/" + file + ".yml";
      return {
        ...state.automated,
        path,
        runId,
        digest: createHash("sha256")
          .update(readFileSync("governance/fixtures/hosted/" + file + ".yml"))
          .digest("hex"),
        event: "pull_request",
        isolated: true,
        attempt: 1,
        issuer: 2,
      };
    };
    state.run = run("quality", 51);
    state.dependencyRun = run("dependencies", 52);
    state.jobs = state.checks.map((job, i) => ({
      ...job,
      id: i + 1,
      issuer: 2,
      attempt: 1,
      runId: job.name === "dependencies" ? 52 : 51,
    }));
    const writes = [];
    const client = {
      config: { repoId: 1, maintainerId: 10, issuer: 2, appId: 3 },
      now: () => state.now,
      read: async () => structuredClone(state),
      evidence: async (pr) => ({ state: pr, fields: pr }),
      publish: async (check) => {
        writes.push(check.conclusion);
        return check;
      },
      review: async (target, engine) => {
        assert.equal(engine, "codex");
        if (mode === "drift") state.objections.push("new");
        if (mode === "pass") return state.automated;
        return {
          ...state.automated,
          headSha: mode === "wrong head" ? rev.headSha : target.headSha,
          conclusion: "failure",
          prompt: "approved files",
        };
      },
    };
    const outcome = await reconcile(1, 12, client);
    assert.deepEqual(
      outcome,
      mode === "pass"
        ? true
        : mode === "pending"
          ? { prompt: "approved files" }
          : undefined,
    );
    assert.deepEqual(
      writes,
      mode === "pass" ? ["failure", "success"] : ["failure"],
    );
  }
});

const rev = {
  repoId: 1,
  sourceRepoId: 1,
  prNumber: 2,
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
};
const config = { ...rev, trustedBase: rev.baseSha, maintainerId: 9, appId: 3 };
const env = {
  GITHUB_RUN_ID: "21",
  GITHUB_ACTOR_ID: "9",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_RUN_ATTEMPT: "1",
  CODEX_PR: "2",
  CODEX_HEAD: rev.headSha,
  CODEX_ENABLED: "true",
  GITHUB_JOB: "verify",
};
const diff = { ...rev, complete: true, text: '[{"path":"fixture"}]' };
const verdict = { headSha: rev.headSha, verdict: "pass", findings: "" };
function fixture(onRead) {
  const rows = [];
  const api = async (path, method, data) => {
    if (!method) {
      const copy = structuredClone(rows);
      onRead?.(copy);
      return { total_count: copy.length, check_runs: copy };
    }
    if (method === "POST") rows.push({ ...data, id: 7, app: { id: 3 } });
    else {
      assert.equal(path, "check-runs/7");
      Object.assign(rows[0], data);
    }
    return structuredClone(rows[0]);
  };
  const run = (opts = {}, d = diff) =>
    codexReview(api, config, { ...env, ...opts })(rev, d);
  const finish = (v = verdict, opts = {}) =>
    run({ GITHUB_JOB: "publish", CODEX_RESULT: JSON.stringify(v), ...opts });
  return { rows, run, finish };
}
test("retry only receipt reads on delayed visibility or transient errors", async () => {
  let reads = 0;
  const s = fixture((rows) => {
    if (!rows.length) return;
    if (++reads === 1) throw Error("unavailable");
    if (reads === 2) rows.pop();
  });
  assert.ok((await s.run()).prompt);
  assert.equal(reads, 3);
  assert.equal(s.rows.length, 1);
});
test("conflicting receipt evidence blocks immediately", async () => {
  let reads = 0;
  const s = fixture((rows) => {
    if (rows.length && ++reads === 1) rows[0].external_id = "different";
  });
  await assert.rejects(s.run());
  assert.equal(reads, 1);
  assert.equal(s.rows.length, 1);
});
test("Codex requires a distinct signed choice", () => {
  const read = (x) =>
    declaration(
      rev,
      9,
      "Review-Impact: internal\nReview-Docs: Tests\nReview-OpenAI: " + x,
    );
  assert.equal(read("allow").engine, "allow");
  assert.equal(read("codex").engine, "codex");
  for (const bad of ["", "yes", "codex\nReview-OpenAI: allow"])
    assert.throws(() => read(bad));
});
test("only the approved PR, maintainer and first attempt can request Codex", async () => {
  for (const bad of [
    { CODEX_PR: "3" },
    { CODEX_HEAD: rev.baseSha },
    { GITHUB_ACTOR_ID: "5" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { CODEX_ENABLED: "false" },
    { GITHUB_EVENT_NAME: "schedule" },
  ]) {
    const s = fixture();
    await assert.rejects(s.run(bad));
    assert.equal(s.rows.length, 0);
  }
});
test("one claim, exact verdict, and no new session on refresh", async () => {
  const s = fixture();
  const pending = await s.run();
  assert.equal(pending.conclusion, "failure");
  assert.match(pending.prompt, /fixture/);
  await assert.rejects(s.run());
  await assert.rejects(s.finish(verdict, { GITHUB_RUN_ID: "22" }));
  assert.equal((await s.finish()).conclusion, "success");
  assert.equal(
    (
      await s.run({
        CODEX_PR: "",
        CODEX_HEAD: "",
        GITHUB_EVENT_NAME: "schedule",
      })
    ).conclusion,
    "success",
  );
  await assert.rejects(s.run({}, { ...diff, text: "[]" }));
  assert.equal(s.rows.length, 1);
});
test("bad results cannot approve or trigger another review", async () => {
  for (const v of [
    null,
    { ...verdict, headSha: rev.baseSha },
    { ...verdict, findings: "issue" },
    { ...verdict, extra: true },
    { ...verdict, verdict: "fail", findings: "@owner <tag>" },
  ]) {
    const s = fixture();
    await s.run();
    assert.equal((await s.finish(v)).conclusion, "failure");
    assert.doesNotMatch(s.rows[0].output.summary, /[@<>]/);
    assert.equal(s.rows.length, 1);
  }
});
