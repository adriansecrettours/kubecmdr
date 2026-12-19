import { createHmac, timingSafeEqual } from "node:crypto";
import { appendFile } from "node:fs/promises";

function requireValid(value) {
  if (!value) throw Error("Handoff comparison unavailable");
}

// A per-run comparison only. No issuance, App access or storage credentials.
export function compareHandoff(env) {
  const {
    GITHUB_RUN_ID: run,
    GITHUB_SHA: sha,
    GITHUB_JOB: job,
    CLA_HANDOFF_KEY: key,
    R2_ACCOUNT_ID: account,
  } = env;
  requireValid(
    env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_ACTOR_ID === "152498" &&
      env.GITHUB_REPOSITORY_ID === "1493706001" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_WORKFLOW_REF ===
        "dadasco/kubecmdr/.github/workflows/cla-handoff-check.yml@refs/heads/main" &&
      sha === env.GITHUB_WORKFLOW_SHA &&
      typeof sha === "string" &&
      /^[a-f0-9]{40}$/.test(sha) &&
      typeof run === "string" &&
      /^[1-9]\d{0,19}$/.test(run) &&
      typeof account === "string" &&
      /^[a-f0-9]{32}$/.test(account) &&
      typeof key === "string" &&
      /^[a-f0-9]{64}$/.test(key) &&
      !env.R2_ACCESS_KEY_ID &&
      !env.R2_SECRET_ACCESS_KEY &&
      !env.CLA_MERGE_APP_KEY,
  );
  const tag = createHmac("sha256", Buffer.from(key, "hex"))
    .update(
      JSON.stringify(["kubecmdr/cla-handoff-check/v1", run, sha, account]),
    )
    .digest();
  if (job === "intake") return tag.toString("hex");
  requireValid(
    job === "merge" &&
      typeof env.EXPECTED === "string" &&
      /^[a-f0-9]{64}$/.test(env.EXPECTED) &&
      timingSafeEqual(tag, Buffer.from(env.EXPECTED, "hex")),
  );
}
if (import.meta.main) {
  try {
    const tag = compareHandoff(process.env);
    if (tag)
      await appendFile(process.env.GITHUB_OUTPUT, "comparison=" + tag + "\n");
    else console.log("The protected account and handoff key match.");
  } catch {
    console.error("Handoff comparison unavailable.");
    process.exitCode = 1;
  }
}
