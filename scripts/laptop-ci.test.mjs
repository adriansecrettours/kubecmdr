import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyDaily, verifyRules } from "../.github/laptop-ci.mjs";
import { desiredRules } from "../governance/rules.mjs";

const rules = () => desiredRules(6214250, 62).main;
test("skipped hosted jobs and foreign issuers cannot replace any laptop requirement", () => {
  verifyRules(rules());
  for (const name of ["docs-release", "unit-tests", "dependencies"]) {
    const live = rules();
    const rows = live.rules.find((r) => r.type === "required_status_checks")
      .parameters.required_status_checks;
    const job = rows.find((r) => r.context === "laptop/" + name);
    job.integration_id = 15368;
    assert.throws(() => verifyRules(live));
    job.context = "external-build";
    assert.throws(() => verifyRules(live));
  }
  const bypass = rules();
  bypass.bypass_actors.push({ actor_type: "OrganizationAdmin" });
  assert.throws(() => verifyRules(bypass));
});

test("the preflight runs alone without private controller files and fails closed", (t) => {
  const root = mkdtempSync(join(tmpdir(), "coverage-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  copyFileSync(
    new URL("../.github/laptop-ci.mjs", import.meta.url),
    join(root, "check.mjs"),
  );
  writeFileSync(
    join(root, "github.mjs"),
    `
    import child from "node:child_process";
    import {syncBuiltinESMExports} from "node:module";
    import assert from "node:assert/strict";
    child.execFileSync=(cmd,args)=>{
      assert.equal(cmd,"gh");
      assert.deepEqual(args,["api","repos/dadasco/kubecmdr/rulesets/29527607"]);
      return process.env.RULES;
    };
    syncBuiltinESMExports();
  `,
  );
  const run = (policy = rules()) =>
    spawnSync(
      process.execPath,
      ["--import", "./github.mjs", "check.mjs", root],
      {
        cwd: root,
        env: { ...process.env, RULES: JSON.stringify(policy) },
        encoding: "utf8",
      },
    );
  assert.equal(run().status, 1);
  const day = join(
    root,
    new Date().toISOString().slice(0, 10).replaceAll("-", ""),
  );
  const sha = "b".repeat(40);
  const dir = join(day, "main-" + sha, "supply-complete");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "report.json"),
    JSON.stringify({
      errors: [],
      verifiedTargets: ["aarch64-unknown-linux-musl", "wasm32-unknown-unknown"],
    }),
  );
  writeFileSync(join(day, "passed"), sha);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), sha);
  assert.equal(run({ ...rules(), enforcement: "disabled" }).status, 1);
});

test("a dated success marker needs a matching full report from this UTC day", (t) => {
  const root = mkdtempSync(join(tmpdir(), "local-coverage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const now = new Date("2026-12-16T19:00:00Z");
  const day = join(root, "20261216");
  const sha = "a".repeat(40);
  const dir = join(day, "main-" + sha, "supply-test");
  mkdirSync(dir, { recursive: true });
  const marker = join(day, "passed");
  writeFileSync(marker, sha);
  utimesSync(marker, now, now);
  const check = () => verifyDaily(root, now);
  assert.throws(check);
  const file = join(dir, "report.json");
  const full = ["aarch64-unknown-linux-musl", "wasm32-unknown-unknown"];
  for (const [targets, errors] of [
    [[], []],
    [full, ["blocker"]],
    [full, []],
  ]) {
    writeFileSync(file, JSON.stringify({ verifiedTargets: targets, errors }));
    utimesSync(file, now, now);
    if (!targets.length || errors.length) assert.throws(check);
    else assert.equal(check(), sha);
  }
  utimesSync(file, 0, 0);
  assert.throws(check);
  assert.throws(() => verifyDaily(root, new Date("2026-12-17T00:01:00Z")));
});
