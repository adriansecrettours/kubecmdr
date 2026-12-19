import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { promisify } from "node:util";

function requireValid(value) {
  if (!value) throw Error("CLA credential verification unavailable");
}
export async function bucketProof(
  env,
  run = promisify(execFile),
  validate = () => {},
) {
  const {
    R2_ACCOUNT_ID: account,
    R2_ACCESS_KEY_ID: key,
    R2_SECRET_ACCESS_KEY: secret,
    GITHUB_RUN_ID: runId,
  } = env;
  requireValid(
    env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_ACTOR_ID === "152498" &&
      env.GITHUB_REPOSITORY_ID === "1493706001" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      /^[a-f0-9]{40}$/.test(env.GITHUB_SHA) &&
      env.GITHUB_SHA === env.GITHUB_WORKFLOW_SHA &&
      /^[1-9]\d*$/.test(runId),
  );
  requireValid(
    /^[a-f0-9]{32}$/.test(account) && /^[a-f0-9]{32}$/i.test(key) && secret,
  );
  const digest = (label, value) =>
    createHash("sha256")
      .update(["kubecmdr", runId, env.GITHUB_SHA, label, value].join("/"))
      .digest("hex");
  const bucket = digest("account", account);
  const identity = digest("key", key.toLowerCase());
  validate(bucket, identity);
  await run(
    "aws",
    [
      "s3api",
      "head-bucket",
      "--bucket",
      "kubecmdr-cla",
      "--endpoint-url",
      "https://" + account + ".eu.r2.cloudflarestorage.com",
    ],
    {
      timeout: 15000,
      env: {
        PATH: process.env.PATH,
        AWS_CONFIG_FILE: "/dev/null",
        AWS_SHARED_CREDENTIALS_FILE: "/dev/null",
        AWS_REGION: "auto",
        AWS_MAX_ATTEMPTS: "1",
        AWS_EC2_METADATA_DISABLED: "true",
        AWS_ACCESS_KEY_ID: key,
        AWS_SECRET_ACCESS_KEY: secret,
      },
    },
  );
  return bucket + ":" + identity;
}

export async function probe(env, run) {
  const role = env.ROLE;
  requireValid(["reader", "intake"].includes(role));
  const result = await bucketProof(env, run, (bucket, identity) => {
    if (role === "reader") {
      requireValid(/^[a-f0-9]{64}:[a-f0-9]{64}$/.test(env.EXPECTED));
      const [prior, writer] = env.EXPECTED.split(":");
      requireValid(prior === bucket && writer !== identity);
    }
  });
  if (role === "intake") return result;
}
if (import.meta.main) {
  try {
    const result = await probe(process.env);
    if (result)
      await appendFile(
        process.env.GITHUB_OUTPUT,
        "comparison=" + result + "\n",
      );
    else console.log("Distinct credentials reached the same CLA bucket.");
  } catch {
    console.error("CLA credential verification unavailable.");
    process.exitCode = 1;
  }
}
