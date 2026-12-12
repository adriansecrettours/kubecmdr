import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDocs } from "./docs.mjs";

function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), "handbook-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "repo");
  mkdirSync(root);
  return {
    write(name, body) {
      writeFileSync(join(root, name), body);
    },
    check() {
      return checkDocs(root, ["extra.md"]);
    },
    root,
  };
}

test("missing required pages and README navigation", (t) => {
  const { write, check } = fixture(t);
  write("README.md", "# Start");
  write("CLA.md", "# Terms");
  const errors = check().join("\n");
  assert.match(errors, /ARCHITECTURE.md/);
  assert.match(errors, /README.md.*CLA.md/);
});

test("broken references and images on changed pages", (t) => {
  const { write, check } = fixture(t);
  write("extra.md", "[ref][id] ![image](missing.png)\n\n[id]: ghost.md");
  assert.match(check().join("\n"), /extra.md.*ghost.md/);
  assert.match(check().join("\n"), /extra.md.*missing.png/);
});

test("GitHub heading suffixes, punctuation, formatting and escapes", (t) => {
  const { write, check } = fixture(t);
  write("other page.md", "# A *Test*!\n## A Test\n## A Test");
  write(
    "extra.md",
    "[ok](other%20page.md#a-test-2) [bad](other%20page.md#a-test-3)",
  );
  const errors = check().filter((line) => line.startsWith("extra.md"));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /a-test-3/);
});

test("ignores fenced links and external URLs", (t) => {
  const { write, check } = fixture(t);
  write(
    "extra.md",
    "~~~md\n[x](fake.md)\n~~~\n[x](https://example.com/foo#bar)",
  );
  assert.deepEqual(
    check().filter((line) => line.startsWith("extra.md")),
    [],
  );
});

test("symlinks outside root in links and checked files", (t) => {
  const { write, check, root } = fixture(t);
  write("../private.md", "# Private");
  symlinkSync("../private.md", join(root, "extra.md"));
  write("README.md", "[leak](extra.md)");
  const errors = check().join("\n");
  assert.match(errors, /README.md.*outside root/);
  assert.match(errors, /extra.md.*outside root/);
});
