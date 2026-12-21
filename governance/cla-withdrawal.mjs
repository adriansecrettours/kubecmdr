import { createHash, createPublicKey, verify } from "node:crypto";
import { approved } from "./cla-activation.mjs";
import { decisionKey } from "./cla-custodian.mjs";
import { probeWindow, probeRecovery, treePin } from "./cla-access.mjs";
import { checkMain } from "./cla-intake.mjs";
import { withStorage } from "./cla-storage.mjs";
import { id, revision } from "./github.mjs";
import { request, requireEvidence as check } from "./installation.mjs";

export function withdrawalMessage({ run, base, issued, target }) {
  const scope = revision(target);
  check(
    typeof run === "string" &&
      id(Number(run)) &&
      String(Number(run)) === run &&
      typeof base === "string" &&
      /^[a-f0-9]{40}$/.test(base) &&
      id(issued) &&
      scope.sourceRepoId !== scope.repoId,
  );
  return Buffer.from(
    JSON.stringify([
      "kubecmdr/cla-withdrawal/v1",
      run,
      base,
      issued,
      decisionKey(scope, approved),
    ]),
  );
}

// The public-key tuple stays in the private packet. Only its existing
// commitment is published. A decision signature cannot request withdrawal.
export function withdrawalTarget(env, now, anchor = treePin) {
  const raw = env.CLA_WITHDRAWAL;
  check(typeof raw === "string" && raw.length <= 2048 && /^[\w-]+$/.test(raw));
  const data = JSON.parse(Buffer.from(raw, "base64url").toString());
  const { run, base, issued, repositoryId, tip, signer, text, signature } =
    data;
  const target = revision(data.target);
  check(
    run === env.GITHUB_RUN_ID &&
      base === env.GITHUB_SHA &&
      id(now) &&
      issued <= now &&
      now - issued < 900000 &&
      Buffer.from(
        JSON.stringify({
          run,
          base,
          issued,
          target,
          repositoryId,
          tip,
          signer,
          text,
          signature,
        }),
      ).toString("base64url") === raw &&
      createHash("sha256")
        .update(
          JSON.stringify([
            "kubecmdr/cla-custodian/v1",
            repositoryId,
            tip,
            signer,
            text,
          ]),
        )
        .digest("hex") === anchor,
  );
  const pub = createPublicKey({
    format: "der",
    type: "spki",
    key: Buffer.from(text, "base64"),
  });
  const bytes = Buffer.from(signature, "base64url");
  check(
    pub.asymmetricKeyType === "ed25519" &&
      bytes.length === 64 &&
      bytes.toString("base64url") === signature &&
      verify(null, withdrawalMessage(data), pub, bytes),
  );
  return target;
}
const path = ".github/workflows/cla-withdraw.yml";
export async function withdrawalJob(env, call, storage = withStorage) {
  const role = env.GITHUB_JOB,
    run = env.GITHUB_RUN_ID;
  check(
    ["before", "withdraw", "after"].includes(role) &&
      env.GITHUB_WORKFLOW_REF ===
        "dadasco/kubecmdr/" + path + "@refs/heads/main" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_ACTOR_ID === "152498" &&
      env.GITHUB_REPOSITORY_ID === "1493706001" &&
      /^[1-9]\d{0,15}$/.test(run),
  );
  async function current() {
    await checkMain(env, call);
    const route = "/repos/dadasco/kubecmdr/actions/runs/" + run;
    const r = await call(route);
    check(
      String(r.id) === run &&
        r.path === path &&
        r.status === "in_progress" &&
        r.event === "workflow_dispatch" &&
        r.head_branch === "main" &&
        r.head_sha === env.GITHUB_SHA &&
        r.run_attempt === 1 &&
        r.actor.id === 152498 &&
        r.triggering_actor.id === 152498 &&
        r.repository.id === 1493706001 &&
        r.head_repository.id === 1493706001,
    );
    const seen = new Set();
    for (const row of await call(route + "/approvals")) {
      check(row.state === "approved" && row.user.id === 152498);
      for (const e of row.environments) {
        check(
          (e.name === "cla-reader" && e.id === 31202630341) ||
            (e.name === "cla-intake" && e.id === 31202628643),
        );
        seen.add(e.name);
      }
    }
    check(
      seen.has("cla-reader") && (role === "before" || seen.has("cla-intake")),
    );
  }
  await current();
  if (role === "withdraw") {
    check(!env.CLA_WINDOW_APP_KEY && !env.CLA_MERGE_APP_KEY);
    await storage("withdrawal", env, (withdraw) =>
      withdraw(withdrawalTarget(env, Date.now()), approved),
    );
  } else {
    check(!env.R2_SECRET_ACCESS_KEY && !env.CLA_WITHDRAWAL);
    await probeWindow(env);
    await probeRecovery(env, "custodian");
    await probeWindow(env);
  }
  await current();
}
export function githubCall(env) {
  check(env.GH_TOKEN);
  return (path, method = "GET", body) => {
    check(
      path.startsWith("/repos/dadasco/kubecmdr/") ||
        path === "/graphql" ||
        path === "/users/astachowiak/gpg_keys",
    );
    check(method === "GET" || (method === "POST" && path === "/graphql"));
    return request(
      "https://api.github.com" + path,
      env.GH_TOKEN,
      method,
      body,
      (url, opts) => fetch(url, { ...opts, cache: "no-store" }),
    );
  };
}
if (import.meta.main)
  try {
    await withdrawalJob(process.env, githubCall(process.env));
    console.log("Protected withdrawal stage verified.");
  } catch {
    console.error(
      "Withdrawal unconfirmed. Keep issuance suspended and reconcile privately.",
    );
    process.exitCode = 1;
  }
