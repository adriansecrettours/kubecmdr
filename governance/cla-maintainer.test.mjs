import test from "node:test";
import assert from "node:assert/strict";
import { inspectMaintainer, inspectDeployment } from "./cla-maintainer.mjs";
import { parityFixture } from "./parity-fixture.mjs";
import { desiredRules } from "./rules.mjs";
const repo = { id: 1493706001 },
  owner = { id: 152498, type: "User" };
const rev = {
  repoId: repo.id,
  sourceRepoId: repo.id,
  prNumber: 2,
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
};
function sample() {
  const { pages, checks } = parityFixture(rev);
  const pr = (pages["pulls/2"] = {
    number: 2,
    state: "open",
    draft: false,
    merged: false,
    mergeable: true,
    user: owner,
    base: { repo, ref: "main", sha: rev.baseSha },
    head: { repo, ref: "codex/change", sha: rev.headSha },
    commits: 1,
  });
  const commit = {
    author: owner,
    committer: owner,
    sha: rev.headSha,
    commit: { verification: { verified: true }, message: "change" },
  };
  pages["compare/" + rev.baseSha + "..." + rev.headSha] = {
    status: "ahead",
    merge_base_commit: { sha: rev.baseSha },
    total_commits: 1,
    commits: [commit],
  };
  const rule = (pages["rulesets/29527607"] = {
    ...desiredRules(6214250, 6214253).main,
    id: 29527607,
    source_type: "Repository",
    source: "dadasco/kubecmdr",
  });
  pages["commits/main"] = { sha: rev.baseSha };
  for (const name of [
    "kubecmdr-policy",
    "laptop/docs-release",
    "laptop/dependencies",
    "laptop/unit-tests",
  ])
    checks.push({
      name,
      id: checks.length + 1,
      app: { id: 6214250 },
      head_sha: rev.headSha,
      status: "completed",
      conclusion: "success",
      external_id: JSON.stringify(rev),
    });
  pages[
    "commits/" + rev.headSha + "/check-runs?filter=all&per_page=100"
  ].total_count = 6;
  return { pr, commit, rule, pages, checks, api: async (path) => pages[path] };
}
test("maintainer candidate requires signed unmodified provenance, six exact checks and unchanged base", async () => {
  await inspectMaintainer(sample().api, rev);
  for (const change of [
    (f) => (f.pr.head.ref = "Cla-Integration/1"),
    (f) => (f.pr.user = { id: 12 }),
    (f) => (f.pr.head.repo = { id: 13 }),
    (f) => (f.commit.commit.message = "Co-authored-by: Synthetic"),
    (f) => (f.commit.author = { id: 14 }),
    (f) => (f.commit.commit.verification.verified = false),
    (f) => f.checks.pop(),
    (f) => f.checks[3].app.id++,
    (f) => (f.checks[4].conclusion = "skipped"),
    (f) => (f.checks[5].external_id = "{}"),
    (f) => f.rule.bypass_actors.push({}),
    (f) => (f.pages["commits/main"].sha = rev.headSha),
  ]) {
    const f = sample();
    change(f);
    await assert.rejects(inspectMaintainer(f.api, rev));
  }
});
test("bind deployment approval to the maintainer, environment, exact revision and first attempt", async () => {
  const path = ".github/workflows/cla-maintainer.yml";
  const env = {
    GITHUB_RUN_ID: "7",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_ACTOR_ID: "152498",
    GITHUB_REPOSITORY_ID: "1493706001",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: rev.baseSha,
    GITHUB_JOB: "verify",
    GITHUB_WORKFLOW_REF: "dadasco/kubecmdr/" + path + "@refs/heads/main",
  };
  const run = {
    id: 7,
    repository: repo,
    head_repository: repo,
    status: "in_progress",
    event: "workflow_dispatch",
    path,
    actor: owner,
    run_attempt: 1,
    head_branch: "main",
    head_sha: rev.baseSha,
    display_title: "Read-only maintainer PR #2 at " + rev.headSha,
  };
  const review = {
    state: "approved",
    user: owner,
    environments: [{ id: 31386322351, name: "cla-merge" }],
  };
  const api = (r, a) => async (path) => (path.endsWith("/approvals") ? [a] : r);
  await inspectDeployment(api(run, review), env, rev);
  const { probe } = await import("./cla-maintainer-probe.mjs");
  const merged = {
    ...sample().pr,
    merged: true,
    state: "closed",
    merge_commit_sha: rev.baseSha,
  };
  const main = {
    sha: rev.baseSha,
    parents: [{ sha: "c".repeat(40) }, { sha: rev.headSha }],
    commit: { verification: { verified: true } },
  };
  const attempt = () =>
    probe({ ...env, PR: "2", HEAD_SHA: rev.headSha }, async (path) =>
      path === "pulls/2"
        ? merged
        : path === "commits/main"
          ? main
          : api(run, review)(path),
    );
  await attempt();
  main.parents.reverse();
  await assert.rejects(attempt());
  main.parents.reverse();
  main.sha = "f".repeat(40);
  await assert.rejects(attempt());
  for (const change of [
    { run_attempt: 2 },
    { display_title: "Other PR" },
    { actor: { id: 2 } },
    { path: "probe" },
    { status: "completed" },
  ])
    await assert.rejects(
      inspectDeployment(api({ ...run, ...change }, review), env, rev),
    );
  for (const change of [
    { state: "rejected" },
    { user: { id: 2 } },
    { environments: [] },
  ])
    await assert.rejects(
      inspectDeployment(api(run, { ...review, ...change }), env, rev),
    );
});

test("protected probes load in a clean checkout without npm packages", async () => {
  const { cp, mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const dir = await mkdtemp(join(tmpdir(), "cla-probe-"));
  try {
    await cp(new URL("./", import.meta.url), join(dir, "governance"), {
      recursive: true,
      filter: (path) => !path.endsWith("node_modules"),
    });
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "import './governance/cla-maintainer-probe.mjs'; import './governance/cla-merge-access.mjs'",
      ],
      { cwd: dir, stdio: "pipe" },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
