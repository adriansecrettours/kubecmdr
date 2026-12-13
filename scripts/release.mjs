import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { JSDOM } from "jsdom";
import { marked } from "marked";
import semver from "semver";
import { parse } from "smol-toml";

function valid(version) {
  return (
    typeof version === "string" &&
    semver.valid(version) === version.split("+")[0]
  );
}
function noteText(text = "") {
  const fragment = JSDOM.fragment(marked.parse(text));
  for (const element of fragment.querySelectorAll(
    "h1,h2,h3,h4,h5,h6,script,style,template,[hidden]",
  ))
    element.remove();
  for (const element of fragment.querySelectorAll("br,div,p,li,td,th"))
    element.after(" ");
  return fragment.textContent.replace(/\s+/gu, " ").trim();
}

function addsContent(before, after) {
  // Ignore punctuation, order, duplicate bullets and deletions.
  const words = (text) =>
    noteText(text)
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const existing = new Set(words(before));
  return words(after).some((word) => !existing.has(word));
}

function hasNotes(text) {
  const prose = noteText(text);
  return (
    /\p{L}/u.test(prose) &&
    !/\b(todo|tbd|tba|fixme|placeholder|coming soon|to be (determined|announced))\b/i.test(
      prose,
    ) &&
    !/^[\W_]*(none|n\/a)[\W_]*$/i.test(prose)
  );
}

function entries(markdown, errors) {
  const sections = new Map();
  let section;
  for (const token of marked.lexer(markdown)) {
    if (token.type !== "heading" || token.depth !== 2) {
      if (section) section.body += token.raw;
      continue;
    }
    const heading = token.raw.trim();
    const match = /^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/.exec(heading);
    if (
      heading !== "## Unreleased" &&
      (!match ||
        !valid(match[1]) ||
        !Number.isFinite(Date.parse(match[2])) ||
        new Date(match[2]).toISOString().slice(0, 10) !== match[2])
    ) {
      errors.push("Invalid changelog heading: " + heading);
      continue;
    }
    const version = match?.[1] ?? "Unreleased";
    if (sections.has(version))
      errors.push("Duplicate changelog entry: " + version);
    section = { date: match?.[2], body: "" };
    sections.set(version, section);
  }
  for (const [version, item] of sections) {
    item.body = item.body.trim();
    if (item.date && !hasNotes(item.body))
      errors.push("Missing release notes for " + version);
  }
  return sections;
}

export function checkRelease(
  base,
  head,
  { tag, onMain, visible, correction, structureOnly = false } = {},
) {
  const errors = [];
  const version = head.npm;
  if (!valid(version) || !valid(base.npm)) return ["Invalid npm version"];
  for (const field of ["lock", "lockRoot", "cargo", "cargoLock", "tauri"]) {
    if (head[field] !== version)
      errors.push(field + " must match npm " + version);
  }
  const bump = base.npm !== version;
  if (bump && !semver.gt(version, base.npm))
    errors.push("npm version must increase");
  const previous = entries(base.changelog ?? "", errors);
  const current = entries(head.changelog ?? "", errors);
  if (
    !base.changelog &&
    (base.npm !== "0.2.0" ||
      version !== "0.2.0" ||
      current.get("0.1.0")?.date !== "2026-12-12" ||
      current.get("0.2.0")?.date !== "2026-12-13" ||
      current.size !== 3)
  )
    errors.push("Expected initial release history for 0.1.0 and 0.2.0");
  if (!current.has("Unreleased")) errors.push("Missing Unreleased section");
  if (bump && (!current.has(version) || previous.has(version)))
    errors.push("Version change needs a new dated entry for " + version);
  const history = [...previous.keys()].filter((key) => key !== "Unreleased");
  const retained = [...current.keys()].filter((key) => previous.get(key)?.date);
  if (retained.some((key, index) => key !== history[index]))
    errors.push("Keep historical releases in their original order");
  for (const [key, old] of previous) {
    if (!old.date) continue;
    const next = current.get(key);
    if (next?.date !== old.date)
      errors.push("Keep historical release and date: " + key);
    else if (
      !structureOnly &&
      old.body !== next.body &&
      !(typeof correction === "string" && hasNotes(correction))
    )
      errors.push("Document historical correction for " + key);
  }
  for (const [key, item] of current) {
    if (!item.date || previous.has(key)) continue;
    // The initial handbook also records the earlier release.
    if (!base.changelog && key === "0.1.0" && item.date === "2026-12-12")
      continue;
    if (key !== version) errors.push("Unexpected release entry: " + key);
  }
  const pending = current.get("Unreleased")?.body ?? "";
  const newlyDated =
    Boolean(base.changelog) && current.has(version) && !previous.has(version);
  if (
    visible &&
    !newlyDated &&
    (!hasNotes(pending) ||
      !addsContent(previous.get("Unreleased")?.body, pending))
  )
    errors.push("Update Unreleased for visible changes");
  if (tag !== undefined) {
    if (tag !== "v" + version) errors.push("Tag must match npm " + version);
    if (onMain !== true) errors.push("Tag must be on main");
    if (!current.has(version))
      errors.push("Tag needs a dated entry for " + version);
  }
  return errors;
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}
function commit(ref) {
  return git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    ref + "^{commit}",
  ).trim();
}
function snapshot(sha) {
  const read = (path) => git("cat-file", "blob", sha + ":" + path);
  const lock = JSON.parse(read("package-lock.json"));
  const desktop = parse(read("src-tauri/Cargo.toml")).package;
  const packages = parse(read("Cargo.lock")).package.filter(
    (pkg) => pkg.name === "kubecmdr-desktop" && !pkg.source,
  );
  if (desktop.name !== "kubecmdr-desktop" || packages.length !== 1)
    throw Error("Expected one desktop package");
  return {
    npm: JSON.parse(read("package.json")).version,
    lock: lock.version,
    lockRoot: lock.packages[""].version,
    cargo: desktop.version,
    cargoLock: packages[0].version,
    tauri: JSON.parse(read("src-tauri/tauri.conf.json")).version,
    changelog: git("ls-tree", "--name-only", sha, "--", "CHANGELOG.md")
      ? read("CHANGELOG.md")
      : "",
  };
}

if (import.meta.main === undefined) throw Error("Use Node 24.2 or newer");
if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      tag: { type: "string" },
      visible: { type: "boolean" },
      correction: { type: "string" },
      "structure-only": { type: "boolean" },
    },
  });
  const { base, tag } = values;
  if (Boolean(base) === Boolean(tag))
    throw Error("Specify --base REF or --tag TAG");
  const sha = commit("HEAD");
  const head = snapshot(sha);
  if (tag) {
    if (tag !== "v" + head.npm || commit("refs/tags/" + tag) !== sha)
      throw Error("Release tag must match the checkout and npm version");
    git("merge-base", "--is-ancestor", sha, commit("refs/remotes/origin/main"));
  }
  const errors = checkRelease(base ? snapshot(commit(base)) : head, head, {
    ...values,
    structureOnly: values["structure-only"],
    onMain: Boolean(tag),
  });
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
