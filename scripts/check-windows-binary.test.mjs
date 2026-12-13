import assert from "node:assert/strict";
import test from "node:test";
import { checkWindowsBinary } from "./check-windows-binary.mjs";

const binary = (type) =>
  Buffer.from(`\x00\xff__TAURI_BUNDLE_TYPE_VAR_${type}\x00\x80`, "latin1");

test("accepts identical files and the NSIS substitution without modifying inputs", () => {
  const portable = binary("UNK");
  checkWindowsBinary(portable, binary("UNK"));
  checkWindowsBinary(portable, binary("NSS"));
  assert.deepEqual(portable, binary("UNK"));
});

test("rejects other bundle types, byte edits and truncation", () => {
  const changed = binary("NSS");
  changed[0] = 1;
  for (const installed of [
    binary("MSI"),
    changed,
    binary("NSS").subarray(0, -1),
  ]) {
    assert.throws(
      () => checkWindowsBinary(binary("UNK"), installed),
      /differs/,
    );
  }
});

test("rejects mismatches with missing or ambiguous markers", () => {
  assert.throws(
    () => checkWindowsBinary(binary("MSI"), binary("NSS")),
    /Expected one/,
  );
  const doubled = (type) => Buffer.concat([binary(type), binary(type)]);
  assert.throws(
    () => checkWindowsBinary(doubled("UNK"), doubled("NSS")),
    /Expected one/,
  );
});
