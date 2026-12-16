import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tick, verifyDaily, verifyRules } from "../.github/laptop-ci.mjs";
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

test("each wake requests daily coverage before scanning the PR queue", () => {
  const order = [];
  const hooks = {
    rules,
    daily: () => order.push("daily"),
    report: () => order.push("report"),
    dispatch: () => order.push("queue"),
  };
  tick(hooks);
  assert.deepEqual(order, ["daily", "report", "queue"]);
  for (const key of ["daily", "report"]) {
    order.length = 0;
    assert.throws(() =>
      tick({
        ...hooks,
        [key]: () => {
          throw Error("missing");
        },
      }),
    );
    assert.ok(!order.includes("queue"));
  }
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
