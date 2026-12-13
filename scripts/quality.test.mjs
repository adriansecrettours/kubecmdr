import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "yaml";

const directory = ".github/workflows/";
const workflows = readdirSync(directory)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => [name, parse(readFileSync(directory + name, "utf8"))]);
const jobs = new Map();

for (const [filename, workflow] of workflows) {
  test(workflow.name + " uses reviewed permissions and pinned actions", () => {
    assert.deepEqual(workflow.permissions, { contents: "read" });
    assert.equal(Object.hasOwn(workflow.on, "pull_request_target"), false);
    const checked = structuredClone(workflow);
    if (filename === "macos-dmg.yml") {
      assert.deepEqual(checked.on, {
        workflow_dispatch: null,
        push: { tags: ["v*"] },
      });
      const job = checked.jobs.dmg;
      assert.equal(
        job.if,
        "(github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main') || (github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v'))",
      );
      const installer = job.steps.find(
        (step) => step.name === "Build and inspect installer",
      );
      assert.match(
        installer.run,
        /^ *npm run build:dmg -- --runner "\$runner"$/m,
      );
      assert.deepEqual(installer.env, {
        KUBECMDR_DESKTOP_OAUTH_JSON:
          "${{ secrets.KUBECMDR_DESKTOP_OAUTH_JSON }}",
      });
      delete installer.env;
    }
    if (filename === "windows-exe.yml") {
      assert.deepEqual(Object.keys(checked.on).sort(), [
        "push",
        "workflow_dispatch",
      ]);
      assert.deepEqual(checked.on.push, { tags: ["v*"] });
      const job = checked.jobs.windows;
      assert.deepEqual(job.permissions, {
        contents: "read",
        "id-token": "write",
      });
      assert.equal(
        job.environment,
        "${{ github.ref_type == 'tag' && 'windows-signing' || 'windows-preview' }}",
      );
      const login = job.steps.filter((s) => s.uses?.startsWith("azure/login@"));
      assert.equal(login.length, 1);
      assert.equal(login[0].if, "github.ref_type == 'tag'");
      const signed = job.steps.find(
        (s) => s.run === "./scripts/build-signed-windows.ps1",
      );
      assert.equal(signed.if, "github.ref_type == 'tag'");
      assert.ok(job.steps.indexOf(login[0]) < job.steps.indexOf(signed));
      assert.match(
        readFileSync("scripts/build-signed-windows.ps1", "utf8"),
        /tauri build -- --runner "\$temp\/audit-runner\.cmd"/,
      );
      assert.ok(
        job.steps.some((s) =>
          s.run?.includes(
            'tauri build -- --runner "$env:RUNNER_TEMP/audit-runner.cmd"',
          ),
        ),
      );
      delete job.permissions;
    }
    assert.doesNotMatch(JSON.stringify(checked), /\bsecrets\b/i);
    for (const job of Object.values(checked.jobs)) {
      assert.equal(job.permissions, undefined);
      assert.match(job["runs-on"], /^(ubuntu-24\.04|macos-15|windows-2022)$/);
      for (const step of job.steps) {
        if (!step.uses) continue;
        assert.match(step.uses, /@[a-f0-9]{40}$/);
        if (step.uses.startsWith("actions/checkout@"))
          assert.equal(step.with["persist-credentials"], false);
      }
    }
  });
  if (Object.hasOwn(workflow.on, "pull_request")) {
    for (const [id, job] of Object.entries(workflow.jobs)) {
      jobs.set(job.name ?? id, job);
    }
    test(workflow.name + " runs on every PR", () => {
      assert.equal(workflow.on.pull_request, null);
      for (const job of Object.values(workflow.jobs)) {
        assert.equal(job.if, undefined);
        assert.equal(job.needs, undefined);
        assert.ok(!job["continue-on-error"]);
      }
    });
  } else {
    test(
      workflow.name + " includes reviewed inventory with each download",
      () => {
        for (const job of Object.values(workflow.jobs)) {
          const scan = job.steps.findIndex(
            (s) =>
              s.run?.includes("scripts/supply.mjs") &&
              s.run.includes("--desktop"),
          );
          assert.ok(scan > 0);
          const uploads = job.steps.filter((s) =>
            s.uses?.startsWith("actions/upload-artifact@"),
          );
          assert.ok(uploads.length);
          for (const upload of uploads) {
            assert.ok(job.steps.indexOf(upload) > scan);
            assert.equal(upload.if, undefined);
            assert.match(upload.with.path, /target\/supply/);
          }
        }
      },
    );
  }
}

test("DMG validates case-sensitive refs before checkout", () => {
  const [guard, checkout] = workflows.find(
    ([name]) => name === "macos-dmg.yml",
  )[1].jobs.dmg.steps;
  assert.equal(guard.shell, "bash");
  assert.equal(guard.if, undefined);
  assert.equal(guard["continue-on-error"], undefined);
  assert.match(checkout.uses, /^actions\/checkout@/);
  for (const [event, ref, expected] of [
    ["workflow_dispatch", "refs/heads/main", 0],
    ["workflow_dispatch", "refs/heads/Main", 1],
    ["workflow_dispatch", "refs/tags/v0.2.0", 1],
    ["push", "refs/heads/main", 1],
    ["push", "refs/tags/v0.2.0", 0],
    ["push", "refs/tags/V0.2.0", 1],
  ]) {
    const result = spawnSync("bash", ["-ec", guard.run], {
      env: { GITHUB_EVENT_NAME: event, GITHUB_REF: ref },
    });
    assert.equal(result.status, expected, event + " " + ref);
  }
});

test("all required checks run", () => {
  const required = [
    "docs-release",
    "frontend",
    "rust-desktop",
    "windows-tests",
    "windows-desktop",
    "hosted-image",
    "dependencies",
  ];
  assert.deepEqual(
    required.filter((name) => !jobs.has(name)),
    [],
  );
  assert.equal(jobs.get("rust-desktop")["runs-on"], "macos-15");
  assert.equal(jobs.get("windows-desktop")["runs-on"], "windows-2022");
});

test("builds web assets before consumers in clean runners", () => {
  for (const [, workflow] of workflows) {
    for (const job of Object.values(workflow.jobs)) {
      let built = false;
      for (const step of job.steps) {
        for (const command of step.run?.split("\n") ?? []) {
          if (command.includes("npm run build:web")) built = true;
          if (
            /npm test|npm run typecheck|scripts\/check-image\.mjs --stream-only|cargo test --workspace/.test(
              command,
            )
          )
            assert.ok(
              built,
              workflow.name + " needs web assets for " + command,
            );
        }
      }
    }
  }
});

test("Docker context includes nested Rust source for web and hosted builds", () => {
  // The legacy Docker builder prunes ignored directories without a literal allowlist prefix.
  const included = readFileSync(".dockerignore", "utf8")
    .split("\n")
    .filter((line) => line.startsWith("!"))
    .map((line) => line.slice(1));
  const sources = readdirSync("crates", { recursive: true })
    .map((path) => "crates/" + path.replaceAll("\\", "/"))
    .filter((path) => /^crates\/[^/]+\/src\/.*\.rs$/.test(path));
  assert.deepEqual(
    sources.filter((path) => !included.includes(posix.dirname(path) + "/*.rs")),
    [],
  );
});

test("only the base or scheduled commit supplies the trusted scanner", () => {
  const { steps, env } = jobs.get("dependencies");
  const checkouts = steps.filter((s) =>
    s.uses?.startsWith("actions/checkout@"),
  );
  assert.deepEqual(
    checkouts.map((s) => s.with.path),
    ["candidate", "trusted"],
  );
  assert.equal(
    env.TRUSTED_SHA,
    "${{ github.event_name == 'schedule' && github.sha || github.event.pull_request.base.sha }}",
  );
  const [, base, guard] = steps;
  assert.equal(base.with.ref, "${{ env.TRUSTED_SHA }}");
  assert.equal(guard["working-directory"], "trusted");
  assert.equal(guard.if, undefined);
  assert.equal(guard["continue-on-error"], undefined);
  const head = spawnSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).stdout.trim();
  assert.match(head, /^[a-f0-9]{40}$/);
  for (const [sha, ok] of [
    [head, true],
    ["", false],
    ["0".repeat(40), false],
  ]) {
    const result = spawnSync("bash", ["-ec", guard.run], {
      env: { ...process.env, TRUSTED_SHA: sha },
    });
    assert.equal(result.status === 0, ok);
  }
  for (const file of [
    "scripts/supply.mjs",
    "scripts/check-image.mjs",
    "policy/dependencies.json",
  ])
    assert.ok(guard.run.includes("test -s " + file));
  const scan = steps.find(
    (step) => step.name === "Apply base policy and scanner",
  );
  assert.equal(scan["working-directory"], "candidate");
  assert.equal(
    scan.run,
    'node ../trusted/scripts/supply.mjs --policy ../trusted/policy/dependencies.json --out "$RUNNER_TEMP/supply" --hosted kubecmdr:test --evidence "$RUNNER_TEMP/compiler"',
  );
});

test("only the isolated dependency job authorizes the hosted inventory", () => {
  const steps = jobs.get("dependencies").steps;
  const build = steps.findIndex((s) =>
    s.run?.includes("docker build -t kubecmdr:test ."),
  );
  const scan = steps.findIndex((s) =>
    s.run?.includes("--hosted kubecmdr:test"),
  );
  assert.ok(build >= 0 && scan > build);
  assert.equal(steps[build]["working-directory"], "candidate");
  assert.equal(steps[scan].name, "Apply base policy and scanner");
  assert.ok(
    steps
      .slice(scan + 1)
      .some(
        (s) =>
          s.if === "always()" && s.with?.path === "${{ runner.temp }}/supply",
      ),
  );
  assert.ok(
    !jobs.get("hosted-image").steps.some((s) => s.run?.includes("supply.mjs")),
  );
  assert.ok(
    jobs
      .get("hosted-image")
      .steps.some((s) => s.run?.includes("scripts/check-image.mjs")),
  );
});
test("docs CI checks structure and leaves historical authorization to the App", () => {
  assert.ok(
    jobs
      .get("docs-release")
      .steps.some((s) =>
        s.run?.includes(
          'node scripts/release.mjs --base "$BASE" --structure-only',
        ),
      ),
  );
});

test("PR work is cancelled per workflow and PR without cancelling releases", () => {
  for (const [, workflow] of workflows) {
    if (!Object.hasOwn(workflow.on, "pull_request")) {
      assert.equal(workflow.concurrency, undefined);
      continue;
    }
    assert.equal(
      workflow.concurrency.group,
      "${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}",
    );
    assert.equal(
      workflow.concurrency["cancel-in-progress"],
      "${{ github.event_name == 'pull_request' }}",
    );
  }
});
test("only one hosted runtime is built and its scan precedes isolated proxy checks", () => {
  const steps = jobs.get("dependencies").steps;
  const scan = steps.findIndex(
    (s) => s.name === "Apply base policy and scanner",
  );
  const proxy = steps.findIndex(
    (s) => s.run === "node scripts/check-image.mjs --image-only kubecmdr:test",
  );
  assert.ok(proxy > scan);
  assert.equal(steps[proxy]["working-directory"], "trusted");
  const quality = jobs.get("hosted-image");
  assert.ok(
    quality.steps.some(
      (s) => s.run === "node scripts/check-image.mjs --stream-only",
    ),
  );
  assert.doesNotMatch(JSON.stringify(quality), /docker build/);
});
test("cold Windows checks run in parallel and PR caches stay out of distribution jobs", () => {
  for (const id of ["windows-tests", "windows-desktop"]) {
    const job = jobs.get(id);
    assert.equal(job["runs-on"], "windows-2022");
    const cache = job.steps.find((s) => s.uses?.startsWith("actions/cache@"));
    assert.match(
      cache.with.key,
      /github.job.*runner.os.*runner.arch.*rust.*hashFiles\('Cargo.lock'/,
    );
    assert.equal(cache.with["restore-keys"], undefined);
  }
  assert.match(
    JSON.stringify(jobs.get("windows-tests")),
    /cargo test --locked/,
  );
  assert.doesNotMatch(
    JSON.stringify(jobs.get("windows-desktop")),
    /cargo test /,
  );
  assert.match(
    JSON.stringify(jobs.get("windows-desktop")),
    /--desktop target\/windows/,
  );
  for (const [name, workflow] of workflows)
    if (name !== "quality.yml")
      assert.doesNotMatch(
        JSON.stringify(workflow),
        /actions\/cache@|actions\/download-artifact@/,
      );
});
test("macOS fails before installing tools and accessing packaging credentials", () => {
  const job = workflows.find(([n]) => n === "macos-dmg.yml")[1].jobs.dmg;
  const hold = job.steps.findIndex(
    (s) => s.run === "node scripts/restrictions.mjs --check-macos",
  );
  assert.ok(
    hold > 0 && hold < job.steps.findIndex((s) => s.run?.includes("npm ci")),
  );
  assert.equal(job.steps[hold].if, undefined);
  const result = spawnSync(
    process.execPath,
    ["scripts/restrictions.mjs", "--check-macos"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /macOS distribution blocked/);
});
