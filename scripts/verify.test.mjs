import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verify } from "./verify.mjs";

test("refuses to skip verification on Node without import.meta.main", () => {
  const script = readFileSync(new URL("./verify.mjs", import.meta.url), "utf8");
  const result = spawnSync(process.execPath, ["--input-type=module"], {
    input: "delete import.meta.main;\n" + script,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Node 24\.2 or newer/);
});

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

test("script, documentation and release failures block verification", () => {
  for (const [name, failed] of Object.entries({
    node: "npm run test:scripts",
    docs: "node scripts/docs.mjs",
    release: "node scripts/release.mjs --base origin/main",
    formatScripts: "npm run format:check",
  })) {
    const summary = verify((command) => command !== failed);
    assert.equal(summary.checks[name], "fail");
    assert.equal(summary.automated, "fail");
  }
});

test("Vitest and TypeScript cannot run without a fresh WASM build", () => {
  const summary = verify((command) => command !== "npm run build:web");
  assert.equal(summary.checks.vitest, "blocked");
  assert.equal(summary.checks.typescript, "blocked");
});
