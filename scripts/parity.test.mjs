import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { testArgs, verifyPrivateStore, verifyResults } from "./parity.mjs";

test("each native host scenario must explicitly pass", () => {
  const lines = [
    "test oidc_hosts_desktop ... ok",
    "test oidc_hosts_two_tabs ... ok",
    "test oidc_hosts_revocation_closes_live_and_verifying_shells ... ok",
    "test oidc_hosts_profiles_do_not_share_private_rotations ... ok",
  ];
  verifyResults(lines.join("\r\n"));
  assert.throws(() =>
    verifyResults("running 0 tests\ntest result: ok. 0 passed"),
  );
  for (const line of lines) {
    for (const replacement of [
      "",
      line.replace("ok", "ignored"),
      line + "ay",
    ]) {
      assert.throws(() =>
        verifyResults(lines.join("\n").replace(line, replacement)),
      );
    }
  }
});

const jobs = (name) =>
  parse(readFileSync(".github/workflows/" + name + ".yml", "utf8")).jobs;
for (const [platform, runner, release] of [
  ["macos", "macos-15", "workspace"],
  ["windows", "windows-2022", "windows-tests"],
]) {
  test(
    platform + " runs the shared suites on maintainer PRs and releases",
    () => {
      for (const [job, mode] of [
        [jobs("parity")["parity-" + platform], ""],
        [
          jobs("versioned")[release],
          platform === "macos" ? " --workspace" : " --windows",
        ],
      ]) {
        assert.equal(job["runs-on"], runner);
        const commands = job.steps
          .filter((s) => !s.if && !s["continue-on-error"])
          .flatMap((s) => s.run?.trim().split("\n") ?? []);
        const native = job.steps.find((s) => s.env?.RUSTC_WRAPPER);
        assert.equal(native.shell, "bash");
        assert.deepEqual(native.run.trim().split("\n").slice(0, 4), [
          "set -e",
          "sccache --start-server",
          "node scripts/parity.mjs" + mode,
          "node scripts/parity.mjs" + mode + " --private-store",
        ]);
        assert.ok(native.run.trim().endsWith("sccache --stop-server"));
        for (const command of [
          "npm ci",
          "npm run build:desktop",
          "rustup target add wasm32-unknown-unknown",
          "node scripts/ci-tool.mjs wasm-bindgen",
          "npm run build:web",
          "npm test -- --run",
          "node scripts/ci-tool.mjs sccache",
          "node scripts/parity.mjs" + mode,
          "node scripts/parity.mjs" + mode + " --private-store",
          "sccache --stop-server",
        ]) {
          const pos = commands.indexOf(command);
          assert.ok(pos >= 0, command);
          commands.splice(0, pos + 1);
        }
        if (platform === "windows") {
          const secure = job.steps.findIndex(
            (s) =>
              s.run === "./scripts/private-temp.ps1" &&
              !s.if &&
              !s["continue-on-error"],
          );
          assert.ok(
            secure >= 0 &&
              secure <
                job.steps.findIndex((s) =>
                  /^(cargo test|node scripts\/parity)/m.test(s.run),
                ),
          );
        }
      }
    },
  );
}

test("release suites retain workspace coverage and the Windows package union", () => {
  const workspace = testArgs("--workspace");
  assert.deepEqual(workspace.slice(0, 4), [
    "test",
    "--locked",
    "--no-fail-fast",
    "--workspace",
  ]);
  assert.ok(!workspace.includes("--lib") && !workspace.includes("--tests"));
  const windows = testArgs("--windows");
  assert.deepEqual(
    windows.filter((x) => x.startsWith("kubecmdr-")).sort(),
    ["cluster", "core", "desktop", "engine", "google", "local", "server"].map(
      (x) => "kubecmdr-" + x,
    ),
  );
  assert.ok(!windows.includes("--lib") && !windows.includes("--tests"));
  assert.throws(() => testArgs("--unknown"));
});

test("private store test keeps the same package graph and runs ignored tests", () => {
  for (const mode of [undefined, "--windows", "--workspace"]) {
    const args = testArgs(mode, true);
    const base = testArgs(mode);
    assert.deepEqual(
      args.slice(0, args.indexOf("--lib")),
      base.slice(0, base.indexOf(mode ? "--" : "--lib")),
    );
    assert.deepEqual(args.slice(-8), [
      "--lib",
      "private_native_round_trip",
      "--",
      "--ignored",
      "--format",
      "pretty",
      "--color",
      "never",
    ]);
  }
});

test("a missing or ignored private store test blocks parity", () => {
  const line = "test oidc::private::private_native_round_trip ... ok";
  verifyPrivateStore(line + "\r\n");
  for (const bad of [
    "running 0 tests",
    line.replace("ok", "ignored"),
    line.replace("oidc", "other"),
    line + "ay",
  ])
    assert.throws(() => verifyPrivateStore(bad));
});
