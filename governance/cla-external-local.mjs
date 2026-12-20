// Trusted local signer only. No workflow entry point, file output, private
// metadata in the envelope, or permission to dispatch or merge.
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
  return { issued, signature };
}
