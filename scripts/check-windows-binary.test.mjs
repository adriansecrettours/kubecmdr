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

function signed(type, length) {
  const image = Buffer.alloc(512 + length);
  image.writeUInt32LE(128, 60);
  image.writeUInt32LE(0x4550, 128);
  image.writeUInt16LE(0x20b, 152);
  image.writeUInt32LE(length, 152 + 64);
  image.writeUInt32LE(512, 152 + 144);
  image.writeUInt32LE(length, 152 + 148);
  binary(type).copy(image, 400);
  image.fill(length, 512);
  return image;
}

test("signed comparison permits independent signatures, PE checksums and NSIS marker only", () => {
  const app = signed("UNK", 32);
  const installed = signed("NSS", 48);
  checkWindowsBinary(app, installed, true);
  assert.throws(() => checkWindowsBinary(app, installed));
  installed[390] ^= 1;
  assert.throws(() => checkWindowsBinary(app, installed, true), /differs/);
  assert.throws(() => checkWindowsBinary(app, app.subarray(0, -1), true));
  assert.throws(() => checkWindowsBinary(binary("UNK"), binary("UNK"), true));
});
