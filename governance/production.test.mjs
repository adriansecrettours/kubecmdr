import { parityFixture } from "./parity-fixture.mjs";
import { actionReview } from "./openai.mjs";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { reconcile, refresh } from "./app.mjs";
import { productionClient } from "./evidence.mjs";
import { connectorFixture } from "../scripts/native-fixture.mjs";
import { nativeConfig, reviewClient, runPolicy } from "./native.mjs";
import { templates } from "./prepare.mjs";
import { declaration } from "./declaration.mjs";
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

function fixture(number = 17, appId = config.appId) {
  const headSha = number === 17 ? rev.headSha : "e".repeat(40),
    baseSha = rev.baseSha,
    merge = (number === 17 ? "c" : "f").repeat(40),
    tree = "d".repeat(40);
  const pr = {
    number,
    head: { sha: headSha, ref: "codex/fresh" + number, repo },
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
  ].map((path) =>
    blob(
      path,
      readFileSync(
        path.replace(".github/workflows/", "governance/fixtures/hosted/"),
      ),
    ),
  );
  const parent = { truncated: false, tree: common },
    tip = {
      truncated: false,
      tree: [...common, blob("docs/fixture.md", "fixture")],
    };
  const commit = {
    sha: headSha,
    committer: { id: config.maintainerId },
    author: { id: config.maintainerId, type: "User" },
    commit: {
      verification: { verified: true },
      message:
        "change\n\nReview-OpenAI: allow\nReview-Impact: internal\nReview-Docs: Guide unchanged",
      tree: { sha: tree },
    },
  };
  const runs = ["quality", "dependencies"].map((name, i) => ({
    id: (number === 17 ? 0 : 10) + i + 1,
    run_attempt: 1,
    event: "pull_request",
    repository: repo,
    head_repository: repo,
    head_sha: headSha,
    status: "completed",
    conclusion: "success",
    check_suite_id: (number === 17 ? 100 : 110) + i,
    pull_requests: [pr],
    path: ".github/workflows/" + name + ".yml",
  }));
  const jobs = ["docs-release", "unit-tests", "dependencies"].map(
    (name, i) => ({
      id: i + 11,
      name,
      run_id: (number === 17 ? 0 : 10) + (i === 2 ? 2 : 1),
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
    commits: [commit],
    providerCalls: 0,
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
    if (p === "pulls/" + number) {
      if (state.readError) throw state.readError;
      return pr;
    }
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
        total_commits: state.commits.length,
        commits: state.commits,
      };
    if (p === "pulls/" + number + "/reviews") {
      state.requests++;
      if (state.down) throw Error("Unavailable");
      return structuredClone(state.reviews);
    }
    if (p === "git/trees/" + headSha) return tip;
    if (p === "git/trees/" + pr.base.sha) return parent;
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
      if (state.writeError) throw state.writeError;
      state.check = {
        ...state.check,
        ...payload,
        id: 900 + number,
        app: { id: appId },
      };
      if (payload.conclusion === "success") state.after?.();
      return state.check;
    }
    throw Error("Unexpected route " + path);
  };
  api.threads = async () => threads;
  state.api = api;
  state.make = async () => {
    const client = productionClient(
      api,
      { ...config, trustedBase: rev.baseSha },
      async (r, diff) => {
        state.providerCalls++;
        if (state.outage) throw state.outage;
        assert.match(diff.text, /fixture.md/);
        return {
          ...r,
          verified: true,
          conclusion: state.verdict ?? "success",
          expiresAt: Date.now() + 300000,
        };
      },
    );
    state.client = client;
    return () => reconcile(config.repoId, number, client);
  };
  return state;
}
test("only the current automated pass can clear a solo PR without a human review", async () => {
  const s = fixture(),
    run = await s.make();
  s.reviews = [];
  await run();
  assert.equal(s.check.conclusion, "success");
  assert.equal(s.providerCalls, 1);
  s.reviews = [approval()];
  s.verdict = "failure";
  await run();
  assert.equal(s.check.conclusion, "failure");
});
test("authenticated readback replaces the same policy result after failure and outage", async () => {
  const s = fixture(),
    run = await s.make();
  await run();
  assert.deepEqual(s.writes, ["failure", "success"]);
  s.verdict = "failure";
  await run();
  assert.equal(s.check.conclusion, "failure");
  s.verdict = "success";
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
  consent: (s) =>
    (s.commit.commit.message = s.commit.commit.message.replace(
      "allow",
      "deny",
    )),
  externalPR: (s) => s.pr.user.id++,
  fork: (s) => (s.pr.head.repo = { ...repo, id: repo.id + 1 }),
  otherAuthor: (s) => s.commit.author.id++,
  mixedCommitters: (s) => {
    const prior = structuredClone(s.commit);
    prior.sha = "c".repeat(40);
    prior.committer.id++;
    s.commits.unshift(prior);
    s.pr.commits++;
  },
  signer: (s) => s.commit.committer.id++,
  objection: (s) => (s.reviews[0].state = "CHANGES_REQUESTED"),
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
    assert.equal(s.providerCalls, 0);
    assert.deepEqual(s.writes, ["failure"]);
  });
}

function approval(id = 9) {
  return {
    id,
    user: { id: 123, type: "User" },
    state: "APPROVED",
    commit_id: rev.headSha,
    submitted_at: "2026-01-02T00:00:00Z",
  };
}
test("new evidence after publication revokes success", async () => {
  const s = fixture(),
    run = await s.make();
  s.after = () => (s.reviews[0].state = "DISMISSED");
  await run();
  assert.deepEqual(s.writes, ["failure", "success", "failure"]);
});
const workflowEnv = {
  GITHUB_REPOSITORY: "dadasco/kubecmdr",
  GITHUB_REPOSITORY_ID: "1493706001",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: rev.baseSha,
  GITHUB_WORKFLOW_REF:
    "dadasco/kubecmdr/.github/workflows/openai-policy.yml@refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_run",
  GITHUB_RUN_ATTEMPT: "1",
  POLICY_ENABLED: "true",
  GITHUB_JOB: "verify",
  POLICY_PRIVATE_KEY: "fixture",
  POLICY_INSTALLATION_ID: "62",
};
test("activation requires trusted main workflow and an installation", () => {
  const env = workflowEnv;
  assert.equal(nativeConfig(env).appId, 6214250);
  assert.throws(() => nativeConfig({ ...env, GITHUB_RUN_ATTEMPT: "2" }));
  for (const key of Object.keys(env))
    assert.throws(() => nativeConfig({ ...env, [key]: "" }));
  assert.throws(() =>
    nativeConfig({ ...env, GITHUB_EVENT_NAME: "pull_request_review" }),
  );
  assert.equal(templates().config.activation, false);
  assert.deepEqual(templates().policy.default_events, []);
});
test("policy command reports only the failed stage and keeps the merge warning", async () => {
  const secret = "private fixture\n::warning::untrusted";
  const fail = async () => {
    throw Error(secret);
  };
  const broken = fixture(17, templates().config.appId);
  broken.writeError = Error(secret);
  const unavailable = fixture(17, templates().config.appId);
  unavailable.down = true;
  const cases = [
    ["Configuration", { POLICY_ENABLED: "false" }, fail],
    ["App authentication", {}, fail],
    ["PR discovery", {}, async () => fail],
    ["Check revocation", {}, async () => broken.api],
    ["PR evaluation", {}, async () => unavailable.api],
  ];
  for (const [phase, override, authenticate] of cases) {
    const lines = [];
    const code = await runPolicy(
      { ...workflowEnv, POLICY_PRIVATE_KEY: secret, ...override },
      authenticate,
      (...args) => lines.push(...args),
    );
    assert.equal(code, 1, phase);
    assert.deepEqual(lines, [
      phase + " failed.",
      "Policy verification incomplete. Freeze merges and check the policy App and GitHub evidence.",
    ]);
  }
  assert.deepEqual(broken.writes, ["failure"]);
  assert.deepEqual(unavailable.writes, ["failure"]);
});

test("the policy command exits nonzero and keeps the warning on invalid configuration", () => {
  const result = spawnSync(process.execPath, ["governance/native.mjs"], {
    env: { ...workflowEnv, GITHUB_RUN_ATTEMPT: "2" },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    "Configuration failed.\nPolicy verification incomplete. Freeze merges and check the policy App and GitHub evidence.\n",
  );
});

test("a successful policy refresh reports no failure", async () => {
  const lines = [];
  const code = await runPolicy(
    workflowEnv,
    async () => async () => [],
    (...args) => lines.push(...args),
  );
  assert.equal(code, 0);
  assert.deepEqual(lines, []);
});

test("signed declarations must be unambiguous and explain documentation", () => {
  const message =
    "Review-OpenAI: allow\nReview-Impact: visible\nReview-Docs: Update guide";
  assert.equal(declaration(rev, 152498, message).visible, true);
  for (const m of [
    message + "\n" + message,
    "Review-Impact: visible",
    message.replace("visible", "maybe"),
  ])
    assert.throws(() => declaration(rev, 152498, m));
});

function actionFixture() {
  const state = {
    calls: 0,
    rows: [],
    verdict: { headSha: rev.headSha, verdict: "pass", findings: "" },
  };
  const api = async (path, method, payload) => {
    if (!method)
      return {
        total_count: state.rows.length,
        check_runs: structuredClone(state.rows),
      };
    if (method === "POST")
      state.rows.push({ id: 3, app: { id: config.appId }, ...payload });
    else {
      assert.equal(path, "check-runs/3");
      Object.assign(state.rows[0], payload);
    }
    return structuredClone(state.rows[0]);
  };
  const send = async (url, options) => {
    state.calls++;
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(options.redirect, "error");
    assert.equal(state.rows[0].status, "in_progress");
    const body = JSON.parse(options.body);
    assert.equal(body.store, false);
    assert.equal(body.text.format.strict, true);
    assert.equal(body.max_output_tokens, 3000);
    assert.equal(JSON.parse(body.input).files[0].path, "fixture");
    if (state.outage) throw Error("offline");
    return {
      ok: !state.error,
      json: async () => ({
        id: "test",
        status: state.status ?? "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              {
                type: state.type ?? "output_text",
                text: JSON.stringify(state.verdict),
              },
            ],
          },
        ],
      }),
    };
  };
  state.diff = { ...rev, complete: true, text: '[{"path":"fixture"}]' };
  state.run = (model = "test") =>
    actionReview(
      api,
      config,
      { OPENAI_API_KEY: "fixture", OPENAI_MODEL: model },
      send,
    )(rev, state.diff);
  return state;
}
test("a completed review is reused only for the exact App, payload and model", async () => {
  const s = actionFixture();
  assert.equal((await s.run()).conclusion, "success");
  assert.equal((await s.run()).conclusion, "success");
  await assert.rejects(s.run("another"));
  s.diff.text = s.diff.text.replace("fixture", "changed");
  await assert.rejects(s.run());
  assert.equal(s.calls, 1);
});
test("findings block the check and render as literal text", async () => {
  const s = actionFixture();
  s.verdict = {
    headSha: rev.headSha,
    verdict: "fail",
    findings: "file:1\n@owner <tag> check null",
  };
  assert.equal((await s.run()).conclusion, "failure");
  assert.doesNotMatch(s.rows[0].output.summary, /[@<>\n]/);
  assert.equal((await s.run()).conclusion, "failure");
  assert.equal(s.calls, 1);
});
for (const [label, mutate] of Object.entries({
  offline: (s) => (s.outage = true),
  http: (s) => (s.error = true),
  partial: (s) => (s.status = "incomplete"),
  refusal: (s) => (s.type = "refusal"),
  stale: (s) => (s.verdict.headSha = rev.baseSha),
  conflict: (s) => (s.verdict.findings = "defect"),
  invalid: (s) => (s.verdict.verdict = "unknown"),
}))
  test("no pass or paid retry on " + label, async () => {
    const s = actionFixture();
    mutate(s);
    await assert.rejects(s.run());
    assert.equal((await s.run()).conclusion, "failure");
    assert.equal(s.calls, 1);
  });
test("no outbound request with incomplete evidence, interrupted receipt or ambiguous claims", async () => {
  const s = actionFixture();
  s.diff.complete = false;
  await assert.rejects(s.run());
  s.diff.complete = true;
  s.diff.text = "x".repeat(96001);
  await assert.rejects(s.run());
  assert.equal(s.calls, 0);
  const t = actionFixture();
  await t.run();
  t.rows[0].status = "in_progress";
  await assert.rejects(t.run());
  t.rows.push({ ...t.rows[0], id: 5 });
  await assert.rejects(t.run());
  assert.equal(t.calls, 1);
});

test("incomplete CI still rejects the refresh before disclosure", async () => {
  for (const pending of [
    (s) => s.runs.pop(),
    (s) => Object.assign(s.runs[0], { status: "queued", conclusion: null }),
    (s) => (s.runs[1].conclusion = "failure"),
    (s) => (s.commit.commit.message = "missing consent"),
  ]) {
    const s = fixture();
    pending(s);
    await s.make();
    await assert.rejects(
      refresh(config.repoId, s.client),
      /Unverified review evidence/,
    );
    assert.deepEqual(s.writes, ["failure"]);
    assert.equal(s.providerCalls, 0);
  }
});

test("reconcile preserves a single provider rejection and leaves the head blocked", async () => {
  const s = fixture();
  s.outage = Error("provider unavailable");
  const run = await s.make();
  await assert.rejects(run(), (error) => error === s.outage);
  assert.equal(s.providerCalls, 1);
  assert.equal(s.check.conclusion, "failure");
});

function pair(first, second) {
  const api = async (path, method, payload) => {
    if (path.startsWith("pulls?")) return [first.pr, second.pr];
    const earlier =
      path.startsWith("pulls/" + first.pr.number) ||
      path.includes(first.pr.head.sha) ||
      path === "git/trees/" + first.pr.base.sha ||
      path.includes(first.pr.merge_commit_sha) ||
      payload?.head_sha === first.pr.head.sha ||
      path === "check-runs/" + first.check?.id ||
      first.runs.some(
        (run) =>
          path === "check-suites/" + run.check_suite_id ||
          path.startsWith("actions/runs/" + run.id + "/"),
      );
    return (earlier ? first : second).api(path, method, payload);
  };
  api.threads = (n) => (n === first.pr.number ? first : second).api.threads(n);
  return api;
}

test("a conflicting PR stays blocked without failing a later eligible review", async () => {
  const first = fixture(16),
    second = fixture();
  first.pr.merge_commit_sha = null;
  first.pr.base.sha = "9".repeat(40);
  const calls = [];
  const client = productionClient(
    pair(first, second),
    { ...config, trustedBase: rev.baseSha },
    async (r) => {
      calls.push(r.prNumber);
      return {
        ...r,
        verified: true,
        conclusion: "success",
        expiresAt: Date.now() + 300000,
      };
    },
  );
  await refresh(config.repoId, client);
  assert.deepEqual(calls, [17]);
  assert.deepEqual(first.writes, ["failure"]);
  assert.deepEqual(second.writes, ["failure", "success"]);
});

test("production refresh completes the next review after an evidence or provider outage", async () => {
  for (const phase of ["evidence", "provider"]) {
    const first = fixture(16),
      second = fixture();
    const outage = Error(phase + " unavailable");
    if (phase === "evidence") first.down = true;
    const calls = [];
    const client = productionClient(
      pair(first, second),
      { ...config, trustedBase: rev.baseSha },
      async (r, diff) => {
        calls.push(r.prNumber);
        assert.equal(first.check.conclusion, "failure");
        assert.equal(second.check.conclusion, "failure");
        if (r.prNumber === 16) throw outage;
        assert.equal(diff.headSha, second.pr.head.sha);
        return {
          ...r,
          verified: true,
          conclusion: "success",
          expiresAt: Date.now() + 300000,
        };
      },
    );
    await assert.rejects(
      refresh(config.repoId, client),
      phase === "evidence" ? /Unavailable/ : (error) => error === outage,
    );
    assert.deepEqual(calls, phase === "evidence" ? [17] : [16, 17]);
    assert.deepEqual(first.writes, ["failure"]);
    assert.deepEqual(second.writes, ["failure", "success"]);
    assert.equal(second.check.status, "completed");
    assert.equal(second.check.head_sha, second.pr.head.sha);
  }
});

test("refresh preserves the first rejection after both provider failures settle", async () => {
  const first = fixture(16),
    second = fixture();
  const errors = [Error("first"), Error("second")];
  const finished = [];
  const client = productionClient(
    pair(first, second),
    { ...config, trustedBase: rev.baseSha },
    async (r) => {
      await new Promise(setImmediate);
      finished.push(r.prNumber);
      throw errors[r.prNumber - 16];
    },
  );
  await assert.rejects(
    refresh(config.repoId, client),
    (error) => error === errors[0],
  );
  assert.deepEqual(finished, [16, 17]);
  assert.deepEqual(first.writes, ["failure"]);
  assert.deepEqual(second.writes, ["failure"]);
});

test("a newer revocation fences a slow review while the failed batch drains", async () => {
  const first = fixture(16),
    second = fixture();
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  const client = productionClient(
    pair(first, second),
    { ...config, trustedBase: rev.baseSha },
    async (r) => {
      if (r.prNumber === 16) throw Error("first unavailable");
      started.resolve();
      await release.promise;
      return {
        ...r,
        verified: true,
        conclusion: "success",
        expiresAt: Date.now() + 300000,
      };
    },
  );
  const drained = assert.rejects(
    refresh(config.repoId, client),
    /first unavailable/,
  );
  await started.promise;
  second.pr.draft = true;
  const newer = reconcile(config.repoId, 17, client);
  await new Promise(setImmediate);
  const pendingWrites = [...second.writes];
  release.resolve();
  await Promise.all([drained, newer]);
  assert.deepEqual(pendingWrites, ["failure", "failure"]);
  assert.deepEqual(second.writes, pendingWrites);
  assert.deepEqual(first.writes, ["failure"]);
});

test("incomplete invalidation blocks all reviews until a later refresh succeeds", async () => {
  for (const phase of ["read", "write", "both writes"]) {
    const first = fixture(16),
      second = fixture();
    const errors = [Error("first"), Error("second")];
    if (phase === "read") first.readError = errors[0];
    else first.writeError = errors[0];
    if (phase === "both writes") second.writeError = errors[1];
    const calls = [];
    const client = productionClient(
      pair(first, second),
      { ...config, trustedBase: rev.baseSha },
      async (r) => {
        calls.push(r.prNumber);
        return {
          ...r,
          verified: true,
          conclusion: "success",
          expiresAt: Date.now() + 300000,
        };
      },
    );
    await assert.rejects(refresh(config.repoId, client), (error) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.message, "Incomplete invalidation");
      assert.equal(error.errors.length, phase === "both writes" ? 2 : 1);
      error.errors.forEach((value, i) => assert.equal(value, errors[i]));
      return true;
    });
    assert.deepEqual(calls, []);
    assert.deepEqual(second.writes, ["failure"]);
    delete first.readError;
    delete first.writeError;
    delete second.writeError;
    await refresh(config.repoId, client);
    assert.deepEqual(calls, [16, 17]);
    assert.equal(first.check.conclusion, "success");
    assert.equal(second.check.conclusion, "success");
  }
});

function nativeFixture(env = {}) {
  const s = fixture();
  const native = connectorFixture();
  s.commit.commit.message = s.commit.commit.message.replace(
    "Review-OpenAI: allow",
    "Review-OpenAI: native",
  );
  const parity = parityFixture(rev);
  const api = async (path, ...args) =>
    Object.hasOwn(parity.pages, path)
      ? parity.pages[path]
      : path.startsWith("issues/")
        ? native.api(path, ...args)
        : s.api(path, ...args);
  api.threads = s.api.threads;
  api.nativeInfo = (...args) => native.api.nativeInfo(...args);
  const client = reviewClient(
    api,
    { ...config, trustedBase: rev.baseSha },
    { GITHUB_JOB: "verify", NATIVE_REVIEW_ENABLED: "true", ...env },
  );
  return {
    s,
    native,
    client,
    parity,
    run: () => reconcile(config.repoId, 17, client),
  };
}

test("an automatic clean summary and thumbs-up cannot replace a current receipt", async () => {
  const { s, run, native } = nativeFixture();
  native.summary.reactions = { "+1": 1 };
  native.rows.splice(0, native.rows.length, native.summary);
  await assert.rejects(run(), /Unverified review evidence/);
  assert.deepEqual(s.writes, ["failure"]);
  assert.equal(s.check.conclusion, "failure");
});

test("a native receipt can clear the App check only with verified CI and the signed selector", async () => {
  const { s, run, native } = nativeFixture();
  assert.equal(await run(), true);
  assert.deepEqual(s.writes, ["failure", "success"]);
  native.rows.pop();
  await assert.rejects(run());
  assert.equal(s.check.conclusion, "failure");
  for (const env of [
    { NATIVE_REVIEW_ENABLED: "false" },
    { GITHUB_JOB: "publish" },
    { CODEX_PR: "17" },
    { CODEX_HEAD: rev.headSha },
  ]) {
    const t = nativeFixture(env);
    await assert.rejects(t.run(), /Unverified review evidence/);
    assert.deepEqual(t.s.writes, ["failure"]);
  }
});
test("native verification preserves mandatory evidence and revokes drift after publication", async () => {
  for (const change of [
    (s) => (s.jobs[0].conclusion = "failure"),
    (s) => (s.commit.commit.verification.verified = false),
    (s) =>
      (s.threads.reviewThreads = {
        totalCount: 1,
        nodes: [{ isResolved: false }],
      }),
    (s) => (s.commit.commit.message += "\nReview-OpenAI: allow"),
  ]) {
    const { s, run } = nativeFixture();
    change(s);
    await assert.rejects(run());
    assert.deepEqual(s.writes, ["failure"]);
  }
  const { s, native, run } = nativeFixture();
  s.after = () => {
    native.verdict.status = "running";
    native.render();
  };
  await assert.rejects(run(), /publication could not be verified/);
  assert.deepEqual(s.writes, ["failure", "success", "failure"]);
});

test("native success is never written when main or the PR moves during final evidence collection", async () => {
  for (const move of ["main", "head"]) {
    const { s, native, run } = nativeFixture();
    const read = native.api.nativeInfo,
      api = s.api;
    let reads = 0,
      moved = false;
    s.api = async (path, ...args) =>
      moved && move === "main" && path === "branches/main"
        ? { commit: { sha: "e".repeat(40) } }
        : api(path, ...args);
    native.api.nativeInfo = async (...args) => {
      const result = await read(...args);
      if (++reads === 3) {
        moved = true;
        if (move === "head") s.pr.head.sha = "e".repeat(40);
      }
      return result;
    };
    await assert.rejects(run(), /Unverified review evidence/);
    assert.ok(moved);
    assert.deepEqual(s.writes, ["failure"]);
  }
});

test("a queued success requires live branch evidence even when revocation is still possible", async () => {
  const { s, client } = nativeFixture();
  const check = { ...rev, appId: config.appId, name: "kubecmdr-policy" };
  const api = s.api;
  s.api = async (path, ...args) => {
    if (path === "branches/main") throw Error("Branch unavailable");
    return api(path, ...args);
  };
  await assert.rejects(
    client.publish({ ...check, conclusion: "success" }),
    /Branch unavailable/,
  );
  assert.deepEqual(s.writes, []);
  await client.publish({ ...check, conclusion: "failure" });
  assert.deepEqual(s.writes, ["failure"]);
});

test("live policy rejects both retired engines before reading any PR files", async () => {
  const client = reviewClient(
    () => assert.fail("Unexpected API access"),
    { ...config, trustedBase: rev.baseSha },
    { GITHUB_JOB: "verify", NATIVE_REVIEW_ENABLED: "true" },
  );
  for (const engine of ["allow", "codex"])
    await assert.rejects(
      client.review(rev, engine),
      /Unverified review evidence/,
    );
});

for (const [kind, alter] of Object.entries({
  missing: (f) => f.jobs.pop(),
  skipped: (f) => (f.jobs[0].conclusion = "skipped"),
  neutral: (f) => (f.checks[1].conclusion = "neutral"),
  failed: (f) => (f.run.conclusion = "failure"),
  stale: (f) => (f.run.pull_requests[0].base.sha = rev.headSha),
  spoofed: (f) => f.checks[1].app.id++,
  mixed: (f) => f.jobs[1].run_attempt++,
  disabled: (f) => (f.workflow.state = "disabled_manually"),
  edited: (f) => (f.file.sha = "c".repeat(40)),
  suite: (f) => (f.jobs[1].steps[0].conclusion = "skipped"),
  duplicate: (f) => f.checks.push(f.checks[1]),
})) {
  test("the policy App blocks " + kind + " native evidence", async () => {
    const { s, run, parity } = nativeFixture();
    alter(parity);
    await assert.rejects(run());
    assert.deepEqual(s.writes, ["failure"]);
  });
}
test("a native job changing after publication revokes success", async () => {
  const { s, run, parity } = nativeFixture();
  s.after = () => (parity.jobs[0].conclusion = "neutral");
  await assert.rejects(run());
  assert.deepEqual(s.writes, ["failure", "success", "failure"]);
});
