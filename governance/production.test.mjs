import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconcile } from "./app.mjs";
import { accept, ledger, provider, start } from "./service.mjs";
import { changes, productionClient } from "./evidence.mjs";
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
  model: "fixture",
  maxDailyRequests: 5,
  maxBytes: 500000,
  maxOutputTokens: 500,
  providerEnabled: true,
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
  assert.throws(() => start(config));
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

test("authenticated deliveries survive restart, deduplicate and preserve later work", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-")),
    path = join(dir, "queue");
  let q = ledger(path);
  try {
    const key = "x".repeat(40);
    const receive = (extra = {}, secret = key) => {
      const raw = Buffer.from(
        JSON.stringify({
          repository: repo,
          installation: { id: 62 },
          ...extra,
        }),
      );
      return accept(
        raw,
        "sha256=" + createHmac("sha256", secret).update(raw).digest("hex"),
        config,
        key,
        q,
      );
    };
    assert.throws(() => receive({}, "wrong"));
    assert.throws(() => receive({ installation: { id: 63 } }));
    assert.equal(receive({ check_run: { app: { id: 61 } } }), false);
    assert.equal(receive(), true);
    const cursor = q.cursor();
    q.reserve(1);
    q.close();
    q = ledger(path);
    assert.equal(q.cursor(), cursor);
    assert.throws(() => q.reserve(1));
    assert.equal(receive(), false);
    receive({ action: "opened" });
    q.complete(cursor);
    assert.ok(q.cursor() > cursor);
    q.complete(q.cursor());
    assert.equal(q.cursor(), null);
  } finally {
    q.close();
    rmSync(dir, { recursive: true, force: true });
  }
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
    author: { id: config.maintainerId, type: "User" },
    commit: {
      verification: { verified: true },
      message: "change",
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
    verdict: "pass",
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
    if (p === "pulls/17/reviews") return [];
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
  const review = provider(
    config,
    {
      reserve() {
        state.requests++;
      },
    },
    "fixture",
    async (url, options) => {
      assert.equal(url, "https://api.openai.com/v1/responses");
      const input = JSON.parse(options.body);
      assert.equal(input.store, false);
      assert.equal(input.max_output_tokens, 500);
      assert.equal(JSON.parse(input.input).headSha, rev.headSha);
      return {
        ok: !state.down,
        status: 503,
        json: async () => ({
          id: "result",
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({ headSha, verdict: state.verdict }),
                },
              ],
            },
          ],
        }),
      };
    },
  );
  state.api = api;
  state.make = async () => {
    state.approval = {
      ...rev,
      maintainerId: config.maintainerId,
      documentation: "fixture",
      visible: false,
      disclosure: true,
      digest: (await changes(api, rev, config.maxBytes)).digest,
    };
    const client = productionClient(api, config, () => state.approval, review);
    return () => reconcile(config.repoId, 17, client);
  };
  return state;
}
test("authenticated readback replaces the same policy result after failure and outage", async () => {
  const s = fixture(),
    run = await s.make();
  await run();
  assert.deepEqual(s.writes, ["failure", "success"]);
  s.verdict = "fail";
  await run();
  assert.equal(s.check.conclusion, "failure");
  s.verdict = "pass";
  await run();
  assert.equal(s.check.conclusion, "success");
  s.down = true;
  await assert.rejects(run());
  assert.equal(s.check.conclusion, "failure");
  assert.equal(s.requests, 4);
});
test("post-publication changes invalidate even after a successful provider result", async () => {
  const s = fixture(),
    run = await s.make();
  s.after = () => (s.pr.draft = true);
  await run();
  assert.deepEqual(s.writes, ["failure", "success", "failure"]);
});
for (const [name, mutate] of Object.entries({
  missing: (s) => (s.approval = null),
  disclosure: (s) => (s.approval.digest = "0".repeat(64)),
  stale: (s) => (s.approval.baseSha = rev.headSha),
  truncated: (s) => (s.tip.truncated = true),
  unbound: (s) => (s.runs[0].pull_requests = []),
  unsigned: (s) => (s.commit.commit.verification.verified = false),
  coauthor: (s) => (s.commit.commit.message = "Co-authored-by: Other"),
  runner: (s) => (s.jobs[0].runner_group_name = "self-hosted"),
  thread: (s) => (s.threads.reviewThreads.totalCount = 1),
  attempt: (s) => s.jobs[0].run_attempt++,
  binary: (s) => (s.tip.tree.at(-1).mode = "120000"),
})) {
  test("block before disclosure: " + name, async () => {
    const s = fixture(),
      run = await s.make();
    mutate(s);
    try {
      await run();
    } catch (error) {
      assert.match(error.message, /Unverified review evidence/);
    }
    assert.deepEqual(s.writes, ["failure"]);
    assert.equal(s.requests, 0);
  });
}
import { templates, candidate } from "./prepare.mjs";
test("separate inactive App profiles and unapproved digest candidate", async () => {
  const profiles = templates();
  assert.throws(() => start(profiles.config));
  assert.equal(profiles.policy.default_permissions.contents, "read");
  assert.equal(profiles.release.default_permissions.checks, "read");
  assert.equal(profiles.release.default_events.length, 0);
  const s = fixture();
  const proposal = await candidate(s.api, config, 17);
  assert.equal(proposal.disclosure, false);
  assert.equal(proposal.expiresAt, null);
  assert.equal(s.requests, 0);
  assert.deepEqual(s.writes, []);
  await assert.rejects(changes(s.api, rev, 10));
});
test("withdrawn disclosure is checked again after collecting file contents", async () => {
  const s = fixture();
  await s.make();
  const client = productionClient(
    s.api,
    config,
    () => ({ ...s.approval, disclosure: false }),
    null,
  );
  await assert.rejects(client.diff(rev));
});
