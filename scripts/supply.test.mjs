import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parse } from "smol-toml";
import {
  component,
  consolidate,
  findings,
  inventoryFromLocks,
  loadAttributions,
  supplement,
  isDistribution,
  reconcile,
} from "./supply.mjs";

const today = "2026-12-12";
const id = "pkg:npm/sample@1.2.3";
const sample = {
  id,
  license: "MIT",
  notice: "Copyright Example\nPermission is hereby granted...",
  attribution: "Example",
};
const policy = { reviewedBy: "reviewer", allowed: ["MIT"], exceptions: [] };
const high = { id, finding: "CVE-123", severity: "High" };
const exception = {
  ...high,
  owner: "owner",
  reason: "unreachable",
  approvedBy: "maintainer",
  expires: "2026-12-13",
};
const check = (item = {}, advisory = [], overrides = {}) =>
  findings(
    [{ ...sample, ...item }],
    advisory,
    { ...policy, ...overrides },
    today,
  );
test("reviewed package passes with lower severity", () =>
  assert.deepEqual(check({}, [{ ...high, severity: "Medium" }]), []));
for (const license of ["", "UNKNOWN", "GPL-3.0-only", "MIT OR GPL-3.0-only"])
  test("blocks license " + license, () => assert.ok(check({ license }).length));
test("allowlist needs review", () =>
  assert.ok(check({}, [], { reviewedBy: null }).length));
test("missing texts and attribution block", () => {
  assert.ok(check({ notice: " " }).length);
  assert.ok(check({ attribution: "" }).length);
});
test("unavailable scanner and incomplete coverage block", () => {
  assert.ok(check({}, null).length);
  assert.ok(findings([], [], policy, today).length);
  assert.ok(check({ coverage: "version mismatch" }).length);
  assert.ok(check({}, [{ ...high, id: "pkg:cargo/extra@1" }]).length);
});
for (const severity of ["High", "Critical", "unknown"])
  test("blocks " + severity, () =>
    assert.ok(check({}, [{ ...high, severity }]).length),
  );
test("only approved, dated and precisely scoped exceptions apply", () => {
  const attempt = (delta) =>
    check({}, [high], { exceptions: [{ ...exception, ...delta }] });
  assert.deepEqual(attempt({}), []);
  for (const delta of [
    { approvedBy: "" },
    { owner: "" },
    { reason: "" },
    { id: "pkg:npm/sample@1.2.4" },
    { finding: "OTHER" },
    { expires: today },
    { expires: "2027-02-31" },
  ])
    assert.ok(attempt(delta).length);
});
test("both lockfiles contribute packages even if files are unavailable", () => {
  const rows = inventoryFromLocks();
  assert.ok(
    rows.some((row) => row.id === "pkg:cargo/serde_yaml@0.9.34%2Bdeprecated"),
  );
  assert.ok(rows.every((row) => !row.id.includes("+")));
  for (const ecosystem of ["npm", "cargo"])
    assert.ok(rows.some((row) => row.id.startsWith("pkg:" + ecosystem + "/")));
  assert.ok(
    rows.some(
      (row) =>
        row.id.startsWith("pkg:npm/react@") && row.notice.includes("Copyright"),
    ),
  );
});
test("missing optional platform packages require integrity-bound evidence", () => {
  const row = inventoryFromLocks().find(
    (r) => r.id.startsWith("pkg:npm/") && r.coverage,
  );
  if (!row) return;
  assert.ok(row.integrity);
  const withEvidence = (integrity) =>
    inventoryFromLocks({
      [row.id]: {
        integrity,
        license: row.license,
        notice: "text",
        attribution: "holder",
      },
    }).find((r) => r.id === row.id);
  assert.ok(withEvidence("other").coverage);
  assert.equal(withEvidence(row.integrity).coverage, undefined);
});
test("empty scans and unmatched artifact packages require evidence", () => {
  assert.throws(() => reconcile([], [sample]));
  assert.deepEqual(reconcile([{ purl: id }], [sample]), [sample]);
  const [extra] = reconcile(
    [{ purl: "pkg:deb/debian/libc6@1", name: "libc6", version: "1" }],
    [sample],
  );
  assert.ok(findings([extra], [], policy, today).length);
});
test("OS or JS results alone do not prove Rust binary coverage", () => {
  assert.throws(() => reconcile([{ purl: id }], [sample], "desktop"), /Rust/);
  const rust = { ...sample, id: "pkg:cargo/test@1.2.3" };
  const audited = (purl, path) => ({
    purl,
    properties: [
      {
        name: "syft:package:foundBy",
        value: "cargo-auditable-binary-cataloger",
      },
      { name: "syft:location:0:path", value: path },
    ],
  });
  const root = (crate) =>
    "pkg:cargo/" +
    crate +
    "@" +
    parse(readFileSync("Cargo.lock", "utf8")).package.find(
      (p) => p.name === crate,
    ).version;
  for (const [platform, path] of [
    ["darwin", "/Contents/MacOS/kubecmdr-desktop"],
    ["win32", "/portable/kubecmdr.exe"],
  ]) {
    const app = audited(root("kubecmdr-desktop"), path);
    const dep = audited(rust.id, path);
    const helper = audited(rust.id, "/helper");
    assert.throws(
      () =>
        reconcile(
          [helper, { type: "file", name: path }],
          [rust],
          "desktop",
          platform,
        ),
      /Rust/,
    );
    assert.throws(
      () => reconcile([app, helper], [rust], "desktop", platform),
      /Rust/,
    );
    assert.deepEqual(reconcile([app, dep], [rust], "desktop", platform), [
      rust,
    ]);
  }
  const server = audited(root("kubecmdr-server"), "/kubecmdr-server");
  assert.throws(
    () =>
      reconcile(
        [server, audited(rust.id, "/kubecmdr-server")],
        [rust],
        "hosted",
      ),
    /OS/,
  );
  assert.throws(
    () =>
      reconcile(
        [
          server,
          audited(rust.id, "/helper"),
          { purl: "pkg:deb/debian/base@1" },
        ],
        [rust],
        "hosted",
      ),
    /Rust/,
  );
});
test("duplicate package URLs must agree on integrity and license", () => {
  const first = { ...sample, integrity: "sha512-first" };
  for (const delta of [{ integrity: "sha512-other" }, { license: "ISC" }]) {
    const rows = [first, { ...first, ...delta }];
    assert.ok(
      findings(rows, [], { ...policy, allowed: ["MIT", "ISC"] }, today).length,
    );
  }
});
test("duplicate identities retain every distinct notice", () => {
  const merged = consolidate([
    sample,
    { ...sample, notice: "More terms", attribution: "Additional holder" },
  ]);
  assert.equal(merged.length, 1);
  assert.ok(merged[0].notice.includes(sample.notice));
  assert.ok(merged[0].notice.includes("More terms"));
  assert.ok(merged[0].attribution.includes("Additional holder"));
});
test("a generic copyright reference or a NOTICE alone cannot satisfy license review", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "notice-test-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const pkg = {
    name: "sample",
    version: "1.2.3",
    license: "MIT",
    author: "Publisher",
  };
  const inspect = () => component(id, dir, pkg, () => pkg);
  writeFileSync(
    join(dir, "LICENSE"),
    "The above copyright notice shall be included.",
  );
  assert.ok(findings([inspect()], [], policy, today).length);
  writeFileSync(join(dir, "LICENSE"), " ");
  writeFileSync(join(dir, "NOTICE"), "Copyright 2024 Example Org");
  assert.ok(findings([inspect()], [], policy, today).length);
  writeFileSync(join(dir, "LICENSE"), "Permission granted");
  assert.deepEqual(findings([inspect()], [], policy, today), []);
  assert.ok(inspect().notice.includes("Copyright 2024 Example Org"));
});

test("trusted notice catalog verifies contents and covers locked npm variants", () => {
  const catalog = JSON.parse(readFileSync("policy/attributions.json", "utf8"));
  const evidence = loadAttributions();
  for (const row of inventoryFromLocks(evidence).filter((r) =>
    r.id.startsWith("pkg:npm/"),
  )) {
    supplement(row, evidence[row.id]);
    assert.ok(!row.coverage && row.notice && row.attribution, row.id);
  }
  const file = Object.values(catalog.documents)[0];
  assert.throws(
    () => loadAttributions({ ...catalog, documents: { bad: file } }),
    /checksum/,
  );
  assert.throws(
    () => loadAttributions({ ...catalog, documents: { bad: "../other.txt" } }),
    /path/,
  );
  assert.throws(
    () => loadAttributions({ ...catalog, documents: {} }),
    /reference/,
  );
});
test("supplemental notices preserve originals and reject mismatches", () => {
  const entry = { ...sample, integrity: "locked" };
  const row = { id, integrity: "locked", supplement: "Original NOTICE" };
  supplement(row, entry);
  assert.equal(row.notice, "Original NOTICE\n" + sample.notice);
  supplement(row, entry);
  assert.equal(row.notice, "Original NOTICE\n" + sample.notice);
  for (const change of [
    { integrity: "different" },
    { license: "ISC" },
    { runtime: "other" },
  ]) {
    const target = { id, license: "MIT", integrity: "locked" };
    supplement(target, { ...entry, ...change }, "pinned");
    assert.equal(target.coverage, "evidence mismatch");
    assert.equal(target.notice, undefined);
  }
  const incomplete = { id, coverage: "manifest mismatch", integrity: "locked" };
  supplement(incomplete, entry);
  assert.equal(incomplete.coverage, "manifest mismatch");
});
test("only the hosted Debian descriptor is separate from package checks", () => {
  const os = {
    type: "operating-system",
    "bom-ref": "os:debian@13",
    name: "debian",
    version: "13",
  };
  assert.ok(isDistribution(os));
  for (const change of [
    { type: "library" },
    { "bom-ref": "other" },
    { name: "other" },
    { version: "" },
    { purl: id },
  ])
    assert.ok(!isDistribution({ ...os, ...change }));
  const [missing] = reconcile([{ ...os, type: "library" }], [sample]);
  assert.equal(missing.coverage, "missing purl");
});
