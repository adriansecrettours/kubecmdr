// Trusted local signer only. No workflow entry point, file output, private
// contributor records in the envelope, or permission to dispatch or merge.
import { execFileSync } from "node:child_process";
import { externalStatement } from "./cla-external-proof.mjs";
import { checkExternalRun } from "./cla-coordinator.mjs";
import { liveSource } from "./cla-live-source.mjs";
import { fingerprint, verifySignature } from "./cla-rule-proof.mjs";
import { laptopEvidence } from "./laptop.mjs";
import { id, revision } from "./github.mjs";
import { requireEvidence as check } from "./installation.mjs";

const root = "/repos/dadasco/kubecmdr";
export async function prepareExternalProof(call, run, from, to) {
  const source = revision(from),
    target = revision(to);
  check(id(Number(run)) && String(Number(run)) === run);
  const api = (path) => call(root + "/" + path);
  const read = liveSource(call, source, target);
  let rows;
  async function observe(issued) {
    const [user, repo, pending, branch, data, guest] = await Promise.all([
      call("/user"),
      call(root),
      api("actions/runs/" + run),
      api("branches/main"),
      read(),
      laptopEvidence(
        (path) => call("/repos/dadasco/kubecmdr-mac-builds/" + path),
        target,
        true,
      ),
    ]);
    check(
      user.id === 152498 &&
        repo.id === 1493706001 &&
        repo.permissions.admin === true,
    );
    checkExternalRun(pending, branch, run, source, target, "waiting");
    const git = (...args) =>
      execFileSync("git", args, { encoding: "utf8" }).trim();
    check(
      git("rev-parse", "HEAD") === target.baseSha &&
        git("status", "--porcelain") === "",
    );
    rows = guest;
    return externalStatement(api, { run, data, guest, issued });
  }
  const issued = Date.now();
  const input = await observe(issued);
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
    { input, stdio: ["pipe", "pipe", "inherit"], timeout: 90000 },
  ).toString("base64url");
  const keys = await call("/users/astachowiak/gpg_keys");
  check(
    verifySignature(input, signature, keys) &&
      (await observe(issued)) === input,
  );
  return { issued, signature, guest: rows };
}

// Prepare in memory only. Both jobs independently derive the one-use decision
// from this private context. Never extend the custodian's original deadline.
export async function prepareOrderContext(run, from, to, currentCommit) {
  const source = revision(from),
    target = revision(to);
  const tip = await currentCommit();
  const binding = currentCommit.binding(),
    expiresAt = currentCommit.deadline();
  const raw = Buffer.from(
    JSON.stringify({ run, source, target, tip, binding, expiresAt }),
  ).toString("base64url");
  const { orderInput } = await import("./cla-coordinate-job.mjs");
  orderInput({
    GITHUB_RUN_ID: run,
    GITHUB_SHA: target.baseSha,
    CLA_ORDER_CONTEXT: raw,
  });
  check(
    (await currentCommit()) === tip &&
      currentCommit.binding() === binding &&
      currentCommit.deadline() === expiresAt,
  );
  return raw;
}
