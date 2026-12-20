import { execFileSync } from "node:child_process";
import {
  authorityState,
  mergeStatement,
  fingerprint,
  ruleMessage,
  verifySignature,
  verifySnapshot,
} from "./cla-rule-proof.mjs";
import { requireEvidence as check } from "./installation.mjs";
import { id } from "./github.mjs";

const repo = "dadasco/kubecmdr";
function gh(...args) {
  return execFileSync("gh", args, {
    env: { ...process.env, GH_HOST: "github.com" },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30000,
  })
    .toString()
    .trim();
}
function read(path) {
  return JSON.parse(gh("api", path));
}
const api = (path) => read("repos/" + repo + "/" + path);
async function run() {
  const [number, mode, ...rest] = process.argv.slice(2);
  const prNumber = Number(number);
  check(
    id(prNumber) &&
      String(prNumber) === number &&
      (mode === "--dispatch-merge" ? rest.length === 1 : !rest.length) &&
      ["--verify", "--dispatch", "--dispatch-merge"].includes(mode),
  );
  check(read("user").id === 152498);
  const metadata = read("repos/" + repo);
  check(metadata.id === 1493706001 && metadata.permissions.admin === true);
  const live = mode === "--dispatch-merge";
  const pr = api("pulls/" + number);
  const baseSha = api("commits/main").sha;
  check(
    pr.number === prNumber &&
      (live
        ? pr.merged === false &&
          pr.state === "open" &&
          pr.draft === false &&
          pr.head.sha === rest[0] &&
          pr.base.sha === baseSha
        : pr.merged === true && pr.merge_commit_sha === baseSha) &&
      pr.user.id === 152498 &&
      pr.base.ref === "main" &&
      pr.base.repo.id === metadata.id &&
      pr.head.repo.id === metadata.id,
  );
  const target = { prNumber, baseSha, headSha: pr.head.sha };
  if (live) {
    const { inspectMaintainer } = await import("./cla-maintainer.mjs");
    await inspectMaintainer(api, {
      repoId: metadata.id,
      sourceRepoId: metadata.id,
      ...target,
    });
  }
  const phase = live ? await authorityState(api, true) : null;
  const encode = live ? (m) => mergeStatement(m, pr.head.ref, phase) : (m) => m;
  if (live) {
    check(
      execFileSync("git", ["rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim() === baseSha &&
        execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }) ===
          "",
    );
  }
  const rule = api("rulesets/29527607");
  const issued = Date.now();
  const statement = ruleMessage(rule, target, issued, issued);
  const signature = execFileSync(
    "gpg",
    [
      "--no-options",
      "--local-user",
      fingerprint + "!",
      "--digest-algo",
      "SHA256",
      "--detach-sign",
      "--output",
      "-",
    ],
    {
      input: encode(statement),
      stdio: ["pipe", "pipe", "inherit"],
      timeout: 90000,
    },
  ).toString("base64url");
  const keys = read("users/astachowiak/gpg_keys");
  // Use authenticated GitHub reads so shared anonymous rate limits do not
  // block dispatch. The protected job independently reconstructs the statement.
  const readSnapshot = async (path) => {
    if (live) return api(path);
    const response = await fetch(
      "https://api.github.com/repos/" + repo + "/" + path,
      { redirect: "error", signal: AbortSignal.timeout(15000) },
    );
    check(response.status === 200);
    return response.json();
  };
  if (live)
    check(
      (await authorityState(api, true)) === phase &&
        api("pulls/" + number).head.ref === pr.head.ref &&
        api("pulls/" + number).head.sha === target.headSha,
    );
  await verifySnapshot(readSnapshot, target, issued, (message) =>
    verifySignature(encode(message), signature, keys),
  );
  check(
    api("commits/main").sha === baseSha &&
      ruleMessage(api("rulesets/29527607"), target, issued, Date.now()) ===
        statement,
  );
  console.log(
    "Verified administrator signature and rule reconstruction on the same revision.",
  );
  if (live || mode === "--dispatch") {
    console.log(
      gh(
        "workflow",
        "run",
        live ? "cla-pilot.yml" : "cla-maintainer.yml",
        "--repo",
        repo,
        "--ref",
        "main",
        "-f",
        "pr=" + number,
        "-f",
        "head=" + target.headSha,
        "-f",
        "issued=" + issued,
        "-f",
        "proof=" + signature,
      ),
    );
  }
}
if (import.meta.main)
  try {
    await run();
  } catch {
    console.error(
      "Ruleset verification incomplete. Inspect existing runs before any retry.",
    );
    process.exitCode = 1;
  }
