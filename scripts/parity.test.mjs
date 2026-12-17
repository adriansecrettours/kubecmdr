import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { verifyResults } from "./parity.mjs";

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
      for (const job of [
        jobs("parity")["parity-" + platform],
        jobs("versioned")[release],
      ]) {
        assert.equal(job["runs-on"], runner);
        const commands = job.steps
          .filter((s) => !s.if && !s["continue-on-error"])
          .map((s) => s.run);
        for (const command of [
          "npm ci",
          "npm run build:desktop",
          "rustup target add wasm32-unknown-unknown",
          "node scripts/ci-tool.mjs wasm-bindgen",
          "npm run build:web",
          "npm test -- --run",
          "node scripts/parity.mjs",
          "cargo test --locked -p kubecmdr-local --lib private_native_round_trip -- --ignored",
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
                  /^(cargo test|node scripts\/parity)/.test(s.run),
                ),
          );
        }
      }
    },
  );
}
