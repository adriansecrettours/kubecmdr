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

test("complete handbook passes until a required page goes missing", (t) => {
  const { write, check, root } = fixture(t);
  mkdirSync(join(root, "docs/guides"), { recursive: true });
  mkdirSync(join(root, ".github"));
  const guides = [
    "CHANGELOG.md",
    "docs/releasing.md",
    "ARCHITECTURE.md",
    "CONTRIBUTING.md",
    "AGENTS.md",
    "CLAUDE.md",
    "CLA.md",
    "SECURITY.md",
    "docs/design-system.md",
    "docs/frontend-guide.md",
    "docs/open-source-policy.md",
    "docs/guides/branch-protection.md",
    "docs/guides/publication.md",
    "docs/guides/review-operations.md",
    "docs/guides/acceptance.md",
    "docs/guides/cronjob-calendar.md",
    "docs/guides/fluxcd.md",
    "docs/guides/google.md",
    "docs/guides/hosted.md",
    "docs/guides/local-web.md",
    "docs/guides/windows.md",
    "docs/guides/yaml-editing.md",
  ];
  for (const file of [
    ...guides,
    ".github/pull_request_template.md",
    "extra.md",
  ])
    write(file, "# Guide");
  write("README.md", guides.map((file) => "[guide](" + file + ")").join("\n"));
  assert.deepEqual(check(), []);
  for (const name of [
    "branch-protection",
    "publication",
    "review-operations",
  ]) {
    const path = "docs/guides/" + name + ".md";
    write(path, "[broken](missing.md)");
    assert.ok(check().some((line) => line.startsWith(path)));
    write(path, "# Guide");
    write(
      "README.md",
      guides
        .filter((file) => file !== path)
        .map((file) => "[guide](" + file + ")")
        .join("\n"),
    );
    assert.ok(
      check().some(
        (line) => line.startsWith("README.md") && line.includes(path),
      ),
    );
  }
  rmSync(join(root, "CHANGELOG.md"));
  assert.match(check().join("\n"), /^CHANGELOG\.md: ENOENT/m);
  rmSync(join(root, "ARCHITECTURE.md"));
  assert.match(check().join("\n"), /^ARCHITECTURE\.md: ENOENT/m);
});

test("README must link to existing required pages", (t) => {
  const { write, check } = fixture(t);
  write("README.md", "# Start");
  write("CLA.md", "# Terms");
  assert.match(check().join("\n"), /README.md.*CLA.md/);
});

test("headings decode character references in text but preserve inline code", (t) => {
  const { write, check } = fixture(t);
  write(
    "extra.md",
    "# Fish &amp; Chips\n# `Salt &amp; Pepper`\n\n[fish](#fish--chips) [salt](#salt-amp-pepper)",
  );
  assert.deepEqual(
    check().filter((line) => line.startsWith("extra.md")),
    [],
  );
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
