import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const workflow = parse(
  readFileSync(".github/workflows/dependencies.yml", "utf8"),
);
const { steps } = workflow.jobs.dependencies;
const detector = steps.find((s) => s.id === "inputs");
const full = "steps.inputs.outputs.unchanged != 'true'";

test("the dependency job skips expensive steps only on a proven unchanged PR", () => {
  assert.equal(steps[0].with["fetch-depth"], 2);
  assert.equal(detector.if, "github.event_name == 'pull_request'");
  assert.equal(detector["working-directory"], "trusted");
  assert.ok(workflow.on.schedule.length);
  for (const step of steps.slice(steps.indexOf(detector) + 1)) {
    const upload = step.uses?.startsWith("actions/upload-artifact@");
    assert.equal(
      step.if,
      upload ? "always() && " + full : full,
      step.name ?? step.run,
    );
  }
});

test("compare the whole proposed tree, including deletions, renames and nested manifests", (t) => {
  const root = mkdtempSync(join(tmpdir(), "dependency-inputs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const candidate = join(root, "candidate");
  const trusted = join(root, "trusted");
  mkdirSync(join(trusted, "policy"), { recursive: true });
  writeFileSync(
    join(trusted, "policy/dependencies.json"),
    JSON.stringify({ vendored: [{ path: "assets/external source.js" }] }),
  );
  // Build base trees in a throwaway clone. The checkout and its HEAD never change.
  execFileSync("git", [
    "clone",
    "--quiet",
    "--shared",
    "--no-checkout",
    ".",
    candidate,
  ]);
  const git = (...args) =>
    execFileSync("git", args, { cwd: candidate, encoding: "utf8" }).trim();
  const blob = git("rev-parse", "HEAD:README.md");
  function check(sha, expected) {
    const output = join(root, "outputs");
    writeFileSync(output, "");
    const result = spawnSync("bash", ["-ec", detector.run], {
      cwd: trusted,
      encoding: "utf8",
      env: { ...process.env, GITHUB_OUTPUT: output, TRUSTED_SHA: sha },
    });
    assert.equal(result.status === 0, expected !== null, result.stderr);
    assert.equal(
      readFileSync(output, "utf8").includes("unchanged=true"),
      expected === true,
    );
  }
  function change(path) {
    git("update-index", "--add", "--cacheinfo", "100644", blob, path);
  }
  git("read-tree", "HEAD");
  for (const path of [
    "README-new.md",
    "src/app.css",
    "src/App.tsx",
    "crates/core/src/lib.rs",
    "scripts/quality.test.mjs",
    "docs/package.json.md",
  ])
    change(path);
  check(git("write-tree"), true);
  for (const path of [
    "Cargo.lock",
    "Cargo.toml",
    "package-lock.json",
    "package.json",
    "src-tauri/Cargo.toml",
    "crates/new/Cargo.toml",
    "nested/package.json",
    "Dockerfile",
    ".dockerignore",
    ".cargo/config.toml",
    "policy/notices/new.txt",
    "assets/external source.js",
    "scripts/supply.mjs",
    ".github/workflows/dependencies.yml",
  ]) {
    git("read-tree", "HEAD");
    change(path);
    check(git("write-tree"), false);
  }
  git("read-tree", "HEAD");
  git("update-index", "--force-remove", "Cargo.lock");
  git(
    "update-index",
    "--add",
    "--cacheinfo",
    "100644",
    git("rev-parse", "HEAD:Cargo.lock"),
    "unrelated.txt",
  );
  check(git("write-tree"), false);
  check("0".repeat(40), null);
});
