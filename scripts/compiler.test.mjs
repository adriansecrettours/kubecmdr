import test from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { verifyCompiler, verifyEmbeddedWasm } from "./compiler.mjs";
import { scopes, targets } from "./restrictions.mjs";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const lock = hash(readFileSync("Cargo.lock"));
const lib = (name) => ({ name, kind: "lib", features: [], version: "1.0.0" });
function fixture(target, sha256 = hash("binary")) {
  const name = targets.get(target);
  const kind = name.split("-")[1];
  const features = kind === "desktop" ? ["custom-protocol"] : [];
  const required = {
    desktop: ["tauri", "kubecmdr-core"],
    server: ["kubecmdr-core", "kubecmdr-engine"],
    wasm: ["wasm-bindgen", "kubecmdr-model"],
  };
  return {
    kind,
    target,
    sha256,
    lockSHA256: lock,
    features,
    units: [
      {
        name,
        kind: kind === "wasm" ? "cdylib" : "bin",
        features,
        version: "0.1.0",
      },
      ...required[kind].map(lib),
    ],
  };
}
test("every supported compiler trace excludes all restricted units, including build scripts", () => {
  for (const target of targets.keys()) {
    const e = fixture(target);
    const check = (patch) =>
      verifyCompiler({ ...e, ...patch }, e.kind, e.sha256);
    check({});
    for (const key of [
      "lockSHA256",
      "target",
      "units",
      "kind",
      "sha256",
      "features",
    ])
      assert.throws(() => check({ [key]: undefined }));
    for (const units of [
      [],
      e.units.slice(1),
      e.units.slice(0, -1),
      e.units.concat(e.units[0]),
    ])
      assert.throws(() => check({ units }));
    assert.throws(() => check({ features: ["unexpected"] }));
    assert.throws(() => check({ lockSHA256: "0".repeat(64) }));
    assert.throws(() => check({ target: "x86_64-unknown-linux-gnu" }));
    for (const id of scopes.keys()) {
      const name = id.split("/")[1].split("@")[0];
      for (const kind of ["lib", "custom-build", "proc-macro"]) {
        assert.throws(
          () => check({ units: e.units.concat({ ...lib(name), kind }) }),
          /restricted unit/,
        );
      }
    }
  }
});
test("server and WASM build traces must identify the same embedded bytes", () => {
  const module = Buffer.from("0061736d01000000000100", "hex");
  const bytes = Buffer.concat([Buffer.from("server"), module]);
  const server = fixture("aarch64-unknown-linux-musl", hash(bytes));
  const wasm = fixture("wasm32-unknown-unknown", hash(module));
  server.wasm = { offset: 6, size: module.length, sha256: wasm.sha256 };
  verifyEmbeddedWasm(bytes, server, wasm);
  for (const patch of [
    { offset: -1 },
    { offset: 4 },
    { size: 0 },
    { size: module.length + 1 },
    { sha256: server.sha256 },
  ]) {
    assert.throws(() =>
      verifyEmbeddedWasm(
        bytes,
        { ...server, wasm: { ...server.wasm, ...patch } },
        wasm,
      ),
    );
  }
  assert.throws(() =>
    verifyEmbeddedWasm(bytes, server, { ...wasm, sha256: server.sha256 }),
  );
  assert.throws(() =>
    verifyEmbeddedWasm(Buffer.concat([bytes, module]), server, wasm),
  );
});
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "compiler evidence "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("Windows finish compares packaged code and binds final signed bytes", (t) => {
  const dir = temp(t);
  mkdirSync(join(dir, "compiler"));
  const app = Buffer.alloc(1024);
  const pe = 0x80;
  app.writeUInt32LE(pe, 60);
  app.writeUInt32LE(0x4550, pe);
  app.writeUInt16LE(0x8664, pe + 4);
  app.writeUInt16LE(1, pe + 6);
  app.writeUInt16LE(240, pe + 20);
  const section = pe + 24 + 240;
  app.write(".text", section);
  app.writeUInt32LE(64, section + 16);
  app.writeUInt32LE(512, section + 20);
  const exe = join(dir, "kubecmdr.exe");
  writeFileSync(exe, app);
  const build = fixture("x86_64-pc-windows-msvc");
  build.code = hash(app.subarray(512, 576));
  writeFileSync(
    join(dir, "compiler/desktop-build.json"),
    JSON.stringify(build),
  );
  const run = () =>
    execFileSync(process.execPath, ["scripts/compiler.mjs", "finish", exe], {
      env: { ...process.env, CARGO_TARGET_DIR: dir },
      stdio: "pipe",
    });
  run();
  const result = JSON.parse(readFileSync(join(dir, "compiler/desktop.json")));
  verifyCompiler(result, "desktop", hash(app));
  app[530] = 1;
  writeFileSync(exe, app);
  assert.throws(run, /packaged program differs/);
});
test("Alpine Cargo messages identify the actual release server and WASM asset", (t) => {
  const dir = temp(t);
  const release = join(dir, "target/release");
  const assets = join(dir, "dist/web/assets");
  mkdirSync(release, { recursive: true });
  mkdirSync(assets, { recursive: true });
  const module = Buffer.from("0061736d01000000000100", "hex");
  const bytes = Buffer.concat([Buffer.from("server"), module]);
  const executable = join(release, "kubecmdr-server");
  writeFileSync(executable, bytes);
  writeFileSync(join(assets, "module.wasm"), module);
  const wasm = fixture("wasm32-unknown-unknown", hash(module));
  writeFileSync(join(dir, "target/wasm-evidence.json"), JSON.stringify(wasm));
  writeFileSync(join(dir, "Cargo.lock"), readFileSync("Cargo.lock"));
  const server = fixture("x86_64-unknown-linux-musl", hash(bytes));
  writeFileSync(join(dir, "server-host.txt"), "host: " + server.target + "\n");
  const messages = server.units.map((u) => ({
    reason: "compiler-artifact",
    target: { name: u.name, kind: [u.kind] },
    profile: { opt_level: "3", test: false },
    package_id: "path+file:///app/crates/server#" + u.name + "@" + u.version,
    features: u.features,
    executable,
    filenames: [executable],
  }));
  const log = join(dir, "server.jsonl");
  const run = () =>
    execFileSync(
      process.execPath,
      [resolve("scripts/compiler.mjs"), "server"],
      { cwd: dir, stdio: "pipe" },
    );
  writeFileSync(log, messages.map((m) => JSON.stringify(m)).join("\n"));
  assert.throws(run, /incomplete build/);
  messages.push({ reason: "build-finished", success: true });
  writeFileSync(log, messages.map((m) => JSON.stringify(m)).join("\n"));
  run();
  const result = JSON.parse(
    readFileSync(join(dir, "target/server-evidence.json")),
  );
  verifyEmbeddedWasm(bytes, result, wasm);
});
