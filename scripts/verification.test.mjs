import { loadAttributions, supplement } from "./supply.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { checkGrant, bindRuntime } from "./verification.mjs";
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const pins = read("policy/runtime.json");
const grants = read("policy/repository-grants.json");

test("repository grants bind the upstream text, revision and original manifest", () => {
  const id = Object.keys(grants)[0];
  const grant = grants[id];
  const manifest = Buffer.from("original");
  const { source, path } = grant;
  const vcs = { git: { sha1: source.split("/").at(-2) }, path_in_vcs: path };
  const approval = {
    repositoryRevision: vcs.git.sha1,
    grantSHA256:
      "b377a3696e751fd490dc91c11d5c19e5db11ee04559b8c59b18a490e2509a0f5",
    originalManifestSHA256:
      "0682c5f2076f099c34cfdd15a9e063849ed437a49677e6fcc5b4198c76575be5",
  };
  assert.doesNotThrow(() => checkGrant(grant, approval, vcs, manifest));
  for (const git of [{ sha1: "changed" }, { ...vcs.git, dirty: true }])
    assert.throws(() => checkGrant(grant, approval, { ...vcs, git }, manifest));
  assert.throws(() => checkGrant(grant, approval, vcs, Buffer.from("changed")));
  assert.throws(() =>
    checkGrant({ ...grant, readme: "changed" }, approval, vcs, manifest),
  );
  assert.throws(() =>
    checkGrant(grant, approval, { ...vcs, path_in_vcs: "another" }, manifest),
  );
});

test("Debian proof is scoped to the image, platform, package hash and complete inventory", () => {
  const ids = Object.keys({ ...pins.packages, ...pins.platforms.amd64.debian });
  const approvals = read("policy/dependencies.json").approvals;
  const catalog = loadAttributions();
  const rows = () =>
    ids.map((id) => {
      const r = { id };
      supplement(r, catalog[id], catalog[id].runtime);
      return r;
    });
  const proof = {
    architecture: "amd64",
    index: pins.index,
    manifest: pins.platforms.amd64.manifest,
    filteredRoot: pins.platforms.amd64.filteredRoot,
  };
  const inventory = rows();
  bindRuntime(inventory, approvals, proof);
  assert.equal(inventory[0].integrity, pins.packages[ids[0]]);
  for (const field of Object.keys(proof))
    assert.throws(() =>
      bindRuntime(rows(), approvals, { ...proof, [field]: "changed" }),
    );
  assert.throws(() => bindRuntime(rows().slice(1), approvals, proof));
  for (const field of ["debSHA256", "index", "manifests"]) {
    const bad = structuredClone(approvals);
    bad[ids[0]][field] = "wrong";
    assert.throws(() => bindRuntime(rows(), bad, proof));
  }
});

test("hosted layer validation rejects overlays and wrong identities", () => {
  execFileSync("python3", ["-I", "-B", "scripts/test_runtime.py"], {
    stdio: "pipe",
  });
});
