import { readFileSync } from "node:fs";

// Tauri patches the bundle type in the NSIS payload. Permit only that
// substitution at a unique offset, leaving the staged files untouched.
export function checkWindowsBinary(portable, installed) {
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
  );
}
