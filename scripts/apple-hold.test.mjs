import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findings, loadAttributions } from "./supply.mjs";
import { checkOccurrences, matchUnits } from "./restrictions.mjs";
const policy = JSON.parse(readFileSync("policy/dependencies.json"));
const pins = JSON.parse(readFileSync("policy/apple-hold.json"));
const catalog = loadAttributions();
const rows = Object.keys(pins).map((id) => ({ id, ...catalog[id] }));
const windows = "x86_64-pc-windows-msvc",
  mac = "aarch64-apple-darwin",
  wasm = "wasm32-unknown-unknown";
const linux = ["x86_64-unknown-linux-musl", "aarch64-unknown-linux-musl"];
const scan = (targets, inventory = rows, advisories = []) =>
  findings(inventory, advisories, policy, policy.reviewedOn, targets);

test("ten unapproved Apple crates stay visible on verified non-Apple targets", () => {
  assert.equal(rows.length, 10);
  for (const { id } of rows) assert.equal(policy.approvals[id], undefined);
  for (const targets of [
    [],
    [windows],
    ...linux.map((t) => [t, wasm]),
    [windows, linux[0], wasm],
  ])
    assert.deepEqual(scan(targets), []);
  for (const targets of [[mac], [mac, linux[0], wasm]]) {
    const errors = scan(targets);
    assert.equal(errors.length, 10);
    for (const error of errors)
      assert.match(error, /macOS distribution blocked/);
  }
  for (const targets of [undefined, null, ["unknown"], [linux[0]], [wasm]])
    assert.ok(scan(targets).length);
});
test("the hold cannot cover changes, unrelated packages or advisories", () => {
  for (const row of rows) {
    for (const key of ["id", "license", "integrity", "attribution", "notice"])
      assert.ok(
        scan([windows], [{ ...row, [key]: row[key] + "1" }]).length,
        key,
      );
    assert.match(
      scan(
        [windows],
        [row],
        [{ id: row.id, severity: "High", finding: "test" }],
      )[0],
      /High/,
    );
  }
});
test("Windows, server and WASM reject even extra build units and package aliases", () => {
  for (const target of [windows, ...linux, wasm])
    for (const { id } of rows) {
      const name = id.split("/")[1].split("@")[0].replaceAll("-", "_");
      assert.throws(
        () =>
          matchUnits([], {
            target,
            units: [{ name, version: "9", kind: "custom-build", features: [] }],
          }),
        /Apple/,
      );
      for (const component of [
        { name },
        { name: "alias", purl: id + "?x=1" },
        { name: "alias", purl: id + "#sub/path" },
      ])
        assert.throws(() => checkOccurrences([component], target), /Apple/);
    }
});
