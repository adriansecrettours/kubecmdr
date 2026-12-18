import { execFileSync } from "node:child_process";

const repo = 1493706001;
function requireProof(value) {
  if (!value) throw Error("Incomplete or mismatched native parity evidence");
}
function successful(row, head) {
  requireProof(
    row.status === "completed" &&
      row.conclusion === "success" &&
      row.head_sha === head,
  );
}

// Historical evidence only. Callers must independently pin the base and head.
export function verifyParity(read, number, base, head, id) {
  for (const n of [id, number]) requireProof(Number.isSafeInteger(n) && n > 0);
  for (const sha of [base, head])
    requireProof(typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha));
  requireProof(base !== head);
  const path = "actions/runs/" + id;
  const run = read(path);
  successful(run, head);
  requireProof(
    run.id === id &&
      run.event === "pull_request" &&
      run.repository.id === repo &&
      run.head_repository.id === repo &&
      run.workflow_id === 458240832 &&
      run.path === ".github/workflows/parity.yml" &&
      run.pull_requests.length === 1 &&
      Number.isSafeInteger(run.check_suite_id) &&
      Number.isSafeInteger(run.run_attempt),
  );
  const pr = run.pull_requests[0];
  requireProof(
    pr.number === number &&
      pr.base.ref === "main" &&
      pr.base.repo.id === repo &&
      pr.base.sha === base &&
      pr.head.repo.id === repo &&
      pr.head.sha === head,
  );
  const jobs = read(path + "/jobs?filter=latest&per_page=100");
  const checks = read(
    "commits/" + head + "/check-runs?filter=latest&per_page=100",
  );
  requireProof(
    jobs.total_count === 2 &&
      jobs.jobs.length === 2 &&
      checks.total_count === checks.check_runs.length,
  );
  const ids = new Set();
  for (const name of ["parity-macos", "parity-windows"]) {
    const matching = checks.check_runs.filter((c) => c.name === name);
    requireProof(matching.length === 1);
    const check = matching[0];
    successful(check, head);
    requireProof(
      check.app.id === 15368 &&
        check.check_suite.id === run.check_suite_id &&
        Number.isSafeInteger(check.id),
    );
    const job = jobs.jobs.find((j) => j.name === name);
    requireProof(
      job &&
        job.id === check.id &&
        job.run_id === id &&
        job.run_attempt === run.run_attempt,
    );
    successful(job, head);
    ids.add(job.id);
  }
  requireProof(ids.size === 2);
}
if (import.meta.main) {
  const [number, base, head, id] = process.argv.slice(2);
  verifyParity(
    (path) =>
      JSON.parse(
        execFileSync("gh", ["api", "repos/dadasco/kubecmdr/" + path], {
          encoding: "utf8",
        }),
      ),
    Number(number),
    base,
    head,
    Number(id),
  );
  console.log(
    "Both native jobs passed for the supplied PR revision. Recheck current refs and policy before merge.",
  );
}
