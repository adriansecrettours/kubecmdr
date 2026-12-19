import { isDeepStrictEqual } from "node:util";
import { id, revision } from "./github.mjs";
import { requiresGuest } from "./laptop.mjs";
import { liveParity } from "./parity-proof.mjs";
import { desiredRules, drift } from "./rules.mjs";

const repoId = 1493706001,
  maintainerId = 152498,
  policy = 6214250;
function check(value) {
  if (!value) throw Error("Maintainer merge unavailable");
}

// Read-only candidate check. Never expose a portable permit or accept a
// maintainer-authored wrapper around an external change.
export async function inspectMaintainer(api, target) {
  const rev = revision(target);
  check(
    rev.repoId === repoId &&
      rev.sourceRepoId === repoId &&
      rev.headSha !== rev.baseSha,
  );
  const read = async () => {
    const pr = await api("pulls/" + rev.prNumber);
    check(
      pr.number === rev.prNumber &&
        pr.state === "open" &&
        pr.draft === false &&
        pr.merged === false &&
        pr.mergeable === true &&
        pr.base.repo.id === repoId &&
        pr.base.ref === "main" &&
        pr.base.sha === rev.baseSha &&
        pr.head.sha === rev.headSha &&
        pr.user.type === "User" &&
        !requiresGuest(
          {
            authorId: pr.user.id,
            sourceRepoId: pr.head.repo.id,
            name: pr.head.ref,
          },
          { repoId, maintainerId },
        ) &&
        id(pr.commits) &&
        pr.commits <= 100,
    );
    return [pr.head.ref, pr.commits];
  };
  const initial = await read();
  const diff = await api("compare/" + rev.baseSha + "..." + rev.headSha);
  check(
    diff.status === "ahead" &&
      diff.merge_base_commit.sha === rev.baseSha &&
      diff.total_commits === initial[1] &&
      diff.commits.length === initial[1] &&
      new Set(diff.commits.map((c) => c.sha)).size === initial[1] &&
      diff.commits.at(-1).sha === rev.headSha,
  );
  for (const c of diff.commits) {
    check(
      [c.author, c.committer].every(
        (a) => a?.id === maintainerId && a.type === "User",
      ) &&
        c.commit.verification.verified === true &&
        typeof c.commit.message === "string" &&
        !/co-authored-by\s*:/i.test(c.commit.message),
    );
  }
  const { main } = desiredRules(policy, 6214253);
  const rule = await api("rulesets/29527607");
  check(
    rule.id === 29527607 &&
      rule.source_type === "Repository" &&
      rule.source === "dadasco/kubecmdr" &&
      drift({ main }, { main: rule }).length === 0,
  );
  const jobs = await liveParity(api, rev);
  const checks = await api(
    "commits/" + rev.headSha + "/check-runs?filter=all&per_page=100",
  );
  check(
    checks.total_count === 6 &&
      checks.check_runs.length === 6 &&
      new Set(checks.check_runs.map((c) => c.id)).size === 6,
  );
  for (const { context, integration_id } of main.rules.find(
    (r) => r.type === "required_status_checks",
  ).parameters.required_status_checks) {
    const row = checks.check_runs.find((c) => c.name === context);
    check(
      id(row?.id) &&
        row.app.id === integration_id &&
        row.head_sha === rev.headSha &&
        row.status === "completed" &&
        row.conclusion === "success",
    );
    if (integration_id === policy)
      check(isDeepStrictEqual(JSON.parse(row.external_id), rev));
    else check(jobs.jobs.includes(row.id));
  }
  check(
    isDeepStrictEqual(await read(), initial) &&
      (await api("commits/main")).sha === rev.baseSha,
  );
}

// A completed probe, rerun or approval for another environment cannot grant
// a merge. Require the exact trusted workflow and its first deployment.
export async function inspectDeployment(api, env, target) {
  return deployment(api, env, target, false);
}
export function inspectMergeDeployment(api, env, target) {
  return deployment(api, env, target, true);
}
async function deployment(api, env, target, live) {
  const run = env.GITHUB_RUN_ID;
  const path = live
    ? ".github/workflows/cla-pilot.yml"
    : ".github/workflows/cla-maintainer.yml";
  check(
    typeof run === "string" &&
      /^[1-9]\d*$/.test(run) &&
      id(Number(run)) &&
      env.GITHUB_REPOSITORY_ID === String(repoId) &&
      env.GITHUB_ACTOR_ID === String(maintainerId) &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_SHA === target.baseSha &&
      env.GITHUB_JOB === (live ? "merge" : "verify") &&
      env.GITHUB_WORKFLOW_REF ===
        "dadasco/kubecmdr/" + path + "@refs/heads/main",
  );
  const url = "actions/runs/" + run;
  const r = await api(url);
  check(
    r.id === Number(run) &&
      r.repository.id === repoId &&
      r.head_repository.id === repoId &&
      r.status === "in_progress" &&
      r.event === "workflow_dispatch" &&
      r.path === path &&
      r.actor.id === maintainerId &&
      r.run_attempt === 1 &&
      r.head_branch === "main" &&
      r.head_sha === target.baseSha &&
      r.display_title ===
        (live ? "Merge maintainer PR #" : "Read-only maintainer PR #") +
          target.prNumber +
          " at " +
          target.headSha,
  );
  const reviews = await api(url + "/approvals");
  check(
    Array.isArray(reviews) &&
      reviews.length === 1 &&
      reviews[0].state === "approved" &&
      reviews[0].user.id === maintainerId &&
      reviews[0].environments.length === 1 &&
      reviews[0].environments[0].id === 31386322351 &&
      reviews[0].environments[0].name === "cla-merge",
  );
}
