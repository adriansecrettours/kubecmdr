export function parityFixture({
  baseSha: base,
  headSha: head,
  prNumber: number,
}) {
  const repo = { id: 1493706001 };
  const path = ".github/workflows/parity.yml";
  const workflow = { id: 458240832, state: "active", path };
  const row = { status: "completed", conclusion: "success", head_sha: head };
  const run = {
    ...row,
    id: 7,
    run_attempt: 1,
    event: "pull_request",
    repository: repo,
    head_repository: repo,
    workflow_id: workflow.id,
    path,
    check_suite_id: 6,
    pull_requests: [
      {
        number,
        base: { ref: "main", repo, sha: base },
        head: { repo, sha: head },
      },
    ],
  };
  const jobs = ["parity-macos", "parity-windows"].map((name, i) => ({
    ...row,
    name,
    id: i + 1,
    run_id: 7,
    run_attempt: 1,
    steps: [
      {
        name: "Run native suites with one compiler cache server",
        status: "completed",
        conclusion: "success",
      },
    ],
  }));
  const checks = jobs.map((j) => ({
    ...j,
    app: { id: 15368 },
    check_suite: { id: 6 },
  }));
  const file = {
    type: "file",
    path,
    sha: "bdfc4520107585c067caab4fcd810421e609ef8b",
  };
  const pages = {
    ["contents/" + path + "?ref=" + head]: file,
    ["contents/" + path + "?ref=" + base]: file,
    "actions/workflows/458240832": workflow,
    ["actions/workflows/458240832/runs?event=pull_request&head_sha=" +
    head +
    "&per_page=100"]: { total_count: 1, workflow_runs: [run] },
    "actions/runs/7": run,
    "actions/runs/7/jobs?filter=latest&per_page=100": { total_count: 2, jobs },
    ["commits/" + head + "/check-runs?filter=all&per_page=100"]: {
      total_count: 2,
      check_runs: checks,
    },
  };
  return { run, jobs, checks, workflow, file, pages };
}
