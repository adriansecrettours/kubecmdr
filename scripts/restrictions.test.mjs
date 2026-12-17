import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
  mkdirSync,
} from "node:fs";
import {
  checkGraph,
  graphHash,
  reviewGraph,
  matchUnits,
  vendorTree,
  desktopPayload,
  checkOccurrences,
  checkNative,
  restrictedScope,
  scopes,
  targets,
} from "./restrictions.mjs";
import { findings } from "./supply.mjs";

const policy = JSON.parse(readFileSync("policy/dependencies.json"));
test("only eleven exact restricted records can use inventory exceptions", () => {
  assert.equal(scopes.size, 11);
  for (const [id, scope] of scopes) {
    const a = policy.approvals[id];
    assert.equal(a.scope, scope);
    const row = {
      id,
      integrity: a.integrity,
      license: a.license,
      notice: "text",
      attribution: "holder",
    };
    assert.ok(findings([row], [], policy, policy.reviewedOn).length);
    assert.equal(restrictedScope(row, { ...a, scope: undefined }), false);
    assert.equal(restrictedScope({ ...row, id: id + "1" }, a), false);
  }
});
test("all five graphs reject restricted compilation including renamed versions", () => {
  assert.equal(targets.size, 5);
  for (const [target, app] of targets) {
    const root =
      app +
      " v1.0.0 (/root) " +
      (app.endsWith("desktop") ? "custom-protocol" : "");
    const lines = root + "\nserde v1.0.0 derive";
    checkGraph(target, lines);
    for (const bad of [
      "",
      root,
      root + " extra\nserde v1",
      lines + "\ndbus v0.1.0",
      lines + "\nlibdbus-sys v0.2.7 vendored",
      lines + "\nobjc2-core-graphics v0.3.2",
    ])
      assert.throws(() => checkGraph(target, bad));
  }
  assert.throws(() => checkGraph("unknown", ""));
});
test("only the arm64 macOS app metadata may mention the two identifiers", () => {
  const component = {
    name: "objc2-core-graphics",
    purl: "pkg:cargo/objc2-core-graphics@0.3.2",
    properties: [
      {
        name: "syft:package:foundBy",
        value: "cargo-auditable-binary-cataloger",
      },
      {
        name: "syft:location:0:path",
        value: "/Contents/MacOS/kubecmdr-desktop",
      },
    ],
  };
  const mac = "aarch64-apple-darwin";
  checkOccurrences([component], mac);
  for (const bad of [
    { properties: [] },
    { purl: component.purl + "1" },
    { name: "dbus", purl: "pkg:cargo/dbus@0.9.12" },
    { name: "libdbus-1", purl: undefined },
    { name: "media-types", purl: "pkg:deb/debian/media-types@13" },
    {
      properties: [
        ...component.properties,
        { name: "syft:location:1:path", value: "/src" },
      ],
    },
  ])
    assert.throws(() => checkOccurrences([{ ...component, ...bad }], mac));
  for (const target of targets.keys())
    if (target !== mac)
      assert.throws(() => checkOccurrences([component], target));
  for (const name of [
    "libdbus-1.so.3",
    "DBUS-1.dll",
    "dbus_connection_open",
    "libdbus.dylib",
  ])
    assert.throws(() => checkNative(Buffer.from(name)));
});

test("bind review to runtime dependency features and actual compiler units", () => {
  const units = [
    "kubecmdr-desktop@0.2.0 custom-protocol",
    "example@0.3.2 alpha,beta",
  ];
  assert.equal(
    graphHash(units),
    graphHash(["kubecmdr-desktop@0.2.1 custom-protocol", units[1]]),
  );
  assert.notEqual(graphHash(units), graphHash([units[0], units[1] + ",extra"]));
  const build = {
    units: [
      {
        name: "kubecmdr-desktop",
        version: "0.2.0",
        features: ["custom-protocol"],
      },
      { name: "example", version: "0.3.2", features: ["beta", "alpha"] },
    ],
  };
  matchUnits(units, build);
  for (const field of ["name", "version", "features"]) {
    const bad = structuredClone(build);
    bad.units[1][field] = field === "features" ? ["alpha"] : "different";
    assert.throws(() => matchUnits(units, bad));
  }
});
test("vendored file bytes, relative paths and submodule revisions are part of the approval", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "vendor-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "one");
  writeFileSync(file, "raw");
  const digest = vendorTree(dir, "abc");
  assert.notEqual(digest, vendorTree(dir, "def"));
  writeFileSync(file, "changed");
  assert.notEqual(digest, vendorTree(dir, "abc"));
  rmSync(file);
  writeFileSync(join(dir, "two"), "raw");
  assert.notEqual(digest, vendorTree(dir, "abc"));
});
test("reject additional desktop source exports, native libraries and invalid checksums", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "windows-payload-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scan = () => desktopPayload(dir, "x86_64-pc-windows-msvc");
  const hash =
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  for (const [sub, file] of [
    ["portable", "kubecmdr.exe"],
    ["installer", "kubecmdr-setup.exe"],
  ]) {
    mkdirSync(join(dir, sub));
    writeFileSync(join(dir, sub, file), "abc");
    writeFileSync(
      join(dir, sub, file + ".sha256"),
      hash + "  " + file + "\r\n",
    );
  }
  assert.equal(scan().sha256, hash);
  for (const file of ["dbus.crate", "dbus-1.dll", "lib.rs"]) {
    writeFileSync(join(dir, file), "extra");
    assert.throws(scan, /unexpected/);
    rmSync(join(dir, file));
  }
  const certs = ["portable", "installer"].map((dirName) =>
    join(dir, dirName, "kubecmdr-preview.cer"),
  );
  for (const cert of certs) writeFileSync(cert, "abc");
  assert.throws(scan, /unexpected/);
  const preview = () => desktopPayload(dir, "x86_64-pc-windows-msvc", hash);
  assert.equal(preview().sha256, hash);
  writeFileSync(certs[0], "other");
  assert.throws(preview, /certificate mismatch/);
  for (const cert of certs) rmSync(cert);
  assert.throws(preview, /missing/);
  writeFileSync(join(dir, "portable/kubecmdr.exe"), "different");
  assert.throws(scan, /checksum/);
});

test("every runtime graph needs an exact trusted pin", () => {
  const pins = JSON.parse(readFileSync("policy/runtime-graphs.json"));
  const hash = "a".repeat(64);
  assert.throws(() => reviewGraph("unknown", hash, hash), /unreviewed/);
  for (const target of targets.keys()) {
    const pin = pins[target];
    reviewGraph(target, pin, pin);
    for (const [expected, actual] of [
      [undefined, pin],
      [pin, "0".repeat(64)],
      [undefined, undefined],
      ["invalid", "invalid"],
    ]) {
      assert.throws(() => reviewGraph(target, expected, actual), /unreviewed/);
    }
  }
});

test("Windows OIDC source transition requires exact inputs and excludes Windows artifacts", () => {
  const windows = "x86_64-pc-windows-msvc";
  const before =
    "f371aa6e2455b7359848b6af9542e29f6ee5d0f675b1ab5aeb2d042d38f8fa85";
  const after =
    "5e32cc5b6a06338ed299f89c26ca213806f4e48b7eb3b6ee07ecf4cab6897508";
  const hashes = {
    "Cargo.lock":
      "131325280118bc846a93cf5842371a11d74f7b8cdf9456e14af1c1060b3a9157",
    "Cargo.toml":
      "95f2fa2c7b1f58ed931cb722036aa405277111a8937cc1adfbc8a2e8c4995b52",
    "crates/local/Cargo.toml":
      "600ddeb07c8f6ee13ee97b83e279429bbb4114d477e05989f9f5b83a08f0afa3",
    "crates/server/Cargo.toml":
      "56a2e7d72fd5e64353bec45df76d6344ce1eb02c344f1f0a949a740a972dd4ec",
    "policy/runtime-graphs.json":
      "7911b05871cdf4bf402009f0d92c56f26ab0e1086e6b022a9daac472d560d95b",
  };
  const read = (path) => hashes[path];
  reviewGraph(windows, before, after, [], read);
  for (const path of Object.keys(hashes)) {
    assert.throws(
      () =>
        reviewGraph(windows, before, after, [], (file) =>
          file === path ? "changed" : read(file),
        ),
      /unreviewed/,
    );
  }
  for (const args of [
    [windows, after, before, []],
    [windows, before, after, [{ target: windows }]],
    [windows, "0".repeat(64), after, []],
    [windows, before, "0".repeat(64), []],
    ["aarch64-apple-darwin", before, after, []],
  ])
    assert.throws(() => reviewGraph(...args, read), /unreviewed/);
});
