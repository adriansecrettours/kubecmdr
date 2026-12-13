import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadAttributions, supplement, findings } from "./supply.mjs";
import { bindRuntime } from "./verification.mjs";
import { stageDebian, packagesFor } from "./debian.mjs";
import { checkContents, seal, verifyDelivery } from "./hosted-delivery.mjs";
const policy = JSON.parse(readFileSync("policy/dependencies.json"));
const pins = JSON.parse(readFileSync("policy/runtime.json"));
const catalog = loadAttributions();
function fixture(architecture) {
  const proof = {
    architecture,
    index: pins.index,
    manifest: pins.platforms[architecture].manifest,
    filteredRoot: pins.platforms[architecture].filteredRoot,
    image: "sha256:" + "a".repeat(64),
  };
  const rows = Object.keys(packagesFor(architecture)).map((id) => {
    const r = { id };
    supplement(r, catalog[id], catalog[id].runtime);
    return r;
  });
  bindRuntime(rows, policy.approvals, proof);
  return { proof, rows };
}
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "delivery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("each platform requires its own Debian records and exact notice blocks", () => {
  for (const arch of ["amd64", "arm64"]) {
    const { proof, rows } = fixture(arch);
    assert.equal(rows.length, 5);
    assert.deepEqual(findings(rows, [], policy, policy.reviewedOn), []);
    const base = rows.find((r) => r.id.includes("base-files@"));
    assert.ok(base.id.includes("arch=" + arch));
    assert.throws(() =>
      bindRuntime(
        rows.filter((r) => r !== base),
        policy.approvals,
        proof,
      ),
    );
    assert.throws(() => bindRuntime([...rows, base], policy.approvals, proof));
    for (const row of rows.filter((r) => policy.approvals[r.id].sources)) {
      for (const key of ["notice", "attribution", "license"])
        assert.ok(
          findings(
            [{ ...row, [key]: "changed" }],
            [],
            policy,
            policy.reviewedOn,
          ).length,
        );
      for (const key of [
        "noticeSHA256",
        "sources",
        "selected",
        "debSHA256",
        "manifests",
      ]) {
        const bad = structuredClone(policy.approvals);
        delete bad[row.id][key];
        assert.throws(() => bindRuntime(rows, bad, proof));
      }
    }
  }
});
test("source staging rejects altered archives, stale directories and incomplete inventories", async (t) => {
  const { rows, proof } = fixture("arm64");
  const stage = (rs, dir) =>
    stageDebian(rs, policy.approvals, proof, dir, async () =>
      Buffer.from("wrong"),
    );
  const dir = temp(t);
  await assert.rejects(stage(rows, dir), /checksum/);
  await assert.rejects(stage(rows, dir), /EEXIST/);
  await assert.rejects(stage([], temp(t)), /missing/);
});
test("incomplete scans cannot produce a delivery manifest", async (t) => {
  const dir = temp(t),
    { proof } = fixture("amd64");

  const file = (k) => join(dir, k);
  writeFileSync(file("image.tar"), "image");
  writeFileSync(file("report.json"), '{"errors":[]}');
  await assert.rejects(seal(dir, proof), /wrong hosted archive/);
});
test("recipient manifest requires complete sources and correct architecture", () => {
  const { proof } = fixture("amd64");
  const hash = "a".repeat(64);
  proof.archiveSHA256 = hash;
  const files = Object.fromEntries(
    [
      "image.tar",
      "runtime.json",
      "report.json",
      "hosted.cdx.json",
      "restricted-graphs.json",
      "hosted-compiler.json",
      "dependencies.cdx.json",
      "THIRD-PARTY-NOTICES.txt",
      "MPL-SOURCES/SHA256SUMS",
      ...[
        "README.txt",
        "files.json",
        "certs.json",
        "rebuild.py",
        "manifest.json",
        "SHA256SUMS",
      ].map((k) => "DEBIAN-SOURCES/" + k),
    ].map((k) => [k, hash]),
  );
  for (const id of Object.keys(pins.platforms.amd64.debian)) {
    const a = policy.approvals[id];
    files[
      "DEBIAN-SOURCES/notices/" + id.split("/").at(-1).split("@")[0] + ".txt"
    ] = a.noticeSHA256;
    for (const [key, d] of Object.entries(a.sources))
      files["DEBIAN-SOURCES/sources/" + key] = d;
  }
  checkContents(proof, files);
  for (const key of Object.keys(files))
    assert.throws(() => checkContents(proof, { ...files, [key]: undefined }));
  assert.throws(() =>
    checkContents({ ...proof, architecture: "arm64" }, files),
  );
});
test("recipient check rejects mismatched manifests and inaccessible downloads", async () => {
  const path = "https://example.org/release/";
  const { proof } = fixture("amd64");
  const manifest = JSON.stringify({ runtime: proof, files: {} });
  const digest = createHash("sha256").update(manifest).digest("hex");
  let result = new Response(manifest);
  const verify = (url = path, hash = digest, image = proof.image) =>
    verifyDelivery(url, hash, image, async (location, options) => {
      assert.equal(options.redirect, "error");
      assert.equal(location.href, path + "manifest.json");
      return result.clone();
    });
  await assert.rejects(verify("http://example.org/release/"), /HTTPS/);
  await assert.rejects(verify(path, "0".repeat(64)), /untrusted/);
  await assert.rejects(verify(), /wrong hosted archive|missing release file/);
  result = new Response(null, { status: 404 });
  await assert.rejects(verify(), /unavailable/);
});
