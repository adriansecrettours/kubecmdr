import assert from "node:assert/strict";
import { test } from "node:test";
import { verify } from "./verify.mjs";

test("never promotes a missing live GKE result to pass", () => {
  const summary = verify(() => true);
  assert.equal(summary.automated, "pass");
  assert.equal(summary.liveGke, "blocked");
  assert.equal(summary.releaseVerified, false);
});

test("builds both asset directories before running workspace tests", () => {
  const calls = [];
  verify((command) => {
    calls.push(command);
    return true;
  });
  const workspace = calls.indexOf("cargo test --workspace --locked");
  for (const command of ["npm run build:desktop", "npm run build:web"]) {
    const index = calls.indexOf(command);
    assert.ok(index >= 0 && index < workspace);
  }
});

test("never runs dependent checks against a stale web build", () => {
  const calls = [];
  const summary = verify((command) => {
    calls.push(command);
    return command !== "npm run build:web";
  });
  assert.equal(summary.automated, "fail");
  assert.equal(summary.checks.web, "fail");
  assert.equal(summary.checks.workspace, "blocked");
  assert.equal(summary.checks.server, "blocked");
  assert.equal(summary.checks.desktop, "pass");
  assert.ok(!calls.includes("cargo test --workspace --locked"));
  assert.equal(summary.releaseVerified, false);
});

test("preserves other results when Docker is unavailable", () => {
  const summary = verify((command) => command !== "docker version");
  assert.equal(summary.automated, "blocked");
  assert.equal(summary.checks.server, "pass");
  assert.equal(summary.checks.image, "blocked");
  assert.equal(summary.releaseVerified, false);
});
