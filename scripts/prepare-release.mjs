import { readFileSync } from "node:fs";
import { checkRelease, releaseSnapshot } from "./release.mjs";

const {
  GITHUB_REF,
  GITHUB_RUN_ID,
  GITHUB_RUN_ATTEMPT,
  GITHUB_SHA,
  GITHUB_REPOSITORY,
} = process.env;
if (
  GITHUB_REF !== "refs/heads/main" ||
  !/^[1-9]\d*$/.test(GITHUB_RUN_ID) ||
  !/^[1-9]\d*$/.test(GITHUB_RUN_ATTEMPT) ||
  !/^[0-9a-f]{40}$/.test(GITHUB_SHA) ||
  !GITHUB_REPOSITORY
)
  throw Error(
    "Run release preparation from main with a valid workflow run and attempt.",
  );

const version = process.env.VERSION.trim().replace(/^v/, "");
if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version))
  throw Error("Enter a version such as 0.3.0 or v0.3.0");

// Supply complete file contents for one GitHub-signed commit.
function edit(path, transform) {
  const before = readFileSync(path, "utf8");
  const after = transform(before);
  if (before !== after) changes.set(path, after);
}

function manifest(text) {
  const data = JSON.parse(text);
  data.version = version;
  if (data.packages) data.packages[""].version = version;
  return JSON.stringify(data, null, 2) + "\n";
}

function desktop(text) {
  return text.replace(
    /^(name = "kubecmdr-desktop"\nversion = )"[^"]+"/m,
    `$1"${version}"`,
  );
}

const changes = new Map();
edit("package.json", manifest);
edit("package-lock.json", manifest);
edit("src-tauri/tauri.conf.json", (text) =>
  text.replace(/^  "version": "[^"]+"/m, `  "version": "${version}"`),
);
edit("src-tauri/Cargo.toml", desktop);
edit("Cargo.lock", desktop);
const date = new Date().toISOString().slice(0, 10);
edit("CHANGELOG.md", (text) =>
  text.replace(
    /^## Unreleased$/m,
    "## Unreleased\n\n## [" + version + "] - " + date,
  ),
);

const read = (path) => readFileSync(path, "utf8");
const base = releaseSnapshot(read);
const head = releaseSnapshot((path) => changes.get(path) ?? read(path));
if (head.npm !== version || !changes.has("CHANGELOG.md"))
  throw Error("Expected an Unreleased section and the requested version");
const errors = checkRelease(base, head, { visible: true });
if (errors.length) throw Error(errors.join("\n"));
const additions = Array.from(changes, ([path, text]) => ({
  path,
  contents: Buffer.from(text).toString("base64"),
}));

const input = {
  branch: {
    repositoryNameWithOwner: GITHUB_REPOSITORY,
    branchName: "release/version-" + GITHUB_RUN_ID + "-" + GITHUB_RUN_ATTEMPT,
  },
  expectedHeadOid: GITHUB_SHA,
  message: { headline: "Prepare v" + version },
  fileChanges: { additions },
};
console.log(
  JSON.stringify({
    query: `mutation($input: CreateCommitOnBranchInput!) {
    createCommitOnBranch(input: $input) { commit { url } }
  }`,
    variables: { input },
  }),
);
