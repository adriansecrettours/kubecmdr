import { execFileSync } from "node:child_process";

function validTopic(name) {
  return (
    typeof name === "string" &&
    !["main", "HEAD", "@"].includes(name) &&
    !name.startsWith("-") &&
    !name.startsWith("refs/") &&
    !name.includes("..") &&
    !name.includes("@{") &&
    !name.endsWith(".") &&
    !/[\x00-\x20\x7f~^:?*\[\\]/u.test(name) &&
    name
      .split("/")
      .every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"))
  );
}

function validPair(pair) {
  return (
    Array.isArray(pair) &&
    pair.length === 2 &&
    Number.isSafeInteger(pair[0]) &&
    pair[0] > 0 &&
    typeof pair[1] === "string" &&
    pair[1].length > 0
  );
}

export function branchErrors({ base, name, repoId, merged, current }) {
  const errors = [];
  if (base !== "main") errors.push("Target main.");
  if (current !== true) errors.push("Sync with current main.");
  if (!validTopic(name)) errors.push("Invalid topic branch name.");
  if (
    !Number.isSafeInteger(repoId) ||
    repoId <= 0 ||
    !Array.isArray(merged) ||
    !merged.every(validPair)
  ) {
    errors.push("Missing source repository or merge history.");
  } else if (merged.some(([id, branch]) => id === repoId && branch === name)) {
    errors.push("This branch was already merged from the same repository.");
  }
  return errors;
}

function start(args) {
  const [name] = args;
  if (args.length !== 1 || !validTopic(name))
    throw new Error("Invalid topic. Use npm run start:task -- NAME");
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  if (git("status", "--porcelain", "--untracked-files=normal"))
    throw new Error("Start in a clean worktree.");
  const ref = "refs/heads/" + name;
  if (git("for-each-ref", "--format=%(refname)", ref))
    throw new Error("Local branch already exists.");
  git(
    "fetch",
    "--no-tags",
    "origin",
    "refs/heads/main:refs/remotes/origin/main",
  );
  const remote = git("remote").split(/\r?\n/).includes("fork")
    ? "fork"
    : "origin";
  if (git("ls-remote", "--heads", remote, ref))
    throw new Error("Remote branch already exists.");
  git(
    "switch",
    "--no-overwrite-ignore",
    "--no-track",
    "-c",
    name,
    "refs/remotes/origin/main",
  );
  console.log(
    `Created ${name} from origin/main. Push the topic to ${remote} after verification.`,
  );
}

if (import.meta.main) {
  try {
    start(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
