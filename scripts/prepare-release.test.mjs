import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join, resolve, dirname } from "node:path";
import { tmpdir } from "node:os";

const files = [
  "package.json",
  "package-lock.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
  "Cargo.lock",
];
const old = JSON.parse(readFileSync("package.json", "utf8")).version;
const sha = "a".repeat(40);
const notes =
  "# Releases\n\n## Unreleased\n\n- Added volume browsing.\n\n## [0.1.0] - 2026-01-01\n\n- First build.\n";
function prepare(t, version, options = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "version-pr-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const path of files) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), readFileSync(path));
  }
  writeFileSync(join(cwd, "CHANGELOG.md"), options.notes ?? notes);
  return spawnSync(process.execPath, [resolve("scripts/prepare-release.mjs")], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_REPOSITORY: "example/repo",
      GITHUB_SHA: sha,
      GITHUB_REF: "refs/heads/main",
      GITHUB_RUN_ID: "1357",
      GITHUB_RUN_ATTEMPT: "1",
      VERSION: version,
      ...options.env,
    },
  });
}
function proposal(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).variables.input;
}
test("a retry uses a new branch at the dispatch SHA, with all six version fields and dated notes", (t) => {
  const first = proposal(prepare(t, "v99.8.7"));
  assert.equal(first.branch.branchName, "release/version-1357-1");
  assert.equal(first.expectedHeadOid, sha);
  assert.equal(first.branch.repositoryNameWithOwner, "example/repo");
  const second = proposal(
    prepare(t, "99.8.7", { env: { GITHUB_RUN_ATTEMPT: "2" } }),
  );
  assert.equal(second.branch.branchName, "release/version-1357-2");
  const changes = Object.fromEntries(
    first.fileChanges.additions.map(({ path, contents }) => [
      path,
      Buffer.from(contents, "base64").toString(),
    ]),
  );
  assert.deepEqual(
    Object.keys(changes).sort(),
    [...files, "CHANGELOG.md"].sort(),
  );
  for (const path of files) {
    assert.equal(
      changes[path].split("99.8.7").length - 1,
      path === "package-lock.json" ? 2 : 1,
    );
    assert.equal(
      changes[path].replaceAll("99.8.7", old),
      readFileSync(path, "utf8"),
    );
  }
  assert.equal(
    changes["CHANGELOG.md"].replace(
      /\n\n## \[99\.8\.7\] - \d{4}-\d{2}-\d{2}/,
      "",
    ),
    notes,
  );
});
test("an existing undated build can get a notes-only PR", (t) => {
  const input = proposal(prepare(t, old));
  assert.deepEqual(
    input.fileChanges.additions.map((f) => f.path),
    ["CHANGELOG.md"],
  );
});
test("invalid inputs fail before emitting any write payload", (t) => {
  for (const [version, options] of [
    ["0.0.1"],
    ["99.8.7\nmain"],
    ["99.8.7", { env: { GITHUB_REF: "refs/heads/Main" } }],
    ["99.8.7", { env: { GITHUB_RUN_ID: "" } }],
    ["99.8.7", { notes: notes.replace("- Added volume browsing.", "") }],
    [old, { notes: notes.replace("0.1.0", old) }],
  ]) {
    const result = prepare(t, version, options);
    assert.notEqual(result.status, 0, version);
    assert.equal(result.stdout, "");
  }
});
