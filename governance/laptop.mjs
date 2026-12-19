import { createHash } from "node:crypto";
import { id, revision } from "./github.mjs";
import { all, requireEvidence as verify } from "./installation.mjs";

export const privateId = 1499430579;
export const names = ["docs-release", "unit-tests", "dependencies"];
export const controller =
  "ee322b8499a4b155f7139220fab610dbb5c9f676ce91af3ce80002ef1801fa5e";
// Temporary until the protected follow-up pins the generated merge commit.
// The tree covers the entire reviewed controller including its workflow.
const replacementTree =
  "79978b051ca01306f555c52fe0cc9fcbe8d31009a81b2e1206a55b21cf421802";
const quality =
  "8b91b230c41459c8dc44ca9ad51feb9986cbfe4517337dbc277d35974820d2fa";
const dependencies =
  "a34ddb40d3492439251632ed9a68eb870b81c144715e9e46fa8c59d8af006b00";
const hash = (data) => createHash("sha256").update(data).digest("hex");

export async function laptopRoute(base, head, read) {
  async function match(files) {
    const q = hash(await read(files.get(".github/workflows/quality.yml")));
    const d = hash(await read(files.get(".github/workflows/dependencies.yml")));
    verify((q === quality) === (d === dependencies));
    return q === quality;
  }
  const enabled = await match(head);
  verify(enabled || !(await match(base)));
  return enabled;
}

export async function laptopEvidence(api, target, external = false) {
  const rev = revision(target);
  verify(
    rev.repoId === 1493706001 && (external || rev.sourceRepoId === rev.repoId),
  );
  const prefix =
    "mac-v1 " +
    (external ? "guest" : "signed") +
    "-" +
    [rev.prNumber, rev.baseSha, rev.headSha].join("-") +
    " ";
  const list = await all(
    api,
    "actions/workflows/checks.yml/runs?branch=main&event=workflow_dispatch",
    "workflow_runs",
  );
  return verifyRun(
    api,
    rev,
    external,
    prefix,
    list,
    controller,
    replacementTree,
  );
}

export async function verifyRun(
  api,
  rev,
  external,
  prefix,
  list,
  expected,
  treePin,
) {
  const matches = list.filter((r) => r.display_title?.startsWith(prefix));
  verify(matches.length > 0 && matches.every((r) => id(r.run_number)));
  matches.sort((a, b) => b.run_number - a.run_number);
  const run = matches[0];
  const slot = run.display_title.slice(prefix.length);
  const passed = (item) =>
    item.status === "completed" && item.conclusion === "success";
  verify(
    matches[1]?.run_number !== run.run_number &&
      /^trusted-mac-[0-9a-f]{24}$/.test(slot) &&
      run.repository.id === privateId &&
      run.head_repository.id === privateId &&
      run.actor.id === 152498 &&
      run.triggering_actor.id === 152498 &&
      run.event === "workflow_dispatch" &&
      run.head_branch === "main" &&
      run.path === ".github/workflows/checks.yml" &&
      id(run.id) &&
      run.run_attempt === 1 &&
      passed(run) &&
      typeof run.head_sha === "string" &&
      /^[a-f0-9]{40}$/.test(run.head_sha) &&
      !/^0+$/.test(run.head_sha) &&
      (hash(run.head_sha) === expected ||
        (external === false &&
          rev.sourceRepoId === rev.repoId &&
          run.head_commit?.id === run.head_sha &&
          typeof run.head_commit.tree_id === "string" &&
          /^[a-f0-9]{40}$/.test(run.head_commit.tree_id) &&
          hash(run.head_commit.tree_id) === treePin)),
  );
  const jobs = await all(
    api,
    "actions/runs/" + run.id + "/attempts/1/jobs",
    "jobs",
  );
  const job = jobs[0];
  const steps = [
    "Set up job",
    "Verify ticket and run Quality and Dependencies",
    "Complete job",
  ];
  verify(
    jobs.length === 1 &&
      id(job.id) &&
      job.run_id === run.id &&
      job.run_attempt === 1 &&
      job.head_sha === run.head_sha &&
      job.name === "checks" &&
      job.runner_group_name === "Default" &&
      id(job.runner_id) &&
      job.labels.length === 1 &&
      job.labels[0] === slot &&
      job.runner_name === slot &&
      passed(job) &&
      job.steps.length === steps.length &&
      steps.every(
        (name, i) => job.steps[i].name === name && passed(job.steps[i]),
      ),
  );
  return names.map((name) => ({
    ...rev,
    name,
    verified: true,
    conclusion: "success",
    runId: run.id,
    jobId: job.id,
    controller: hash(run.head_sha),
    external,
  }));
}
