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
        "import './governance/cla-pilot.mjs'; import './governance/cla-maintainer-probe.mjs'; import './governance/cla-merge-access.mjs'",
      ],
      { cwd: dir, stdio: "pipe" },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("pilot binds separate approval and signature, stops on drift and never repeats an uncertain merge", async () => {
  const { pilot } = await import("./cla-pilot.mjs");
  const { mergeStatement, ruleMessage } = await import("./cla-rule-proof.mjs");
  for (const fault of [
    "none",
    "renamed",
    "cutover",
    "active",
    "probe",
    "signature",
    "scope",
    "expiry",
    "rules",
    "race",
    "lost",
    "revocation",
    "actor",
    "tree",
    "parents",
  ]) {
    const { pr, pages, rule, checks } = sample();
    const issued = Date.now();
    rule.updated_at = new Date(issued - 1000).toISOString();
    const { authorityState } = await import("./cla-rule-proof.mjs");
    const { authorityPreview } = await import("./cla-merge-audit.mjs");
    const auth = authorityPreview({
      main: 29527607,
      authority: 30037113,
      policy: 6214250,
      release: 6214253,
      merger: 6296080,
      bot: 371003947,
    }).authority;
    const rows = (pages["rules/branches/main?per_page=100"] = rule.rules.map(
      (r) => ({
        type: r.type,
        ruleset_id: rule.id,
        ruleset_source_type: "Repository",
      }),
    ));
    const activate = () => {
      rows.push({
        type: "update",
        ruleset_id: 30037113,
        ruleset_source_type: "Repository",
      });
      pages["rulesets/30037113"] = {
        ...auth,
        id: 30037113,
        source_type: "Repository",
        source: rule.source,
        updated_at: rule.updated_at,
      };
    };
    if (fault === "active") activate();
    const expected = mergeStatement(
      ruleMessage(rule, rev, issued, issued),
      pr.head.ref,
      await authorityState(async (k) => pages[k]),
    );
    if (fault === "active") delete pages["rulesets/30037113"].bypass_actors;
    delete rule.bypass_actors;
    pr.head.ref = fault === "scope" ? "cla-integration/1" : pr.head.ref;
    const path = ".github/workflows/cla-pilot.yml";
    const env = {
      PR: "2",
      RULE_ISSUED: String(fault === "expiry" ? issued - 900000 : issued),
      HEAD_SHA: rev.headSha,
      GITHUB_SHA: rev.baseSha,
      GITHUB_RUN_ID: "77",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_ACTOR_ID: "152498",
      GITHUB_REPOSITORY_ID: String(repo.id),
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/main",
      GITHUB_JOB: "merge",
      GITHUB_WORKFLOW_REF: "dadasco/kubecmdr/" + path + "@refs/heads/main",
    };
    pages["actions/runs/77"] = {
      id: 77,
      repository: repo,
      head_repository: repo,
      status: "in_progress",
      event: "workflow_dispatch",
      path: fault === "probe" ? "probe" : path,
      actor: owner,
      run_attempt: 1,
      head_branch: "main",
      head_sha: rev.baseSha,
      display_title: "Merge maintainer PR #2 at " + rev.headSha,
    };
    pages["actions/runs/77/approvals"] = [
      {
        state: "approved",
        user: owner,
        environments: [{ id: 31386322351, name: "cla-merge" }],
      },
    ];
    const sha = "c".repeat(40),
      tree = "d".repeat(40);
    pages["commits/" + rev.headSha] = { commit: { tree: { sha: tree } } };
    let writes = 0,
      grants = 0;
    const pending = pilot(
      env,
      async (key) => pages[key],
      (m) => fault !== "signature" && m === expected,
      async (submit) => {
        grants++;
        if (fault === "renamed") pr.head.ref = "codex/renamed";
        if (fault === "cutover") activate();
        if (fault === "rules") rule.bypass_actors = [{}];
        if (fault === "race") checks[3].conclusion = "failure";
        const result = await submit(async (url, body) => {
          writes++;
          assert.equal(url, "pulls/2/merge");
          assert.deepEqual(body, { sha: rev.headSha, merge_method: "merge" });
          if (fault === "lost") throw Error();
          Object.assign(pr, {
            merged: true,
            merge_commit_sha: sha,
            merged_by: { id: fault === "actor" ? 1 : 371003947, type: "Bot" },
          });
          pages["commits/main"] = {
            sha,
            parents: [
              { sha: fault === "parents" ? sha : rev.baseSha },
              { sha: rev.headSha },
            ],
            commit: {
              tree: { sha: fault === "tree" ? sha : tree },
              verification: { verified: true },
            },
          };
          return { merged: true, sha };
        });
        if (fault === "revocation") throw Error();
        return result;
      },
    );
    if (["none", "active"].includes(fault)) await pending;
    else await assert.rejects(pending);
    assert.equal(
      writes,
      Number(
        [
          "none",
          "active",
          "lost",
          "revocation",
          "actor",
          "tree",
          "parents",
        ].includes(fault),
      ),
      fault,
    );
    assert.equal(
      grants,
      Number(!["probe", "signature", "scope", "expiry"].includes(fault)),
      fault,
    );
  }
});
