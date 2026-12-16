import { parse } from "yaml";
import { actionReview, ReviewError } from "./openai.mjs";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { reconcile } from "./app.mjs";
import { productionClient } from "./evidence.mjs";
import { nativeConfig } from "./native.mjs";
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
        total_commits: state.commits.length,
        commits: state.commits,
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
    const client = productionClient(
      api,
      { ...config, trustedBase: rev.baseSha },
      async (r, diff) => {
        state.providerCalls++;
        assert.match(diff.text, /fixture.md/);
        return {
          ...r,
          verified: true,
          conclusion: state.verdict ?? "success",
          expiresAt: Date.now() + 300000,
        };
      },
    );
    return () => reconcile(config.repoId, 17, client);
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
test("activation requires trusted main workflow and an installation", () => {
  const env = {
    GITHUB_REPOSITORY: "dadasco/kubecmdr",
    GITHUB_REPOSITORY_ID: "1493706001",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: rev.baseSha,
    GITHUB_WORKFLOW_REF:
      "dadasco/kubecmdr/.github/workflows/openai-policy.yml@refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_run",
    GITHUB_RUN_ATTEMPT: "1",
    POLICY_ENABLED: "true",
    OPENAI_MODEL: "test-model",
    OPENAI_API_KEY: "fixture",
    POLICY_PRIVATE_KEY: "fixture",
    POLICY_INSTALLATION_ID: "62",
  };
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

function actionFixture(limits = {}) {
  const state = {
    calls: 0,
    rows: [],
    verdict: { headSha: rev.headSha, verdict: "pass", findings: "" },
  };
  const api = async (path, method, payload) => {
    state.onApi?.(method);
    if (!method) {
      const rows = structuredClone(state.rows);
      state.onRead?.(rows);
      return { total_count: rows.length, check_runs: rows };
    }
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
    state.body = body;
    state.onSend?.();
    if (state.respond) return state.respond(options.signal);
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
      { OPENAI_API_KEY: "fixture", OPENAI_MODEL: model, ...limits },
      send,
    )(rev, state.diff);
  return state;
}
test("claim readback tolerates a failed GET and delayed visibility", async () => {
  const s = actionFixture();
  let reads = 0;
  s.onRead = (rows) => {
    if (++reads === 2) throw Error("offline");
    if (reads === 3) rows.pop();
  };
  assert.equal((await s.run()).conclusion, "success");
  assert.equal(s.rows.length, 1);
  assert.equal(s.calls, 1);
});

test("missing and conflicting claims stop before disclosure", async () => {
  for (const conflict of [false, true]) {
    const s = actionFixture();
    let reads = 0;
    s.onRead = (rows) => {
      if (++reads === 1) return;
      if (conflict) rows[0].id++;
      else rows.pop();
    };
    await assert.rejects(s.run(), /claim readback.*no request/i);
    assert.equal(reads, conflict ? 2 : 4);
    s.onRead = null;
    await assert.rejects(s.run(), /billing unknown/i);
    assert.equal(s.calls, 0);
    assert.equal(s.rows.length, 1);
  }
});

test("receipt stage errors are safe and never retry writes", async () => {
  for (const [method, pattern] of [
    [undefined, /lookup.*no request/i],
    ["POST", /creation.*no request/i],
    ["PATCH", /update.*billing unknown/i],
  ]) {
    const s = actionFixture();
    let failures = 0;
    s.onApi = (m) => {
      if (m === method) {
        failures++;
        throw Error("SECRET");
      }
    };
    await assert.rejects(s.run(), (e) => {
      assert.ok(e instanceof ReviewError);
      assert.match(e.message, pattern);
      assert.doesNotMatch(e.message, /SECRET/);
      return true;
    });
    assert.equal(failures, 1);
    assert.equal(s.calls, method === "PATCH" ? 1 : 0);
  }
});

test("a failed completion readback blocks until the exact result reappears", async () => {
  const s = actionFixture();
  s.onRead = (rows) => {
    if (rows[0]?.status === "completed") rows.pop();
  };
  await assert.rejects(s.run(), /completion readback.*billing unknown/i);
  s.onRead = null;
  assert.equal((await s.run()).conclusion, "success");
  assert.equal(s.calls, 1);
});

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
  await assert.rejects(t.run("another"), /prior billing unknown/i);
  t.rows.push({ ...t.rows[0], id: 5 });
  await assert.rejects(t.run());
  assert.equal(t.calls, 1);
});

test("review defaults and bounded overrides reach the provider and bind the receipt", async (t) => {
  const timeout = t.mock.method(AbortSignal, "timeout");
  const defaults = actionFixture();
  await defaults.run();
  assert.equal(defaults.body.max_output_tokens, 12000);
  assert.deepEqual(defaults.body.reasoning, { effort: "low" });
  assert.equal(timeout.mock.calls[0].arguments[0], 180000);
  const limits = {
    OPENAI_MAX_OUTPUT_TOKENS: "25000",
    OPENAI_TIMEOUT_SECONDS: "300",
    OPENAI_REASONING_EFFORT: "medium",
  };
  const s = actionFixture(limits);
  await s.run();
  assert.equal(s.body.max_output_tokens, 25000);
  assert.deepEqual(s.body.reasoning, { effort: "medium" });
  assert.equal(timeout.mock.calls[1].arguments[0], 300000);
  for (const key of Object.keys(limits)) {
    const old = limits[key];
    limits[key] = "";
    await assert.rejects(s.run());
    limits[key] = old;
  }
  assert.equal(s.calls, 1);
});

test("bad review settings fail before claiming a check or sending data", async () => {
  for (const limits of [
    { OPENAI_MAX_OUTPUT_TOKENS: "25001" },
    { OPENAI_MAX_OUTPUT_TOKENS: "0" },
    { OPENAI_TIMEOUT_SECONDS: "301" },
    { OPENAI_TIMEOUT_SECONDS: "-1" },
    { OPENAI_TIMEOUT_SECONDS: "1.2" },
    { OPENAI_MAX_OUTPUT_TOKENS: "1e4" },
    { OPENAI_REASONING_EFFORT: "auto SECRET" },
  ]) {
    const s = actionFixture(limits);
    await assert.rejects(s.run(), /Invalid OPENAI_/);
    assert.equal(s.calls, 0);
    assert.equal(s.rows.length, 0);
  }
});

test("review diagnostics report safe categories and usage without leaking provider text or retrying", async () => {
  const secret = "SECRET @owner ::warning::";
  const json = (result) => ({ ok: true, json: async () => result });
  for (const [respond, pattern] of [
    [
      () =>
        json({
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          usage: {
            input_tokens: 25357,
            output_tokens: 3000,
            output_tokens_details: { reasoning_tokens: 2900 },
          },
          error: secret,
        }),
      /output token limit.*25357.*3000.*2900/i,
    ],
    [
      () =>
        json({
          status: "incomplete",
          incomplete_details: { reason: secret },
          usage: { input_tokens: secret },
        }),
      /incomplete/i,
    ],
    [
      () => ({ ok: false, status: 429, statusText: secret }),
      /rate limit.*429/i,
    ],
    [() => ({ ok: false, status: 403, statusText: secret }), /403/],
    [
      () => {
        throw new DOMException(secret, "TimeoutError");
      },
      /timed out/i,
    ],
    [
      () => {
        throw new Error(secret);
      },
      /network/i,
    ],
    [() => new Response(secret), /invalid.*response/i],
    [() => json({ id: "r", status: "completed", output: [] }), /invalid/i],
    [
      () => json({ id: "r", status: "failed", error: { message: secret } }),
      /provider/i,
    ],
  ]) {
    const s = actionFixture();
    s.respond = respond;
    await assert.rejects(s.run(), (error) => {
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /SECRET|@owner|::warning::/);
      return true;
    });
    assert.equal(s.rows[0].status, "completed");
    assert.equal(s.rows[0].conclusion, "failure");
    const { summary } = s.rows[0].output;
    assert.match(summary, pattern);
    assert.match(summary, /billing unknown/i);
    assert.doesNotMatch(summary, /SECRET|@owner|::warning::/);
    assert.equal((await s.run()).conclusion, "failure");
    assert.equal(s.calls, 1);
  }
});

test("the configured signal aborts a pending request and records the timeout once", async () => {
  const s = actionFixture({ OPENAI_TIMEOUT_SECONDS: "1" });
  // An aborted timer rejects with AbortError, even when the signal timed out.
  // Bound the wait so a missing signal fails instead of hanging the suite.
  s.respond = (signal) => delay(5000, undefined, { signal });
  await assert.rejects(s.run(), /timed out.*1 second/i);
  const [row] = s.rows;
  assert.equal(row.status, "completed");
  assert.equal(row.conclusion, "failure");
  assert.match(row.output.summary, /timed out.*1 second/i);
  assert.equal((await s.run()).conclusion, "failure");
  assert.equal(s.calls, 1);
});

test("a long provider call preserves the evidence verification window", async (t) => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const s = actionFixture({ OPENAI_TIMEOUT_SECONDS: "300" });
  s.onSend = () => {
    now += 240000;
  };
  assert.equal((await s.run()).expiresAt, now + 180000);
  assert.equal((await s.run()).expiresAt, now + 180000);
  assert.equal(s.calls, 1);
});

test("only the trusted policy step receives the optional review variables", async () => {
  const workflow = parse(
    readFileSync(".github/workflows/openai-policy.yml", "utf8"),
  );
  const steps = workflow.jobs.verify.steps;
  const defaults = {};
  for (const key of [
    "OPENAI_TIMEOUT_SECONDS",
    "OPENAI_MAX_OUTPUT_TOKENS",
    "OPENAI_REASONING_EFFORT",
  ]) {
    assert.deepEqual(
      steps.filter((s) => s.env?.[key]).map((s) => [s.run, s.env[key]]),
      [["node governance/native.mjs", "${{ vars." + key + " }}"]],
    );
    defaults[key] = "";
  }
  const s = actionFixture(defaults);
  assert.equal((await s.run()).conclusion, "success");
  assert.equal(s.body.max_output_tokens, 12000);
  assert.equal(s.body.reasoning.effort, "low");
  // Empty Actions variables must bind the same receipt as explicit defaults.
  defaults.OPENAI_TIMEOUT_SECONDS = "180";
  defaults.OPENAI_MAX_OUTPUT_TOKENS = "12000";
  defaults.OPENAI_REASONING_EFFORT = "low";
  assert.equal((await s.run()).conclusion, "success");
  assert.equal(s.calls, 1);
});
