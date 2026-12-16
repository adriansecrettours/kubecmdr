import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { verifyRun, privateId, laptopEvidence, names } from "./laptop.mjs";
const rev = {
  repoId: 1493706001,
  sourceRepoId: 1493706001,
  prNumber: 17,
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
};
const prefix = "mac-v1 signed-17-" + rev.baseSha + "-" + rev.headSha + " ";
const slot = "trusted-mac-" + "a".repeat(24);
const sha = "c".repeat(40);
const digest = createHash("sha256").update(sha).digest("hex");
function fixture() {
  const pass = { status: "completed", conclusion: "success" };
  const run = {
    ...pass,
    id: 21,
    run_attempt: 1,
    run_number: 4,
    head_sha: sha,
    repository: { id: privateId },
    head_repository: { id: privateId },
    head_branch: "main",
    event: "workflow_dispatch",
    path: ".github/workflows/checks.yml",
    actor: { id: 152498 },
    triggering_actor: { id: 152498 },
    display_title: prefix + slot,
  };
  const job = {
    ...pass,
    id: 22,
    run_id: 21,
    run_attempt: 1,
    head_sha: sha,
    runner_id: 33,
    runner_group_name: "Default",
    runner_name: slot,
    labels: [slot],
    name: "checks",
    steps: [
      "Set up job",
      "Verify ticket and run Quality and Dependencies",
      "Complete job",
    ].map((name) => ({ ...pass, name })),
  };
  const runs = [run];
  const api = async (path) => {
    assert.match(path, /^actions\/runs\/21\/attempts\/1\/jobs\?/);
    return { total_count: 1, jobs: [job] };
  };
  return {
    run,
    job,
    runs,
    check: () => verifyRun(api, rev, false, prefix, runs, digest),
  };
}
test("a single private job proves the three checks for one exact revision", async () => {
  const checks = await fixture().check();
  assert.deepEqual(
    checks.map((c) => c.name),
    names,
  );
  assert.ok(
    checks.every(
      (c) =>
        c.headSha === rev.headSha &&
        c.baseSha === rev.baseSha &&
        c.runId === 21 &&
        c.jobId === 22 &&
        !c.external,
    ),
  );
});
test("no fallback on missing, stale, forged, partial, replaced or repeated private runs", async () => {
  for (const change of [
    (s) => s.runs.pop(),
    (s) => s.runs.push({ ...s.run }),
    (s) => s.runs.push({ ...s.run, run_number: 5, conclusion: "failure" }),
    (s) => s.run.actor.id++,
    (s) => s.run.triggering_actor.id++,
    (s) => s.run.run_attempt++,
    (s) => s.run.repository.id++,
    (s) => s.run.head_repository.id++,
    (s) => (s.run.head_branch = "other"),
    (s) => (s.run.event = "push"),
    (s) => (s.run.path = "other"),
    (s) => (s.run.status = "queued"),
    (s) => (s.run.head_sha = "e".repeat(40)),
    (s) =>
      (s.run.display_title = s.run.display_title.replace("signed", "guest")),
    (s) =>
      (s.run.display_title = s.run.display_title.replace(
        rev.baseSha,
        rev.headSha,
      )),
    (s) =>
      (s.run.display_title = s.run.display_title.replace(
        rev.headSha,
        rev.baseSha,
      )),
    (s) => s.job.run_id++,
    (s) => (s.job.runner_id = 0),
    (s) => (s.job.runner_name = "other"),
    (s) => s.job.labels.push("extra"),
    (s) => (s.job.head_sha = rev.headSha),
    (s) => (s.job.conclusion = "cancelled"),
    (s) => s.job.steps.pop(),
    (s) => (s.job.steps[1].conclusion = "skipped"),
    (s) => (s.job.steps[1].name = "other"),
  ]) {
    const s = fixture();
    change(s);
    await assert.rejects(
      s.check(),
      /Unverified review evidence/,
      String(change),
    );
  }
});
test("the production reader rejects a foreign controller and never treats fork work as signed", async () => {
  const api = async () => ({ total_count: 1, workflow_runs: fixture().runs });
  await assert.rejects(laptopEvidence(api, rev), /Unverified review evidence/);
  await assert.rejects(
    laptopEvidence(api, { ...rev, sourceRepoId: 8 }),
    /Unverified review evidence/,
  );
});

test("the private reader exchanges a separate read-only token scoped to one repository", async () => {
  const { installation } = await import("./installation.mjs");
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const config = {
    repoId: 1493706001,
    organizationId: 206176390,
    maintainerId: 152498,
    issuer: 15368,
    appId: 61,
    installationId: 62,
    releaseId: 63,
  };
  let broad = false;
  const send = async (url, o) => {
    const owner = { id: config.organizationId };
    let body;
    if (url.endsWith("/installation")) {
      body = {
        id: 62,
        app_id: 61,
        account: owner,
        repository_selection: "selected",
        suspended_at: null,
        permissions: { actions: "read" },
      };
    } else if (url.endsWith("/access_tokens")) {
      const grant = JSON.parse(o.body);
      if (grant.repository_ids[0] === privateId) {
        assert.deepEqual(grant, {
          repository_ids: [privateId],
          permissions: { actions: "read", metadata: "read" },
        });
        if (broad) grant.permissions.checks = "write";
        body = { ...grant, token: "secondary" };
      } else {
        assert.deepEqual(grant.repository_ids, [config.repoId]);
        body = { ...grant, token: "primary" };
      }
    } else if (url.endsWith("/repositories")) {
      const secret = o.headers.Authorization === "Bearer secondary";
      body = {
        total_count: 1,
        repositories: [
          {
            owner,
            private: secret,
            id: secret ? privateId : config.repoId,
            full_name: secret ? "dadasco/test" : "dadasco/kubecmdr",
          },
        ],
      };
    } else {
      assert.equal(o.method, "GET");
      assert.equal(o.headers.Authorization, "Bearer secondary");
      assert.match(
        url,
        /^https:\/\/api.github.com\/repos\/dadasco\/test\/actions\//,
      );
      body = { ok: true };
    }
    return { ok: true, json: async () => body };
  };
  const path = "actions/runs/123/attempts/1/jobs?page=1";
  const api = await installation(config, privateKey, send);
  assert.deepEqual(await api.laptop(path), { ok: true });
  await assert.rejects(
    api.laptop("contents/other"),
    /Unverified review evidence/,
  );
  broad = true;
  const bad = await installation(config, privateKey, send);
  await assert.rejects(bad.laptop(path), /Unverified review evidence/);
});

test("the approved pair activates together and cannot roll back to hosted checks", async () => {
  const { laptopRoute } = await import("./laptop.mjs");
  const { readFileSync } = await import("node:fs");
  const old = new Map(
    ["quality", "dependencies"].map((n) => [
      ".github/workflows/" + n + ".yml",
      readFileSync(".github/workflows/" + n + ".yml"),
    ]),
  );
  const next = new Map(old);
  const q = ".github/workflows/quality.yml";
  const d = ".github/workflows/dependencies.yml";
  next.set(
    q,
    Buffer.from(
      `name: Quality

on:
  pull_request:

concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: \${{ github.event_name == 'pull_request' }}

permissions:
  contents: read

jobs:
  external-build:
    if: github.event.pull_request.head.repo.id != github.repository_id || github.event.pull_request.user.id != 152498
` +
        old
          .get(q)
          .toString()
          .split("  unit-tests:\n")[1]
          .split("      - run: npm run typecheck")[0]
          .replace(/^      # The server library.*\n/m, "") +
        "      - run: cargo build --locked --tests -p kubecmdr-desktop\n",
    ),
  );
  next.set(
    d,
    Buffer.from(
      old
        .get(d)
        .toString()
        .replace(
          '  pull_request:\n  workflow_call:\n  schedule:\n    - cron: "18 4 * * *"',
          "  workflow_call:",
        ),
    ),
  );
  const read = (x) => x;
  assert.equal(await laptopRoute(old, old, read), false);
  assert.equal(await laptopRoute(old, next, read), true);
  assert.equal(await laptopRoute(next, next, read), true);
  await assert.rejects(
    laptopRoute(next, old, read),
    /Unverified review evidence/,
  );
  await assert.rejects(
    laptopRoute(old, new Map(old).set(q, next.get(q)), read),
    /Unverified review evidence/,
  );
});
