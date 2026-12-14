import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { reconcile } from "./app.mjs";
import { productionClient } from "./evidence.mjs";
import { nativeConfig } from "./native.mjs";
import { templates } from "./prepare.mjs";
import { copilotDecision, copilotId, declaration } from "./copilot.mjs";
import { installation, validate } from "./installation.mjs";
import { desiredRules } from "./rules.mjs";

const config = {
  repoId: 1493706001,
  organizationId: 206176390,
  issuer: 15368,
  appId: 61,
  installationId: 62,
  releaseId: 63,
  maintainerId: 152498,
};
const rev = {
  repoId: config.repoId,
  sourceRepoId: config.repoId,
  prNumber: 17,
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
};
const repo = {
  id: config.repoId,
  owner: { id: config.organizationId },
  full_name: "dadasco/kubecmdr",
};

test("service needs explicit activation and separate issuers", () => {
  assert.throws(() => nativeConfig({}));
  for (const key of ["appId", "releaseId"]) {
    assert.throws(() => validate({ ...config, [key]: config.issuer }));
    assert.throws(() =>
      desiredRules(
        key === "appId" ? config.issuer : 61,
        key === "releaseId" ? config.issuer : 63,
      ),
    );
  }
});

test("installation JWT is scoped to the expected App, account and repository", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const app = {
    id: 62,
    app_id: 61,
    account: repo.owner,
    repository_selection: "selected",
    suspended_at: null,
    permissions: { checks: "write" },
  };
  const send = async (url, options) => {
    assert.equal(options.redirect, "error");
    let body = app;
    if (url.endsWith("/access_tokens")) {
      const grant = JSON.parse(options.body);
      assert.deepEqual(grant.repository_ids, [config.repoId]);
      assert.equal(grant.permissions.contents, "read");
      body = { ...grant, token: "fixture" };
    } else if (url.endsWith("/repositories"))
      body = { total_count: 1, repositories: [repo] };
    return { ok: true, json: async () => body };
  };
  await installation(config, privateKey, send);
  app.permissions.contents = "write";
  await assert.rejects(installation(config, privateKey, send));
  app.permissions.contents = "read";
  app.app_id = 72;
  await assert.rejects(installation(config, privateKey, send));
});

function fixture() {
  const { headSha, baseSha } = rev,
    merge = "c".repeat(40),
    tree = "d".repeat(40);
  const pr = {
    number: 17,
    head: { sha: headSha, ref: "codex/fresh", repo },
    base: { sha: baseSha, ref: "main", repo },
    user: { id: config.maintainerId },
    state: "open",
    draft: false,
    requested_reviewers: [],
    merge_commit_sha: merge,
    commits: 1,
  };
  const files = new Map();
  function blob(path, text) {
    const data = Buffer.from(text);
    const sha = createHash("sha1")
      .update("blob " + data.length + "\0")
      .update(data)
      .digest("hex");
    files.set(sha, {
      sha,
      encoding: "base64",
      content: data.toString("base64"),
    });
    return { path, type: "blob", mode: "100644", size: data.length, sha };
  }
  const common = [
    "package.json",
    "package-lock.json",
    "src-tauri/Cargo.toml",
    "Cargo.lock",
    "src-tauri/tauri.conf.json",
    "CHANGELOG.md",
    ".github/workflows/quality.yml",
    ".github/workflows/dependencies.yml",
  ].map((path) => blob(path, readFileSync(path)));
  const parent = { truncated: false, tree: common },
    tip = {
      missing: (s) => (s.reviews = []),
      human: (s) => (s.reviews[0].user = { type: "User", id: 123 }),
      pending: (s) => (s.pr.requested_reviewers = [{ id: copilotId }]),
      stale: (s) => (s.reviews[0].commit_id = rev.baseSha),
      commented: (s) => s.reviews.push({ ...approval(10), state: "COMMENTED" }),
      declaration: (s) => (s.commit.commit.message = "missing"),
      truncated: false,
      tree: [...common, blob("docs/fixture.md", "fixture")],
    };
  const commit = {
    sha: headSha,
    author: { id: config.maintainerId, type: "User" },
    commit: {
      verification: { verified: true },
      message:
        "change\n\nReview-Impact: internal\nReview-Docs: Guide unchanged",
      tree: { sha: tree },
    },
  };
  const runs = ["quality", "dependencies"].map((name, i) => ({
    id: i + 1,
    run_attempt: 1,
    event: "pull_request",
    repository: repo,
    head_repository: repo,
    head_sha: headSha,
    status: "completed",
    conclusion: "success",
    check_suite_id: 100 + i,
    pull_requests: [pr],
    path: ".github/workflows/" + name + ".yml",
  }));
  const jobs = ["docs-release", "unit-tests", "dependencies"].map(
    (name, i) => ({
      id: i + 11,
      name,
      run_id: i === 2 ? 2 : 1,
      run_attempt: 1,
      head_sha: headSha,
      status: "completed",
      conclusion: "success",
      runner_group_name: "GitHub Actions",
      labels: [i === 1 ? "macos-15" : "ubuntu-24.04"],
    }),
  );
  const threads = {
    headRefOid: headSha,
    baseRefOid: baseSha,
    reviewThreads: { totalCount: 0, nodes: [] },
  };
  const writes = [];
  const state = {
    pr,
    commit,
    runs,
    threads,
    tip,
    jobs,
    writes,
    requests: 0,
    reviews: [approval()],
  };
  const api = async (path, method, payload) => {
    const p = path.split("?")[0];
    if (p === "pulls/17") return pr;
    if (p === "pulls") return [pr];
    if (p === "branches/main") return { commit: { sha: baseSha } };
    if (p === "git/commits/" + merge)
      return {
        sha: merge,
        parents: [{ sha: baseSha }, { sha: headSha }],
        tree: { sha: tree },
      };
    if (p.startsWith("compare/"))
      return {
        merge_base_commit: { sha: baseSha },
        status: "ahead",
        total_commits: 1,
        commits: [commit],
      };
    if (p === "pulls/17/reviews") {
      state.requests++;
      if (state.down) throw Error("Unavailable");
      return structuredClone(state.reviews);
    }
    if (p === "git/trees/" + headSha) return tip;
    if (p === "git/trees/" + baseSha) return parent;
    if (p.startsWith("git/blobs/")) return files.get(p.split("/")[2]);
    if (p === "actions/runs")
      return { total_count: runs.length, workflow_runs: runs };
    if (p.startsWith("check-suites/"))
      return {
        id: Number(p.split("/")[1]),
        head_sha: headSha,
        app: { id: config.issuer },
      };
    if (p.endsWith("/jobs")) {
      const rows = jobs.filter(
        (j) => p === "actions/runs/" + j.run_id + "/attempts/1/jobs",
      );
      return { total_count: rows.length, jobs: rows };
    }
    if (p.startsWith("commits/"))
      return {
        total_count: state.check ? 1 : 0,
        check_runs: state.check ? [state.check] : [],
      };
    if (p.startsWith("check-runs")) {
      assert.equal(method, state.check ? "PATCH" : "POST");
      writes.push(payload.conclusion);
      state.check = { ...state.check, ...payload, id: 900, app: { id: 61 } };
      if (payload.conclusion === "success") state.after?.();
      return state.check;
    }
    throw Error("Unexpected route " + path);
  };
  api.threads = async () => threads;
  state.make = async () => {
    const client = productionClient(api, config);
    return () => reconcile(config.repoId, 17, client);
  };
  return state;
}
test("authenticated readback replaces the same policy result after failure and outage", async () => {
  const s = fixture(),
    run = await s.make();
  await run();
  assert.deepEqual(s.writes, ["failure", "success"]);
  s.reviews[0].state = "DISMISSED";
  await run();
  assert.equal(s.check.conclusion, "failure");
  s.reviews.push(approval(10));
  await run();
  assert.equal(s.check.conclusion, "success");
  s.down = true;
  await assert.rejects(run());
  assert.equal(s.check.conclusion, "failure");
  assert.ok(s.requests > 4);
});
test("post-publication changes invalidate even after a successful provider result", async () => {
  const s = fixture(),
    run = await s.make();
  s.after = () => (s.pr.draft = true);
  await run();
  assert.deepEqual(s.writes, ["failure", "success", "failure"]);
});
for (const [name, mutate] of Object.entries({
  missing: (s) => (s.reviews = []),
  human: (s) => (s.reviews[0].user = { type: "User", id: 123 }),
  pending: (s) => (s.pr.requested_reviewers = [{ id: copilotId }]),
  stale: (s) => (s.reviews[0].commit_id = rev.baseSha),
  commented: (s) => s.reviews.push({ ...approval(10), state: "COMMENTED" }),
  declaration: (s) => (s.commit.commit.message = "missing"),
  truncated: (s) => (s.tip.truncated = true),
  unbound: (s) => (s.runs[0].pull_requests = []),
  unsigned: (s) => (s.commit.commit.verification.verified = false),
  coauthor: (s) => (s.commit.commit.message = "Co-authored-by: Other"),
  runner: (s) => (s.jobs[0].runner_group_name = "self-hosted"),
  thread: (s) => (s.threads.reviewThreads.totalCount = 1),
  attempt: (s) => s.jobs[0].run_attempt++,
  draft: (s) => (s.pr.draft = true),
})) {
  test("block policy approval: " + name, async () => {
    const s = fixture(),
      run = await s.make();
    mutate(s);
    try {
      await run();
    } catch (error) {
      assert.match(error.message, /Unverified review evidence/);
    }
    assert.deepEqual(s.writes, ["failure"]);
  });
}

function approval(id = 9) {
  return {
    id,
    user: { id: copilotId, type: "Bot", login: "Copilot" },
    state: "APPROVED",
    commit_id: rev.headSha,
    submitted_at: "2026-01-02T00:00:00Z",
  };
}
test("Copilot must be the verified bot on this revision and its last review must approve", () => {
  const allow = (rows) => copilotDecision(rev, rows).conclusion === "success";
  assert.ok(allow([approval()]));
  for (const wrong of [
    { user: { id: 11, type: "Bot", login: "Copilot" } },
    { user: { id: copilotId, type: "User" } },
    { commit_id: rev.baseSha },
    { state: "COMMENTED" },
    { state: "DISMISSED" },
    { state: "CHANGES_REQUESTED" },
    { submitted_at: null },
    { submitted_at: "2999-01-01T00:00:00Z" },
  ])
    assert.ok(!allow([{ ...approval(), ...wrong }]));
  assert.ok(!allow([approval(), approval()]));
  assert.ok(!allow([approval(10), approval(9)]));
});
test("new evidence after publication revokes success", async () => {
  const s = fixture(),
    run = await s.make();
  s.after = () => (s.reviews[0].state = "DISMISSED");
  await run();
  assert.deepEqual(s.writes, ["failure", "success", "failure"]);
});
test("activation requires trusted main workflow and an installation", () => {
  const env = {
    GITHUB_REPOSITORY: "dadasco/kubecmdr",
    GITHUB_REPOSITORY_ID: "1493706001",
    GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF:
      "dadasco/kubecmdr/.github/workflows/copilot-policy.yml@refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_run",
    POLICY_ENABLED: "true",
    POLICY_PRIVATE_KEY: "fixture",
    POLICY_INSTALLATION_ID: "62",
  };
  assert.equal(nativeConfig(env).appId, 6214250);
  for (const key of Object.keys(env))
    assert.throws(() => nativeConfig({ ...env, [key]: "" }));
  assert.throws(() =>
    nativeConfig({ ...env, GITHUB_EVENT_NAME: "pull_request_review" }),
  );
  assert.equal(templates().config.activation, false);
  assert.deepEqual(templates().policy.default_events, []);
});
test("signed declarations must be unambiguous and explain documentation", () => {
  const message = "Review-Impact: visible\nReview-Docs: Update guide";
  assert.equal(declaration(rev, 152498, message).visible, true);
  for (const m of [
    message + "\n" + message,
    "Review-Impact: visible",
    message.replace("visible", "maybe"),
  ])
    assert.throws(() => declaration(rev, 152498, m));
});
