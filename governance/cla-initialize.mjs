import { appendFile } from "node:fs/promises";
import { bucketProof } from "./cla-credentials.mjs";
import { withStorage } from "./cla-storage.mjs";
import { requireEvidence as check } from "./installation.mjs";

export async function initialize(env, run) {
  const job = env.GITHUB_JOB;
  check(
    env.GITHUB_WORKFLOW_REF ===
      "dadasco/kubecmdr/.github/workflows/cla-initialize.yml@refs/heads/main" &&
      ["preflight", "initialize", "verify"].includes(job),
  );
  const comparison = await bucketProof(env, run, (bucket, key) => {
    if (job === "preflight") return;
    check(/^[a-f0-9]{64}:[a-f0-9]{64}:(present|missing)$/.test(env.EXPECTED));

    const [prior, reader] = env.EXPECTED.split(":");
    check(
      bucket === prior &&
        (job === "initialize" ? key !== reader : key === reader),
    );
  });
  if (job === "preflight") {
    const state = await withStorage("initial-read", env, null, run);
    return comparison + ":" + state;
  }
  await withStorage(
    job === "initialize" ? "initial-create" : "initial-verify",
    env,
    null,
    run,
  );
}
if (import.meta.main) {
  try {
    const result = await initialize(process.env);
    if (result)
      await appendFile(
        process.env.GITHUB_OUTPUT,
        "comparison=" + result + "\n",
      );
    else console.log("Verified suspended initial state with no decision.");
  } catch {
    console.error(
      "Initialization unconfirmed. Keep issuance suspended and reconcile before any further action.",
    );
    process.exitCode = 1;
  }
}
