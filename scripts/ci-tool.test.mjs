import test from "node:test";
import assert from "node:assert/strict";
import { release, verifyDownload } from "./ci-tool.mjs";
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
