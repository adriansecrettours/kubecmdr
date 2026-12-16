// Login agent entry point. Install a reviewed copy outside all PR checkouts.
// Only the local operator supplies the two fixed controller commands.
// Neither candidate workflows nor PR metadata supply executable arguments.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

function requireCoverage(ok) {
  if (!ok) throw Error("Incomplete laptop coverage");
}

export function verifyRules(ruleset) {
  const branch = ruleset.conditions.ref_name;
  const checks = ruleset.rules.filter(
    (r) => r.type === "required_status_checks",
  );
  requireCoverage(
    ruleset.enforcement === "active" &&
      ruleset.target === "branch" &&
      ruleset.bypass_actors.length === 0 &&
      branch.include.includes("refs/heads/main") &&
      !branch.exclude.length &&
      checks.length === 1 &&
      checks[0].parameters.strict_required_status_checks_policy === true,
  );
  for (const context of [
    "kubecmdr-policy",
    "laptop/docs-release",
    "laptop/unit-tests",
    "laptop/dependencies",
  ]) {
    const rows = checks[0].parameters.required_status_checks.filter(
      (r) => r.context === context,
    );
    requireCoverage(rows.length === 1 && rows[0].integration_id === 6214250);
  }
}

export function verifyDaily(root, now) {
  const day = now.toISOString().slice(0, 10);
  const dir = join(root, day.replaceAll("-", ""));
  const marker = join(dir, "passed");
  const sha = readFileSync(marker, "utf8").trim();
  requireCoverage(/^[a-f0-9]{40}$/.test(sha));
  const finished = statSync(marker).mtimeMs;
  requireCoverage(finished >= Date.parse(day) && finished <= now.getTime());
  const folder = join(dir, "main-" + sha);
  const reports = readdirSync(folder)
    .filter((n) => n.startsWith("supply-"))
    .map((n) => join(folder, n, "report.json"))
    .filter((f) => statSync(f, { throwIfNoEntry: false })?.isFile())
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  requireCoverage(reports.length > 0);
  const report = reports[0];
  const written = statSync(report).mtimeMs;
  requireCoverage(written >= Date.parse(day) && written <= finished);
  const { errors, verifiedTargets } = JSON.parse(readFileSync(report, "utf8"));
  requireCoverage(
    Array.isArray(errors) &&
      !errors.length &&
      Array.isArray(verifiedTargets) &&
      ["aarch64-unknown-linux-musl", "wasm32-unknown-unknown"].every((t) =>
        verifiedTargets.includes(t),
      ),
  );
  return sha;
}

// The daily controller skips only a completed UTC day. The PR controller
// dispatches one signed or guest job per base/head pair. Its trusted scanner
// reads the comparison step of dependencies.yml directly from protected main.
// The hosted external-build job cannot satisfy any required laptop context.
export function tick({ rules, daily, report, dispatch }) {
  verifyRules(rules());
  daily();
  report();
  dispatch();
}

if (import.meta.main) {
  const [reports] = process.argv.slice(2);
  const run = (mode) =>
    execFileSync(
      "/opt/homebrew/bin/python3",
      ["-I", "-B", join(import.meta.dirname, "tick.py"), mode],
      { stdio: "inherit" },
    );
  tick({
    rules: () =>
      JSON.parse(
        execFileSync(
          "gh",
          ["api", "repos/dadasco/kubecmdr/rulesets/29527607"],
          { encoding: "utf8" },
        ),
      ),
    daily: () => run("daily"),
    report: () => verifyDaily(reports, new Date()),
    dispatch: () => run("queue"),
  });
}
