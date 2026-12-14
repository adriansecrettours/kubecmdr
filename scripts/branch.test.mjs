import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { branchErrors } from "./branch.mjs";

const valid = {
  base: "main",
  name: "docs/topic",
  repoId: 7,
  merged: [],
  current: true,
};
test("same fork reused", () =>
  assert.ok(
    branchErrors({ ...valid, merged: [[valid.repoId, valid.name]] }).length,
  ));
test("distinct fork", () =>
  assert.deepEqual(branchErrors({ ...valid, merged: [[99, valid.name]] }), []));
test("rejects a stale head, wrong base and unsafe names", () => {
  for (const change of [
    { current: false },
    { base: "dev" },
    ...[
      "main",
      "--help",
      "@{-1}",
      "HEAD",
      "bad..name",
      "refs/heads/foo",
      "x/.y",
      "name.lock",
      "x\ny",
    ].map((name) => ({ name })),
  ])
    assert.ok(branchErrors({ ...valid, ...change }).length);
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "branch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
    ),
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const run = (cwd, command, ...args) =>
    execFileSync(command, args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const git = (...args) => run(join(root, "work"), "git", ...args);
  run(root, "git", "init", "--bare", "-b", "main", "remote");
  run(root, "git", "clone", "remote", "work");
  run(
    root,
    "ssh-keygen",
    "-q",
    "-t",
    "ed25519",
    "-N",
    "",
    "-f",
    join(root, "key"),
  );
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.org");
  git("config", "gpg.format", "ssh");
  git("config", "user.signingkey", join(root, "key"));
  git("commit", "-S", "--allow-empty", "-m", "base");
  git("push", "origin", "main");
  const start = (name) =>
    run(
      join(root, "work"),
      process.execPath,
      join(import.meta.dirname, "branch.mjs"),
      name,
    );
  return { root, git, start };
}

test("rejects local and remote reuse and a dirty checkout without switching", (t) => {
  const { root, git, start } = fixture(t);
  git("branch", "local");
  git("push", "origin", "HEAD:refs/heads/remote-topic");
  assert.throws(() => start("local"), /local branch/i);
  assert.throws(() => start("remote-topic"), /remote branch/i);
  assert.throws(() => start("@{-1}"), /invalid/i);
  writeFileSync(join(root, "work", "untracked"), "keep");
  assert.throws(() => start("new"), /clean/i);
  assert.equal(git("branch", "--show-current"), "main");
});

test("starts at fresh main without tracking, permits signed topic and blocks push to main", (t) => {
  const { root, git, start } = fixture(t);
  git("switch", "-c", "advance");
  git("commit", "-S", "--allow-empty", "-m", "advance");
  const tip = git("rev-parse", "HEAD");
  git("push", join(root, "remote"), "HEAD:refs/heads/main");
  git("switch", "main");
  // Some Git versions refresh origin/main even when pushing by URL.
  const old = git("rev-parse", "main");
  assert.notEqual(old, tip);
  git("update-ref", "refs/remotes/origin/main", old);
  assert.equal(git("rev-parse", "origin/main"), old);
  start(valid.name);
  assert.equal(git("branch", "--show-current"), valid.name);
  assert.equal(git("rev-parse", "origin/main"), tip);
  assert.equal(git("rev-parse", "HEAD"), tip);
  assert.equal(
    git("for-each-ref", "--format=%(upstream)", "refs/heads/docs/topic"),
    "",
  );
  git("config", "core.hooksPath", join(import.meta.dirname, "../.githooks"));
  git("commit", "-S", "--allow-empty", "-m", "topic");
  git("push", "origin", valid.name);
  assert.throws(() => git("push", "origin", "HEAD:main"), /Push blocked/);
  assert.equal(
    git("ls-remote", "origin", "refs/heads/main").split("\t")[0],
    tip,
  );
});

test("checks remote reuse in the configured fork independently of origin", (t) => {
  const { root, git, start } = fixture(t);
  git("init", "--bare", join(root, "fork"));
  git("remote", "add", "fork", join(root, "fork"));
  git("push", "fork", "HEAD:refs/heads/taken");
  git("push", "origin", "HEAD:refs/heads/available");
  assert.throws(() => start("taken"), /remote branch/i);
  start("available");
  assert.equal(git("branch", "--show-current"), "available");
});

test("incomplete or malformed history blocks the decision", () => {
  for (const merged of [
    undefined,
    [null],
    [[]],
    [["7", valid.name]],
    [[7, null]],
  ])
    assert.ok(branchErrors({ ...valid, merged }).length);
});

test("keeps ignored files and current branch when fetched main tracks the same path", (t) => {
  const { root, git, start } = fixture(t);
  const file = join(root, "work", "local.txt");
  git("switch", "-c", "advance");
  writeFileSync(file, "upstream");
  git("add", "--", "local.txt");
  git("commit", "-S", "-m", "track local.txt");
  git("push", join(root, "remote"), "HEAD:refs/heads/main");
  git("switch", "main");
  writeFileSync(join(root, "work", ".git", "info", "exclude"), "local.txt\n");
  writeFileSync(file, "keep me");
  assert.equal(git("status", "--porcelain"), "");
  assert.throws(() => start(valid.name), /local\.txt/);
  assert.equal(readFileSync(file, "utf8"), "keep me");
  assert.equal(git("branch", "--show-current"), "main");
  assert.equal(git("branch", "--list", valid.name), "");
});
