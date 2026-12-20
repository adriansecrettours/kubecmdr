import { checkMain } from "./cla-intake.mjs";
import { probeRecovery, verifyPrivateApproval } from "./cla-access.mjs";
import { loadSigner } from "./cla-signing.mjs";
import { withStorage } from "./cla-storage.mjs";
import { request, requireEvidence as check } from "./installation.mjs";
import { liveSource } from "./cla-live-source.mjs";
import { id, revision } from "./github.mjs";

const root = "/repos/dadasco/kubecmdr/";
const workflow = ".github/workflows/cla-approval.yml";
export async function requireDeployment(env, call) {
  const n = env.GITHUB_RUN_ID;
  check(
    env.GITHUB_JOB === "verify" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_WORKFLOW_REF ===
        "dadasco/kubecmdr/" + workflow + "@refs/heads/main" &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_REPOSITORY_ID === "1493706001" &&
      env.GITHUB_ACTOR_ID === "152498" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      id(Number(n)) &&
      String(Number(n)) === n &&
      ["suspended", "verify"].includes(env.CLA_MODE),
  );
  const path = root + "actions/runs/" + n;
  const run = await call(path);
  check(
    run.id === Number(n) &&
      run.path === workflow &&
      run.head_branch === "main" &&
      run.head_sha === env.GITHUB_SHA &&
      run.actor.id === 152498 &&
      run.repository.id === 1493706001 &&
      run.head_repository.id === 1493706001 &&
      run.status === "in_progress" &&
      run.event === "workflow_dispatch" &&
      run.run_attempt === 1 &&
      run.display_title === "Private CLA verification (" + env.CLA_MODE + ")",
  );
  const reviews = await call(path + "/approvals");
  check(
    Array.isArray(reviews) &&
      reviews.length === 1 &&
      reviews[0].state === "approved" &&
      reviews[0].user.id === 152498 &&
      reviews[0].environments.length === 1 &&
      reviews[0].environments[0].id === 31202630341 &&
      reviews[0].environments[0].name === "cla-reader",
  );
  await checkMain(env, call);
}

export async function approvalJob(env, call) {
  await requireDeployment(env, call);
  loadSigner(env.CLA_COVERAGE_SIGNING_KEY);
  if (env.CLA_MODE === "suspended") {
    check(!env.CLA_PRIVATE_PROOF);
    await probeRecovery(env, "window");
    await probeRecovery(env, "custodian");
    await withStorage("initial-verify", env, null);
    await probeRecovery(env, "window");
  } else {
    check(env.CLA_COLLECTION_ENABLED === "true");
    const { source, target, proof } = privateInput(env);
    const read = liveSource(call, source, target);
    await read();
    await verifyPrivateApproval(env, { source, target, proof, read, call });
  }
  await requireDeployment(env, call);
}
if (import.meta.main) {
  try {
    const env = process.env;
    check(env.GH_TOKEN);
    await approvalJob(env, (path, method = "GET", body) =>
      request(
        "https://api.github.com" + path,
        env.GH_TOKEN,
        method,
        body,
        (url, opts) => fetch(url, { ...opts, cache: "no-store" }),
      ),
    );
    console.log("Private verification complete. No merge authorized.");
  } catch {
    console.error(
      "Private verification incomplete. Keep merges blocked and reconcile privately.",
    );
    process.exitCode = 1;
  }
}

export function privateInput(env) {
  const raw = env.CLA_PRIVATE_PROOF;
  check(
    typeof raw === "string" &&
      raw.length <= 2048 &&
      /^[a-zA-Z0-9_-]+$/.test(raw),
  );
  const data = Buffer.from(raw, "base64url");
  const { source, target, run, digest, signature } = JSON.parse(
    data.toString(),
  );
  const from = revision(source),
    to = revision(target);
  check(
    run === env.GITHUB_RUN_ID &&
      from.repoId === 1493706001 &&
      from.sourceRepoId !== from.repoId &&
      to.repoId === from.repoId &&
      to.sourceRepoId === to.repoId &&
      from.prNumber !== to.prNumber &&
      from.baseSha === env.GITHUB_SHA &&
      to.baseSha === env.GITHUB_SHA &&
      new Set([from.headSha, to.headSha, env.GITHUB_SHA]).size === 3 &&
      typeof digest === "string" &&
      /^[0-9a-f]{64}$/.test(digest) &&
      typeof signature === "string" &&
      /^[a-zA-Z0-9_-]{86}$/.test(signature) &&
      Buffer.from(signature, "base64url").toString("base64url") === signature &&
      Buffer.from(
        JSON.stringify({ source: from, target: to, run, digest, signature }),
      ).toString("base64url") === raw,
  );
  return {
    source: from,
    target: to,
    proof: { digest, signature: Buffer.from(signature, "base64url") },
  };
}
