import { readFileSync } from "node:fs";

// Only used after Authenticode validation. A PE32+ signature changes the
// checksum and security directory and appends a certificate table at EOF.
function signedPayload(image) {
  const pe = image.readUInt32LE(60);
  const optional = pe + 24;
  if (
    image.readUInt32LE(pe) !== 0x4550 ||
    image.readUInt16LE(optional) !== 0x20b
  ) {
    throw new Error("Expected PE32+");
  }
  const directory = optional + 112 + 4 * 8;
  const start = image.readUInt32LE(directory);
  const size = image.readUInt32LE(directory + 4);
  if (
    start < directory + 8 ||
    start % 8 ||
    size < 8 ||
    start + size !== image.length
  ) {
    throw new Error("Invalid Authenticode certificate table");
  }
  const payload = Buffer.from(image.subarray(0, start));
  payload.fill(0, optional + 64, optional + 68);
  payload.fill(0, directory, directory + 8);
  return payload;
}

// Tauri patches the bundle type in the NSIS payload. Permit only that
// substitution at a unique offset, leaving the staged files untouched.
export function checkWindowsBinary(portable, installed, signed = false) {
  if (signed) {
    portable = signedPayload(portable);
    installed = signedPayload(installed);
  }
  if (portable.equals(installed)) return;

  const marker = Buffer.from("__TAURI_BUNDLE_TYPE_VAR_UNK");
  const offset = portable.indexOf(marker);
  if (offset < 0 || offset !== portable.lastIndexOf(marker)) {
    throw new Error(
      "Expected one Tauri bundle marker in the portable executable",
    );
  }

  const expected = Buffer.from(portable);
  expected.write("__TAURI_BUNDLE_TYPE_VAR_NSS", offset, "ascii");
  if (!expected.equals(installed)) {
    throw new Error(
      "Installed executable differs beyond the Tauri NSIS marker",
    );
  }
}

if (import.meta.main !== false) {
  checkWindowsBinary(
    readFileSync(process.argv[2]),
    readFileSync(process.argv[3]),
    process.argv[4] === "--signed",
  );
}
