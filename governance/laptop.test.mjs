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
    check: (tree, external = false) =>
      verifyRun(api, rev, external, prefix, runs, digest, tree),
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
  const q = ".github/workflows/quality.yml";
  const d = ".github/workflows/dependencies.yml";
  const old = new Map([
    [q, readFileSync("governance/fixtures/hosted/quality.yml")],
    [d, readFileSync("governance/fixtures/hosted/dependencies.yml")],
  ]);
  const next = new Map([
    [q, readFileSync(q)],
    [d, readFileSync(d)],
  ]);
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

test("a draft with pre-switch workflows stays blocked without aborting shared refresh", async () => {
  const { productionClient } = await import("./evidence.mjs");
  const { readFileSync } = await import("node:fs");
  const blobs = new Map();
  function tree(folder) {
    return {
      truncated: false,
      tree: ["quality", "dependencies"].map((n) => {
        const file = n + ".yml";
        const bytes = readFileSync(folder + file);
        const hash = createHash("sha1")
          .update("blob " + bytes.length + "\0")
          .update(bytes)
          .digest("hex");
        blobs.set(hash, {
          encoding: "base64",
          sha: hash,
          content: bytes.toString("base64"),
        });
        return {
          path: ".github/workflows/" + file,
          type: "blob",
          mode: "100644",
          size: bytes.length,
          sha: hash,
        };
      }),
    };
  }
  const base = tree(".github/workflows/");
  const head = tree("governance/fixtures/hosted/");
  const seen = new Set();
  const api = async (path) => {
    seen.add(path);
    if (path === "git/trees/" + rev.baseSha + "?recursive=1") return base;
    if (path === "git/trees/" + rev.headSha + "?recursive=1") return head;
    return blobs.get(path.split("/").pop());
  };
  const client = productionClient(api, {
    repoId: rev.repoId,
    organizationId: 206176390,
    maintainerId: 152498,
    issuer: 15368,
    appId: 61,
    releaseId: 63,
    installationId: 62,
  });
  const result = await client.evidence({
    ...rev,
    base: "main",
    authorId: 152498,
    ready: false,
  });
  assert.equal(result.state.complete, false);
  assert.equal(seen.size, 6);
});

test("the replacement job publishes exactly the three required App contexts and revokes each on failure", async () => {
  const { publisher } = await import("./installation.mjs");
  const { desiredRules } = await import("./rules.mjs");
  const appId = 61;
  const rows = [];
  const api = async (path, method, data) => {
    if (path.startsWith("commits/"))
      return { total_count: rows.length, check_runs: rows };
    if (method === "POST") {
      assert.equal(path, "check-runs");
      const row = { ...data, id: rows.length + 1, app: { id: appId } };
      rows.push(row);
      return row;
    }
    assert.equal(method, "PATCH");
    return Object.assign(
      rows.find((r) => path === "check-runs/" + r.id),
      data,
    );
  };
  const publish = publisher(api, { repoId: rev.repoId, appId });
  const required = desiredRules(appId, 63).main.rules.find(
    (r) => r.type === "required_status_checks",
  ).parameters;
  assert.equal(required.strict_required_status_checks_policy, true);
  const jobs = await fixture().check();
  for (const conclusion of ["success", "failure"]) {
    for (const job of jobs)
      await publish({ ...job, appId, name: "laptop/" + job.name, conclusion });
    assert.deepEqual(required.required_status_checks, [
      { context: "kubecmdr-policy", integration_id: appId },
      ...rows.map((r) => ({ context: r.name, integration_id: r.app.id })),
      { context: "parity-macos", integration_id: 15368 },
      { context: "parity-windows", integration_id: 15368 },
    ]);
    assert.equal(rows.length, 3);
    for (const row of rows) {
      assert.equal(row.conclusion, conclusion);
      assert.equal(row.head_sha, rev.headSha);
      assert.deepEqual(JSON.parse(row.external_id), rev);
    }
  }
});

test("during rollout only a signed job on the reviewed replacement tree can cross the commit transition", async () => {
  const tree = "d".repeat(40);
  const pin = createHash("sha256").update(tree).digest("hex");
  const replacement = () => {
    const s = fixture();
    s.run.head_sha = s.job.head_sha = "e".repeat(40);
    s.run.head_commit = { id: s.run.head_sha, tree_id: tree };
    return s;
  };
  const good = replacement();
  const rows = await good.check(pin);
  assert.equal(
    rows[0].controller,
    createHash("sha256").update(good.run.head_sha).digest("hex"),
  );
  await assert.rejects(good.check());
  await assert.rejects(good.check(pin, true));
  for (const change of [
    (s) => delete s.run.head_commit,
    (s) => (s.run.head_commit.id = sha),
    (s) => (s.run.head_commit.tree_id = sha),
    (s) => (s.run.head_commit.id = s.run.head_sha = s.job.head_sha = "bad"),
    (s) => (s.job.head_sha = sha),
    (s) => (s.run.head_branch = "other"),
    (s) => s.run.run_attempt++,
    (s) => s.job.steps.pop(),
  ]) {
    const s = replacement();
    change(s);
    await assert.rejects(s.check(pin));
  }
});
