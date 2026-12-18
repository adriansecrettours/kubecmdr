import test from "node:test";
import assert from "node:assert/strict";
import { extraction, release, verifyDownload } from "./ci-tool.mjs";
test("only pinned CLI archives on CI platforms are accepted", () => {
  for (const platform of [
    "linux-arm64",
    "linux-x64",
    "darwin-arm64",
    "win32-x64",
  ]) {
    const pin = release("wasm-bindgen", platform);
    assert.match(pin.url, /\/0\.2\.130\/wasm-bindgen-0\.2\.130-/);
    assert.match(pin.digest, /^[0-9a-f]{64}$/);
    assert.throws(
      () => verifyDownload(Buffer.from("changed"), pin.digest),
      /checksum/,
    );
  }
  assert.equal(
    release("cargo-auditable", "win32-x64").member,
    "cargo-auditable.exe",
  );
  assert.throws(() => release("cargo-auditable", "linux-x64"));
  assert.throws(() => release("unknown", "linux-x64"));
});

test("Windows extraction uses the ZIP-capable system tar without a drive in the archive operand", () => {
  const dir = String.raw`C:\Users\Runner Name\Temp\ci-tool`;
  for (const tool of ["cargo-auditable", "wasm-bindgen"]) {
    const { member } = release(tool, "win32-x64");
    assert.deepEqual(extraction(dir, member, "win32", "C:\\Windows"), {
      command: "C:\\Windows\\System32\\tar.exe",
      args: ["-xOf", "archive", member],
      cwd: dir,
    });
  }
  assert.deepEqual(extraction("/tmp/tool", "example", "linux"), {
    command: "tar",
    args: ["-xOf", "archive", "example"],
    cwd: "/tmp/tool",
  });
});

test("native Rust compiler caches use pinned archives", () => {
  for (const platform of ["darwin-arm64", "win32-x64"]) {
    const pin = release("sccache", platform);
    assert.match(pin.digest, /^[0-9a-f]{64}$/);
    assert.match(pin.member, /^sccache-v0\.21\.0-.*\/sccache(\.exe)?$/);
    assert.ok(pin.url.endsWith(pin.member.split("/")[0] + ".tar.gz"));
  }
  assert.throws(() => release("sccache", "linux-x64"));
});
