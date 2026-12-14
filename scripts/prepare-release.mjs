import { readFileSync } from "node:fs";

const version = process.env.VERSION.trim().replace(/^v/, "");
if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version))
  throw Error("Enter a version such as 0.3.0 or v0.3.0");

// Supply complete file contents for one GitHub-signed commit.
function edit(path, transform) {
  const before = readFileSync(path, "utf8");
  const after = transform(before);
  return { path, contents: Buffer.from(after).toString("base64") };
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

const additions = [
  edit("package.json", manifest),
  edit("package-lock.json", manifest),
  edit("src-tauri/tauri.conf.json", (text) =>
    text.replace(/^  "version": "[^"]+"/m, `  "version": "${version}"`),
  ),
  edit("src-tauri/Cargo.toml", desktop),
  edit("Cargo.lock", desktop),
];

const input = {
  branch: {
    repositoryNameWithOwner: process.env.GITHUB_REPOSITORY,
    branchName: "main",
  },
  expectedHeadOid: process.env.GITHUB_SHA,
  message: { headline: "Set build version to v" + version },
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
