import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireEvidence as verify } from "./installation.mjs";

export const totalLimit = 1_000_000;
export const inputLimit = 96_000,
  maxDetails = 16;
const size = (value) => Buffer.byteLength(JSON.stringify(value));

// Diff verified blobs only. No PR filenames, shell, repository configuration,
// attributes, credentials or executable content enter the Git invocation.
// The manifest carries existence and modes. Tree comparisons represent moves
// as remove/add pairs. Only content hunks are replayed, never file operations.
function completePatch(files) {
  const cwd = mkdtempSync(join(tmpdir(), "review-"));
  try {
    return files.map(({ path, before, after }) => {
      for (const [name, side] of [
        ["old", before],
        ["new", after],
      ])
        writeFileSync(join(cwd, name), side?.text ?? "", { mode: 0o600 });
      const options = {
        cwd,
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: inputLimit,
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CEILING_DIRECTORIES: cwd,
          LC_ALL: "C",
        },
      };
      const result = spawnSync(
        "git",
        [
          "diff",
          "--no-index",
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
          "--text",
          "--unified=3",
          "--",
          "old",
          "new",
        ],
        options,
      );
      verify(
        !result.error &&
          result.status ===
            ((before?.text ?? "") === (after?.text ?? "") ? 0 : 1),
      );
      const start = result.stdout.indexOf("\n@@ ");
      verify(start >= 0 === (result.status === 1));
      const hunks = start < 0 ? "" : result.stdout.slice(start + 1);
      if (hunks) {
        // Replay exactly the transmitted hunks against the verified old bytes.
        const applied = spawnSync(
          "git",
          ["apply", "--include=old", "--whitespace=nowarn"],
          {
            ...options,
            input: "--- a/old\n+++ b/old\n" + hunks,
          },
        );
        verify(
          !applied.error &&
            applied.status === 0 &&
            readFileSync(join(cwd, "old")).equals(
              Buffer.from(after?.text ?? ""),
            ),
        );
      }
      return { path, hunks };
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function half(side, anchor) {
  if (!side) return [null, null];
  const { text, startLine = 1 } = side;
  // Prefer a nearby declaration. Never bisect a line or UTF-8 character.
  const mid = text.length / 2;
  let boundary = 0,
    best = Infinity,
    line = startLine,
    nextLine;
  for (const m of text.matchAll(/\n/g)) {
    const offset = m.index + 1;
    line++;
    if (offset < mid / 2 || offset > 1.5 * mid) continue;
    const declaration =
      /^(?:export |pub |async |fn |function |class |#\[|## |test\()/.test(
        text.slice(offset, offset + 12),
      );
    const score =
      Math.abs(offset - mid) +
      (anchor && text.startsWith(anchor, offset)
        ? -mid
        : declaration
          ? 0
          : mid / 2);
    if (score < best) {
      best = score;
      boundary = offset;
      nextLine = line;
    }
  }
  if (!boundary) return [side, { ...side, text: "", startLine: line }];
  return [
    { ...side, startLine, text: text.slice(0, boundary) },
    { ...side, startLine: nextLine, text: text.slice(boundary) },
  ];
}

function family({ path }) {
  return path
    .replace(/\.(test|spec)(?=\.)/, "")
    .replace(/\.[^.\/]+$/, "")
    .toLowerCase();
}

export function planReview(rev, files) {
  verify(
    Array.isArray(files) &&
      files.length > 0 &&
      files.length <= 100 &&
      new Set(files.map((f) => f.path)).size === files.length &&
      size(files) <= totalLimit &&
      files.every((f) =>
        [f.before, f.after].every(
          (side) =>
            side == null ||
            (side.text.isWellFormed() && !side.text.includes("\0")),
        ),
      ),
  );
  const single = { ...rev, files };
  if (size(single) <= inputLimit) return [single];
  const context = files.map((f) => [
    f.path,
    f.before?.mode ?? null,
    f.after?.mode ?? null,
  ]);
  const shared = { ...rev, context };
  const final = {
    ...shared,
    batch: maxDetails + 1,
    patch: completePatch(files),
  };
  verify(size(final) <= inputLimit);
  const budget = inputLimit - size({ ...shared, batch: maxDetails, files: [] });
  const groups = [];
  let used = 0;
  function add(records) {
    const cost = size(records);
    if (cost > budget) {
      if (records.length > 1) {
        for (const f of records) add([f]);
        return;
      }
      const [f] = records;
      const a = half(f.before),
        b = half(f.after, a[1]?.text.match(/^[^\n]{1,256}\n/)?.[0]);
      const parts = [0, 1].map((i) => ({
        path: f.path,
        before: a[i],
        after: b[i],
      }));
      verify(parts.every((part) => size(part) < size(f)));
      for (const part of parts) add([part]);
      return;
    }
    if (!groups.length || used + cost > budget) {
      verify(groups.length < maxDetails);
      groups.push([]);
      used = 0;
    }
    groups.at(-1).push(...records);
    used += cost;
  }
  const related = new Map();
  for (const f of files) {
    const key = family(f);
    if (!related.has(key)) related.set(key, []);
    related.get(key).push(f);
  }
  for (const key of [...related.keys()].sort()) add(related.get(key));
  const records = groups.flat();
  for (const file of files) {
    const parts = records.filter((f) => f.path === file.path);
    verify(parts.length);
    for (const key of ["before", "after"]) {
      let line = 1,
        text = "";
      for (const part of parts) {
        const side = part[key];
        verify(side?.mode === file[key]?.mode);
        if (!side) continue;
        verify((side.startLine ?? 1) === line && side.text.isWellFormed());
        text += side.text;
        line += side.text.split("\n").length - 1;
      }
      verify(text === (file[key]?.text ?? ""));
    }
  }
  final.batch = groups.length + 1;
  const plan = groups.map((files, i) => ({ ...shared, batch: i + 1, files }));
  plan.push(final);
  verify(plan.every((input) => size(input) <= inputLimit));
  return plan;
}
