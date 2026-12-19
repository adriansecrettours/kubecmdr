import test from "node:test";
import assert from "node:assert/strict";
import { verifyParity } from "./parity-proof.mjs";
const head = "b".repeat(40),
  base = "a".repeat(40);
function fixture() {
  const repo = { id: 1493706001 };
  const row = { head_sha: head, status: "completed", conclusion: "success" };
  const run = {
    ...row,
    id: 7,
    run_attempt: 1,
    event: "pull_request",
    repository: repo,
    head_repository: repo,
    workflow_id: 458240832,
    path: ".github/workflows/parity.yml",
    check_suite_id: 6,
    pull_requests: [
      {
        number: 8,
        base: { ref: "main", sha: base, repo },
        head: { sha: head, repo },
      },
    ],
  };
  const jobs = ["parity-macos", "parity-windows"].map((name, i) => ({
    ...row,
    name,
    id: i + 1,
    run_id: 7,
    run_attempt: 1,
  }));
  const checks = jobs.map((j) => ({
    ...j,
    app: { id: 15368 },
    check_suite: { id: 6 },
  }));
  const pages = {
    "actions/runs/7": run,
    "actions/runs/7/jobs?filter=latest&per_page=100": { total_count: 2, jobs },
    ["commits/" + head + "/check-runs?filter=all&per_page=100"]: {
      total_count: 2,
      check_runs: checks,
    },
  };
  return {
    run,
    jobs,
    checks,
    verify: () => verifyParity((path) => pages[path], 8, base, head, 7),
  };
}
test("native jobs and checks agree on one PR revision", () =>
  fixture().verify());
for (const [name, alter] of Object.entries({
  detached: (f) => f.run.pull_requests.pop(),
  wrongWorkflow: (f) => f.run.workflow_id++,
  wrongBase: (f) => (f.run.pull_requests[0].base.sha = head),
  wrongPR: (f) => f.run.pull_requests[0].number++,
  fork: (f) => (f.run.head_repository = { id: 12 }),
  stale: (f) => (f.jobs[0].head_sha = base),
  retry: (f) => f.run.run_attempt++,
  wrongJob: (f) => f.jobs[0].id++,
  wrongIssuer: (f) => f.checks[0].app.id++,
  wrongSuite: (f) => f.checks[1].check_suite.id++,
  duplicate: (f) => (f.checks[1].name = f.checks[0].name),
  partial: (f) => f.checks.pop(),
  neutral: (f) => (f.checks[0].conclusion = "neutral"),
  skipped: (f) => (f.jobs[1].conclusion = "skipped"),
  failed: (f) => (f.run.conclusion = "failure"),
}))
  test("reject " + name + " parity evidence", () => {
    const f = fixture();
    alter(f);
    assert.throws(f.verify, /native parity evidence/);
  });

test("native cache transition requires exact base and head workflow blobs", async () => {
  const { liveParity } = await import("./parity-proof.mjs");
  const { parityFixture } = await import("./parity-fixture.mjs");
  const rev = {
    repoId: 1493706001,
    sourceRepoId: 1493706001,
    baseSha: base,
    headSha: head,
    prNumber: 17,
  };
  const old = "b4c62a50423490ac02e37d4731b8f55bc9b38364",
    next = "bdfc4520107585c067caab4fcd810421e609ef8b",
    unknown = "9".repeat(40);
  for (const a of [old, next, unknown])
    for (const b of [old, next, unknown]) {
      const { pages, file } = parityFixture(rev);
      const path = "contents/" + file.path + "?ref=";
      pages[path + base] = { ...file, sha: a };
      pages[path + head] = { ...file, sha: b };
      const result = liveParity(async (key) => pages[key], rev);
      if (a === old && (b === old || b === next))
        assert.equal((await result).id, 7);
      else await assert.rejects(result);
    }
});
