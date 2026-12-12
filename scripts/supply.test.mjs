import test from "node:test";
import assert from "node:assert/strict";
import { findings, inventoryFromLocks, reconcile } from "./supply.mjs";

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
  const component = {
    purl: rust.id,
    properties: [
      {
        name: "syft:package:foundBy",
        value: "cargo-auditable-binary-cataloger",
      },
    ],
  };
  assert.deepEqual(reconcile([component], [rust], "desktop"), [rust]);
  assert.throws(() => reconcile([component], [rust], "hosted"), /OS/);
});
