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
  assert.deepEqual(workflow.on, { workflow_call: null });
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
    const summary = join(root, "summary");
    writeFileSync(summary, "");
    writeFileSync(output, "");
    const result = spawnSync("bash", ["-ec", detector.run], {
      cwd: trusted,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_OUTPUT: output,
        TRUSTED_SHA: sha,
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_SERVER_URL: "https://github.com",
        PR_NUMBER: "42",
      },
    });
    assert.equal(result.status === 0, expected !== null, result.stderr);
    assert.equal(
      readFileSync(output, "utf8").includes("unchanged=true"),
      expected === true,
    );
    const report = readFileSync(summary, "utf8");
    if (expected !== null) {
      assert.match(
        report,
        expected ? /Skip hosted build and scan/ : /Run hosted build and scan/,
      );
      assert.ok(report.includes(sha));
      assert.ok(report.includes("https://github.com/owner/repo/pull/42/files"));
      assert.ok(result.stdout.includes(report.trim()));
    }
    return report;
  }
  function change(path, contents = blob) {
    git("update-index", "--add", "--cacheinfo", "100644", contents, path);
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
  const docs = check(git("write-tree"), true);
  assert.match(docs, /0 of 6/);
  assert.match(docs, /README-new\.md/);
  assert.match(docs, /src\/App\.tsx/);
  git("read-tree", "HEAD");
  const fixture = join(root, "input");
  // Keep the version change visible in the bounded diff as dependencies grow.
  const manifest = JSON.parse(git("show", "HEAD:package.json"));
  manifest.dependencies.react = "^18.2.0";
  manifest.dependencies.private = "https://fake-token@example.invalid";
  writeFileSync(fixture, JSON.stringify(manifest, null, 2) + "\n");
  change("package.json", git("hash-object", "-w", fixture));
  change(".npmrc", git("hash-object", "-w", fixture));
  change("docs/line\n::warning::unsafe|<a>.md");
  const mixed = check(git("write-tree"), false);
  assert.match(mixed, /2 of 3/);
  assert.match(mixed, /package\.json.*\+\d+.*-\d+/);
  assert.match(mixed, /\*\*npm\*\*.*\.npmrc/);
  assert.match(mixed, /\- "react": "\^18\.2\.0"/);
  assert.match(mixed, /\+ "react": "/);
  assert.doesNotMatch(mixed, /fake-token|::warning::|<a>/);
  assert.match(mixed, /#diff-[a-f0-9]{64}/);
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
    const report = check(git("write-tree"), false);
    assert.ok(report.includes(path.replaceAll(" ", "%20")), path);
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
  const renamed = check(git("write-tree"), false);
  assert.match(renamed, /Rust build.*Cargo\.lock/);
  assert.match(renamed, /No.*unrelated\.txt/);
  check("0".repeat(40), null);
});
